import { Controller, Get, Param } from '@nestjs/common';
import type { MachineStatusDto } from '@steelview/shared';
import { MachineStatusService } from './machine-status.service';

@Controller('v1/sites/:site')
export class MachineStatusController {
  constructor(private readonly status: MachineStatusService) {}

  /** The live machine list as REST (the same rows the SSE stream pushes). */
  @Get('machine-status')
  async list(@Param('site') site: string): Promise<{ machines: MachineStatusDto[] }> {
    return { machines: await this.status.forSite(site) };
  }
}
