import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';

const WITH_BODY = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The API reads JSON only (QA P2-15): a form-encoded or text body is a 415, so a browser form on
 * another site cannot create sites or post commands. An empty body needs no content type.
 */
export function jsonBodiesOnly(request: FastifyRequest, reply: FastifyReply, done: () => void) {
  const length = request.headers['content-length'];
  const hasBody =
    request.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
  if (!WITH_BODY.has(request.method) || !hasBody) return done();
  const mime = (request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (mime === 'application/json') return done();
  void reply.code(415).send({
    statusCode: 415,
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'send the body as application/json',
  });
}

/** One adapter config for the app and the tests: a 2000-event ingest batch is well under 8 MB. */
export const createAdapter = () => {
  const adapter = new FastifyAdapter({ bodyLimit: 8 * 1024 * 1024 });
  adapter.getInstance().addHook('onRequest', jsonBodiesOnly);
  return adapter;
};
