import { Inject, Injectable } from '@nestjs/common';
import type { IngestStatus, Quality, Signal } from '@steelview/shared';
import { INGEST_STATUSES } from '@steelview/shared';
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/database.module';
import { ingestReceipts, telemetryEvents } from '../db/schema';
import type { TimelineEvent } from './build-timeline';

const timelineColumns = {
  event_id: telemetryEvents.event_id,
  adapter_instance_id: telemetryEvents.adapter_instance_id,
  source_sequence: telemetryEvents.source_sequence,
  observed_at: telemetryEvents.observed_at,
  signal: telemetryEvents.signal,
  value: telemetryEvents.value,
  quality: telemetryEvents.quality,
};

type Row = { [K in keyof typeof timelineColumns]: unknown };
const toEvent = (r: Row): TimelineEvent => ({
  event_id: r.event_id as string,
  adapter_instance_id: r.adapter_instance_id as string,
  source_sequence: r.source_sequence as number,
  observed_at: r.observed_at as Date,
  signal: r.signal as Signal,
  value: r.value,
  quality: r.quality as Quality,
});

export interface TimelineInputs {
  events: TimelineEvent[];
  baseline: TimelineEvent | null;
  initialState: TimelineEvent | null;
  lastBefore: TimelineEvent | null;
}

/** Reads for the timeline; SQL only fetches ordered events, every rule lives in buildTimeline. */
@Injectable()
export class TelemetryRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The four queries of PRD 2.7, all on the (site, machine, [signal,] observed_at, source_sequence) indexes. */
  async timelineInputs(
    siteId: string,
    machineId: string,
    from: Date,
    to: Date,
  ): Promise<TimelineInputs> {
    const machine = and(
      eq(telemetryEvents.site_id, siteId),
      eq(telemetryEvents.machine_id, machineId),
    );
    const [events, baseline, initialState, lastBefore] = await Promise.all([
      // 1. all events of the machine in [from, to), timeline order
      this.db
        .select(timelineColumns)
        .from(telemetryEvents)
        .where(
          and(machine, gte(telemetryEvents.observed_at, from), lt(telemetryEvents.observed_at, to)),
        )
        .orderBy(asc(telemetryEvents.observed_at), asc(telemetryEvents.source_sequence)),
      // 2. last good counter reading before `from`: the baseline
      this.lastBefore(siteId, machineId, 'parts_count', from),
      // 3. last (good) state before `from`: the initial state
      this.lastBefore(siteId, machineId, 'state', from),
      // 4. last observation of any signal and quality before `from`: seeds lastSeenAt
      this.lastBefore(siteId, machineId, null, from),
    ]);
    return { events: events.map(toEvent), baseline, initialState, lastBefore };
  }

  /** Latest event before `before`: of one signal and good quality, or (signal null) any event at all. */
  private async lastBefore(
    siteId: string,
    machineId: string,
    signal: Signal | null,
    before: Date,
  ): Promise<TimelineEvent | null> {
    const [row] = await this.db
      .select(timelineColumns)
      .from(telemetryEvents)
      .where(
        and(
          eq(telemetryEvents.site_id, siteId),
          eq(telemetryEvents.machine_id, machineId),
          signal === null ? undefined : eq(telemetryEvents.signal, signal),
          signal === null ? undefined : eq(telemetryEvents.quality, 'good'),
          lt(telemetryEvents.observed_at, before),
        ),
      )
      .orderBy(desc(telemetryEvents.observed_at), desc(telemetryEvents.source_sequence))
      .limit(1);
    return row ? toEvent(row) : null;
  }

  /** Ingest results per status for one machine (or the whole site with machineId undefined). */
  async receiptCounts(siteId: string, machineId?: string): Promise<Record<IngestStatus, number>> {
    const rows = await this.db
      .select({ status: ingestReceipts.status, n: sql<string>`sum(${ingestReceipts.count})` })
      .from(ingestReceipts)
      .where(
        machineId === undefined
          ? eq(ingestReceipts.site_id, siteId)
          : and(eq(ingestReceipts.site_id, siteId), eq(ingestReceipts.machine_id, machineId)),
      )
      .groupBy(ingestReceipts.status);
    const counts = Object.fromEntries(INGEST_STATUSES.map((s) => [s, 0])) as Record<
      IngestStatus,
      number
    >;
    for (const r of rows) counts[r.status as IngestStatus] = Number(r.n);
    return counts;
  }
}
