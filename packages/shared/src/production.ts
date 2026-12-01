import { z } from 'zod';
import { text } from './text';
import { businessId, siteId } from './ids';

/** Wire shapes for attribution, reconciliation and progress (PRD 4, 8). */

export interface SessionRefDto {
  session_id: string;
  operation_id: string;
  job_id: string;
  op_no: number;
  operator_id: string;
  operator_name: string;
}

export type ReconciliationKind = 'no_session' | 'gap' | 'implausible' | 'session_boundary';

/**
 * One item of the read-only reconciliation list (PRD 4.2): a telemetry fact, never resolved or
 * edited. Its only action prefills an operation confirmation.
 */
export interface ReconciliationItemDto {
  /** Stable while the underlying readings stay the same. */
  id: string;
  kind: ReconciliationKind;
  machine_id: string;
  /** observed_at of the reading before (null if none) and after. */
  from: string | null;
  to: string;
  value_before: number | null;
  value_after: number;
  /** Counted parts, never changed by the list. */
  parts: number;
  /** The session the parts are credited to (the later reading's), null for `no_session`. */
  session: SessionRefDto | null;
  /** `session_boundary` only: the session of the earlier reading, if any. */
  previous_session: SessionRefDto | null;
  /** Confirmed good parts of the related operation so far; null without an operation. */
  confirmed_so_far_pcs: number | null;
  /** What "Confirm operation…" opens with; the operation is chosen by the person for `no_session`. */
  prefill: {
    operation_id: string | null;
    job_id: string | null;
    op_no: number | null;
    session_id: string | null;
    good_pcs: number;
  };
}

export interface ReconciliationDto {
  site_id: string;
  from: string;
  to: string;
  items: ReconciliationItemDto[];
}

/** The machine's open session in the live list (PRD 9.1). */
export interface MachineSessionDto extends SessionRefDto {
  opened_at: string;
  /** Forgotten-session badge: open longer than 12 h (PRD 4.3). */
  open_over_12h: boolean;
  /** Parts counted in this session so far (telemetry estimate). */
  parts_counted: number;
  /** The machine is not LIVE, so the count may still grow when data arrives (PRD 4.4). */
  possibly_incomplete: boolean;
}

/** POST /v1/operation-confirmations: additive; a negative row corrects a mistake (PRD 8.2). */
export const confirmOperationRequest = z
  .strictObject({
    site_id: siteId,
    operation_id: z.uuid(),
    good_pcs: z.number().int().min(-100_000).max(100_000),
    rejected_pcs: z.number().int().min(-100_000).max(100_000).default(0),
    session_id: z.uuid().nullable().default(null),
    reason: text(1, 500).nullable().default(null),
    confirmed_by: businessId,
  })
  .refine((c) => c.good_pcs !== 0 || c.rejected_pcs !== 0, {
    message: 'nothing to confirm',
    path: ['good_pcs'],
  })
  .refine((c) => (c.good_pcs >= 0 && c.rejected_pcs >= 0) || c.reason !== null, {
    message: 'a correction (negative row) needs a reason',
    path: ['reason'],
  });
export type ConfirmOperationRequest = z.input<typeof confirmOperationRequest>;

export interface OperationConfirmationDto {
  id: number;
  site_id: string;
  operation_id: string;
  good_pcs: number;
  rejected_pcs: number;
  session_id: string | null;
  reason: string | null;
  confirmed_by: string;
  confirmed_at: string;
}

export interface OperationProgressDto {
  operation_id: string;
  op_no: number;
  name: string;
  planned_qty_pcs: number;
  planned_effort_min: number;
  confirmed_good_pcs: number;
  confirmed_rejected_pcs: number;
  /** Telemetry estimate (sections 2 and 4); never final. */
  counted_pcs: number;
  /** A session of this operation is on a machine we currently do not hear (PRD 4.4). */
  possibly_incomplete: boolean;
  stale_machines: string[];
}

/** GET /v1/jobs/:id/progress. Percentages as decimal strings with one decimal ("11.4"). */
export interface JobProgressDto {
  site_id: string;
  job_id: string;
  /** Σ effort × min(1, confirmed / planned) / Σ effort. */
  confirmed_pct: string;
  /** Same with max(confirmed, counted) per operation; capped at 99 unless fully confirmed. */
  estimate_pct: string;
  operations: OperationProgressDto[];
}
