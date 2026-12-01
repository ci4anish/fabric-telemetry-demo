import { z } from 'zod';
import { isoTimestamp } from './ids';
import { qualitySchema } from './signals';

/**
 * Telemetry event envelope, schema_version 1 (PRD 1.3). `signal` is a plain string here: an
 * unknown signal is quarantined, not rejected, and the per-signal `value` shape is checked in a
 * second pass (`signalValueSchema`).
 */
export const eventEnvelopeSchema = z.strictObject({
  event_id: z.uuid(),
  schema_version: z.literal(1),
  site_id: z.string().min(1).max(64),
  machine_id: z.string().min(1).max(64),
  /** Must change on every adapter start, because source_sequence restarts from 1 (PRD 1.3). */
  adapter_instance_id: z.string().min(1).max(128),
  source_sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  /** Gateway clock, UTC; > server now + 1 min is rejected. */
  observed_at: isoTimestamp,
  signal: z.string().min(1).max(64),
  value: z.json(),
  unit: z.string().min(1).max(32),
  quality: qualitySchema,
  /** Diagnostics only; never validated against a registry (PRD 1.6). */
  mapping_version: z.string().min(1).max(64),
});
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

export const MAX_BATCH_EVENTS = 2000;

/** POST /v1/ingest. Items are validated one by one, so one bad event never fails the batch. */
export const ingestRequestSchema = z.strictObject({
  events: z.array(z.unknown()).min(1).max(MAX_BATCH_EVENTS),
});

export const ingestStatusSchema = z.enum([
  'accepted',
  'duplicate',
  'conflict',
  'quarantined',
  'rejected',
]);
export type IngestStatus = z.infer<typeof ingestStatusSchema>;
export const INGEST_STATUSES: readonly IngestStatus[] = ingestStatusSchema.options;

export interface IngestEventResult {
  /** Position in the request's `events` array. */
  index: number;
  event_id: string | null;
  status: IngestStatus;
  /** e.g. `unknown_signal: spindle_temp`, `unknown_machine`, `invalid_envelope`, `observed_at_in_future`. */
  reason?: string;
  errors?: unknown[];
}

export interface IngestResponse {
  results: IngestEventResult[];
  counts: Record<IngestStatus, number>;
}
