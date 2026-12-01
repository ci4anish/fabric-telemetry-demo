import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

/**
 * Serves the built web app from the same origin as the API. Unknown non-API GET routes fall back to
 * index.html so client-side routes such as /sites/<id> survive a reload.
 */
export async function serveWeb(
  app: NestFastifyApplication,
  webDist: string | undefined,
): Promise<void> {
  const root = path.resolve(webDist ?? path.join(__dirname, '../../web/dist'));
  if (!existsSync(path.join(root, 'index.html'))) {
    return;
  }
  const fastify = app.getHttpAdapter().getInstance();
  await fastify.register(fastifyStatic, { root, wildcard: false });
  // Nest owns the not-found handler, so the SPA fallback is a wildcard GET route; Fastify prefers
  // the static file routes and Nest's API routes over it.
  fastify.get('/*', (request, reply) => {
    if (request.url.startsWith('/v1/')) {
      return reply
        .code(404)
        .send({ statusCode: 404, error: 'Not Found', message: `GET ${request.url}` });
    }
    return reply.type('text/html').sendFile('index.html');
  });
}
