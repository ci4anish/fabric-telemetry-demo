import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  canonicalJson,
  type BalanceDto,
  type StockCommandResultDto,
  type StockMovementDto,
} from '@steelview/shared';
import Decimal from 'decimal.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { lots, stockCommands, stockMovements } from '../db/schema';
import {
  conflict,
  DomainError,
  notFound,
  pgCode,
  unprocessable,
  UNIQUE_VIOLATION,
} from '../http/errors';
import {
  applyDrafts,
  available,
  jobViolations,
  violations,
  type Balance,
  type MovementDraft,
} from './ledger';
import { StockRepository } from './stock.repository';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type LotInsert = typeof lots.$inferInsert;

export interface CommandContext {
  tx: Tx;
  siteId: string;
  commandId: string;
  now: Date;
}

export interface LedgerState {
  balances: Map<string, Balance>;
  /** lot → job → reserved pieces */
  reservedByJob: Map<string, Map<string, number>>;
}

/** What one command does, described; runStockCommand does the locking, checking and writing. */
export interface CommandPlan {
  /** Existing lots the command reads or moves; locked FOR UPDATE in lot_id order. */
  lock: string[];
  /** Lots that may not exist yet (scrap bins): created if missing before the lock, then locked too. */
  ensure?: LotInsert[];
  /** New lots (cutting outputs), inserted after the lock; an existing id is a 409. */
  create?: LotInsert[];
  /** Movements from the balances read after the lock. May throw a DomainError (e.g. 409, 422). */
  build(state: LedgerState): MovementDraft[];
  /** The currency of new movements when the lots have none yet (receive). */
  currency?: string;
  /** Extra result fields, read after build (e.g. a cut's mass and value summary). */
  details?: () => Record<string, unknown>;
}

export interface CommandOutcome {
  status: number;
  body: StockCommandResultDto;
  replayed: boolean;
}

const balanceDto = (b: Balance): BalanceDto => ({ ...b, available_pcs: available(b) });

/**
 * runStockCommand (PRD 5.2): the only write path of the stock ledger, one transaction:
 * 1. INSERT stock_commands (site, idempotency key, request hash); an existing key with the same
 *    request returns the stored result, a different request is a 422. A retry while the first
 *    transaction is still open waits on the unique index and then sees its committed result.
 * 2. lock the touched lots FOR UPDATE in lot_id order (no deadlocks between multi-lot commands);
 * 3. sum their movements: balances derived from the journal, read after the lock, so never stale;
 * 4. build the movements and check the invariants in TypeScript → 409 INSUFFICIENT_STOCK;
 * 5. insert the movements and store the result on the command.
 */
@Injectable()
export class StockCommandRunner {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly repo: StockRepository,
  ) {}

  async run(
    siteId: string,
    idempotencyKey: string,
    type: string,
    request: object,
    createdBy: string,
    plan: (ctx: CommandContext) => Promise<CommandPlan>,
  ): Promise<CommandOutcome> {
    const requestHash = createHash('sha256').update(canonicalJson({ type, request })).digest();
    return this.db.transaction(async (tx) => {
      const now = this.clock.now();
      // 1. idempotency
      const [created] = await tx
        .insert(stockCommands)
        .values({
          site_id: siteId,
          idempotency_key: idempotencyKey,
          type,
          request_hash: requestHash,
          created_by: createdBy,
          created_at: now,
        })
        .onConflictDoNothing({ target: [stockCommands.site_id, stockCommands.idempotency_key] })
        .returning({ command_id: stockCommands.command_id });
      if (!created) {
        const [stored] = await tx
          .select()
          .from(stockCommands)
          .where(
            and(
              eq(stockCommands.site_id, siteId),
              eq(stockCommands.idempotency_key, idempotencyKey),
            ),
          );
        if (stored && stored.request_hash.equals(requestHash) && stored.result) {
          return {
            status: stored.status_code ?? 201,
            body: stored.result as StockCommandResultDto,
            replayed: true,
          };
        }
        throw unprocessable(
          'IDEMPOTENCY_KEY_REUSED',
          'this Idempotency-Key was already used for a different request',
          {
            command_id: stored?.command_id,
            type: stored?.type,
          },
        );
      }
      const commandId = created.command_id;
      const p = await plan({ tx, siteId, commandId, now });

      // 2. lock (scrap bins are created first, so they are locked in order like any other lot)
      for (const lot of p.ensure ?? []) await tx.insert(lots).values(lot).onConflictDoNothing();
      const lockIds = [...new Set([...p.lock, ...(p.ensure ?? []).map((l) => l.lot_id)])].sort();
      const locked = await tx.execute<{ lot_id: string }>(
        sql`SELECT lot_id FROM ${lots} WHERE ${lots.site_id} = ${siteId} AND ${inArray(lots.lot_id, lockIds)} ORDER BY lot_id FOR UPDATE`,
      );
      const missing = lockIds.filter((id) => !locked.rows.some((r) => r.lot_id === id));
      if (missing.length > 0)
        throw notFound(
          'LOT_NOT_FOUND',
          `lot ${missing.join(', ')} does not exist on site ${siteId}`,
        );
      const newIds = (p.create ?? []).map((l) => l.lot_id);
      if (newIds.length > 0) {
        try {
          await tx.insert(lots).values(p.create!);
        } catch (err) {
          if (pgCode(err) === UNIQUE_VIOLATION)
            throw conflict('LOT_EXISTS', `lot ${newIds.join(', ')} already exists`);
          throw err;
        }
      }

      // 3. derived balances, read after the lock
      const touched = [...lockIds, ...newIds];
      const state: LedgerState = {
        balances: await this.repo.balances(siteId, touched, tx),
        reservedByJob: await this.repo.reservedByJob(siteId, touched, tx),
      };

      // 4. movements and invariants
      const drafts = p
        .build(state)
        .sort((a, b) => (a.lot_id < b.lot_id ? -1 : a.lot_id > b.lot_id ? 1 : 0));
      // the last line of defence for money and mass: never write NaN or Infinity (QA P1-3)
      const nonFinite = drafts.find(
        (d) =>
          !Number.isFinite(d.d_on_hand_pcs ?? 0) ||
          !Number.isFinite(d.d_reserved_pcs ?? 0) ||
          !Number.isFinite(d.d_held_pcs ?? 0) ||
          !new Decimal(d.d_on_hand_kg ?? 0).isFinite() ||
          !new Decimal(d.d_value ?? 0).isFinite(),
      );
      if (nonFinite) {
        throw unprocessable(
          'NON_FINITE_AMOUNT',
          `the command would write a non-finite amount on lot ${nonFinite.lot_id}`,
        );
      }
      const after = applyDrafts(state.balances, drafts);
      const broken = violations(after, new Set(drafts.map((d) => d.lot_id)));
      if (broken.length > 0) {
        throw conflict(
          'INSUFFICIENT_STOCK',
          `the command would break ${broken[0]!.rule} on lot ${broken[0]!.lot_id}`,
          {
            violations: broken.map((v) => ({ ...v, after: balanceDto(v.after) })),
          },
        );
      }
      const jobs = jobViolations(state.reservedByJob, drafts);
      if (jobs.length > 0) {
        throw conflict(
          'INSUFFICIENT_STOCK',
          `the command would leave job ${jobs[0]!.job_id} with ${jobs[0]!.reserved_pcs} reserved pcs on lot ${jobs[0]!.lot_id}`,
          {
            violations: jobs.map((v) => ({ ...v, rule: 'reserved_pcs per job >= 0' })),
          },
        );
      }

      // 5. write
      const currencies = await this.currencies(tx, siteId, touched);
      // A new lot (a cut output, a fresh scrap bin) is priced in its input's currency, not a
      // default (QA P2-11): parent first, else the first locked lot that has one.
      const inherited = p.lock.map((id) => currencies.get(id)).find((c) => c !== undefined);
      for (const l of [...(p.create ?? []), ...(p.ensure ?? [])]) {
        if (currencies.has(l.lot_id)) continue;
        const c = (l.parent_lot_id && currencies.get(l.parent_lot_id)) || inherited;
        if (c) currencies.set(l.lot_id, c);
      }
      // One command moves value in one currency: e.g. a USD plate's scrap must not be booked into
      // a scrap bin that holds EUR (one bin per material, SCRAP-<material>). Refused, never relabelled.
      const valued = new Set(
        drafts
          .filter((d) => d.d_value !== undefined && !new Decimal(d.d_value).isZero())
          .map((d) => currencies.get(d.lot_id) ?? p.currency ?? 'EUR'),
      );
      if (valued.size > 1)
        throw unprocessable(
          'CURRENCY_MISMATCH',
          `the command would move value in ${[...valued].sort().join(' and ')}; lots of one material share a scrap bin, which holds one currency`,
        );
      let rows: (typeof stockMovements.$inferSelect)[] = [];
      if (drafts.length > 0) {
        try {
          rows = await tx
            .insert(stockMovements)
            .values(
              drafts.map((d) => ({
                site_id: siteId,
                command_id: commandId,
                type: d.type,
                lot_id: d.lot_id,
                job_id: d.job_id ?? null,
                d_on_hand_pcs: d.d_on_hand_pcs ?? 0,
                d_reserved_pcs: d.d_reserved_pcs ?? 0,
                d_held_pcs: d.d_held_pcs ?? 0,
                d_on_hand_kg: d.d_on_hand_kg ?? '0',
                d_value: d.d_value ?? '0',
                currency: currencies.get(d.lot_id) ?? p.currency ?? 'EUR',
                reverses_movement_id: d.reverses_movement_id ?? null,
                reason: d.reason ?? null,
                created_by: createdBy,
                created_at: now,
              })),
            )
            .returning();
        } catch (err) {
          if (pgCode(err) === UNIQUE_VIOLATION)
            throw conflict('ALREADY_REVERSED', 'a movement of this command was already reversed');
          throw err;
        }
      }
      const body: StockCommandResultDto = {
        command_id: commandId,
        site_id: siteId,
        type,
        idempotency_key: idempotencyKey,
        movements: rows.map(movementDto),
        lots: Object.fromEntries(
          [...new Set(drafts.map((d) => d.lot_id))]
            .sort()
            .map((id) => [id, balanceDto(after.get(id)!)]),
        ),
        ...(newIds.length > 0 ? { created_lots: newIds } : {}),
        ...(p.details ? { details: p.details() } : {}),
      };
      await tx
        .update(stockCommands)
        .set({ result: body, status_code: 201 })
        .where(eq(stockCommands.command_id, commandId));
      return { status: 201, body, replayed: false };
    });
  }

  /** A lot's currency is the currency of its first movement (the receive, or the cut that made it). */
  private async currencies(tx: Tx, siteId: string, lotIds: string[]): Promise<Map<string, string>> {
    const res = await tx.execute<{ lot_id: string; currency: string }>(sql`
      SELECT DISTINCT ON (lot_id) lot_id, currency FROM ${stockMovements}
       WHERE ${stockMovements.site_id} = ${siteId} AND ${inArray(stockMovements.lot_id, lotIds)}
       ORDER BY lot_id, movement_id`);
    return new Map(res.rows.map((r) => [r.lot_id, r.currency]));
  }
}

export const movementDto = (m: typeof stockMovements.$inferSelect): StockMovementDto => ({
  movement_id: m.movement_id,
  command_id: m.command_id,
  type: m.type,
  lot_id: m.lot_id,
  job_id: m.job_id,
  d_on_hand_pcs: m.d_on_hand_pcs,
  d_reserved_pcs: m.d_reserved_pcs,
  d_held_pcs: m.d_held_pcs,
  d_on_hand_kg: m.d_on_hand_kg,
  d_value: m.d_value,
  currency: m.currency,
  reverses_movement_id: m.reverses_movement_id,
  reason: m.reason,
  created_by: m.created_by,
  created_at: m.created_at.toISOString(),
});

export { DomainError };
