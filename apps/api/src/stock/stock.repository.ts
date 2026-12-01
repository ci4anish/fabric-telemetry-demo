import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/database.module';
import { stockMovements } from '../db/schema';
import { ZERO_BALANCE, type Balance } from './ledger';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Balances are derived from the journal, never stored (PRD 5.2): SUM of each bucket's deltas per
 * lot, on the (site_id, lot_id) index.
 */
@Injectable()
export class StockRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async balances(
    siteId: string,
    lotIds: string[],
    tx: Db | Tx = this.db,
  ): Promise<Map<string, Balance>> {
    const out = new Map<string, Balance>(lotIds.map((id) => [id, { ...ZERO_BALANCE }]));
    if (lotIds.length === 0) return out;
    const rows = await tx
      .select({
        lot_id: stockMovements.lot_id,
        on_hand_pcs: sql<number>`sum(${stockMovements.d_on_hand_pcs})::bigint`.mapWith(Number),
        reserved_pcs: sql<number>`sum(${stockMovements.d_reserved_pcs})::bigint`.mapWith(Number),
        held_pcs: sql<number>`sum(${stockMovements.d_held_pcs})::bigint`.mapWith(Number),
        on_hand_kg: sql<string>`sum(${stockMovements.d_on_hand_kg})::numeric(12,3)::text`,
        value: sql<string>`sum(${stockMovements.d_value})::numeric(14,2)::text`,
      })
      .from(stockMovements)
      .where(and(eq(stockMovements.site_id, siteId), inArray(stockMovements.lot_id, lotIds)))
      .groupBy(stockMovements.lot_id);
    for (const { lot_id, ...balance } of rows) out.set(lot_id, balance);
    return out;
  }

  /** Reserved pieces per job for the given lots: lot → job → pcs (non-zero only). */
  async reservedByJob(
    siteId: string,
    lotIds: string[],
    tx: Db | Tx = this.db,
  ): Promise<Map<string, Map<string, number>>> {
    const out = new Map<string, Map<string, number>>();
    if (lotIds.length === 0) return out;
    const rows = await tx
      .select({
        lot_id: stockMovements.lot_id,
        job_id: stockMovements.job_id,
        pcs: sql<number>`sum(${stockMovements.d_reserved_pcs})::bigint`.mapWith(Number),
      })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.site_id, siteId),
          inArray(stockMovements.lot_id, lotIds),
          isNotNull(stockMovements.job_id),
        ),
      )
      .groupBy(stockMovements.lot_id, stockMovements.job_id);
    for (const r of rows) {
      if (r.pcs === 0 || !r.job_id) continue;
      if (!out.has(r.lot_id)) out.set(r.lot_id, new Map());
      out.get(r.lot_id)!.set(r.job_id, r.pcs);
    }
    return out;
  }
}
