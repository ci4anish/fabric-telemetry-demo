import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { P7, stockCmd, stockSite } from '../test/fixtures';

/**
 * Step 6.3, the brief's fixture (PRD 6.1): two parallel reservation requests for plate P-7, on
 * separate database connections with different idempotency keys → exactly one 201 and one 409.
 * Known weakness (PRD 6.1): Promise.all does not guarantee the two transactions overlap; repeating
 * the race makes an overlap likely but is not a proof.
 */
describe('reservation fixture (step 6.3)', () => {
  let t: TestApp;
  let http: ReturnType<typeof api>;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  beforeAll(async () => {
    t = await createTestApp('2026-03-02T07:30:00Z');
    http = api(t);
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  it('two parallel reservations of P-7 → one 201, one 409; reserved = 1; one reserve movement', async () => {
    for (let round = 0; round < 10; round++) {
      const site = await stockSite(http);
      expect((await stockCmd(http, 'receive', 'receive-P-7', P7(site))).status).toBe(201);

      const [a, b] = await Promise.all([
        stockCmd(http, 'reserve', 'reserve-P-7-for-J-100', {
          site_id: site,
          lot: 'P-7',
          job: 'J-100',
        }),
        stockCmd(http, 'reserve', 'reserve-P-7-for-J-101', {
          site_id: site,
          lot: 'P-7',
          job: 'J-101',
        }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      expect([a, b].find((r) => r.status === 409)!.body.code).toBe('INSUFFICIENT_STOCK');

      const lot = (await http.get(`/v1/stock/lots/P-7?site=${site}`)).body;
      expect(lot.balance).toMatchObject({ on_hand_pcs: 1, reserved_pcs: 1, available_pcs: 0 });
      const reserves = await pool.query(
        "SELECT count(*)::int AS n FROM stock_movements WHERE site_id = $1 AND lot_id = 'P-7' AND type = 'reserve'",
        [site],
      );
      expect(reserves.rows[0].n).toBe(1);
    }
  });
});
