import { createHash } from 'node:crypto';
import {
  canonicalJson,
  inspectJson,
  isStorableText,
  sanitizeJson,
  eventEnvelopeSchema,
  signalSchema,
  signalValueSchema,
  type EventEnvelope,
} from '@steelview/shared';

/** observed_at more than this ahead of the server clock is rejected (PRD 1.4). */
export const MAX_CLOCK_AHEAD_MS = 60_000;

export type Classified =
  | { kind: 'candidate'; index: number; envelope: EventEnvelope; observedAt: Date; hash: Buffer }
  | {
      kind: 'parked';
      index: number;
      parkedKind: 'quarantined' | 'rejected';
      eventId: string | null;
      siteId: string | null;
      machineId: string | null;
      reason: string;
      errors: unknown[] | null;
      raw: unknown;
    };

/**
 * payload_hash: SHA-256 over the canonical form of the envelope without event_id (received_at is
 * never part of the envelope). observed_at is normalised to UTC milliseconds first, so the same
 * instant written differently is not a false `conflict`.
 */
export function payloadHash(envelope: EventEnvelope): Buffer {
  const { event_id: _id, ...content } = envelope;
  const normalised = { ...content, observed_at: new Date(envelope.observed_at).toISOString() };
  return createHash('sha256').update(canonicalJson(normalised)).digest();
}

/** A string field of the raw event, only if it can be stored as-is (diagnostic columns). */
const str = (raw: unknown, key: string): string | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = (raw as Record<string, unknown>)[key];
  return typeof v === 'string' && v.length <= 128 && isStorableText(v) ? v : null;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Per-event checks, in the order of PRD 1.6: envelope → clock in the future → unknown signal →
 * value shape → registered machine. `isRegistered` answers from one registry lookup per batch.
 */
export function classify(
  index: number,
  raw: unknown,
  now: Date,
  isRegistered: (siteId: string, machineId: string) => boolean,
): Classified {
  const rawId = str(raw, 'event_id');
  const parked = (
    parkedKind: 'quarantined' | 'rejected',
    reason: string,
    errors: unknown[] | null = null,
  ): Classified => ({
    kind: 'parked',
    index,
    parkedKind,
    eventId: rawId && UUID.test(rawId) ? rawId.toLowerCase() : null,
    siteId: str(raw, 'site_id'),
    machineId: str(raw, 'machine_id'),
    reason,
    errors,
    // stored for diagnostics: NUL and lone surrogates replaced, deep nesting cut
    raw: sanitizeJson(raw),
  });

  // before any recursive parsing: depth and unstorable characters anywhere (QA P1-2)
  const unsafe = inspectJson(raw);
  if (unsafe) return parked('rejected', 'unsafe_payload', [{ path: [], message: unsafe }]);

  const envelope = eventEnvelopeSchema.safeParse(raw);
  if (!envelope.success) return parked('rejected', 'invalid_envelope', envelope.error.issues);
  const e = envelope.data;

  const observedAt = new Date(e.observed_at);
  if (observedAt.getTime() > now.getTime() + MAX_CLOCK_AHEAD_MS) {
    return parked('rejected', 'observed_at_in_future', [
      {
        path: ['observed_at'],
        message: `more than 1 min ahead of server time ${now.toISOString()}`,
      },
    ]);
  }

  if (!signalSchema.safeParse(e.signal).success)
    return parked('quarantined', `unknown_signal: ${e.signal}`);

  const value = signalValueSchema.safeParse({ signal: e.signal, unit: e.unit, value: e.value });
  if (!value.success) return parked('rejected', 'invalid_value', value.error.issues);

  if (!isRegistered(e.site_id, e.machine_id)) return parked('quarantined', 'unknown_machine');

  const normalised: EventEnvelope = { ...e, event_id: e.event_id.toLowerCase() };
  return {
    kind: 'candidate',
    index,
    envelope: normalised,
    observedAt,
    hash: payloadHash(normalised),
  };
}
