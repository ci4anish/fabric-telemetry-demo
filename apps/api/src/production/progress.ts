import Decimal from 'decimal.js';

export interface OperationInputs {
  planned_qty_pcs: number;
  planned_effort_min: number;
  confirmed_good_pcs: number;
  counted_pcs: number;
}

/** Only confirmation can make a job 100 %: some counted parts may be scrap (PRD 8.3). */
export const ESTIMATE_CAP_PCT = new Decimal(99);

const completion = (done: number, planned: number) =>
  Decimal.min(1, Decimal.max(0, new Decimal(done).div(planned)));

/**
 * Effort-weighted job progress (PRD 8.1, 8.3), all in decimal.js:
 * confirmed = Σ effort × min(1, confirmed / planned) / Σ effort;
 * estimate uses max(confirmed, counted) per operation and is capped at 99 % — it never shows less
 * than the confirmed figure, and reaches 100 % only when the job is fully confirmed.
 * Percentages are rounded down, so 1999 of 2000 confirmed shows 99.9, never 100.0 (QA P2-7).
 */
export function jobProgress(ops: readonly OperationInputs[]): {
  confirmed_pct: string;
  estimate_pct: string;
} {
  const effort = ops.reduce((sum, o) => sum.plus(o.planned_effort_min), new Decimal(0));
  if (effort.isZero()) return { confirmed_pct: '0.0', estimate_pct: '0.0' };
  const weighted = (pick: (o: OperationInputs) => number) =>
    ops
      .reduce(
        (sum, o) => sum.plus(completion(pick(o), o.planned_qty_pcs).times(o.planned_effort_min)),
        new Decimal(0),
      )
      .div(effort)
      .times(100);
  const confirmed = weighted((o) => o.confirmed_good_pcs);
  const estimate = weighted((o) => Math.max(o.confirmed_good_pcs, o.counted_pcs));
  const capped = Decimal.max(confirmed, Decimal.min(estimate, ESTIMATE_CAP_PCT));
  return {
    confirmed_pct: confirmed.toFixed(1, Decimal.ROUND_DOWN),
    estimate_pct: capped.toFixed(1, Decimal.ROUND_DOWN),
  };
}
