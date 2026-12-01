import { describe, expect, it } from 'vitest';
import { receivedPcs, splitConfirmation } from './simulation';

describe('QA P2-17: parts flow between operations', () => {
  const job = {
    ops: [
      { op_no: 10, planned_qty_pcs: 21, good_pcs: 20 },
      { op_no: 20, planned_qty_pcs: 21, good_pcs: 18 },
      { op_no: 30, planned_qty_pcs: 21 },
    ],
  };

  it('the first operation gets the planned quantity, later ones only the good parts before them', () => {
    expect(receivedPcs(job, job.ops[0]!)).toBe(21);
    expect(receivedPcs(job, job.ops[1]!)).toBe(20);
    expect(receivedPcs(job, job.ops[2]!)).toBe(18);
  });

  it('J-100 from the QA report: welding can no longer confirm more than cutting made good', () => {
    // cutting 20 good + 1 rejected; welding draws 2 rejects: 18 + 2 = 20, never 19 + 2
    expect(splitConfirmation(20, 2)).toEqual({ good_pcs: 18, rejected_pcs: 2 });
    // painting receives the 18
    expect(splitConfirmation(18, 0)).toEqual({ good_pcs: 18, rejected_pcs: 0 });
  });

  it('good + rejected always equals what was received, with at least one good part', () => {
    for (const produced of [1, 2, 3, 40])
      for (const draw of [0, 1, 2, 5]) {
        const { good_pcs, rejected_pcs } = splitConfirmation(produced, draw);
        expect(good_pcs + rejected_pcs).toBe(produced);
        expect(good_pcs).toBeGreaterThanOrEqual(1);
        expect(rejected_pcs).toBeGreaterThanOrEqual(0);
      }
  });
});
