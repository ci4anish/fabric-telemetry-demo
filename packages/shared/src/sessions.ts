import { z } from 'zod';
import { text } from './text';
import { INT4_MAX, businessId, siteId } from './ids';

export const registerOperatorsRequest = z.strictObject({
  operators: z
    .array(
      z.strictObject({
        operator_id: businessId,
        name: text(1, 120),
        badge_code: text(1, 64),
      }),
    )
    .min(1)
    .max(200),
});

/**
 * POST /v1/sessions: the kiosk scan (badge + traveler with job and operation; the kiosk knows its
 * machine). No time in the body: opened_at is server time (PRD 4.3).
 */
export const openSessionRequest = z.strictObject({
  site_id: siteId,
  machine_id: businessId,
  job_id: businessId,
  op_no: z.number().int().positive().max(INT4_MAX),
  operator_id: businessId,
});
export type OpenSessionRequest = z.infer<typeof openSessionRequest>;

/** POST /v1/sessions/:id/close; closed_at is server time. */
export const closeSessionRequest = z.strictObject({
  closed_by: businessId,
  close_reason: z.enum(['operator', 'supervisor']).default('operator'),
});

export type CloseReason = 'operator' | 'replaced_by_new_scan' | 'supervisor';

export interface SessionDto {
  session_id: string;
  site_id: string;
  machine_id: string;
  operation_id: string;
  job_id: string;
  op_no: number;
  operator_id: string;
  operator_name: string;
  opened_at: string;
  closed_at: string | null;
  closed_by: string | null;
  close_reason: CloseReason | null;
}

export interface OpenSessionResponse {
  session: SessionDto;
  /** The session this scan auto-closed on the same machine, if any (PRD 4.3). */
  closed_previous: SessionDto | null;
}
