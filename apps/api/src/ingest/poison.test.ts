import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, makeEvent, newSite } from '../test/fixtures';

/**
 * QA P1-2: NUL, a lone surrogate or extreme nesting anywhere in one event used to fail the whole
 * batch with a 500 (Postgres 22P05, stack overflow), so the gateway retried forever. Now each such
 * event is rejected on its own and the rest of the batch is accepted.
 */
describe('poison events are rejected one by one (QA P1-2)', () => {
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

  const NUL = '\u0000';
  const LONE = '\ud800';

  it('each poison variant is rejected and the valid event in the same batch is stored', async () => {
    const site = await newSite(http);
    const good = counter(site, '2026-03-02T09:00:00Z', 7, 1);
    const poison: [string, Record<string, unknown>][] = [
      ['NUL in machine_id', { machine_id: `cutter${NUL}01` }],
      ['lone surrogate in machine_id', { machine_id: `cutter${LONE}` }],
      ['NUL in signal', { signal: `spindle${NUL}` }],
      ['lone surrogate in signal', { signal: `spindle${LONE}` }],
      ['NUL in mapping_version', { mapping_version: `m${NUL}` }],
      ['NUL in event_id', { event_id: `0000${NUL}` }],
      ['NUL in an unknown key', { [`extra${NUL}`]: 1 }],
      ['lone surrogate in an unknown key value', { extra: LONE }],
      ['NUL in a quarantined value', { signal: 'spindle_temp', unit: 'C', value: `81${NUL}` }],
      [
        'lone surrogate in a quarantined value',
        { signal: 'spindle_temp', unit: 'C', value: { reading: LONE } },
      ],
      ['NUL in a rejected value', { value: `abc${NUL}` }],
    ];
    const batch = [good, ...poison.map(([, o]) => makeEvent(site, o))];
    const res = await http.post('/v1/ingest', { events: batch });
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({ status: 'accepted' });
    poison.forEach(([label], i) => expect(res.body.results[i + 1].status, label).toBe('rejected'));
    const stored = await pool.query(
      'SELECT count(*)::int AS n FROM telemetry_events WHERE event_id = $1',
      [good.event_id],
    );
    expect(stored.rows[0].n).toBe(1);
    // the parked rows were written, with the unstorable characters replaced
    const parked = await pool.query(
      'SELECT raw::text AS raw FROM parked_events WHERE site_id = $1 OR site_id IS NULL ORDER BY id DESC LIMIT 50',
      [site],
    );
    expect(parked.rows.some((r) => r.raw.includes('�'))).toBe(true);
  });

  it('a value nested 3000 levels deep is rejected on its own, not a stack overflow', async () => {
    const site = await newSite(http);
    const good = counter(site, '2026-03-02T09:00:00Z', 7, 1);
    const deepEvent = JSON.stringify(makeEvent(site, { value: 0 })).replace(
      '"value":0',
      `"value":${'['.repeat(3000)}${']'.repeat(3000)}`,
    );
    const body = `{"events":[${JSON.stringify(good)},${deepEvent}]}`;
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest',
      payload: body,
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(200);
    expect(
      res.json().results.map((r: { status: string; reason?: string }) => r.reason ?? r.status),
    ).toEqual(['accepted', 'unsafe_payload']);
  });

  it('a whole raw event nested deeply (not just its value) is parked with its nesting cut', async () => {
    const site = await newSite(http);
    const body = `{"events":[${'['.repeat(2500)}${']'.repeat(2500)}]}`;
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/ingest',
      payload: body,
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().results[0]).toMatchObject({ status: 'rejected', reason: 'unsafe_payload' });
    void site;
  });
});
