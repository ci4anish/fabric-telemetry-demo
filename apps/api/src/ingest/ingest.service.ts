import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  INGEST_STATUSES,
  isStorableText,
  sanitizeJson,
  type IngestEventResult,
  type IngestResponse,
  type IngestStatus,
} from '@steelview/shared';
import { and, inArray, sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { ingestReceipts, machines, parkedEvents, telemetryEvents } from '../db/schema';
import { classify, type Classified } from './classify';

type Candidate = Extract<Classified, { kind: 'candidate' }>;

/**
 * POST /v1/ingest (PRD 1). At-least-once delivery in, exactly-once effect out: the primary key on
 * event_id absorbs every resend. One transaction per request; the response is built after COMMIT.
 */
@Injectable()
export class IngestService {
  private readonly logger = new Logger('Ingest');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async ingest(rawEvents: unknown[]): Promise<IngestResponse> {
    const now = this.clock.now();
    const registered = await this.registeredMachines(rawEvents);
    const classified = rawEvents.map((raw, i) =>
      classify(i, raw, now, (s, m) => registered.has(key(s, m))),
    );

    // In-batch duplicates are removed before the insert: the first copy of an event_id is the
    // candidate, later copies are judged against whatever ends up stored under that id.
    const firstCopies = new Map<string, Candidate>();
    const laterCopies: Candidate[] = [];
    for (const c of classified) {
      if (c.kind !== 'candidate') continue;
      if (firstCopies.has(c.envelope.event_id)) laterCopies.push(c);
      else firstCopies.set(c.envelope.event_id, c);
    }
    // Sorted inserts: two concurrent batches with overlapping ids wait on each other in the same
    // order instead of deadlocking.
    const toInsert = [...firstCopies.values()].sort((a, b) =>
      a.envelope.event_id < b.envelope.event_id ? -1 : 1,
    );
    const parkedAll = classified.filter(
      (c): c is Extract<Classified, { kind: 'parked' }> => c.kind === 'parked',
    );

    const results: IngestEventResult[] = new Array(classified.length);
    await this.db.transaction(async (tx) => {
      const inserted = new Set<string>();
      if (toInsert.length > 0) {
        const rows = await tx
          .insert(telemetryEvents)
          .values(
            toInsert.map(({ envelope: e, observedAt, hash }) => ({
              event_id: e.event_id,
              schema_version: e.schema_version,
              site_id: e.site_id,
              machine_id: e.machine_id,
              adapter_instance_id: e.adapter_instance_id,
              source_sequence: e.source_sequence,
              observed_at: observedAt,
              received_at: now,
              signal: e.signal,
              // raw value as received; a heartbeat's JSON null must not become SQL NULL
              value: sql`${JSON.stringify(e.value)}::jsonb`,
              unit: e.unit,
              quality: e.quality,
              mapping_version: e.mapping_version,
              payload_hash: hash,
            })),
          )
          .onConflictDoNothing({ target: telemetryEvents.event_id })
          .returning({ event_id: telemetryEvents.event_id });
        for (const r of rows) inserted.add(r.event_id);
      }

      // One lookup for every id that was not inserted by this request (PRD 1.4).
      const storedHash = new Map<string, Buffer>();
      for (const c of toInsert)
        if (inserted.has(c.envelope.event_id)) storedHash.set(c.envelope.event_id, c.hash);
      const notInserted = toInsert
        .filter((c) => !inserted.has(c.envelope.event_id))
        .map((c) => c.envelope.event_id);
      if (notInserted.length > 0) {
        const rows = await tx
          .select({
            event_id: telemetryEvents.event_id,
            payload_hash: telemetryEvents.payload_hash,
          })
          .from(telemetryEvents)
          .where(inArray(telemetryEvents.event_id, notInserted));
        for (const r of rows) storedHash.set(r.event_id, r.payload_hash);
      }

      const judge = (c: Candidate, isFirst: boolean): IngestEventResult => {
        const id = c.envelope.event_id;
        if (isFirst && inserted.has(id))
          return { index: c.index, event_id: id, status: 'accepted' };
        const stored = storedHash.get(id);
        if (stored && stored.equals(c.hash))
          return { index: c.index, event_id: id, status: 'duplicate' };
        this.logger.warn(
          `conflict: event_id ${id} (site ${c.envelope.site_id}, machine ${c.envelope.machine_id}) ` +
            'was already stored with a different payload; the stored event stays',
        );
        return {
          index: c.index,
          event_id: id,
          status: 'conflict',
          reason: 'payload_differs_from_stored_event',
        };
      };
      for (const c of toInsert) results[c.index] = judge(c, true);
      for (const c of laterCopies) results[c.index] = judge(c, false);

      // An id that is already stored is a conflict whatever is wrong with this copy (QA P2-6): a
      // resend with a bad value or an unknown machine must not park a second version of it.
      const parkedIds = [...new Set(parkedAll.flatMap((p) => (p.eventId ? [p.eventId] : [])))];
      const known = new Set<string>();
      if (parkedIds.length > 0) {
        const rows = await tx
          .select({ event_id: telemetryEvents.event_id })
          .from(telemetryEvents)
          .where(inArray(telemetryEvents.event_id, parkedIds));
        for (const r of rows) known.add(r.event_id);
      }
      const parked = parkedAll.filter((p) => !(p.eventId && known.has(p.eventId)));
      for (const p of parkedAll) {
        if (!p.eventId || !known.has(p.eventId)) continue;
        this.logger.warn(
          `conflict: event_id ${p.eventId} is stored; a copy that would be ${p.parkedKind} (${p.reason}) was not parked`,
        );
        results[p.index] = {
          index: p.index,
          event_id: p.eventId,
          status: 'conflict',
          reason: 'payload_differs_from_stored_event',
        };
      }

      if (parked.length > 0) {
        // A replayed quarantined or rejected event hits the partial unique index and adds no row.
        await tx
          .insert(parkedEvents)
          .values(
            parked.map((p) => ({
              site_id: p.siteId,
              kind: p.parkedKind,
              event_id: p.eventId,
              machine_id: p.machineId,
              reason: p.reason,
              errors: p.errors ? sanitizeJson(p.errors) : null,
              // as received; a raw JSON null must stay JSON null, not SQL NULL
              raw: sql`${JSON.stringify(p.raw ?? null)}::jsonb`,
              received_at: now,
            })),
          )
          .onConflictDoNothing();
        for (const p of parked) {
          results[p.index] = {
            index: p.index,
            event_id: p.eventId,
            status: p.parkedKind,
            reason: p.reason,
            ...(p.errors ? { errors: p.errors } : {}),
          };
        }
      }

      // Receipts: one row per (site, machine, status); duplicates are not stored but are counted.
      const receipts = new Map<
        string,
        { site_id: string | null; machine_id: string | null; status: IngestStatus; count: number }
      >();
      for (const r of results) {
        const c = classified[r.index]!;
        const siteId = c.kind === 'candidate' ? c.envelope.site_id : c.siteId;
        const machineId = c.kind === 'candidate' ? c.envelope.machine_id : c.machineId;
        const k = `${siteId}\u0000${machineId}\u0000${r.status}`;
        const row = receipts.get(k);
        if (row) row.count += 1;
        else
          receipts.set(k, { site_id: siteId, machine_id: machineId, status: r.status, count: 1 });
      }
      if (receipts.size > 0) {
        await tx
          .insert(ingestReceipts)
          .values([...receipts.values()].map((r) => ({ ...r, received_at: now })));
      }
    });

    const counts = Object.fromEntries(INGEST_STATUSES.map((s) => [s, 0])) as Record<
      IngestStatus,
      number
    >;
    for (const r of results) counts[r.status] += 1;
    return { results, counts };
  }

  /** One query for all (site, machine) pairs the batch mentions. */
  private async registeredMachines(rawEvents: unknown[]): Promise<Set<string>> {
    const pairs = new Map<string, [string, string]>();
    for (const raw of rawEvents) {
      if (!raw || typeof raw !== 'object') continue;
      const { site_id, machine_id } = raw as Record<string, unknown>;
      // only ids that can be query parameters at all; anything else is an unknown machine
      if (
        typeof site_id === 'string' &&
        typeof machine_id === 'string' &&
        site_id.length <= 64 &&
        machine_id.length <= 64 &&
        isStorableText(site_id) &&
        isStorableText(machine_id)
      )
        pairs.set(key(site_id, machine_id), [site_id, machine_id]);
    }
    if (pairs.size === 0) return new Set();
    const sites = [...new Set([...pairs.values()].map((p) => p[0]))];
    const ids = [...new Set([...pairs.values()].map((p) => p[1]))];
    // Superset by the primary key's columns; exact pairs are matched by the caller's key lookup.
    const rows = await this.db
      .select({ site_id: machines.site_id, machine_id: machines.machine_id })
      .from(machines)
      .where(and(inArray(machines.site_id, sites), inArray(machines.machine_id, ids)));
    return new Set(rows.map((r) => key(r.site_id, r.machine_id)));
  }
}

const key = (siteId: string, machineId: string) => `${siteId}\u0000${machineId}`;
