import { z } from 'zod';
import { isoTimestamp, siteId } from './ids';
import type { IngestStatus } from './ingest';
import type { MachineSessionDto } from './production';
import type { MachineState, Quality, Signal } from './signals';

/** Wire shapes of the machine timeline (GET /v1/machines/:id/timeline). All times ISO-8601 UTC. */
export interface ReadingDto {
  event_id: string;
  observed_at: string;
  value: number;
}

export interface CounterSegmentDto {
  from: ReadingDto | null;
  to: ReadingDto;
  verdict: 'baseline' | 'reset' | 'counted';
  parts: number;
  flags: ('gap' | 'implausible')[];
  max_hole_ms: number;
}

export interface StateIntervalDto {
  state: MachineState;
  from: string;
  to: string | null;
}

export interface UncertainReadingDto {
  event_id: string;
  signal: Signal;
  observed_at: string;
  value: unknown;
  quality: Quality;
}

export interface ClockAnomalyDto {
  adapter_instance_id: string;
  kind: 'clock_jumped_backwards' | 'overlapping_runs';
  observed_at: string;
  detail: string;
}

export interface TimelineDto {
  site_id: string;
  machine_id: string;
  from: string;
  to: string;
  state_intervals: StateIntervalDto[];
  segments: CounterSegmentDto[];
  parts_counted: number;
  flagged_segments: CounterSegmentDto[];
  uncertain_readings: UncertainReadingDto[];
  clock_anomalies: ClockAnomalyDto[];
  last_seen_at: string | null;
  event_count: number;
  /** All-time ingest results for this machine: duplicates are received but add nothing. */
  ingest_receipts: Record<IngestStatus, number>;
}

export type Freshness = 'LIVE' | 'STALE' | 'NO DATA';

export interface MachineStatusDto {
  machine_id: string;
  name: string;
  freshness: Freshness;
  /** Latest observation of any signal (observed_at), null when the machine never reported. */
  last_seen_at: string | null;
  /** Last known state; shown greyed while STALE. */
  state: MachineState | null;
  state_since: string | null;
  /** Data-quality badge: the latest counter reading is not `good` (PRD 2.4). */
  data_quality: { quality: Quality; since: string } | null;
  /** The open session on this machine, if any (added by the production read model). */
  session?: MachineSessionDto | null;
}

/** Query of GET /v1/machines/:id/timeline; `from` and `to` default to the last 24 h. */
export const timelineQuerySchema = z.strictObject({
  site: siteId,
  from: isoTimestamp.optional(),
  to: isoTimestamp.optional(),
});
