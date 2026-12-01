import { z } from 'zod';
import { text } from './text';
import { INT4_MAX, businessId, isoTimestamp, siteId } from './ids';

export const operationInput = z.strictObject({
  /** Routing step number: 10 cutting, 20 welding, 30 painting. */
  op_no: z.number().int().positive().max(9999),
  name: text(1, 120),
  planned_qty_pcs: z.number().int().positive().max(INT4_MAX),
  /** Planned effort of the whole operation; the weight in job progress (PRD 8.1). */
  planned_effort_min: z.number().int().positive().max(INT4_MAX),
});

/** POST /v1/jobs: a job with its routing (stands in for the quoting module, PRD 10.1). */
export const createJobRequest = z
  .strictObject({
    site_id: siteId,
    job_id: businessId,
    description: text(1, 500),
    quantity_ordered_pcs: z.number().int().positive().max(INT4_MAX),
    due_at: isoTimestamp.nullable().default(null),
    operations: z.array(operationInput).min(1).max(50),
  })
  .refine((j) => new Set(j.operations.map((o) => o.op_no)).size === j.operations.length, {
    message: 'op_no must be unique within a job',
    path: ['operations'],
  });
export type CreateJobRequest = z.input<typeof createJobRequest>;

export interface OperationDto {
  operation_id: string;
  job_id: string;
  op_no: number;
  name: string;
  planned_qty_pcs: number;
  planned_effort_min: number;
}

export interface JobDto {
  site_id: string;
  job_id: string;
  description: string;
  quantity_ordered_pcs: number;
  due_at: string | null;
  created_at: string;
  operations: OperationDto[];
}

/** Reads of the PRD's unprefixed paths take the site as a query parameter (PRD 10.3). */
export const siteQuerySchema = z.strictObject({ site: siteId });
