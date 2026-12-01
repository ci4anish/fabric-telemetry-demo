import { describe, expect, it } from 'vitest';
import { jobProgress } from './progress';

const J100 = (op10: { conf: number; counted: number }, others = { conf: 0, counted: 0 }) => [
  {
    planned_qty_pcs: 50,
    planned_effort_min: 60,
    confirmed_good_pcs: op10.conf,
    counted_pcs: op10.counted,
  },
  {
    planned_qty_pcs: 50,
    planned_effort_min: 240,
    confirmed_good_pcs: others.conf,
    counted_pcs: others.counted,
  },
  {
    planned_qty_pcs: 50,
    planned_effort_min: 120,
    confirmed_good_pcs: others.conf,
    counted_pcs: others.counted,
  },
];

describe('jobProgress (step 4.4, PRD 8)', () => {
  it('PRD 8.3 example: op 10 confirmed 40, telemetry 42 → 11.4 % confirmed, 12.0 % estimate', () => {
    expect(jobProgress(J100({ conf: 40, counted: 42 }))).toEqual({
      confirmed_pct: '11.4',
      estimate_pct: '12.0',
    });
  });

  it('effort weighting: cutting fully done and the rest not started is 14 %, not 33 %', () => {
    expect(jobProgress(J100({ conf: 50, counted: 50 })).confirmed_pct).toBe('14.2');
  });

  it('the estimate never reaches 100 % without confirmations, and never shows less than confirmed', () => {
    expect(jobProgress(J100({ conf: 0, counted: 80 }, { conf: 0, counted: 999 }))).toEqual({
      confirmed_pct: '0.0',
      estimate_pct: '99.0',
    });
    expect(jobProgress(J100({ conf: 50, counted: 0 }, { conf: 50, counted: 0 }))).toEqual({
      confirmed_pct: '100.0',
      estimate_pct: '100.0',
    });
    // confirmed 98.2 % (rounded down), counted everything: the estimate stops at 99
    expect(jobProgress(J100({ conf: 50, counted: 50 }, { conf: 49, counted: 50 }))).toEqual({
      confirmed_pct: '98.2',
      estimate_pct: '99.0',
    });
    // confirmed above the cap: the estimate shows the confirmed figure, not less
    const almost = J100({ conf: 50, counted: 50 }, { conf: 50, counted: 50 });
    almost[2]!.confirmed_good_pcs = 49;
    expect(jobProgress(almost)).toEqual({ confirmed_pct: '99.4', estimate_pct: '99.4' });
  });

  it('over-confirmation counts as complete, a net negative as zero', () => {
    expect(jobProgress(J100({ conf: 70, counted: 0 })).confirmed_pct).toBe('14.2');
    expect(jobProgress(J100({ conf: -5, counted: 0 })).confirmed_pct).toBe('0.0');
  });
});

describe('QA P2-7: only full confirmation shows 100', () => {
  it('1999 of 2000 confirmed is 99.9, not 100.0; 2000 of 2000 is 100.0', () => {
    const op = { planned_qty_pcs: 2000, planned_effort_min: 60, counted_pcs: 0 };
    expect(jobProgress([{ ...op, confirmed_good_pcs: 1999 }]).confirmed_pct).toBe('99.9');
    expect(jobProgress([{ ...op, confirmed_good_pcs: 1999 }]).estimate_pct).toBe('99.9');
    expect(jobProgress([{ ...op, confirmed_good_pcs: 2000 }]).confirmed_pct).toBe('100.0');
  });
  it('percentages are rounded down everywhere (2 of 3 is 66.6)', () => {
    const op = { planned_qty_pcs: 3, planned_effort_min: 60, counted_pcs: 0 };
    expect(jobProgress([{ ...op, confirmed_good_pcs: 2 }]).confirmed_pct).toBe('66.6');
  });
});
