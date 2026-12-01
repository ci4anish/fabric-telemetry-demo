import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  siteId,
  createSiteRequest,
  registerMachinesRequest,
  type CreateSiteRequest,
  type MachineDto,
  type SiteDto,
} from '@steelview/shared';
import type { z } from 'zod';
import { ZodPipe } from '../http/zod.pipe';
import { SitesService } from './sites.service';

@Controller('v1/sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Post()
  @HttpCode(201)
  create(@Body(new ZodPipe(createSiteRequest)) body: CreateSiteRequest): Promise<SiteDto> {
    return this.sites.createSite(body);
  }

  @Get(':site')
  async get(
    @Param('site', new ZodPipe(siteId)) site: string,
  ): Promise<SiteDto & { machines: MachineDto[] }> {
    const dto = await this.sites.getSite(site);
    return { ...dto, machines: await this.sites.listMachines(site) };
  }

  @Post(':site/machines')
  @HttpCode(201)
  async registerMachines(
    @Param('site', new ZodPipe(siteId)) site: string,
    @Body(new ZodPipe(registerMachinesRequest)) body: z.output<typeof registerMachinesRequest>,
  ): Promise<{ machines: MachineDto[] }> {
    return { machines: await this.sites.registerMachines(site, body.machines) };
  }

  @Get(':site/machines')
  async listMachines(
    @Param('site', new ZodPipe(siteId)) site: string,
  ): Promise<{ machines: MachineDto[] }> {
    return { machines: await this.sites.listMachines(site) };
  }
}
