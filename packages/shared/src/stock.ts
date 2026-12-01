import { z } from 'zod';
import { text } from './text';
import { businessId, businessIdMax, siteId } from './ids';

/**
 * Mass, money and dimensions travel as decimal strings, never JSON numbers (CLAUDE.md). `int` and
 * `scale` match the column's numeric(p, s) (int = p − s), so a value that fits the schema fits the
 * column (QA P1-5); `positive` refuses zero for dimensions, density and areas.
 */
export const decimalString = (scale: number, int = 12, opts: { positive?: boolean } = {}) => {
  const s = z
    .string()
    .regex(
      new RegExp(`^\\d{1,${int}}(\\.\\d{1,${scale}})?$`),
      `a non-negative decimal string with at most ${int} integer digits and ${scale} decimals`,
    );
  return opts.positive ? s.refine((v) => /[1-9]/.test(v), 'must be greater than 0') : s;
};

/** numeric(10,1) columns: thickness, length, width. */
const mm = decimalString(1, 9, { positive: true });
/**
 * Part areas are not stored, but the cut multiplies them: bounded like a plate (mm × mm). Zero is
 * refused by the cut itself (422 INVALID_AREA, QA P1-3), not by the schema.
 */
const areaMm2 = decimalString(1, 15);

/**
 * Derived lot ids must stay within 64 characters (QA P2-12): a part batch is `<job>-B-<8 hex>` with
 * an optional `-<n>` (n ≤ 50), a remnant `<lot>-R-<8 hex>`.
 */
export const JOB_ID_MAX_FOR_CUT = 64 - '-B-'.length - 8 - '-50'.length;
export const LOT_ID_MAX = 64 - '-R-'.length - 8;

export const registerMaterialsRequest = z.strictObject({
  materials: z
    .array(
      z.strictObject({
        material_id: businessId,
        grade: text(1, 64),
        density_kg_per_m3: decimalString(3, 7, { positive: true }),
      }),
    )
    .min(1)
    .max(100),
});

const base = { site_id: siteId, created_by: businessId.default('api') };
const qty = z.number().int().positive().max(1_000_000);

/** POST /v1/stock/receive (PRD 5.7). Mass and value are computed by the server. */
export const receiveRequest = z
  .strictObject({
    ...base,
    lot_id: businessIdMax(LOT_ID_MAX),
    material_id: businessId,
    heat_number: text(1, 64),
    thickness_mm: mm,
    length_mm: mm,
    width_mm: mm,
    price_per_kg: decimalString(4, 8),
    currency: z.string().regex(/^[A-Z]{3}$/),
    on_hold: z.boolean().default(false),
    hold_reason: text(1, 500).nullable().default(null),
  })
  .refine((r) => !r.on_hold || r.hold_reason !== null, {
    message: 'on_hold needs a hold_reason',
    path: ['hold_reason'],
  });

/** reserve / release / issue: by a specific lot for a job (PRD 6.1). */
export const lotJobRequest = z.strictObject({
  ...base,
  lot: businessId,
  job: businessId,
  qty_pcs: qty.default(1),
});
export const consumeRequest = z.strictObject({
  ...base,
  lot: businessId,
  job: businessId,
  qty_pcs: qty,
});
export const scrapRequest = z.strictObject({
  ...base,
  lot: businessId,
  qty_pcs: qty.default(1),
  reason: text(1, 500),
});
export const holdRequest = z.strictObject({
  ...base,
  lot: businessId,
  qty_pcs: qty.default(1),
  reason: text(1, 500),
});
/** Reverses a whole command, never a single movement (PRD 5.6). */
export const reverseRequest = z.strictObject({
  ...base,
  command_id: z.uuid(),
  reason: text(1, 500),
});

/** POST /v1/stock/transform: cutting (PRD 7.1). */
export const transformRequest = z.strictObject({
  ...base,
  input_lot: businessId,
  outputs: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('part_batch'),
          job: businessIdMax(JOB_ID_MAX_FOR_CUT),
          qty_pcs: qty,
          part_area_mm2: areaMm2,
        }),
        z.strictObject({
          kind: z.literal('remnant'),
          length_mm: mm,
          width_mm: mm,
        }),
      ]),
    )
    .min(1)
    .max(50),
  /** Independent input from nesting or weighing; never computed as a difference (PRD 7.1). */
  /** numeric(12,3), like every mass. */
  scrap_mass_kg: decimalString(3, 9),
});

export interface BalanceDto {
  on_hand_pcs: number;
  reserved_pcs: number;
  held_pcs: number;
  available_pcs: number;
  on_hand_kg: string;
  value: string;
}

export interface LotDto {
  lot_id: string;
  kind: 'plate' | 'remnant' | 'part_batch' | 'scrap';
  material_id: string;
  heat_number: string | null;
  parent_lot_id: string | null;
  thickness_mm: string | null;
  length_mm: string | null;
  width_mm: string | null;
  job_id: string | null;
  created_at: string;
  balance: BalanceDto;
  /** Reserved pieces per job. */
  reserved_by_job: Record<string, number>;
}

export interface StockMovementDto {
  movement_id: number;
  command_id: string;
  type: string;
  lot_id: string;
  job_id: string | null;
  d_on_hand_pcs: number;
  d_reserved_pcs: number;
  d_held_pcs: number;
  d_on_hand_kg: string;
  d_value: string;
  currency: string;
  reverses_movement_id: number | null;
  reason: string | null;
  created_by: string;
  created_at: string;
}

export interface StockCommandResultDto {
  command_id: string;
  site_id: string;
  type: string;
  idempotency_key: string;
  movements: StockMovementDto[];
  /** Balances of every lot the command touched, after it. */
  lots: Record<string, BalanceDto>;
  /** transform only: the lots it created. */
  created_lots?: string[];
  /** transform only: masses, the reconciliation difference and the value shares. */
  details?: Record<string, unknown>;
}
