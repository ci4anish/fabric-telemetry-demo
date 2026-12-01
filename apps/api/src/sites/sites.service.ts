import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { CreateSiteRequest, MachineDto, SiteDto } from '@steelview/shared';
import { machineRegistration } from '@steelview/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../clock';
import { DB, type Db } from '../db/database.module';
import { machines, sites } from '../db/schema';
import { conflict, notFound, pgCode, UNIQUE_VIOLATION } from '../http/errors';

const SITE_ID_ATTEMPTS = 5;

type MachineInput = z.output<typeof machineRegistration>;

const toSiteDto = (s: typeof sites.$inferSelect): SiteDto => ({
  ...s,
  created_at: s.created_at.toISOString(),
});
const toMachineDto = (m: typeof machines.$inferSelect): MachineDto => ({
  ...m,
  created_at: m.created_at.toISOString(),
});

@Injectable()
export class SitesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** A new, empty site; each simulation run and each test gets its own (PRD 10.3). */
  async createSite(req: CreateSiteRequest): Promise<SiteDto> {
    // 64 random bits, and a fresh id on the (unlikely) collision instead of a 500 (QA P2-14)
    for (let attempt = 1; ; attempt++) {
      const site_id = this.newSiteId();
      const [row] = await this.db
        .insert(sites)
        .values({
          site_id,
          name: req.name ?? `${req.scenario} ${site_id}`,
          scenario: req.scenario,
          created_at: this.clock.now(),
        })
        .onConflictDoNothing({ target: sites.site_id })
        .returning();
      if (row) return toSiteDto(row);
      if (attempt >= SITE_ID_ATTEMPTS)
        throw conflict('SITE_ID_COLLISION', `no free site id after ${attempt} attempts`);
    }
  }

  /** `run-` and 16 hex characters; a method so a test can force a collision. */
  newSiteId(): string {
    return `run-${randomBytes(8).toString('hex')}`;
  }

  async getSite(siteId: string): Promise<SiteDto> {
    const row = await this.db.query.sites.findFirst({ where: eq(sites.site_id, siteId) });
    if (!row) throw notFound('SITE_NOT_FOUND', `site ${siteId} does not exist`);
    return toSiteDto(row);
  }

  /** Registers machines; an id already registered on this site is a 409, nothing is inserted. */
  async registerMachines(siteId: string, input: MachineInput[]): Promise<MachineDto[]> {
    await this.getSite(siteId);
    const ids = input.map((m) => m.machine_id);
    if (new Set(ids).size !== ids.length) {
      throw conflict('DUPLICATE_MACHINE_ID', 'the request registers the same machine id twice');
    }
    const now = this.clock.now();
    try {
      const rows = await this.db
        .insert(machines)
        .values(input.map((m) => ({ ...m, site_id: siteId, created_at: now })))
        .returning();
      return rows.map(toMachineDto);
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) {
        const existing = await this.db
          .select({ machine_id: machines.machine_id })
          .from(machines)
          .where(and(eq(machines.site_id, siteId), inArray(machines.machine_id, ids)));
        throw conflict('MACHINE_EXISTS', 'machine already registered on this site', {
          machine_ids: existing.map((e) => e.machine_id),
        });
      }
      throw err;
    }
  }

  async getMachine(siteId: string, machineId: string): Promise<MachineDto> {
    const [row] = await this.db
      .select()
      .from(machines)
      .where(and(eq(machines.site_id, siteId), eq(machines.machine_id, machineId)));
    if (!row)
      throw notFound(
        'MACHINE_NOT_FOUND',
        `machine ${machineId} is not registered on site ${siteId}`,
      );
    return toMachineDto(row);
  }

  async listMachines(siteId: string): Promise<MachineDto[]> {
    await this.getSite(siteId);
    const rows = await this.db
      .select()
      .from(machines)
      .where(eq(machines.site_id, siteId))
      .orderBy(asc(machines.machine_id));
    return rows.map(toMachineDto);
  }
}
