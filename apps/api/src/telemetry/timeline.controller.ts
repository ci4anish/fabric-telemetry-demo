import { BadRequestException, Controller, Get, Param, Query } from '@nestjs/common';
import { businessId, timelineQuerySchema, type TimelineDto } from '@steelview/shared';
import type { z } from 'zod';
import { ZodPipe } from '../http/zod.pipe';
import { TimelineService } from './timeline.service';

@Controller('v1/machines')
export class TimelineController {
  constructor(private readonly timelines: TimelineService) {}

  /** GET /v1/machines/:id/timeline?site=…&from=…&to=… (range [from, to)). */
  @Get(':id/timeline')
  timeline(
    @Param('id', new ZodPipe(businessId)) machineId: string,
    @Query(new ZodPipe(timelineQuerySchema)) q: z.output<typeof timelineQuerySchema>,
  ): Promise<TimelineDto> {
    if (q.from && q.to && Date.parse(q.from) >= Date.parse(q.to)) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'EMPTY_RANGE',
        message: '`from` must be before `to`',
      });
    }
    return this.timelines.timeline(q.site, machineId, q.from, q.to);
  }
}
