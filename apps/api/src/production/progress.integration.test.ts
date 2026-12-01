import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { briefEnvelopes, ingest, scan, shopSite } from '../test/fixtures';

describe('confirmations and job progress (step 4.4)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T08:59:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  const progress = async (site: string) =>
    (await http.get(`/v1/jobs/J-100/progress?site=${site}`)).body;

  it('PRD 8.3: brief fixture counts 42 on op 10, Ivan confirms 40 → 11.4 % confirmed, 12.0 % estimate', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T08:59:00Z');
    const s = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    t.clock.set('2026-03-02T10:07:30Z');
    await ingest(http, briefEnvelopes(site));

    let p = await progress(site);
    expect(p).toMatchObject({ confirmed_pct: '0.0', estimate_pct: '12.0' });
    expect(p.operations[0]).toMatchObject({
      op_no: 10,
      counted_pcs: 42,
      confirmed_good_pcs: 0,
      possibly_incomplete: false,
    });

    const op10 = s.body.session.operation_id;
    const c = await http.post('/v1/operation-confirmations', {
      site_id: site,
      operation_id: op10,
      good_pcs: 40,
      rejected_pcs: 2,
      session_id: s.body.session.session_id,
      confirmed_by: 'ivan',
    });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({
      good_pcs: 40,
      rejected_pcs: 2,
      confirmed_at: '2026-03-02T10:07:30.000Z',
    });
    p = await progress(site);
    expect(p).toMatchObject({ confirmed_pct: '11.4', estimate_pct: '12.0' });
    expect(p.operations[0]).toMatchObject({
      confirmed_good_pcs: 40,
      confirmed_rejected_pcs: 2,
      counted_pcs: 42,
    });

    // the reconciliation list shows how much has been confirmed for the related operation
  });

  it('confirmations add up; a negative row corrects with a reason; the total never goes below 0', async () => {
    const site = await shopSite(http);
    const job = (await http.get(`/v1/jobs/J-100?site=${site}`)).body;
    const op10 = job.operations[0].operation_id;
    const confirm = (good: number, extra: Record<string, unknown> = {}) =>
      http.post('/v1/operation-confirmations', {
        site_id: site,
        operation_id: op10,
        good_pcs: good,
        confirmed_by: 'ivan',
        ...extra,
      });
    expect((await confirm(40)).status).toBe(201);
    expect((await confirm(10, { confirmed_by: 'petro' })).status).toBe(201);
    expect((await progress(site)).operations[0].confirmed_good_pcs).toBe(50);
    expect((await confirm(-5)).status).toBe(400); // a correction needs a reason
    expect((await confirm(-5, { reason: 'five were scrap' })).status).toBe(201);
    expect((await progress(site)).operations[0].confirmed_good_pcs).toBe(45);
    expect((await confirm(-46, { reason: 'too much' })).body.code).toBe('NEGATIVE_CONFIRMED_TOTAL');
    expect((await confirm(0)).status).toBe(400);
    await expect(
      pool.query('UPDATE operation_confirmations SET good_pcs = 1 WHERE site_id = $1', [site]),
    ).rejects.toThrow(/insert-only/);
  });

  it('the estimate never reaches 100 % without confirmations', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T08:59:00Z');
    await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    await scan(http, site, 'welder-01', 'J-100', 20, 'petro');
    await scan(http, site, 'paint-01', 'J-100', 30, 'ivan');
    t.clock.set('2026-03-02T09:06:00Z');
    const events = ['cutter-01', 'welder-01', 'paint-01'].flatMap((m, i) =>
      [0, 500].map((v, k) => ({
        event_id: crypto.randomUUID(),
        schema_version: 1,
        site_id: site,
        machine_id: m,
        adapter_instance_id: `gw-${i}:boot-1`,
        source_sequence: k + 1,
        observed_at: k === 0 ? '2026-03-02T09:00:00Z' : '2026-03-02T09:00:20Z',
        signal: 'parts_count',
        value: v,
        unit: 'count',
        quality: 'good',
        mapping_version: 'map-1',
      })),
    );
    await ingest(http, events);
    const p = await progress(site);
    expect(p.operations.map((o: { counted_pcs: number }) => o.counted_pcs)).toEqual([
      500, 500, 500,
    ]);
    expect(p).toMatchObject({ confirmed_pct: '0.0', estimate_pct: '99.0' });
  });

  it('"possibly incomplete" while the session’s machine is stale, gone once fresh data arrives', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T08:59:00Z');
    await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    const all = briefEnvelopes(site);
    // up to 09:32 delivered (the counter's 2 included, PRD 10.4); the gateway buffers the rest
    const delivered = all.filter((e) => e.observed_at <= '2026-03-02T09:32:00.000Z');
    t.clock.set('2026-03-02T09:32:05Z');
    await ingest(http, delivered);
    t.clock.set('2026-03-02T09:40:00Z');
    let op = (await progress(site)).operations[0];
    expect(op).toMatchObject({
      counted_pcs: 42,
      possibly_incomplete: true,
      stale_machines: ['cutter-01'],
    });
    t.clock.set('2026-03-02T10:07:25Z');
    await ingest(http, all);
    op = (await progress(site)).operations[0];
    expect(op).toMatchObject({ counted_pcs: 42, possibly_incomplete: false, stale_machines: [] });
  });

  it('reconciliation items show the related operation’s confirmed total', async () => {
    const site = await shopSite(http);
    t.clock.set('2026-03-02T08:59:00Z');
    const s = await scan(http, site, 'cutter-01', 'J-100', 10, 'ivan');
    t.clock.set('2026-03-02T09:10:00Z');
    await ingest(http, [
      {
        ...briefEnvelopes(site)[0]!,
        signal: 'parts_count',
        unit: 'count',
        value: 0,
        observed_at: '2026-03-02T08:58:00Z',
      },
      {
        ...briefEnvelopes(site)[0]!,
        signal: 'parts_count',
        unit: 'count',
        value: 3,
        observed_at: '2026-03-02T09:00:00Z',
      },
    ]);
    await http.post('/v1/operation-confirmations', {
      site_id: site,
      operation_id: s.body.session.operation_id,
      good_pcs: 2,
      confirmed_by: 'ivan',
    });
    const rec = (await http.get(`/v1/sites/${site}/reconciliation`)).body;
    // 08:58 → 09:00 straddles the 08:59 open and has 2 minutes of silence: both flags, one operation
    expect(
      rec.items.map((i: Record<string, unknown>) => [i.kind, i.parts, i.confirmed_so_far_pcs]),
    ).toEqual([
      ['gap', 3, 2],
      ['session_boundary', 3, 2],
    ]);
  });
});
