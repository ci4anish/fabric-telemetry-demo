import { Inject, Injectable } from '@nestjs/common';
import type { Freshness, MachineState, MachineStatusDto, Quality } from '@steelview/shared';
import { sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { SitesService } from '../sites/sites.service';
import { MISSED_HEARTBEATS } from './timeline.service';

interface StatusRow extends Record<string, unknown> {
  machine_id: string;
  name: string;
  heartbeat_interval_s: number;
  last_seen_at: Date | null;
  state: MachineState | null;
  state_since: Date | null;
  counter_quality: Quality | null;
  suspect_since: Date | null;
}

/** Freshness from observed_at (PRD 3.1): replayed old events never make a machine LIVE. */
export function freshness(
  lastSeenAt: Date | null,
  now: Date,
  heartbeatIntervalS: number,
): Freshness {
  if (!lastSeenAt) return 'NO DATA';
  return now.getTime() - lastSeenAt.getTime() > MISSED_HEARTBEATS * heartbeatIntervalS * 1000
    ? 'STALE'
    : 'LIVE';
}

/**
 * The live machine list's read model (PRD 3, 9.1), computed at read time. One index lookup per
 * machine and question (`machines CROSS JOIN LATERAL … LIMIT 1`), never a scan of the event table.
 */
@Injectable()
export class MachineStatusService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sites: SitesService,
  ) {}

  async forSite(siteId: string): Promise<MachineStatusDto[]> {
    await this.sites.getSite(siteId);
    const now = this.clock.now();
    const latest = (signal: string | null, extra = sql``) => sql`
      SELECT e.observed_at, e.value, e.quality FROM telemetry_events e
       WHERE e.site_id = m.site_id AND e.machine_id = m.machine_id
         ${signal ? sql`AND e.signal = ${signal}` : sql``} ${extra}
       ORDER BY e.observed_at DESC, e.source_sequence DESC, e.event_id DESC LIMIT 1`;

    const { rows } = await this.db.execute<StatusRow>(sql`
      SELECT m.machine_id, m.name, m.heartbeat_interval_s,
             seen.observed_at          AS last_seen_at,
             st.value #>> '{}'         AS state,
             coalesce(st_from.observed_at, st.observed_at) AS state_since,
             pc.quality                AS counter_quality,
             CASE WHEN pc.quality <> 'good' THEN coalesce(bad_from.observed_at, pc.observed_at) END AS suspect_since
        FROM machines m
        -- latest observation of any signal: freshness and "last seen"
        LEFT JOIN LATERAL (${latest(null)}) seen ON true
        -- current state: latest good state event
        LEFT JOIN LATERAL (${latest('state', sql`AND e.quality = 'good'`)}) st ON true
        -- the state before it (a different value) and the first report of the current value after that
        LEFT JOIN LATERAL (${latest(
          'state',
          sql`AND e.quality = 'good' AND e.value <> st.value AND e.observed_at < st.observed_at`,
        )}) st_prev ON true
        LEFT JOIN LATERAL (
          SELECT e.observed_at FROM telemetry_events e
           WHERE e.site_id = m.site_id AND e.machine_id = m.machine_id AND e.signal = 'state'
             AND e.quality = 'good' AND e.value = st.value
             AND e.observed_at > coalesce(st_prev.observed_at, '-infinity'::timestamptz)
           ORDER BY e.observed_at, e.source_sequence, e.event_id LIMIT 1) st_from ON true
        -- data-quality badge: latest counter reading, and since when readings are not good
        LEFT JOIN LATERAL (${latest('parts_count')}) pc ON true
        LEFT JOIN LATERAL (${latest('parts_count', sql`AND e.quality = 'good'`)}) pc_good ON true
        LEFT JOIN LATERAL (
          SELECT e.observed_at FROM telemetry_events e
           WHERE e.site_id = m.site_id AND e.machine_id = m.machine_id AND e.signal = 'parts_count'
             AND e.observed_at > coalesce(pc_good.observed_at, '-infinity'::timestamptz)
           ORDER BY e.observed_at, e.source_sequence, e.event_id LIMIT 1) bad_from ON pc.quality <> 'good'
       WHERE m.site_id = ${siteId}
       ORDER BY m.machine_id`);

    const ts = (v: Date | string | null) => (v === null ? null : new Date(v));
    return rows.map((r) => {
      const lastSeen = ts(r.last_seen_at);
      return {
        machine_id: r.machine_id,
        name: r.name,
        freshness: freshness(lastSeen, now, r.heartbeat_interval_s),
        last_seen_at: lastSeen?.toISOString() ?? null,
        state: r.state,
        state_since: ts(r.state_since)?.toISOString() ?? null,
        data_quality:
          r.counter_quality && r.counter_quality !== 'good'
            ? { quality: r.counter_quality, since: ts(r.suspect_since)!.toISOString() }
            : null,
      };
    });
  }
}
