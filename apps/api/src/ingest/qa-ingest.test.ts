import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, ingest, makeEvent, newSite } from '../test/fixtures';

describe('QA P2: ingest edge cases', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:30:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  const parkedRows = async (eventId: string) =>
    (
      await pool.query('SELECT count(*)::int AS n FROM parked_events WHERE event_id = $1', [
        eventId,
      ])
    ).rows[0].n as number;

  it('P2-6: a stored event_id resent with a bad value or an unknown machine is a conflict and parks nothing', async () => {
    const site = await newSite(http);
    const original = counter(site, '2026-03-02T09:00:00Z', 3, 1);
    expect((await ingest(http, [original])).results[0]!.status).toBe('accepted');

    const badValue = { ...original, value: 'abc' };
    const unknownMachine = { ...original, machine_id: 'ghost-99' };
    const unknownSignal = { ...original, signal: 'spindle_temp', unit: 'C', value: 81.5 };
    const res = await ingest(http, [badValue, unknownMachine, unknownSignal]);
    expect(res.results.map((r) => r.status)).toEqual(['conflict', 'conflict', 'conflict']);
    expect(await parkedRows(original.event_id)).toBe(0);
  });

  it('P2-6: inside one batch, a bad copy after the valid one is a conflict too', async () => {
    const site = await newSite(http);
    const original = counter(site, '2026-03-02T09:00:00Z', 3, 1);
    const res = await ingest(http, [original, { ...original, value: -1 }]);
    expect(res.results.map((r) => r.status)).toEqual(['accepted', 'conflict']);
    expect(await parkedRows(original.event_id)).toBe(0);
  });

  it('P2-6: a bad event whose id is not stored is still rejected and parked', async () => {
    const site = await newSite(http);
    const bad = makeEvent(site, { value: 'abc' });
    expect((await ingest(http, [bad])).results[0]!.status).toBe('rejected');
    expect(await parkedRows(bad.event_id)).toBe(1);
  });

  it('P2-13: observed_at finer than 1 ms is rejected; 1 ms precision is accepted', async () => {
    const site = await newSite(http);
    const fine = counter(site, '2026-03-02T09:00:00.0001Z', 1, 1);
    const finer = counter(site, '2026-03-02T09:00:00.123456789Z', 1, 2);
    const ms = counter(site, '2026-03-02T09:00:00.123Z', 1, 3);
    const res = await ingest(http, [fine, finer, ms]);
    expect(res.results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'accepted']);
  });
});
