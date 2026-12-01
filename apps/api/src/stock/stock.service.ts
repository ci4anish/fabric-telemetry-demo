import { Inject, Injectable } from '@nestjs/common';
import {
  consumeRequest,
  holdRequest,
  lotJobRequest,
  receiveRequest,
  reverseRequest,
  scrapRequest,
  transformRequest,
  type LotDto,
} from '@steelview/shared';
import Decimal from 'decimal.js';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { DB, type Db } from '../db/database.module';
import { jobs, lots, materials, stockCommands, stockMovements } from '../db/schema';
import { conflict, notFound, unprocessable } from '../http/errors';
import { SitesService } from '../sites/sites.service';
import { available, kg, money, plateMassKg, type Balance, type MovementDraft } from './ledger';
import {
  StockCommandRunner,
  type CommandContext,
  type CommandOutcome,
  type Tx,
} from './run-stock-command';
import { StockRepository } from './stock.repository';
import { CutError, planCut, type CutOutput, type CutPlan } from './transform';

type In<S extends z.ZodType> = z.output<S>;
export type LotRow = typeof lots.$inferSelect;

/** Scrap of a material goes to one bin lot per site and material (PRD 5.5). */
export const scrapLotId = (materialId: string) => `SCRAP-${materialId}`;

@Injectable()
export class StockService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly runner: StockCommandRunner,
    private readonly repo: StockRepository,
    private readonly sites: SitesService,
  ) {}

  async registerMaterials(
    siteId: string,
    input: { material_id: string; grade: string; density_kg_per_m3: string }[],
  ) {
    await this.sites.getSite(siteId);
    const rows = await this.db
      .insert(materials)
      .values(input.map((m) => ({ ...m, site_id: siteId })))
      .onConflictDoNothing()
      .returning();
    if (rows.length !== input.length)
      throw conflict('MATERIAL_EXISTS', 'a material id is already registered on this site');
    return rows;
  }

  // --- helpers for plans (lot rows never change, so reading them before the lock is safe) ---

  async lot(tx: Tx | Db, siteId: string, lotId: string): Promise<LotRow> {
    const [row] = await tx
      .select()
      .from(lots)
      .where(and(eq(lots.site_id, siteId), eq(lots.lot_id, lotId)));
    if (!row) throw notFound('LOT_NOT_FOUND', `lot ${lotId} does not exist on site ${siteId}`);
    return row;
  }

  async requireJob(tx: Tx | Db, siteId: string, jobId: string): Promise<void> {
    const [row] = await tx
      .select({ job_id: jobs.job_id })
      .from(jobs)
      .where(and(eq(jobs.site_id, siteId), eq(jobs.job_id, jobId)));
    if (!row) throw unprocessable('UNKNOWN_JOB', `job ${jobId} does not exist on site ${siteId}`);
  }

  private run(
    type: string,
    key: string,
    req: { site_id: string; created_by: string },
    plan: (ctx: CommandContext) => ReturnType<Parameters<StockCommandRunner['run']>[5]>,
  ): Promise<CommandOutcome> {
    return this.runner.run(req.site_id, key, type, req, req.created_by, plan);
  }

  // --- commands (PRD 5.3–5.7) ---

  /** A new plate lot: mass from dimensions × density, value = mass × price rounded to cents. */
  receive(key: string, req: In<typeof receiveRequest>): Promise<CommandOutcome> {
    return this.run('receive', key, req, async ({ tx, siteId, now }) => {
      const [material] = await tx
        .select()
        .from(materials)
        .where(and(eq(materials.site_id, siteId), eq(materials.material_id, req.material_id)));
      if (!material)
        throw unprocessable(
          'UNKNOWN_MATERIAL',
          `material ${req.material_id} is not registered on site ${siteId}`,
        );
      const mass = plateMassKg(
        req.thickness_mm,
        req.length_mm,
        req.width_mm,
        material.density_kg_per_m3,
      );
      const value = money(new Decimal(mass).times(req.price_per_kg));
      return {
        lock: [],
        currency: req.currency,
        create: [
          {
            site_id: siteId,
            lot_id: req.lot_id,
            kind: 'plate',
            material_id: req.material_id,
            heat_number: req.heat_number,
            thickness_mm: req.thickness_mm,
            length_mm: req.length_mm,
            width_mm: req.width_mm,
            created_at: now,
          },
        ],
        build: () => [
          {
            type: 'receive',
            lot_id: req.lot_id,
            d_on_hand_pcs: 1,
            d_held_pcs: req.on_hold ? 1 : 0,
            d_on_hand_kg: mass,
            d_value: value,
            reason: req.on_hold ? req.hold_reason : null,
          },
        ],
      };
    });
  }

  /** Reserve pieces of a specific lot for a job; the invariant check makes the loser of a race a 409. */
  reserve(key: string, req: In<typeof lotJobRequest>): Promise<CommandOutcome> {
    return this.run('reserve', key, req, async ({ tx, siteId }) => {
      await this.requireJob(tx, siteId, req.job);
      return {
        lock: [req.lot],
        build: () => [
          { type: 'reserve', lot_id: req.lot, job_id: req.job, d_reserved_pcs: req.qty_pcs },
        ],
      };
    });
  }

  release(key: string, req: In<typeof lotJobRequest>): Promise<CommandOutcome> {
    return this.run('release', key, req, async ({ tx, siteId }) => {
      await this.requireJob(tx, siteId, req.job);
      return {
        lock: [req.lot],
        build: ({ reservedByJob }) => {
          const reserved = reservedByJob.get(req.lot)?.get(req.job) ?? 0;
          if (reserved < req.qty_pcs) {
            throw conflict(
              'NOT_RESERVED_FOR_JOB',
              `only ${reserved} pcs of ${req.lot} are reserved for ${req.job}`,
            );
          }
          return [
            { type: 'release', lot_id: req.lot, job_id: req.job, d_reserved_pcs: -req.qty_pcs },
          ];
        },
      };
    });
  }

  /** Material handed to a job stays in stock; it is reserved for the job if it was not yet (PRD 5.3). */
  issue(key: string, req: In<typeof lotJobRequest>): Promise<CommandOutcome> {
    return this.run('issue', key, req, async ({ tx, siteId }) => {
      await this.requireJob(tx, siteId, req.job);
      return {
        lock: [req.lot],
        build: ({ reservedByJob }) => {
          const reserved = reservedByJob.get(req.lot)?.get(req.job) ?? 0;
          return [
            {
              type: 'issue',
              lot_id: req.lot,
              job_id: req.job,
              d_reserved_pcs: Math.max(0, req.qty_pcs - reserved),
            },
          ];
        },
      };
    });
  }

  /** Material fully used for a job: on_hand −qty, its reservation released, mass and value move to the job. */
  consume(key: string, req: In<typeof consumeRequest>): Promise<CommandOutcome> {
    return this.run('consume', key, req, async ({ tx, siteId }) => {
      await this.requireJob(tx, siteId, req.job);
      return {
        lock: [req.lot],
        build: ({ balances, reservedByJob }) => {
          const b = balances.get(req.lot)!;
          const reserved = reservedByJob.get(req.lot)?.get(req.job) ?? 0;
          const share = proportional(b, req.qty_pcs);
          return [
            {
              type: 'consume',
              lot_id: req.lot,
              job_id: req.job,
              d_on_hand_pcs: -req.qty_pcs,
              d_reserved_pcs: -Math.min(req.qty_pcs, reserved),
              d_on_hand_kg: neg(share.kg),
              d_value: neg(share.value),
            },
          ];
        },
      };
    });
  }

  /** Pieces written off: their mass goes to the material's scrap bin (value 0, PRD 7.4), their value is lost. */
  scrap(key: string, req: In<typeof scrapRequest>): Promise<CommandOutcome> {
    return this.run('scrap', key, req, async ({ tx, siteId, now }) => {
      const lot = await this.lot(tx, siteId, req.lot);
      const bin = scrapLotId(lot.material_id);
      if (lot.lot_id === bin)
        throw unprocessable('CANNOT_SCRAP_SCRAP', 'the scrap bin cannot be scrapped');
      return {
        lock: [req.lot],
        ensure: [
          {
            site_id: siteId,
            lot_id: bin,
            kind: 'scrap',
            material_id: lot.material_id,
            created_at: now,
          },
        ],
        build: ({ balances }) => {
          const share = proportional(balances.get(req.lot)!, req.qty_pcs);
          return [
            {
              type: 'scrap',
              lot_id: req.lot,
              d_on_hand_pcs: -req.qty_pcs,
              d_on_hand_kg: neg(share.kg),
              d_value: neg(share.value),
              reason: req.reason,
            },
            {
              type: 'scrap',
              lot_id: bin,
              d_on_hand_kg: share.kg,
              d_value: '0',
              reason: req.reason,
            },
          ];
        },
      };
    });
  }

  hold(key: string, req: In<typeof holdRequest>, release: boolean): Promise<CommandOutcome> {
    const type = release ? 'release_hold' : 'hold';
    return this.run(type, key, req, async () => ({
      lock: [req.lot],
      build: () => [
        {
          type,
          lot_id: req.lot,
          d_held_pcs: release ? -req.qty_pcs : req.qty_pcs,
          reason: req.reason,
        },
      ],
    }));
  }

  /**
   * Reverses a whole command (PRD 5.6): negated copies of all its movements, each pointing at the
   * original. A reversal is never reversed, each movement at most once, and the invariant check
   * refuses a reversal whose consequences were already used (409).
   */
  reverse(key: string, req: In<typeof reverseRequest>): Promise<CommandOutcome> {
    return this.run('reverse', key, req, async ({ tx, siteId }) => {
      const [original] = await tx
        .select()
        .from(stockCommands)
        .where(
          and(eq(stockCommands.site_id, siteId), eq(stockCommands.command_id, req.command_id)),
        );
      if (!original)
        throw notFound(
          'COMMAND_NOT_FOUND',
          `command ${req.command_id} does not exist on site ${siteId}`,
        );
      if (original.type === 'reverse') {
        throw unprocessable(
          'CANNOT_REVERSE_A_REVERSAL',
          'a reversal is not reversed; enter the right movement again instead',
        );
      }
      const moves = await tx
        .select()
        .from(stockMovements)
        .where(eq(stockMovements.command_id, original.command_id))
        .orderBy(asc(stockMovements.movement_id));
      if (moves.length === 0)
        throw unprocessable('NOTHING_TO_REVERSE', 'the command has no movements');
      const already = await tx
        .select({ id: stockMovements.movement_id })
        .from(stockMovements)
        .where(
          inArray(
            stockMovements.reverses_movement_id,
            moves.map((m) => m.movement_id),
          ),
        );
      if (already.length > 0)
        throw conflict('ALREADY_REVERSED', `command ${req.command_id} was already reversed`);
      return {
        lock: [...new Set(moves.map((m) => m.lot_id))],
        build: () =>
          moves.map((m): MovementDraft => ({
            type: m.type as MovementDraft['type'],
            lot_id: m.lot_id,
            job_id: m.job_id,
            d_on_hand_pcs: -m.d_on_hand_pcs,
            d_reserved_pcs: -m.d_reserved_pcs,
            d_held_pcs: -m.d_held_pcs,
            d_on_hand_kg: neg(m.d_on_hand_kg),
            d_value: neg(m.d_value),
            reverses_movement_id: m.movement_id,
            reason: req.reason,
          })),
      };
    });
  }

  /**
   * Cutting (PRD 7): one plate or remnant becomes part batches for jobs, at most one remnant and
   * scrap, in one command. Output lot ids derive from the command id, so two parallel cuts can never
   * try to create the same lot; the loser of a race on the input finds it consumed (409).
   */
  transform(key: string, req: In<typeof transformRequest>): Promise<CommandOutcome> {
    return this.run('transform', key, req, async ({ tx, siteId, commandId, now }) => {
      const input = await this.lot(tx, siteId, req.input_lot);
      if (input.kind !== 'plate' && input.kind !== 'remnant') {
        throw unprocessable(
          'INPUT_NOT_CUTTABLE',
          `lot ${input.lot_id} is a ${input.kind}; only plates and remnants are cut`,
        );
      }
      const batches = req.outputs.filter((o) => o.kind === 'part_batch');
      const remnants = req.outputs.filter((o) => o.kind === 'remnant');
      if (batches.length === 0)
        throw unprocessable('NO_PART_BATCH', 'a cut produces at least one part batch');
      if (remnants.length > 1)
        throw unprocessable('ONE_REMNANT', 'at most one remnant per cut (PRD 7)');
      for (const b of batches) await this.requireJob(tx, siteId, b.job);
      const L = new Decimal(input.length_mm!);
      const W = new Decimal(input.width_mm!);
      for (const r of remnants) {
        const [l, w] = [new Decimal(r.length_mm), new Decimal(r.width_mm)];
        const fits = (l.lte(L) && w.lte(W)) || (l.lte(W) && w.lte(L));
        if (!fits || l.isZero() || w.isZero()) {
          throw unprocessable(
            'REMNANT_DOES_NOT_FIT',
            `remnant ${r.length_mm} × ${r.width_mm} does not fit in ${input.length_mm} × ${input.width_mm}`,
          );
        }
      }
      const [material] = await tx
        .select()
        .from(materials)
        .where(and(eq(materials.site_id, siteId), eq(materials.material_id, input.material_id)));

      const short = commandId.replace(/-/g, '').slice(0, 8);
      const perJob = new Map<string, number>();
      const outputs: CutOutput[] = req.outputs.map((o) => {
        if (o.kind === 'remnant')
          return { ...o, lot_id: derivedLotId(input.lot_id, `-R-${short}`) };
        const n = (perJob.get(o.job) ?? 0) + 1;
        perJob.set(o.job, n);
        return { ...o, lot_id: derivedLotId(o.job, `-B-${short}${n > 1 ? `-${n}` : ''}`) };
      });
      const bin = scrapLotId(input.material_id);
      let cut: CutPlan | null = null;

      return {
        lock: [input.lot_id],
        ensure: [
          {
            site_id: siteId,
            lot_id: bin,
            kind: 'scrap',
            material_id: input.material_id,
            created_at: now,
          },
        ],
        // new lots inherit material, thickness and heat, and point at their parent (lineage)
        create: outputs.map((o) => ({
          site_id: siteId,
          lot_id: o.lot_id,
          kind: o.kind,
          material_id: input.material_id,
          heat_number: input.heat_number,
          parent_lot_id: input.lot_id,
          thickness_mm: input.thickness_mm,
          length_mm: o.kind === 'remnant' ? o.length_mm : null,
          width_mm: o.kind === 'remnant' ? o.width_mm : null,
          job_id: o.kind === 'part_batch' ? o.job : null,
          created_at: now,
        })),
        build: ({ balances, reservedByJob }) => {
          const b = balances.get(input.lot_id)!;
          if (b.held_pcs > 0) throw conflict('INPUT_HELD', `lot ${input.lot_id} is on hold`);
          if (b.on_hand_pcs !== 1)
            throw conflict(
              'INPUT_CONSUMED',
              `lot ${input.lot_id} has ${b.on_hand_pcs} pcs on hand; it was already cut or used`,
            );
          try {
            cut = planCut(
              {
                ...input,
                thickness_mm: input.thickness_mm!,
                length_mm: input.length_mm!,
                width_mm: input.width_mm!,
                density_kg_per_m3: material!.density_kg_per_m3,
                on_hand_kg: b.on_hand_kg,
                value: b.value,
              },
              outputs,
              req.scrap_mass_kg,
            );
          } catch (err) {
            if (err instanceof CutError) throw unprocessable(err.code, err.message, err.details);
            throw err;
          }
          // a 1-piece lot can be reserved for at most one job; its reservation ends with the cut
          const reservedJob =
            [...(reservedByJob.get(input.lot_id) ?? [])].find(([, n]) => n > 0)?.[0] ?? null;
          return [
            {
              type: 'transform',
              lot_id: input.lot_id,
              job_id: reservedJob,
              d_on_hand_pcs: -1,
              d_reserved_pcs: -b.reserved_pcs,
              d_on_hand_kg: neg(b.on_hand_kg),
              d_value: neg(b.value),
            },
            ...cut.outputs.map((o): MovementDraft => ({
              type: 'transform',
              lot_id: o.lot_id,
              job_id: o.kind === 'part_batch' ? o.job : null,
              d_on_hand_pcs: o.kind === 'part_batch' ? o.qty_pcs : 1,
              d_on_hand_kg: o.mass_kg,
              d_value: o.value,
            })),
            { type: 'transform', lot_id: bin, d_on_hand_kg: cut.scrap_kg, d_value: '0' },
          ];
        },
        details: () => {
          const c = cut!;
          return {
            input_lot: input.lot_id,
            input_kg: c.input_kg,
            outputs_kg: c.outputs_kg,
            scrap_declared_kg: c.scrap_declared_kg,
            scrap_kg: c.scrap_kg,
            difference_kg: c.difference_kg,
            outputs: c.outputs.map((o) => ({
              lot_id: o.lot_id,
              kind: o.kind,
              area_mm2: o.area_mm2,
              mass_kg: o.mass_kg,
              value: o.value,
            })),
          };
        },
      };
    });
  }

  // --- reads ---

  async getLot(siteId: string, lotId: string): Promise<LotDto> {
    const [lot] = await this.lotsWithBalances(siteId, [lotId]);
    if (!lot) throw notFound('LOT_NOT_FOUND', `lot ${lotId} does not exist on site ${siteId}`);
    return lot;
  }

  async lotsWithBalances(siteId: string, only?: string[]): Promise<LotDto[]> {
    const rows = await this.db
      .select()
      .from(lots)
      .where(and(eq(lots.site_id, siteId), only ? inArray(lots.lot_id, only) : undefined))
      .orderBy(asc(lots.lot_id));
    const ids = rows.map((r) => r.lot_id);
    const [balances, reserved] = await Promise.all([
      this.repo.balances(siteId, ids),
      this.repo.reservedByJob(siteId, ids),
    ]);
    return rows.map((r) => {
      const b = balances.get(r.lot_id)!;
      return {
        lot_id: r.lot_id,
        kind: r.kind as LotDto['kind'],
        material_id: r.material_id,
        heat_number: r.heat_number,
        parent_lot_id: r.parent_lot_id,
        thickness_mm: r.thickness_mm,
        length_mm: r.length_mm,
        width_mm: r.width_mm,
        job_id: r.job_id,
        created_at: r.created_at.toISOString(),
        balance: { ...b, available_pcs: available(b) },
        reserved_by_job: Object.fromEntries(reserved.get(r.lot_id) ?? []),
      };
    });
  }
}

const neg = (d: string) => new Decimal(d).neg().toString();

/** Mass and value of `qty` of the lot's pieces; the last pieces take the exact remainder. */
function proportional(b: Balance, qty: number): { kg: string; value: string } {
  if (b.on_hand_pcs <= 0) return { kg: '0', value: '0' };
  if (qty >= b.on_hand_pcs) return { kg: b.on_hand_kg, value: b.value };
  return {
    kg: kg(new Decimal(b.on_hand_kg).times(qty).div(b.on_hand_pcs)),
    value: money(new Decimal(b.value).times(qty).div(b.on_hand_pcs)),
  };
}

/**
 * A derived lot id always fits the 64-character id limit (QA P2-12). The request schemas cap job
 * and lot ids so the base is normally kept whole; a remnant of a remnant shortens its base instead.
 */
export function derivedLotId(base: string, suffix: string): string {
  return base.slice(0, 64 - suffix.length) + suffix;
}
