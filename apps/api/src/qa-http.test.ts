import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
