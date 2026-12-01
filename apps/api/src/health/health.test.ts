import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test/app';

describe('GET /healthz', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z');
  });
  afterAll(() => t.close());

  it('answers 200 after a round trip to the database', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', db: 'ok' });
  });

  it('reads time from the injected clock, which the test controls', async () => {
    t.clock.advance(35 * 60_000);
    const res = await t.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.json().now).toBe('2026-03-02T09:35:00.000Z');
  });
});
