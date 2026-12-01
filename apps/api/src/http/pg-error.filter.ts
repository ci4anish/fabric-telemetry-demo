import { ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { FastifyReply } from 'fastify';
import { pgCode } from './errors';

/**
 * Postgres errors that mean "this request is invalid", not "the server failed" (QA P1-5): they
 * become 4xx with a code instead of a 500. Everything else goes to Nest's default handling.
 */
const MAPPED: Record<string, { status: number; code: string; message: string }> = {
  '22003': {
    status: 422,
    code: 'VALUE_OUT_OF_RANGE',
    message: 'a number is out of range for its column',
  },
  '23514': {
    status: 422,
    code: 'CHECK_VIOLATION',
    message: 'a value breaks a rule of the data model',
  },
  '23503': {
    status: 422,
    code: 'UNKNOWN_REFERENCE',
    message: 'the request refers to something that does not exist (e.g. an unknown site)',
  },
  '23505': { status: 409, code: 'ALREADY_EXISTS', message: 'this already exists' },
  '22P05': {
    status: 400,
    code: 'INVALID_TEXT',
    message: 'text contains a character that cannot be stored',
  },
  '22021': { status: 400, code: 'INVALID_TEXT', message: 'text contains an invalid byte sequence' },
  '22P02': {
    status: 400,
    code: 'INVALID_VALUE',
    message: 'a value has the wrong form for its column',
  },
  '22001': { status: 400, code: 'VALUE_TOO_LONG', message: 'a text value is too long' },
  '22007': { status: 400, code: 'INVALID_DATETIME', message: 'a timestamp is not valid' },
  '22008': { status: 400, code: 'INVALID_DATETIME', message: 'a timestamp is out of range' },
};

@Catch()
export class PgErrorFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('PgErrorFilter');

  override catch(exception: unknown, host: ArgumentsHost): void {
    const code = exception instanceof HttpException ? undefined : pgCode(exception);
    const mapped = code ? MAPPED[code] : undefined;
    if (!mapped || host.getType() !== 'http') {
      super.catch(exception, host);
      return;
    }
    this.logger.warn(
      `${code} mapped to ${mapped.status}: ${exception instanceof Error ? exception.message.split('\n')[0] : ''}`,
    );
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    void reply.status(mapped.status).send({
      statusCode: mapped.status,
      code: mapped.code,
      message: mapped.message,
      sqlstate: code,
    });
  }
}
