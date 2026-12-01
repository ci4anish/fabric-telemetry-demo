import { describe, expect, it } from 'vitest';
import {
  attribute,
  partsBySession,
  reconciliationItems,
  sortReconciliation,
  type SessionSpan,
} from './attribution';
import type { CounterSegment } from './build-timeline';

const at = (hhmm: string) => new Date(`2026-03-02T${hhmm}:00Z`);
let n = 0;
const reading = (time: string, value: number) => ({
  event_id: `e-${++n}`,
  observed_at: at(time),
  value,
});
const seg = (
  from: [string, number] | null,
  to: [string, number],
  parts: number,
  extra: Partial<CounterSegment> = {},
): CounterSegment => ({
  from: from ? reading(...from) : null,
  to: reading(...to),
  verdict: from ? 'counted' : 'baseline',
  parts,
  flags: [],
  max_hole_ms: 0,
  ...extra,
});
const session = (id: string, job: string, open: string, close: string | null): SessionSpan => ({
  session_id: id,
  operation_id: `op-${job}`,
  job_id: job,
  op_no: 10,
  operator_id: 'ivan',
  operator_name: 'Ivan',
  opened_at: at(open),
  closed_at: close ? at(close) : null,
});

describe('attribution (step 4.3, PRD 4.3)', () => {
  const j100 = session('s1', 'J-100', '09:00', '11:20');
  const j101 = session('s2', 'J-101', '11:20', null);

  it('a segment goes to the session of its later reading; a straddling one with parts is flagged', () => {
    const segs = [
      seg(null, ['09:05', 0], 0),
      seg(['09:05', 0], ['11:19', 40], 40),
      seg(['11:19', 40], ['11:21', 43], 3),
    ];
    const a = attribute(segs, [j100, j101]);
    expect(a.map((s) => [s.session?.job_id, s.parts, s.boundary])).toEqual([
      ['J-100', 0, false],
      ['J-100', 40, false],
      ['J-101', 3, true],
    ]);
    expect(a[2]!.previousSession?.job_id).toBe('J-100');
    expect(Object.fromEntries(partsBySession(a))).toEqual({ s1: 40, s2: 3 });
    const items = reconciliationItems('cutter-01', a);
    expect(items).toMatchObject([
      {
        kind: 'session_boundary',
        parts: 3,
        session: { job_id: 'J-101' },
        previous_session: { job_id: 'J-100' },
        prefill: { operation_id: 'op-J-101', good_pcs: 3 },
      },
    ]);
  });

  it('a boundary segment with 0 parts (machine stopped during the scan) is not flagged', () => {
    const a = attribute([seg(['11:19', 40], ['11:21', 40], 0)], [j100, j101]);
    expect(a[0]!.boundary).toBe(false);
    expect(reconciliationItems('cutter-01', a)).toEqual([]);
  });

  it('parts without a session are credited to no session and listed as one no-session interval', () => {
    const segs = [
      seg(null, ['08:00', 0], 0),
      seg(['08:00', 0], ['08:05', 4], 4),
      seg(['08:05', 4], ['08:10', 4], 0),
      seg(['08:10', 4], ['08:15', 9], 5),
      seg(['08:15', 9], ['09:05', 12], 3),
    ];
    const a = attribute(segs, [j100]);
    expect(partsBySession(a).get('s1')).toBe(3);
    const items = reconciliationItems('cutter-01', a);
    expect(items[0]).toMatchObject({
      kind: 'no_session',
      from: '2026-03-02T08:00:00.000Z',
      to: '2026-03-02T08:15:00.000Z',
      value_before: 0,
      value_after: 9,
      parts: 9,
      session: null,
      prefill: { operation_id: null, session_id: null, good_pcs: 9 },
    });
    expect(items.map((i) => i.kind)).toEqual(['no_session', 'session_boundary']);
  });

  it('gap and implausible segments are listed with their counted parts unchanged', () => {
    const a = attribute(
      [
        seg(['09:05', 0], ['09:40', 8], 8, { flags: ['gap'] }),
        seg(['09:40', 8], ['09:45', 40008], 40000, { flags: ['implausible'] }),
      ],
      [j100],
    );
    const items = reconciliationItems('cutter-01', a);
    expect(items.map((i) => [i.kind, i.parts, i.session?.job_id])).toEqual([
      ['gap', 8, 'J-100'],
      ['implausible', 40000, 'J-100'],
    ]);
    expect(partsBySession(a).get('s1')).toBe(40008);
  });

  it('sorting puts no-session intervals first, then newest first', () => {
    const a = attribute(
      [
        seg(['07:00', 0], ['07:05', 2], 2),
        seg(['09:05', 2], ['09:40', 9], 7, { flags: ['gap'] }),
        seg(['09:40', 9], ['09:50', 9], 0, { flags: ['gap'] }),
      ],
      [j100],
    );
    expect(
      sortReconciliation(reconciliationItems('m', a)).map((i) => [i.kind, i.to.slice(11, 16)]),
    ).toEqual([
      ['no_session', '07:05'],
      ['gap', '09:50'],
      ['gap', '09:40'],
    ]);
  });
});
