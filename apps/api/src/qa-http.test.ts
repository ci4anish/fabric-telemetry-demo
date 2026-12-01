import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpGet, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SitesService } from './sites/sites.service';
import { IMMUTABLE, REVALIDATE, cacheHeaders } from './static';
import { api, createTestApp, type TestApp } from './test/app';

describe('QA P2-14, P2-15: site ids and content types', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('P2-14: site ids have 64 random bits, and a collision takes a fresh id instead of a 500', async () => {
    const first = await http.post('/v1/sites', { scenario: 'test' });
    expect(first.body.site_id).toMatch(/^run-[0-9a-f]{16}$/);
    const sites = t.app.get(SitesService);
    const real = sites.newSiteId.bind(sites);
    const spy = vi
      .spyOn(sites, 'newSiteId')
      .mockReturnValueOnce(first.body.site_id)
      .mockImplementation(real);
    const second = await http.post('/v1/sites', { scenario: 'test' });
    expect(second.status).toBe(201);
    expect(second.body.site_id).not.toBe(first.body.site_id);
    expect(spy).toHaveBeenCalledTimes(2);
    // a generator that only ever collides ends in a 409, still not a 500
    spy.mockReset().mockReturnValue(first.body.site_id);
    const stuck = await http.post('/v1/sites', { scenario: 'test' });
    expect(stuck.status).toBe(409);
    expect(stuck.body.code).toBe('SITE_ID_COLLISION');
    spy.mockRestore();
  });

  it('P2-15: a form-encoded or text body is a 415 and creates nothing; JSON works', async () => {
    for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data']) {
      const res = await t.app.inject({
        method: 'POST',
        url: '/v1/sites',
        payload: 'scenario=test',
        headers: { 'content-type': type },
      });
      expect(res.statusCode, type).toBe(415);
      expect(res.json().code).toBe('UNSUPPORTED_MEDIA_TYPE');
    }
    const json = await t.app.inject({
      method: 'POST',
      url: '/v1/sites',
      payload: JSON.stringify({ scenario: 'test' }),
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
    expect(json.statusCode).toBe(201);
  });
});

describe('QA P2-16: static files', () => {
  let t: TestApp;
  const dist = mkdtempSync(path.join(tmpdir(), 'sv-web-'));
  beforeAll(async () => {
    mkdirSync(path.join(dist, 'assets'));
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Steelview</title>');
    writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
    t = await createTestApp('2026-03-02T10:00:00Z', { webDist: dist });
  });
  afterAll(async () => {
    await t.close();
    rmSync(dist, { recursive: true, force: true });
  });

  const get = (url: string) => t.app.inject({ method: 'GET', url });

  it('hashed assets are immutable for a year; index.html and SPA routes are revalidated', async () => {
    const asset = await get('/assets/index-abc123.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe(IMMUTABLE);
    for (const url of ['/', '/index.html', '/sites/run-0123456789abcdef']) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type'], url).toMatch(/text\/html/);
      expect(res.headers['cache-control'], url).toBe(REVALIDATE);
    }
  });

  it('a missing asset or API route is a 404, not index.html', async () => {
    for (const url of ['/assets/index-old999.js', '/v1/nothing']) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.headers['content-type'], url).toMatch(/json/);
    }
  });
});

describe('cache headers work with either @fastify/static setHeaders target', () => {
  it('sets cache-control on a raw response (v8) and on a Fastify reply (v10)', () => {
    const raw: Record<string, string> = {};
    cacheHeaders({ setHeader: (k: string, v: string) => (raw[k] = v) }, '/w/assets/a-1.js');
    expect(raw['cache-control']).toBe(IMMUTABLE);
    const reply: Record<string, string> = {};
    cacheHeaders({ header: (k: string, v: string) => (reply[k] = v) }, '/w/index.html');
    expect(reply['cache-control']).toBe(REVALIDATE);
  });
});

describe('pre-compressed assets, never a compressed live stream', () => {
  let t: TestApp;
  let base: string;
  const dist = mkdtempSync(path.join(tmpdir(), 'sv-web-'));
  const js = `export const rows = ${JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ machine: `cutter-${i}`, state: 'RUNNING' })))};\n`;
  beforeAll(async () => {
    mkdirSync(path.join(dist, 'assets'));
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Steelview</title>');
    writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), js);
    // the same step the web build runs after vite build (an ES module: imported dynamically)
    const { precompress } = await import('../../web/scripts/precompress.mjs');
    expect(precompress(path.join(dist, 'assets')).map((w) => path.basename(w.file))).toEqual([
      'index-abc123.js.br',
      'index-abc123.js.gz',
    ]);
    t = await createTestApp('2026-03-02T10:00:00Z', { webDist: dist });
    await t.app.listen(0, '127.0.0.1');
    base = await t.app.getUrl();
  });
  afterAll(async () => {
    await t.close();
    rmSync(dist, { recursive: true, force: true });
  });

  const asset = (encoding?: string) =>
    t.app.inject({
      method: 'GET',
      url: '/assets/index-abc123.js',
      headers: encoding ? { 'accept-encoding': encoding } : {},
    });

  it('/assets/*.js with accept-encoding: br comes back brotli, typed as JavaScript, cacheable per encoding', async () => {
    const res = await asset('br, gzip');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe(IMMUTABLE);
    expect(res.headers.vary).toMatch(/accept-encoding/i);
    expect(brotliDecompressSync(res.rawPayload).toString()).toBe(js);
    expect(res.rawPayload.length).toBeLessThan(js.length / 4);
  });

  it('gzip-only clients get gzip, clients without accept-encoding get the plain file', async () => {
    const gz = await asset('gzip');
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.rawPayload).toString()).toBe(js);
    const plain = await asset();
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body).toBe(js);
    expect(plain.headers.vary).toMatch(/accept-encoding/i);
  });

  it('the SSE stream is never encoded, even when the client accepts every encoding', async () => {
    const site = (
      await t.app.inject({ method: 'POST', url: '/v1/sites', payload: { scenario: 'test' } })
    ).json().site_id as string;
    const { headers, first } = await new Promise<{
      headers: IncomingHttpHeaders;
      first: string;
    }>((resolve, reject) => {
      const req = httpGet(
        `${base}/v1/sites/${site}/stream`,
        { headers: { accept: 'text/event-stream', 'accept-encoding': 'br, gzip, deflate, *' } },
        (res) => {
          let text = '';
          res.on('data', (chunk: Buffer) => {
            text += chunk.toString('utf8');
            // the first full event (the snapshot) is enough
            if (!/^(event|data):/m.test(text) || !text.includes('\n\n', text.search(/^data:/m)))
              return;
            resolve({ headers: res.headers, first: text });
            req.destroy();
          });
        },
      );
      req.on('error', reject);
      setTimeout(() => reject(new Error('no SSE data within 5 s')), 5000);
    });
    expect(headers['content-type']).toMatch(/text\/event-stream/);
    expect(headers['content-encoding']).toBeUndefined();
    // plain SSE text arrives at once, not a compressed block held back until it fills
    expect(first).toMatch(/^data: \{/m);
  });
});
