import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  businessId,
  confirmOperationRequest,
  siteQuerySchema,
  type JobProgressDto,
  type OperationConfirmationDto,
} from '@steelview/shared';
import type { z } from 'zod';
import { ZodPipe } from '../http/zod.pipe';
import { ConfirmationsService } from './confirmations.service';
import { ProductionService } from './production.service';

@Controller('v1')
export class ProgressController {
  constructor(
    private readonly production: ProductionService,
    private readonly confirmations: ConfirmationsService,
  ) {}

  @Get('jobs/:id/progress')
  progress(
    @Param('id', new ZodPipe(businessId)) id: string,
    @Query(new ZodPipe(siteQuerySchema)) q: z.output<typeof siteQuerySchema>,
  ): Promise<JobProgressDto> {
    return this.production.jobProgress(q.site, id);
  }

  /** The only human write (PRD 4.3, 8.2): additive; a negative row corrects. */
  @Post('operation-confirmations')
  @HttpCode(201)
  confirm(
    @Body(new ZodPipe(confirmOperationRequest)) body: z.output<typeof confirmOperationRequest>,
  ): Promise<OperationConfirmationDto> {
    return this.confirmations.confirm(body);
  }
}
