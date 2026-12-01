import { z } from 'zod';
import { businessId, siteId } from './ids';

/** Mass, money and dimensions travel as decimal strings, never JSON numbers (CLAUDE.md). */
export const decimalString = (scale: number) =>
  z
    .string()
    .regex(
      new RegExp(`^\\d{1,12}(\\.\\d{1,${scale}})?$`),
      `a non-negative decimal string with at most ${scale} decimals`,
    );

export const registerMaterialsRequest = z.strictObject({
  materials: z
    .array(
      z.strictObject({
        material_id: businessId,
        grade: z.string().min(1).max(64),
        density_kg_per_m3: decimalString(3),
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
    lot_id: businessId,
    material_id: businessId,
    heat_number: z.string().min(1).max(64),
    thickness_mm: decimalString(1),
    length_mm: decimalString(1),
    width_mm: decimalString(1),
    price_per_kg: decimalString(4),
    currency: z.string().regex(/^[A-Z]{3}$/),
    on_hold: z.boolean().default(false),
    hold_reason: z.string().min(1).max(500).nullable().default(null),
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
  reason: z.string().min(1).max(500),
});
export const holdRequest = z.strictObject({
  ...base,
  lot: businessId,
  qty_pcs: qty.default(1),
  reason: z.string().min(1).max(500),
});
/** Reverses a whole command, never a single movement (PRD 5.6). */
export const reverseRequest = z.strictObject({
  ...base,
  command_id: z.uuid(),
  reason: z.string().min(1).max(500),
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
          job: businessId,
          qty_pcs: qty,
          part_area_mm2: decimalString(1),
        }),
        z.strictObject({
          kind: z.literal('remnant'),
          length_mm: decimalString(1),
          width_mm: decimalString(1),
        }),
      ]),
    )
    .min(1)
    .max(50),
  /** Independent input from nesting or weighing; never computed as a difference (PRD 7.1). */
  scrap_mass_kg: decimalString(3),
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
