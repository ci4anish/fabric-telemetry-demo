import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { Pool } from 'pg';
import { CLOCK, type Clock } from '../clock';
import { PG_POOL } from '../db/database.module';

@Controller()
export class HealthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** 200 when the database answers, 503 otherwise. */
  @Get('healthz')
  async health(): Promise<{ status: 'ok'; db: 'ok'; now: string }> {
    try {
      await this.pool.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ status: 'error', db: 'unreachable' });
    }
    return { status: 'ok', db: 'ok', now: this.clock.now().toISOString() };
  }
}
