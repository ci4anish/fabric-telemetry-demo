import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { J100, P7, stockCmd, stockSite } from '../test/fixtures';
import { StockCommandRunner } from './run-stock-command';

describe('QA regressions in the stock ledger', () => {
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

  it('P1-3: a part batch with area 0 is a 422 and nothing (no NaN) is written', async () => {
    const site = await stockSite(http);
    await stockCmd(http, 'receive', 'rcv', P7(site));
    const res = await stockCmd(http, 'transform', 'cut', {
      site_id: site,
      input_lot: 'P-7',
      outputs: [
        { kind: 'part_batch', job: 'J-100', qty_pcs: 40, part_area_mm2: '0' },
        { kind: 'remnant', length_mm: '1500', width_mm: '800' },
      ],
      scrap_mass_kg: '39.250',
    });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INVALID_AREA');
    const nan = await pool.query(
      "SELECT count(*)::int AS n FROM stock_movements WHERE d_value = 'NaN' OR d_on_hand_kg = 'NaN'",
    );
    expect(nan.rows[0].n).toBe(0);
  });

  it('P1-3: the write path refuses any non-finite amount, whatever produced it', async () => {
    const site = await stockSite(http);
    await stockCmd(http, 'receive', 'rcv', P7(site));
    const runner = t.app.get(StockCommandRunner);
    await expect(
      runner.run(site, 'nan-key', 'scrap', { probe: true }, 'test', async () => ({
        lock: ['P-7'],
        build: () => [{ type: 'scrap', lot_id: 'P-7', d_value: 'NaN' }],
      })),
    ).rejects.toMatchObject({ response: { code: 'NON_FINITE_AMOUNT' } });
    const cmd = await pool.query(
      "SELECT count(*)::int AS n FROM stock_commands WHERE site_id = $1 AND idempotency_key = 'nan-key'",
      [site],
    );
    expect(cmd.rows[0].n).toBe(0);
  });
});

describe('QA P1-4: per-job reservations never go negative', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('reserve J-100, release, reserve J-101, then reversing the first reserve is a 409; nobody can double-book', async () => {
    const site = await stockSite(http);
    await stockCmd(http, 'receive', 'rcv', P7(site));
    const a = await stockCmd(http, 'reserve', 'res-a', { site_id: site, lot: 'P-7', job: 'J-100' });
    await stockCmd(http, 'release', 'rel-a', { site_id: site, lot: 'P-7', job: 'J-100' });
    expect(
      (await stockCmd(http, 'reserve', 'res-b', { site_id: site, lot: 'P-7', job: 'J-101' }))
        .status,
    ).toBe(201);
    const rev = await stockCmd(http, 'reverse', 'rev-a', {
      site_id: site,
      command_id: a.body.command_id,
      reason: 'oops',
    });
    expect(rev.status).toBe(409);
    expect(rev.body.violations).toMatchObject([
      { lot_id: 'P-7', job_id: 'J-100', reserved_pcs: -1 },
    ]);
    const lot = (await http.get(`/v1/stock/lots/P-7?site=${site}`)).body;
    expect(lot.reserved_by_job).toEqual({ 'J-101': 1 });
    expect(lot.balance).toMatchObject({ reserved_pcs: 1, available_pcs: 0 });
  });
});

describe('QA P2-11, P2-12: cut outputs', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  const cut = (site: string, input_lot: string, job = 'J-100') => ({
    site_id: site,
    input_lot,
    outputs: [
      { kind: 'part_batch', job, qty_pcs: 40, part_area_mm2: '45000' },
      { kind: 'part_batch', job: 'J-101', qty_pcs: 20, part_area_mm2: '50000' },
      { kind: 'remnant', length_mm: '1500', width_mm: '800' },
    ],
    scrap_mass_kg: '39.250',
  });

  it('P2-11: cutting a plate received in USD writes every output (and the scrap) in USD', async () => {
    const site = await stockSite(http);
    await stockCmd(http, 'receive', 'rcv', P7(site, { currency: 'USD' }));
    const res = await stockCmd(http, 'transform', 'cut', cut(site, 'P-7'));
    expect(res.status).toBe(201);
    const currencies = new Set(
      (res.body.movements as { currency: string }[]).map((m) => m.currency),
    );
    expect([...currencies]).toEqual(['USD']);
  });

  it('P2-12: ids that would make a derived lot id longer than 64 characters are a 400', async () => {
    const site = await stockSite(http);
    const lot54 = `P-${'x'.repeat(52)}`;
    expect((await stockCmd(http, 'receive', 'rcv-54', P7(site, { lot_id: lot54 }))).status).toBe(
      400,
    );
    await stockCmd(http, 'receive', 'rcv', P7(site));
    const job51 = `J-${'y'.repeat(49)}`;
    expect((await stockCmd(http, 'transform', 'cut-51', cut(site, 'P-7', job51))).status).toBe(400);
  });

  it('P2-12: derived ids at the limits fit in 64 characters and are usable, also a remnant of a remnant', async () => {
    const site = await stockSite(http);
    const lot53 = `P-${'x'.repeat(51)}`;
    const job50 = `J-${'y'.repeat(48)}`;
    expect((await stockCmd(http, 'receive', 'rcv', P7(site, { lot_id: lot53 }))).status).toBe(201);
    expect((await http.post('/v1/jobs', { ...J100(site), job_id: job50 })).status).toBe(201);
    const first = await stockCmd(http, 'transform', 'cut-1', cut(site, lot53, job50));
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const created = first.body.created_lots as string[];
    for (const id of created) {
      expect(id.length).toBeLessThanOrEqual(64);
      expect((await http.get(`/v1/stock/lots/${id}?site=${site}`)).status).toBe(200);
    }
    const remnant = created.find((id) => id.includes('-R-'))!;
    expect(remnant).toHaveLength(64);
    // 1500 × 800 × 10 mm = 94.200 kg: 10 parts (35.325 kg), a 700 × 800 remnant (43.960 kg), scrap
    const second = await stockCmd(http, 'transform', 'cut-2', {
      site_id: site,
      input_lot: remnant,
      outputs: [
        { kind: 'part_batch', job: 'J-100', qty_pcs: 10, part_area_mm2: '45000' },
        { kind: 'remnant', length_mm: '700', width_mm: '800' },
      ],
      scrap_mass_kg: '14.915',
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const again = (second.body.created_lots as string[]).find((id) => id.includes('-R-'))!;
    expect(again.length).toBeLessThanOrEqual(64);
    const lot = (await http.get(`/v1/stock/lots/${again}?site=${site}`)).body;
    expect(lot).toMatchObject({ parent_lot_id: remnant, kind: 'remnant' });
    expect(
      (await stockCmd(http, 'reserve', 'res', { site_id: site, lot: again, job: 'J-100' })).status,
    ).toBe(201);
  });
});

describe('QA P2-11 follow-up: value never moves across currencies', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T10:00:00Z');
    http = api(t);
  });
  afterAll(() => t.close());

  it('a USD plate cut after a EUR cut: outputs carry USD value; the shared scrap bin gets mass only', async () => {
    const site = await stockSite(http);
    const body = (input_lot: string) => ({
      site_id: site,
      input_lot,
      outputs: [
        { kind: 'part_batch', job: 'J-100', qty_pcs: 40, part_area_mm2: '45000' },
        { kind: 'part_batch', job: 'J-101', qty_pcs: 20, part_area_mm2: '50000' },
        { kind: 'remnant', length_mm: '1500', width_mm: '800' },
      ],
      scrap_mass_kg: '39.250',
    });
    await stockCmd(http, 'receive', 'rcv-eur', P7(site));
    expect((await stockCmd(http, 'transform', 'cut-eur', body('P-7'))).status).toBe(201);
    await stockCmd(http, 'receive', 'rcv-usd', P7(site, { lot_id: 'P-8', currency: 'USD' }));
    const cut = await stockCmd(http, 'transform', 'cut-usd', body('P-8'));
    expect(cut.status).toBe(201);
    const moves = cut.body.movements as { lot_id: string; d_value: string; currency: string }[];
    for (const m of moves.filter((x) => x.lot_id !== 'SCRAP-S355')) expect(m.currency).toBe('USD');
    expect(moves.find((x) => x.lot_id === 'SCRAP-S355')).toMatchObject({ d_value: '0.00' });
  });

  it('the write path refuses a command that would move value in two currencies', async () => {
    const site = await stockSite(http);
    await stockCmd(http, 'receive', 'rcv-eur', P7(site));
    await stockCmd(http, 'receive', 'rcv-usd', P7(site, { lot_id: 'P-8', currency: 'USD' }));
    const runner = t.app.get(StockCommandRunner);
    await expect(
      runner.run(site, 'fx-key', 'scrap', { probe: true }, 'test', async () => ({
        lock: ['P-7', 'P-8'],
        build: () => [
          { type: 'scrap', lot_id: 'P-7', d_value: '-1.00' },
          { type: 'scrap', lot_id: 'P-8', d_value: '1.00' },
        ],
      })),
    ).rejects.toMatchObject({ response: { code: 'CURRENCY_MISMATCH' } });
  });
});
