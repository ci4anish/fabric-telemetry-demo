import Decimal from 'decimal.js';
import { areaMassKg, kg, money, plateMassKg } from './ledger';

/** Pure arithmetic of a cutting transformation (PRD 7). Everything in decimal.js. */

export const MASS_TOLERANCE = new Decimal('0.01');

export interface CutInput {
  thickness_mm: string;
  length_mm: string;
  width_mm: string;
  density_kg_per_m3: string;
  on_hand_kg: string;
  value: string;
}

export type CutOutput =
  | { kind: 'part_batch'; lot_id: string; job: string; qty_pcs: number; part_area_mm2: string }
  | { kind: 'remnant'; lot_id: string; length_mm: string; width_mm: string };

export interface CutPlan {
  outputs: (CutOutput & { area_mm2: string; mass_kg: string; value: string })[];
  scrap_kg: string;
  input_kg: string;
  outputs_kg: string;
  scrap_declared_kg: string;
  /** input − (parts + remnant + declared scrap); added to the scrap so the command's mass sums to 0. */
  difference_kg: string;
}

export class CutError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/**
 * Masses from geometry, the ±1 % reconciliation and the cost split:
 * - parts and remnant: area × input thickness × density; scrap mass is an independent input;
 * - |input − (parts + remnant + scrap)| ≤ 1 % of input, else CutError MASS_MISMATCH (→ 422);
 *   the difference within tolerance goes into the scrap;
 * - the remnant is valued at its share of the input's area; the part batches share the rest
 *   (including the scrap's cost) by part area; scrap is valued 0;
 * - rounding by largest remainder over all shares, ties by lot_id, so the shares sum exactly to
 *   the input's value.
 */
export function planCut(input: CutInput, outputs: CutOutput[], scrapKg: string): CutPlan {
  const inputArea = new Decimal(input.length_mm).times(input.width_mm);
  const area = (o: CutOutput) =>
    o.kind === 'part_batch'
      ? new Decimal(o.part_area_mm2).times(o.qty_pcs)
      : new Decimal(o.length_mm).times(o.width_mm);
  const mass = (o: CutOutput) =>
    o.kind === 'part_batch'
      ? areaMassKg(area(o), input.thickness_mm, input.density_kg_per_m3)
      : plateMassKg(input.thickness_mm, o.length_mm, o.width_mm, input.density_kg_per_m3);

  // a zero area makes a zero-mass batch and a division by zero in the cost split (QA P1-3)
  for (const o of outputs) {
    if (!area(o).gt(0))
      throw new CutError(
        'INVALID_AREA',
        `output ${o.lot_id} has no area: every part and remnant needs an area > 0`,
      );
  }
  const outputsKg = outputs.reduce((s, o) => s.plus(mass(o)), new Decimal(0));
  const inputKg = new Decimal(input.on_hand_kg);
  const difference = inputKg.minus(outputsKg).minus(scrapKg);
  if (difference.abs().gt(inputKg.times(MASS_TOLERANCE))) {
    throw new CutError(
      'MASS_MISMATCH',
      `outputs and scrap differ from the input by ${kg(difference)} kg (more than 1 %)`,
      {
        input_kg: kg(inputKg),
        outputs_kg: kg(outputsKg),
        scrap_kg: kg(scrapKg),
        difference_kg: kg(difference),
        tolerance_kg: kg(inputKg.times(MASS_TOLERANCE)),
      },
    );
  }
  const scrapFinal = new Decimal(scrapKg).plus(difference);
  if (scrapFinal.isNegative())
    throw new CutError('MASS_MISMATCH', 'outputs weigh more than the input');

  // value shares, exact
  const value = new Decimal(input.value);
  const remnant = outputs.find((o) => o.kind === 'remnant');
  const remnantExact = remnant ? value.times(area(remnant)).div(inputArea) : new Decimal(0);
  const batches = outputs.filter((o) => o.kind === 'part_batch');
  const batchArea = batches.reduce((s, o) => s.plus(area(o)), new Decimal(0));
  const exact = new Map<string, Decimal>(
    outputs.map((o) => [
      o.lot_id,
      o.kind === 'remnant' ? remnantExact : value.minus(remnantExact).times(area(o)).div(batchArea),
    ]),
  );
  const shares = largestRemainder(value, exact);

  return {
    outputs: outputs.map((o) => ({
      ...o,
      area_mm2: area(o).toFixed(1),
      mass_kg: mass(o),
      value: shares.get(o.lot_id)!,
    })),
    scrap_kg: kg(scrapFinal),
    input_kg: kg(inputKg),
    outputs_kg: kg(outputsKg),
    scrap_declared_kg: kg(scrapKg),
    difference_kg: kg(difference),
  };
}

/**
 * Splits `total` (2 dp) into cents following `exact`: floor every share, then give the missing
 * cents one by one to the largest dropped fractions (ties by key). Shares sum exactly to `total`.
 */
export function largestRemainder(
  total: Decimal.Value,
  exact: ReadonlyMap<string, Decimal>,
): Map<string, string> {
  const cents = new Decimal(total).times(100);
  const entries = [...exact].map(([key, v]) => {
    const c = v.times(100);
    const floor = c.floor();
    return { key, floor, fraction: c.minus(floor) };
  });
  let missing = cents.minus(entries.reduce((s, e) => s.plus(e.floor), new Decimal(0))).toNumber();
  const order = [...entries].sort(
    (a, b) => b.fraction.comparedTo(a.fraction) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (const e of order) {
    if (missing <= 0) break;
    e.floor = e.floor.plus(1);
    missing -= 1;
  }
  return new Map(entries.map((e) => [e.key, money(e.floor.div(100))]));
}
