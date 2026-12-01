import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

/** Vite puts content-hashed files under /assets: they never change, so they are cached for good. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';
/** index.html names the current hashes: always revalidated, so a deploy is picked up at once. */
export const REVALIDATE = 'no-cache';

const cacheHeaders = (
  res: { setHeader(name: string, value: string): unknown },
  filePath: string,
) => {
  const hashed = filePath.split(path.sep).includes('assets');
  res.setHeader('cache-control', hashed ? IMMUTABLE : REVALIDATE);
};

/**
 * Serves the built web app from the same origin as the API. Unknown non-API GET routes fall back to
 * index.html so client-side routes such as /sites/<id> survive a reload; a missing /assets file is
 * a 404, never index.html served as JavaScript (QA P2-16).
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
  await fastify.register(fastifyStatic, {
    root,
    wildcard: false,
    cacheControl: false,
    setHeaders: cacheHeaders,
  });
  // Nest owns the not-found handler, so the SPA fallback is a wildcard GET route; Fastify prefers
  // the static file routes and Nest's API routes over it.
  fastify.get('/*', (request, reply) => {
    if (request.url.startsWith('/v1/') || request.url.startsWith('/assets/')) {
      return reply
        .code(404)
        .send({ statusCode: 404, error: 'Not Found', message: `GET ${request.url}` });
    }
    return reply.header('cache-control', REVALIDATE).type('text/html').sendFile('index.html');
  });
}
