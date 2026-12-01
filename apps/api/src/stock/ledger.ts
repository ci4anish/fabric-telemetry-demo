import Decimal from 'decimal.js';

/**
 * Pure ledger arithmetic (PRD 5). Pieces are integers; mass (kg, 3 dp) and money (2 dp) are
 * decimal strings, computed with decimal.js and rounded half-up. Never `number` for mass or money.
 */

export type MovementType =
  | 'receive'
  | 'reserve'
  | 'release'
  | 'issue'
  | 'consume'
  | 'transform'
  | 'scrap'
  | 'hold'
  | 'release_hold';

/** Derived balance of one lot: sums of its movements' deltas. */
export interface Balance {
  on_hand_pcs: number;
  reserved_pcs: number;
  held_pcs: number;
  on_hand_kg: string;
  value: string;
}

export const ZERO_BALANCE: Balance = {
  on_hand_pcs: 0,
  reserved_pcs: 0,
  held_pcs: 0,
  on_hand_kg: '0.000',
  value: '0.00',
};

export interface MovementDraft {
  type: MovementType;
  lot_id: string;
  job_id?: string | null;
  d_on_hand_pcs?: number;
  d_reserved_pcs?: number;
  d_held_pcs?: number;
  d_on_hand_kg?: string;
  d_value?: string;
  reverses_movement_id?: number | null;
  reason?: string | null;
}

export const kg = (d: Decimal.Value) =>
  new Decimal(d).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);
export const money = (d: Decimal.Value) =>
  new Decimal(d).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

/** available = on_hand − reserved − held; computed, never stored (PRD 5.1). */
export const available = (b: Balance) => b.on_hand_pcs - b.reserved_pcs - b.held_pcs;

/** Mass of a rectangular plate or remnant: mm³ → m³ × density (kg/m³), 3 dp. */
export function plateMassKg(
  thicknessMm: Decimal.Value,
  lengthMm: Decimal.Value,
  widthMm: Decimal.Value,
  densityKgPerM3: Decimal.Value,
): string {
  return kg(new Decimal(thicknessMm).times(lengthMm).times(widthMm).div(1e9).times(densityKgPerM3));
}

/** Mass of a part batch from its total part area (mm²). */
export function areaMassKg(
  areaMm2: Decimal.Value,
  thicknessMm: Decimal.Value,
  densityKgPerM3: Decimal.Value,
): string {
  return kg(new Decimal(areaMm2).times(thicknessMm).div(1e9).times(densityKgPerM3));
}

/** Balances after applying drafts (lots not in `before` start from zero). */
export function applyDrafts(
  before: ReadonlyMap<string, Balance>,
  drafts: readonly MovementDraft[],
): Map<string, Balance> {
  const after = new Map<string, Balance>();
  for (const [id, b] of before) after.set(id, { ...b });
  for (const d of drafts) {
    const b = after.get(d.lot_id) ?? { ...ZERO_BALANCE };
    after.set(d.lot_id, {
      on_hand_pcs: b.on_hand_pcs + (d.d_on_hand_pcs ?? 0),
      reserved_pcs: b.reserved_pcs + (d.d_reserved_pcs ?? 0),
      held_pcs: b.held_pcs + (d.d_held_pcs ?? 0),
      on_hand_kg: kg(new Decimal(b.on_hand_kg).plus(d.d_on_hand_kg ?? 0)),
      value: money(new Decimal(b.value).plus(d.d_value ?? 0)),
    });
  }
  return after;
}

export interface InvariantViolation {
  lot_id: string;
  rule: string;
  after: Balance;
}

/**
 * The ledger's invariants, checked in TypeScript before inserting (PRD 5.1, 5.2): on_hand ≥ 0,
 * reserved ≥ 0, held ≥ 0, reserved + held ≤ on_hand, and mass and value never negative.
 */
export function violations(
  after: ReadonlyMap<string, Balance>,
  touched: Iterable<string>,
): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  for (const lot_id of touched) {
    const b = after.get(lot_id)!;
    const fail = (rule: string) => out.push({ lot_id, rule, after: b });
    if (b.on_hand_pcs < 0) fail('on_hand_pcs >= 0');
    if (b.reserved_pcs < 0) fail('reserved_pcs >= 0');
    if (b.held_pcs < 0) fail('held_pcs >= 0');
    if (b.reserved_pcs + b.held_pcs > b.on_hand_pcs) fail('reserved_pcs + held_pcs <= on_hand_pcs');
    if (new Decimal(b.on_hand_kg).isNegative() && !new Decimal(b.on_hand_kg).isZero())
      fail('on_hand_kg >= 0');
    if (new Decimal(b.value).isNegative() && !new Decimal(b.value).isZero()) fail('value >= 0');
  }
  return out;
}
