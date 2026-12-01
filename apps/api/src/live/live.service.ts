import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import type {
  IngestRowDto,
  LiveChanges,
  LiveHeartbeat,
  LiveRow,
  LiveSnapshot,
} from '@steelview/shared';
import { desc, eq } from 'drizzle-orm';
import { Observable, Subject } from 'rxjs';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { parkedEvents } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import { ProductionService, RECONCILIATION_WINDOW_MS } from '../production/production.service';
import { TelemetryRepository } from '../telemetry/telemetry.repository';

export const LIVE_TICK_MS = Symbol('LIVE_TICK_MS');
export const LATEST_PARKED = 10;

export type LiveMessage =
  | { type: 'snapshot'; data: LiveSnapshot }
  | { type: 'changes'; data: LiveChanges }
  | { type: 'heartbeat'; data: LiveHeartbeat };

interface SiteState {
  subject: Subject<LiveMessage>;
  clients: number;
  /** What was last pushed, by row key, as JSON (the diff compares strings). */
  last: Map<string, { json: string; row: LiveRow }> | null;
  /** Serialises snapshot and ticks per site, so a client never sees an older row after a newer one. */
  chain: Promise<void>;
  busy: boolean;
}

/**
 * Live push (PRD 3.3, 11.0a): one ticker; every tick, for each site with connected SSE clients,
 * recompute that site's rows, diff them against what was last pushed and push only the changed
 * ones. Writers (ingest, sessions, confirmations, stock) notify nothing: the ticker sees their
 * effect in the database, and also notices staleness, which no write could. In-process fan-out:
 * exactly one backend instance.
 */
@Injectable()
export class LiveService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Live');
  private readonly sites = new Map<string, SiteState>();
  /** Per-site counters, for tests and diagnostics. */
  readonly recomputations = new Map<string, number>();
  readonly pushes = new Map<string, number>();
  readonly failures = new Map<string, number>();

  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(LIVE_TICK_MS) private readonly tickMs: number,
    @Inject(DB) private readonly db: Db,
    private readonly scheduler: SchedulerRegistry,
    private readonly production: ProductionService,
    private readonly jobs: JobsService,
    private readonly telemetry: TelemetryRepository,
  ) {}

  onModuleInit(): void {
    if (this.tickMs > 0) {
      this.scheduler.addInterval(
        'live-ticker',
        setInterval(() => void this.tick(), this.tickMs),
      );
    }
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', 'live-ticker'))
      this.scheduler.deleteInterval('live-ticker');
  }

  /** Every row of a site, keyed. */
  async computeRows(siteId: string): Promise<Map<string, LiveRow>> {
    const [machines, jobs, reconciliation, ingest] = await Promise.all([
      this.production.machineRows(siteId),
      this.jobs.list(siteId),
      this.production.reconciliation(siteId),
      this.ingestRow(siteId),
    ]);
    const progress = await Promise.all(
      jobs.map((j) => this.production.jobProgress(siteId, j.job_id)),
    );
    const rows = new Map<string, LiveRow>();
    for (const m of machines) rows.set(`machine:${m.machine_id}`, m);
    for (const p of progress) rows.set(`job:${p.job_id}`, p);
    rows.set('ingest', ingest);
    // without the moving window bounds: the row changes only when an item does
    const { from: _from, to: _to, ...items } = reconciliation;
    rows.set('reconciliation', { ...items, window_hours: RECONCILIATION_WINDOW_MS / 3600_000 });
    return rows;
  }

  private async ingestRow(siteId: string): Promise<IngestRowDto> {
    const [counts, parked] = await Promise.all([
      this.telemetry.receiptCounts(siteId),
      this.db
        .select({
          id: parkedEvents.id,
          kind: parkedEvents.kind,
          event_id: parkedEvents.event_id,
          machine_id: parkedEvents.machine_id,
          reason: parkedEvents.reason,
          received_at: parkedEvents.received_at,
        })
        .from(parkedEvents)
        .where(eq(parkedEvents.site_id, siteId))
        .orderBy(desc(parkedEvents.id))
        .limit(LATEST_PARKED),
    ]);
    return {
      counts,
      latest_parked: parked.map((p) => ({
        ...p,
        kind: p.kind as 'quarantined' | 'rejected',
        received_at: p.received_at.toISOString(),
      })),
    };
  }

  private serialise(site: SiteState, work: () => Promise<void>): Promise<void> {
    const next = site.chain.then(work, work);
    site.chain = next.catch((err) => this.logger.error(err));
    return next;
  }

  private count(map: Map<string, number>, siteId: string): void {
    map.set(siteId, (map.get(siteId) ?? 0) + 1);
  }

  /** A client's stream: the full snapshot first, then the site's changes and heartbeats. */
  stream(siteId: string): Observable<LiveMessage> {
    return new Observable<LiveMessage>((subscriber) => {
      let site = this.sites.get(siteId);
      if (!site) {
        site = {
          subject: new Subject<LiveMessage>(),
          clients: 0,
          last: null,
          chain: Promise.resolve(),
          busy: false,
        };
        this.sites.set(siteId, site);
      }
      const s = site;
      s.clients += 1;
      const sub = s.subject.subscribe(subscriber);
      void this.serialise(s, async () => {
        if (!s.last) {
          // the first client of a site: compute now instead of waiting up to a tick
          const rows = await this.computeRows(siteId);
          this.count(this.recomputations, siteId);
          s.last = new Map([...rows].map(([k, row]) => [k, { json: JSON.stringify(row), row }]));
        }
        if (!subscriber.closed) {
          subscriber.next({
            type: 'snapshot',
            data: {
              site_id: siteId,
              at: this.clock.now().toISOString(),
              rows: Object.fromEntries([...s.last].map(([k, v]) => [k, v.row])),
            },
          });
        }
      }).catch((err) => subscriber.error(err));
      return () => {
        sub.unsubscribe();
        s.clients -= 1;
        if (s.clients === 0 && this.sites.get(siteId) === s) this.sites.delete(siteId);
      };
    });
  }

  /** One tick: every site with clients is recomputed once; sites without clients are not touched. */
  /**
   * Never rejects: the interval calls it as fire-and-forget, so a rejection would be unhandled and
   * end the process. A site whose recomputation fails (e.g. the database is briefly unreachable)
   * keeps what it last pushed and is tried again on the next tick.
   */
  async tick(): Promise<void> {
    await Promise.all(
      [...this.sites].map(([siteId, site]) => {
        if (site.clients === 0 || site.busy) return Promise.resolve();
        site.busy = true;
        return this.serialise(site, async () => {
          try {
            await this.recompute(siteId, site);
          } finally {
            site.busy = false;
          }
        }).catch((err: unknown) => {
          this.count(this.failures, siteId);
          this.logger.error(
            `live tick for site ${siteId} failed; keeping the last state: ${String(err)}`,
          );
        });
      }),
    );
  }

  private async recompute(siteId: string, site: SiteState): Promise<void> {
    const rows = await this.computeRows(siteId);
    this.count(this.recomputations, siteId);
    const at = this.clock.now().toISOString();
    const next = new Map([...rows].map(([k, row]) => [k, { json: JSON.stringify(row), row }]));
    const changed: Record<string, LiveRow> = {};
    for (const [k, v] of next) if (site.last?.get(k)?.json !== v.json) changed[k] = v.row;
    const removed = [...(site.last?.keys() ?? [])].filter((k) => !next.has(k));
    site.last = next;
    if (Object.keys(changed).length > 0 || removed.length > 0) {
      this.count(this.pushes, siteId);
      site.subject.next({ type: 'changes', data: { site_id: siteId, at, rows: changed, removed } });
    }
    site.subject.next({ type: 'heartbeat', data: { site_id: siteId, at } });
  }

  /** Sites with connected clients (diagnostics). */
  connectedSites(): string[] {
    return [...this.sites].filter(([, s]) => s.clients > 0).map(([id]) => id);
  }
}
