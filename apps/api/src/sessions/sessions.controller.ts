import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import {
  siteId,
  closeSessionRequest,
  openSessionRequest,
  registerOperatorsRequest,
  type OpenSessionRequest,
  type OpenSessionResponse,
  type SessionDto,
} from '@steelview/shared';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { ZodPipe } from '../http/zod.pipe';
import { SessionsService } from './sessions.service';

@Controller('v1')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Post('sites/:site/operators')
  @HttpCode(201)
  async registerOperators(
    @Param('site', new ZodPipe(siteId)) site: string,
    @Body(new ZodPipe(registerOperatorsRequest)) body: z.output<typeof registerOperatorsRequest>,
  ) {
    return { operators: await this.sessions.registerOperators(site, body.operators) };
  }

  /** 201 with a new session (and the auto-closed one), or 200 with the already open one. */
  @Post('sessions')
  async open(
    @Body(new ZodPipe(openSessionRequest)) body: OpenSessionRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<OpenSessionResponse> {
    const { created, body: res } = await this.sessions.open(body);
    reply.status(created ? 201 : 200);
    return res;
  }

  @Post('sessions/:id/close')
  @HttpCode(200)
  close(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(closeSessionRequest)) body: z.output<typeof closeSessionRequest>,
  ): Promise<{ session: SessionDto; already_closed: boolean }> {
    return this.sessions.close(id, body.closed_by, body.close_reason);
  }

  @Get('sessions/:id')
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<SessionDto> {
    return this.sessions.get(id);
  }
}
