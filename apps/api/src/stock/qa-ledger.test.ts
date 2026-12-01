import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { P7, stockCmd, stockSite } from '../test/fixtures';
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
