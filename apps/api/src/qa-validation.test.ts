import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from './test/app';
import { J100, P7, newSite, shopSite, stockCmd, stockSite } from './test/fixtures';

/** QA P1-5: bad input is a 4xx with a reason, never a 500. */
describe('QA P1-5: invalid input is a 4xx, never a 500', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('NUL and other bad characters in path params are a 400', async () => {
    const site = await newSite(http);
    for (const url of [
      `/v1/machines/%00/timeline?site=${site}`,
      `/v1/jobs/%00/progress?site=${site}`,
      `/v1/jobs/%00?site=${site}`,
      `/v1/stock/lots/%00?site=${site}`,
      `/v1/sessions/%00`,
      `/v1/sites/%00x`,
      `/v1/sites/%00x/machines`,
      `/v1/sites/%00x/machine-status`,
      `/v1/sites/%00x/reconciliation`,
      `/v1/sites/%ED%A0%80/machines`,
    ]) {
      const res = await http.get(url);
      expect(res.status, url).toBe(400);
    }
    expect((await http.post('/v1/sites/%00x/operators', { operators: [] })).status).toBe(400);
    expect((await http.post('/v1/sessions/%00/close', {})).status).toBe(400);
  });

  it('int4 overflows are a 400', async () => {
    const site = await shopSite(http);
    const big = 2_147_483_648;
    const job = J100(site);
    for (const body of [
      { ...job, job_id: 'J-big-1', quantity_ordered_pcs: big },
      { ...job, job_id: 'J-big-2', operations: [{ ...job.operations[0]!, planned_qty_pcs: big }] },
      {
        ...job,
        job_id: 'J-big-3',
        operations: [{ ...job.operations[0]!, planned_effort_min: big }],
      },
      { ...job, job_id: 'J-big-4', operations: [{ ...job.operations[0]!, op_no: big }] },
    ]) {
      const res = await http.post('/v1/jobs', body);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
    }
    const machine = await http.post(`/v1/sites/${site}/machines`, {
      machines: [{ machine_id: 'm-big', name: 'Big', max_parts_per_minute: big }],
    });
    expect(machine.status).toBe(400);
    const session = await http.post('/v1/sessions', {
      site_id: site,
      machine_id: 'cutter-01',
      job_id: 'J-100',
      op_no: big,
      operator_id: 'ivan',
    });
    expect(session.status).toBe(400);
  });

  it('decimals that do not fit their numeric(p,s), and zero dimensions or density, are a 400', async () => {
    const site = await stockSite(http);
    for (const [i, over] of [
      { thickness_mm: '1234567890' }, // numeric(10,1): 9 integer digits
      { length_mm: '0' },
      { width_mm: '0.0' },
      { thickness_mm: '10.25' }, // one decimal only
      { price_per_kg: '123456789' },
    ].entries()) {
      const res = await stockCmd(
        http,
        'receive',
        `rcv-${i}`,
        P7(site, { lot_id: `P-${i}`, ...over }),
      );
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
    const density = await http.post(`/v1/sites/${site}/materials`, {
      materials: [{ material_id: 'X', grade: 'X', density_kg_per_m3: '0' }],
    });
    expect(density.status).toBe(400);
    const dense = await http.post(`/v1/sites/${site}/materials`, {
      materials: [{ material_id: 'Y', grade: 'Y', density_kg_per_m3: '12345678' }],
    });
    expect(dense.status).toBe(400);
  });

  it('a plate whose computed mass or value overflows its column is a 422, not a 500', async () => {
    const site = await stockSite(http);
    const res = await stockCmd(
      http,
      'receive',
      'rcv-huge',
      P7(site, { thickness_mm: '999999999', length_mm: '999999999', width_mm: '999999999' }),
    );
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VALUE_OUT_OF_RANGE');
  });

  it('timestamps before 1970 or after 9999 are a 400', async () => {
    const site = await shopSite(http);
    for (const due_at of [
      '1969-12-31T23:59:59Z',
      '9999-12-31T23:00:00-05:00',
      '0000-01-01T00:00:00Z',
    ]) {
      const res = await http.post('/v1/jobs', { ...J100(site), job_id: 'J-time', due_at });
      expect(res.status, due_at).toBe(400);
    }
    const ok = await http.post('/v1/jobs', {
      ...J100(site),
      job_id: 'J-time',
      due_at: '9999-12-31T00:00:00Z',
    });
    expect(ok.status).toBe(201);
  });

  it('a stock command for an unknown site is a 4xx (foreign key), not a 500', async () => {
    const res = await stockCmd(http, 'receive', 'rcv-ghost', P7('run-doesnotexist'));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe('QA P1-5: confirmation sums beyond int4', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:00:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  it('progress still answers when Σ confirmed pieces passes 2^31 (sums are bigint)', async () => {
    const site = await shopSite(http);
    const job = (await http.get(`/v1/jobs/J-100?site=${site}`)).body;
    const op = job.operations.find((o: { op_no: number }) => o.op_no === 10);
    await pool.query(
      `INSERT INTO operation_confirmations (site_id, operation_id, good_pcs, rejected_pcs, confirmed_by, confirmed_at)
       SELECT $1, $2, 2000000000, 2000000000, 'qa', now() FROM generate_series(1, 2)`,
      [site, op.operation_id],
    );
    const res = await http.get(`/v1/jobs/J-100/progress?site=${site}`);
    expect(res.status).toBe(200);
    const row = res.body.operations.find((o: { op_no: number }) => o.op_no === 10);
    expect(row.confirmed_good_pcs).toBe(4_000_000_000);
    expect(row.confirmed_rejected_pcs).toBe(4_000_000_000);
  });
});
