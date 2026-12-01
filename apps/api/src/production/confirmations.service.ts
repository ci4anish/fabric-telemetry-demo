import { Inject, Injectable } from '@nestjs/common';
import { confirmOperationRequest, type OperationConfirmationDto } from '@steelview/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { operationConfirmations, operations, sessions } from '../db/schema';
import { conflict, unprocessable } from '../http/errors';
import { JobsService } from '../jobs/jobs.service';

export interface ConfirmedTotals {
  good: number;
  rejected: number;
}

@Injectable()
export class ConfirmationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly jobs: JobsService,
  ) {}

  /**
   * Appends a confirmation at server time. The operation row is locked so the running totals cannot
   * go below zero under concurrent corrections (409 otherwise).
   */
  async confirm(req: z.output<typeof confirmOperationRequest>): Promise<OperationConfirmationDto> {
    await this.jobs.getOperationById(req.site_id, req.operation_id);
    if (req.session_id) {
      const [s] = await this.db
        .select({ operation_id: sessions.operation_id, site_id: sessions.site_id })
        .from(sessions)
        .where(eq(sessions.session_id, req.session_id));
      if (!s || s.site_id !== req.site_id || s.operation_id !== req.operation_id) {
        throw unprocessable(
          'SESSION_NOT_OF_OPERATION',
          'session_id must be a session of this operation',
        );
      }
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM ${operations} WHERE ${operations.operation_id} = ${req.operation_id} FOR UPDATE`,
      );
      const [totals] = await tx
        .select({
          good: sql<number>`coalesce(sum(${operationConfirmations.good_pcs}), 0)::bigint`.mapWith(
            Number,
          ),
          rejected:
            sql<number>`coalesce(sum(${operationConfirmations.rejected_pcs}), 0)::bigint`.mapWith(
              Number,
            ),
        })
        .from(operationConfirmations)
        .where(
          and(
            eq(operationConfirmations.site_id, req.site_id),
            eq(operationConfirmations.operation_id, req.operation_id),
          ),
        );
      if (totals!.good + req.good_pcs < 0 || totals!.rejected + req.rejected_pcs < 0) {
        throw conflict(
          'NEGATIVE_CONFIRMED_TOTAL',
          'the correction would make the confirmed total negative',
          {
            confirmed_good_pcs: totals!.good,
            confirmed_rejected_pcs: totals!.rejected,
          },
        );
      }
      const [row] = await tx
        .insert(operationConfirmations)
        .values({ ...req, confirmed_at: this.clock.now() })
        .returning();
      return { ...row!, confirmed_at: row!.confirmed_at.toISOString() };
    });
  }

  /** Confirmed totals per operation of a site. */
  async totals(siteId: string): Promise<Map<string, ConfirmedTotals>> {
    const rows = await this.db
      .select({
        operation_id: operationConfirmations.operation_id,
        good: sql<number>`sum(${operationConfirmations.good_pcs})::bigint`.mapWith(Number),
        rejected: sql<number>`sum(${operationConfirmations.rejected_pcs})::bigint`.mapWith(Number),
      })
      .from(operationConfirmations)
      .where(eq(operationConfirmations.site_id, siteId))
      .groupBy(operationConfirmations.operation_id);
    return new Map(rows.map((r) => [r.operation_id, { good: r.good, rejected: r.rejected }]));
  }
}
