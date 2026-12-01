import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

/** Vite puts content-hashed files under /assets: they never change, so they are cached for good. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';
/** index.html names the current hashes: always revalidated, so a deploy is picked up at once. */
export const REVALIDATE = 'no-cache';

type HeaderTarget =
  | { setHeader(name: string, value: string): unknown }
  | { header(name: string, value: string): unknown };

/**
 * `setHeaders` gets the raw response in @fastify/static 8 and the Fastify reply in 10; both work,
 * so a resolution change in an image can never turn every page into a 500.
 */
export const cacheHeaders = (res: HeaderTarget, filePath: string) => {
  const hashed = filePath.split(path.sep).includes('assets');
  const set = (name: string, value: string) =>
    'setHeader' in res ? res.setHeader(name, value) : res.header(name, value);
  set('cache-control', hashed ? IMMUTABLE : REVALIDATE);
  // assets exist as plain, .br and .gz: a cache must keep them apart (@fastify/static 8 does not
  // add this itself)
  if (hashed) set('vary', 'accept-encoding');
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
    // the build writes .br and .gz next to each asset (apps/web/scripts/precompress.mjs); nothing
    // is compressed per request, so the live stream (text/event-stream) is never buffered
    preCompressed: true,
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
