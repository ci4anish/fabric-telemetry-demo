import { z } from 'zod';
import { text } from './text';
import { INT4_MAX, businessId } from './ids';

/** POST /v1/sites: a new, empty factory for one simulation run or one test (PRD 10.3). */
export const createSiteRequest = z.strictObject({
  scenario: text(1, 64),
  name: text(1, 120).optional(),
});
export type CreateSiteRequest = z.infer<typeof createSiteRequest>;

export const machineRegistration = z.strictObject({
  machine_id: businessId,
  name: text(1, 120),
  /** Fastest physically possible rate; `null` switches the plausibility check off (PRD 2.5). */
  max_parts_per_minute: z.number().int().positive().max(INT4_MAX).nullable(),
  /** Gateway heartbeat period; a machine is stale after 3 missed heartbeats (PRD 3.1). */
  heartbeat_interval_s: z.number().int().positive().max(3600).default(10),
});
export type MachineRegistration = z.input<typeof machineRegistration>;

/** POST /v1/sites/:site/machines */
export const registerMachinesRequest = z.strictObject({
  machines: z.array(machineRegistration).min(1).max(100),
});
export type RegisterMachinesRequest = z.input<typeof registerMachinesRequest>;

export interface SiteDto {
  site_id: string;
  name: string;
  scenario: string;
  created_at: string;
}

export interface MachineDto {
  site_id: string;
  machine_id: string;
  name: string;
  max_parts_per_minute: number | null;
  heartbeat_interval_s: number;
  created_at: string;
}
