import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { businessId, createJobRequest, siteQuerySchema, type JobDto } from '@steelview/shared';
import type { z } from 'zod';
import { ZodPipe } from '../http/zod.pipe';
import { JobsService } from './jobs.service';

@Controller('v1/jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Post()
  @HttpCode(201)
  create(
    @Body(new ZodPipe(createJobRequest)) body: z.output<typeof createJobRequest>,
  ): Promise<JobDto> {
    return this.jobs.create(body);
  }

  @Get(':id')
  get(
    @Param('id', new ZodPipe(businessId)) id: string,
    @Query(new ZodPipe(siteQuerySchema)) q: z.output<typeof siteQuerySchema>,
  ): Promise<JobDto> {
    return this.jobs.get(q.site, id);
  }
}
