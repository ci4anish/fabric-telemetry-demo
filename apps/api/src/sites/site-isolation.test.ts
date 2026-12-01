import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { api, createTestApp, type TestApp } from '../test/app';
import { counter, J100, OPERATORS, P7, scan, stockCmd } from '../test/fixtures';

/**
 * Step 1.2: two sites created in parallel with the same business ids stay fully separate.
 * The test grows with each phase (events in 2, sessions in 4, stock in 6).
 */
describe('site isolation (step 1.2)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  let a: string;
  let b: string;
  const MACHINES = [
    { machine_id: 'cutter-01', name: 'Cutter A', max_parts_per_minute: null },
    { machine_id: 'welder-01', name: 'Welder A', max_parts_per_minute: null },
  ];

  beforeAll(async () => {
    t = await createTestApp('2026-03-02T09:00:00Z');
    http = api(t);
    const [sa, sb] = await Promise.all([
      http.post('/v1/sites', { scenario: 'brief_fixture' }),
      http.post('/v1/sites', { scenario: 'normal_shift' }),
    ]);
    a = sa.body.site_id;
    b = sb.body.site_id;
    await Promise.all([
      http.post(`/v1/sites/${a}/machines`, { machines: MACHINES }),
      http.post(`/v1/sites/${b}/machines`, {
        machines: [{ ...MACHINES[0], name: 'Cutter B', max_parts_per_minute: 10 }],
      }),
    ]);
  });
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  it('keeps each site’s scenario, created_at and machines apart', async () => {
    const [ra, rb] = await Promise.all([http.get(`/v1/sites/${a}`), http.get(`/v1/sites/${b}`)]);
    expect(ra.body).toMatchObject({
      scenario: 'brief_fixture',
      created_at: '2026-03-02T09:00:00.000Z',
    });
    expect(rb.body).toMatchObject({ scenario: 'normal_shift' });
    expect(ra.body.machines.map((m: { name: string }) => m.name)).toEqual(['Cutter A', 'Welder A']);
    expect(rb.body.machines).toMatchObject([
      { machine_id: 'cutter-01', name: 'Cutter B', max_parts_per_minute: 10 },
    ]);
  });

  it('keeps events and ingest receipts apart for the same machine id', async () => {
    const [ia, ib] = await Promise.all([
      http.post('/v1/ingest', {
        events: [
          counter(a, '2026-03-02T08:59:00Z', 0, 1),
          counter(a, '2026-03-02T08:59:30Z', 5, 2),
        ],
      }),
      http.post('/v1/ingest', { events: [counter(b, '2026-03-02T08:59:00Z', 0, 1)] }),
    ]);
    expect(ia.body.counts.accepted).toBe(2);
    expect(ib.body.counts.accepted).toBe(1);
    const rows = await pool.query(
      "SELECT site_id, count(*)::int AS n FROM telemetry_events WHERE site_id = ANY($1) AND machine_id = 'cutter-01' GROUP BY site_id",
      [[a, b]],
    );
    expect(Object.fromEntries(rows.rows.map((r) => [r.site_id, r.n]))).toEqual({ [a]: 2, [b]: 1 });
    // an event addressed to a machine that exists only on the other site is quarantined
    const cross = await http.post('/v1/ingest', {
      events: [counter(b, '2026-03-02T08:59:40Z', 1, 3, 'welder-01')],
    });
    expect(cross.body.results[0]).toMatchObject({
      status: 'quarantined',
      reason: 'unknown_machine',
    });
  });

  it('keeps jobs, operators and sessions apart for the same ids', async () => {
    for (const site of [a, b]) {
      expect(
        (await http.post(`/v1/sites/${site}/operators`, { operators: OPERATORS })).status,
      ).toBe(201);
      expect((await http.post('/v1/jobs', J100(site))).status).toBe(201);
    }
    const [sa, sb] = await Promise.all([
      scan(http, a, 'cutter-01', 'J-100', 10, 'ivan'),
      scan(http, b, 'cutter-01', 'J-100', 10, 'petro'),
    ]);
    expect(sa.status).toBe(201);
    expect(sb.status).toBe(201);
    expect(sb.body.closed_previous).toBeNull(); // site a's open session on cutter-01 is not b's
    expect(sa.body.session.operation_id).not.toBe(sb.body.session.operation_id);
    const rows = await pool.query(
      'SELECT site_id, operator_id FROM sessions WHERE site_id = ANY($1) ORDER BY operator_id',
      [[a, b]],
    );
    expect(rows.rows).toEqual([
      { site_id: a, operator_id: 'ivan' },
      { site_id: b, operator_id: 'petro' },
    ]);
  });

  it('keeps materials, lots, idempotency keys and stock movements apart for the same ids', async () => {
    for (const site of [a, b]) {
      const m = await http.post(`/v1/sites/${site}/materials`, {
        materials: [{ material_id: 'S355', grade: 'S355JR', density_kg_per_m3: '7850' }],
      });
      expect(m.status).toBe(201);
    }
    // the same readable idempotency key and lot id on both sites, in parallel
    const [ra, rb] = await Promise.all([
      stockCmd(http, 'receive', 'receive-P-7', P7(a)),
      stockCmd(http, 'receive', 'receive-P-7', P7(b, { thickness_mm: '8' })),
    ]);
    expect([ra.status, rb.status]).toEqual([201, 201]);
    expect(ra.body.command_id).not.toBe(rb.body.command_id);
    await stockCmd(http, 'reserve', 'reserve-P-7', { site_id: a, lot: 'P-7', job: 'J-100' });
    const [la, lb] = await Promise.all([
      http.get(`/v1/stock/lots/P-7?site=${a}`),
      http.get(`/v1/stock/lots/P-7?site=${b}`),
    ]);
    expect(la.body.balance).toMatchObject({
      reserved_pcs: 1,
      available_pcs: 0,
      on_hand_kg: '353.250',
    });
    expect(lb.body.balance).toMatchObject({
      reserved_pcs: 0,
      available_pcs: 1,
      on_hand_kg: '282.600',
    });
  });
});
