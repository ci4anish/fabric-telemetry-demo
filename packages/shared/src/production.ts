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
