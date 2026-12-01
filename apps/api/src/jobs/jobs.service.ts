import { Inject, Injectable } from '@nestjs/common';
import { createJobRequest, type JobDto, type OperationDto } from '@steelview/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { jobs, operations } from '../db/schema';
import { conflict, notFound, pgCode, UNIQUE_VIOLATION } from '../http/errors';
import { SitesService } from '../sites/sites.service';

const opDto = (o: typeof operations.$inferSelect): OperationDto => ({
  operation_id: o.operation_id,
  job_id: o.job_id,
  op_no: o.op_no,
  name: o.name,
  planned_qty_pcs: o.planned_qty_pcs,
  planned_effort_min: o.planned_effort_min,
});

@Injectable()
export class JobsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sites: SitesService,
  ) {}

  /** A job and its routing in one transaction; an existing job id on the site is a 409. */
  async create(req: z.output<typeof createJobRequest>): Promise<JobDto> {
    await this.sites.getSite(req.site_id);
    try {
      await this.db.transaction(async (tx) => {
        await tx.insert(jobs).values({
          site_id: req.site_id,
          job_id: req.job_id,
          description: req.description,
          quantity_ordered_pcs: req.quantity_ordered_pcs,
          due_at: req.due_at ? new Date(req.due_at) : null,
          created_at: this.clock.now(),
        });
        await tx
          .insert(operations)
          .values(req.operations.map((o) => ({ ...o, site_id: req.site_id, job_id: req.job_id })));
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) {
        throw conflict('JOB_EXISTS', `job ${req.job_id} already exists on site ${req.site_id}`);
      }
      throw err;
    }
    return this.get(req.site_id, req.job_id);
  }

  async get(siteId: string, jobId: string): Promise<JobDto> {
    const [job] = await this.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.site_id, siteId), eq(jobs.job_id, jobId)));
    if (!job) throw notFound('JOB_NOT_FOUND', `job ${jobId} does not exist on site ${siteId}`);
    const ops = await this.db
      .select()
      .from(operations)
      .where(and(eq(operations.site_id, siteId), eq(operations.job_id, jobId)))
      .orderBy(asc(operations.op_no));
    return {
      site_id: job.site_id,
      job_id: job.job_id,
      description: job.description,
      quantity_ordered_pcs: job.quantity_ordered_pcs,
      due_at: job.due_at?.toISOString() ?? null,
      created_at: job.created_at.toISOString(),
      operations: ops.map(opDto),
    };
  }

  /** All jobs of a site, oldest first. */
  async list(siteId: string): Promise<JobDto[]> {
    const rows = await this.db
      .select({ job_id: jobs.job_id })
      .from(jobs)
      .where(eq(jobs.site_id, siteId))
      .orderBy(asc(jobs.created_at), asc(jobs.job_id));
    return Promise.all(rows.map((r) => this.get(siteId, r.job_id)));
  }

  async getOperation(siteId: string, jobId: string, opNo: number): Promise<OperationDto> {
    const [op] = await this.db
      .select()
      .from(operations)
      .where(
        and(
          eq(operations.site_id, siteId),
          eq(operations.job_id, jobId),
          eq(operations.op_no, opNo),
        ),
      );
    if (!op)
      throw notFound(
        'OPERATION_NOT_FOUND',
        `job ${jobId} has no operation ${opNo} on site ${siteId}`,
      );
    return opDto(op);
  }

  async getOperationById(siteId: string, operationId: string): Promise<OperationDto> {
    const [op] = await this.db
      .select()
      .from(operations)
      .where(and(eq(operations.site_id, siteId), eq(operations.operation_id, operationId)));
    if (!op)
      throw notFound(
        'OPERATION_NOT_FOUND',
        `operation ${operationId} does not exist on site ${siteId}`,
      );
    return opDto(op);
  }
}
