import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  businessId,
  siteId,
  consumeRequest,
  holdRequest,
  lotJobRequest,
  receiveRequest,
  registerMaterialsRequest,
  reverseRequest,
  scrapRequest,
  siteQuerySchema,
  transformRequest,
  type LotDto,
  type StockCommandResultDto,
} from '@steelview/shared';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { ZodPipe } from '../http/zod.pipe';
import type { CommandOutcome } from './run-stock-command';
import { StockService } from './stock.service';

const key = (k: string | undefined): string => {
  if (!k || k.length > 200) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'send an Idempotency-Key header (≤ 200 chars)',
    });
  }
  return k;
};

/** 201 with the result; a retry with the same key gets the stored result and `Idempotent-Replay: true`. */
const reply = (res: FastifyReply, out: CommandOutcome): StockCommandResultDto => {
  res.status(out.status);
  if (out.replayed) res.header('Idempotent-Replay', 'true');
  return out.body;
};

@Controller('v1')
export class StockController {
  constructor(private readonly stock: StockService) {}

  @Post('sites/:site/materials')
  @HttpCode(201)
  async materials(
    @Param('site', new ZodPipe(siteId)) site: string,
    @Body(new ZodPipe(registerMaterialsRequest)) body: z.output<typeof registerMaterialsRequest>,
  ) {
    return { materials: await this.stock.registerMaterials(site, body.materials) };
  }

  @Post('stock/receive')
  async receive(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(receiveRequest)) b: z.output<typeof receiveRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.receive(key(k), b));
  }

  @Post('stock/reserve')
  async reserve(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(lotJobRequest)) b: z.output<typeof lotJobRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.reserve(key(k), b));
  }

  @Post('stock/release')
  async release(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(lotJobRequest)) b: z.output<typeof lotJobRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.release(key(k), b));
  }

  @Post('stock/issue')
  async issue(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(lotJobRequest)) b: z.output<typeof lotJobRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.issue(key(k), b));
  }

  @Post('stock/consume')
  async consume(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(consumeRequest)) b: z.output<typeof consumeRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.consume(key(k), b));
  }

  @Post('stock/scrap')
  async scrap(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(scrapRequest)) b: z.output<typeof scrapRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.scrap(key(k), b));
  }

  @Post('stock/hold')
  async hold(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(holdRequest)) b: z.output<typeof holdRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.hold(key(k), b, false));
  }

  @Post('stock/release_hold')
  async releaseHold(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(holdRequest)) b: z.output<typeof holdRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.hold(key(k), b, true));
  }

  @Post('stock/reverse')
  async reverse(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(reverseRequest)) b: z.output<typeof reverseRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.reverse(key(k), b));
  }

  @Post('stock/transform')
  async transform(
    @Headers('idempotency-key') k: string,
    @Body(new ZodPipe(transformRequest)) b: z.output<typeof transformRequest>,
    @Res({ passthrough: true }) r: FastifyReply,
  ) {
    return reply(r, await this.stock.transform(key(k), b));
  }

  @Get('stock/lots')
  async lots(
    @Query(new ZodPipe(siteQuerySchema)) q: z.output<typeof siteQuerySchema>,
  ): Promise<{ lots: LotDto[] }> {
    return { lots: await this.stock.lotsWithBalances(q.site) };
  }

  @Get('stock/lots/:lot')
  lot(
    @Param('lot', new ZodPipe(businessId)) lot: string,
    @Query(new ZodPipe(siteQuerySchema)) q: z.output<typeof siteQuerySchema>,
  ): Promise<LotDto> {
    return this.stock.getLot(q.site, lot);
  }
}
