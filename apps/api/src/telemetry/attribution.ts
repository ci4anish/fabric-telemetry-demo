import type { ReconciliationItemDto, SessionRefDto } from '@steelview/shared';
import type { CounterSegment } from './build-timeline';

/** The part of a session attribution needs. */
export interface SessionSpan {
  session_id: string;
  operation_id: string;
  job_id: string;
  op_no: number;
  operator_id: string;
  operator_name: string;
  opened_at: Date;
  closed_at: Date | null;
}

export interface AttributedSegment extends CounterSegment {
  /** Session containing the later reading's observed_at, or null (PRD 4.3). */
  session: SessionSpan | null;
  /** Session containing the earlier reading, if different. */
  previousSession: SessionSpan | null;
  /** The segment straddles the session's start and has parts (PRD 4.3 `session_boundary`). */
  boundary: boolean;
}

const contains = (s: SessionSpan, at: Date) =>
  s.opened_at.getTime() <= at.getTime() &&
  (s.closed_at === null || at.getTime() < s.closed_at.getTime());

/**
 * Time join between counter segments and sessions: a segment goes to the session that contains
 * the observed_at of its later reading. Parts between the last reading before a boundary and the
 * first after it cannot be placed by time, so a straddling segment with parts is flagged instead of
 * split. Pure; the only attribution code, used by counts, progress and the reconciliation list.
 */
export function attribute(
  segments: readonly CounterSegment[],
  sessions: readonly SessionSpan[],
): AttributedSegment[] {
  return segments.map((seg) => {
    const session = sessions.find((s) => contains(s, seg.to.observed_at)) ?? null;
    const earlier = seg.from
      ? (sessions.find((s) => contains(s, seg.from!.observed_at)) ?? null)
      : null;
    const previousSession = earlier && earlier.session_id !== session?.session_id ? earlier : null;
    const boundary =
      session !== null &&
      seg.parts > 0 &&
      seg.from !== null &&
      seg.from.observed_at.getTime() < session.opened_at.getTime();
    return { ...seg, session, previousSession, boundary };
  });
}

/** Counted parts per session id. */
export function partsBySession(attributed: readonly AttributedSegment[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of attributed) {
    if (s.session) out.set(s.session.session_id, (out.get(s.session.session_id) ?? 0) + s.parts);
  }
  return out;
}

const ref = (s: SessionSpan | null): SessionRefDto | null =>
  s && {
    session_id: s.session_id,
    operation_id: s.operation_id,
    job_id: s.job_id,
    op_no: s.op_no,
    operator_id: s.operator_id,
    operator_name: s.operator_name,
  };
const iso = (d: Date) => d.toISOString();

/**
 * Reconciliation items of one machine (PRD 4.2): runs of segments no session covers, merged into
 * one interval when they carry parts (`no_session`), plus every flagged segment (`gap`,
 * `implausible`) and every boundary segment with parts (`session_boundary`). Read-only facts:
 * nothing here changes a count. `confirmed_so_far_pcs` is filled by the caller.
 */
export function reconciliationItems(
  machineId: string,
  attributed: readonly AttributedSegment[],
): ReconciliationItemDto[] {
  const items: ReconciliationItemDto[] = [];
  const prefill = (s: SessionSpan | null, parts: number) => ({
    operation_id: s?.operation_id ?? null,
    job_id: s?.job_id ?? null,
    op_no: s?.op_no ?? null,
    session_id: s?.session_id ?? null,
    good_pcs: parts,
  });

  let run: AttributedSegment[] = [];
  const flushRun = () => {
    const parts = run.reduce((n, s) => n + s.parts, 0);
    if (parts > 0) {
      const first = run[0]!;
      const last = run[run.length - 1]!;
      items.push({
        id: `no_session:${machineId}:${first.to.event_id}:${last.to.event_id}`,
        kind: 'no_session',
        machine_id: machineId,
        from: first.from ? iso(first.from.observed_at) : null,
        to: iso(last.to.observed_at),
        value_before: first.from?.value ?? null,
        value_after: last.to.value,
        parts,
        session: null,
        previous_session: ref(first.previousSession),
        confirmed_so_far_pcs: null,
        prefill: prefill(null, parts),
      });
    }
    run = [];
  };

  for (const seg of attributed) {
    if (seg.verdict !== 'baseline' && seg.session === null) run.push(seg);
    else flushRun();

    const kinds: ReconciliationItemDto['kind'][] = [...seg.flags];
    if (seg.boundary) kinds.push('session_boundary');
    for (const kind of kinds) {
      items.push({
        id: `${kind}:${machineId}:${seg.to.event_id}`,
        kind,
        machine_id: machineId,
        from: seg.from ? iso(seg.from.observed_at) : null,
        to: iso(seg.to.observed_at),
        value_before: seg.from?.value ?? null,
        value_after: seg.to.value,
        parts: seg.parts,
        session: ref(seg.session),
        previous_session: ref(seg.previousSession),
        confirmed_so_far_pcs: null,
        prefill: prefill(seg.session, seg.parts),
      });
    }
  }
  flushRun();
  return items;
}

/** No-session intervals first (the brief's explicit case), then everything newest first. */
export function sortReconciliation(items: ReconciliationItemDto[]): ReconciliationItemDto[] {
  const rank = (i: ReconciliationItemDto) => (i.kind === 'no_session' ? 0 : 1);
  return [...items].sort(
    (a, b) => rank(a) - rank(b) || (a.to < b.to ? 1 : a.to > b.to ? -1 : a.id < b.id ? -1 : 1),
  );
}
