import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ingestRequestSchema, type IngestResponse } from '@steelview/shared';
import type { z } from 'zod';
import { ZodPipe } from '../http/zod.pipe';
import { IngestService } from './ingest.service';

@Controller('v1/ingest')
export class IngestController {
  constructor(private readonly ingest: IngestService) {}

  /**
   * 200 with one status per event, sent only after COMMIT. A 400 means the batch itself is not a
   * batch (no `events` array); a 5xx or timeout means "resend", which dedup absorbs.
   */
  @Post()
  @HttpCode(200)
  post(
    @Body(new ZodPipe(ingestRequestSchema)) body: z.output<typeof ingestRequestSchema>,
  ): Promise<IngestResponse> {
    return this.ingest.ingest(body.events);
  }
}
