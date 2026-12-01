import { siteId } from '@steelview/shared';
import { ZodPipe } from '../http/zod.pipe';
import { Controller, Get, Param } from '@nestjs/common';
import type { MachineStatusDto, ReconciliationDto } from '@steelview/shared';
import { ProductionService } from './production.service';

@Controller('v1/sites/:site')
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  /** The live machine list as REST (the same rows the SSE stream pushes). */
  @Get('machine-status')
  async machines(
    @Param('site', new ZodPipe(siteId)) site: string,
  ): Promise<{ machines: MachineStatusDto[] }> {
    return { machines: await this.production.machineRows(site) };
  }

  /** Read-only: there is deliberately no write endpoint for the list (PRD 4.2). */
  @Get('reconciliation')
  reconciliation(@Param('site', new ZodPipe(siteId)) site: string): Promise<ReconciliationDto> {
    return this.production.reconciliation(site);
  }
}
