import type { IngestStatus } from './ingest';
import type { JobProgressDto, ReconciliationDto } from './production';
import type { MachineStatusDto } from './telemetry';

/**
 * The per-site SSE stream (GET /v1/sites/:site/stream, PRD 3.3, 9.1). Rows are keyed:
 *   machine:<machine_id> → MachineStatusDto      job:<job_id> → JobProgressDto
 *   ingest → IngestRowDto                          reconciliation → ReconciliationRowDto
 * A new client gets `snapshot` (every row), then `changes` with only the rows that differ from
 * what was last pushed, at most one every 2 s, plus a `heartbeat` each tick.
 */
export type LiveRow = MachineStatusDto | JobProgressDto | IngestRowDto | ReconciliationRowDto;

/**
 * The reconciliation list as a live row: the items and the window's length, without the window's
 * moving bounds, so the row changes only when an item does.
 */
export type ReconciliationRowDto = Omit<ReconciliationDto, 'from' | 'to'> & {
  window_hours: number;
};

export interface IngestRowDto {
  /** Sums of the site's ingest receipts: duplicates are counted although they are not stored. */
  counts: Record<IngestStatus, number>;
  /** Latest quarantined and rejected events, newest first. */
  latest_parked: ParkedEventDto[];
}

export interface ParkedEventDto {
  id: number;
  kind: 'quarantined' | 'rejected';
  event_id: string | null;
  machine_id: string | null;
  reason: string;
  received_at: string;
}

export interface LiveSnapshot {
  site_id: string;
  /** Server time of the computation (the injected clock). */
  at: string;
  rows: Record<string, LiveRow>;
}

export interface LiveChanges {
  site_id: string;
  at: string;
  rows: Record<string, LiveRow>;
  removed: string[];
}

export interface LiveHeartbeat {
  site_id: string;
  at: string;
}

export const LIVE_TICK_MS_DEFAULT = 2000;
