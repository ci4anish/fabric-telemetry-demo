import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, createTestApp, type TestApp } from '../test/app';
import { newSite } from '../test/fixtures';
import { StockRepository } from './stock.repository';

describe('ledger schema (step 6.1)', () => {
  let t: TestApp;
  let site: string;
  let movementIds: number[];
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });

  beforeAll(async () => {
    t = await createTestApp('2026-03-02T08:00:00Z');
    site = await newSite(api(t));
    await pool.query("INSERT INTO materials VALUES ($1, 'S355', 'S355JR', 7850)", [site]);
    await pool.query(
      `INSERT INTO lots (site_id, lot_id, kind, material_id, heat_number, thickness_mm, length_mm, width_mm, created_at)
       VALUES ($1, 'P-7', 'plate', 'S355', 'H-2026-0412', 10, 3000, 1500, now())`,
      [site],
    );
    const cmd = await pool.query(
      "INSERT INTO stock_commands (site_id, idempotency_key, type, request_hash, created_by, created_at) VALUES ($1, 'k1', 'receive', '\\x00', 'test', now()) RETURNING command_id",
      [site],
    );
    const ins = await pool.query(
      `INSERT INTO stock_movements (site_id, command_id, type, lot_id, job_id, d_on_hand_pcs, d_reserved_pcs, d_held_pcs, d_on_hand_kg, d_value, currency, created_by, created_at)
       VALUES ($1, $2, 'receive', 'P-7', NULL, 1, 0, 1, 353.250, 423.90, 'EUR', 'test', now()),
              ($1, $2, 'release_hold', 'P-7', NULL, 0, 0, -1, 0, 0, 'EUR', 'test', now())
       RETURNING movement_id`,
      [site, cmd.rows[0].command_id],
    );
    movementIds = ins.rows.map((r) => Number(r.movement_id));
  });
  afterAll(async () => {
    await t.close();
    await pool.end();
  });

  it('UPDATE or DELETE on a movement fails', async () => {
    await expect(
      pool.query('UPDATE stock_movements SET d_on_hand_pcs = 5 WHERE movement_id = $1', [
        movementIds[0],
      ]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query('DELETE FROM stock_movements WHERE movement_id = $1', [movementIds[0]]),
    ).rejects.toThrow(/append-only/);
  });

  it('the derived balance of a lot equals the sum of its movements', async () => {
    const balances = await t.app.get(StockRepository).balances(site, ['P-7', 'P-8']);
    const sum = await pool.query(
      `SELECT sum(d_on_hand_pcs)::int AS pcs, sum(d_held_pcs)::int AS held, sum(d_on_hand_kg)::text AS kg, sum(d_value)::text AS value
         FROM stock_movements WHERE site_id = $1 AND lot_id = 'P-7'`,
      [site],
    );
    expect(balances.get('P-7')).toEqual({
      on_hand_pcs: sum.rows[0].pcs,
      reserved_pcs: 0,
      held_pcs: sum.rows[0].held,
      on_hand_kg: sum.rows[0].kg,
      value: sum.rows[0].value,
    });
    expect(balances.get('P-7')).toEqual({
      on_hand_pcs: 1,
      reserved_pcs: 0,
      held_pcs: 0,
      on_hand_kg: '353.250',
      value: '423.90',
    });
    expect(balances.get('P-8')).toEqual({
      on_hand_pcs: 0,
      reserved_pcs: 0,
      held_pcs: 0,
      on_hand_kg: '0.000',
      value: '0.00',
    });
  });

  it('each movement can be reversed at most once; there is no balance table', async () => {
    const cmd = await pool.query(
      "INSERT INTO stock_commands (site_id, idempotency_key, type, request_hash, created_by, created_at) VALUES ($1, 'k2', 'reverse', '\\x00', 'test', now()) RETURNING command_id",
      [site],
    );
    const reverse = () =>
      pool.query(
        `INSERT INTO stock_movements (site_id, command_id, type, lot_id, d_held_pcs, currency, reverses_movement_id, created_by, created_at)
         VALUES ($1, $2, 'release_hold', 'P-7', 1, 'EUR', $3, 'test', now())`,
        [site, cmd.rows[0].command_id, movementIds[1]],
      );
    await reverse();
    await expect(reverse()).rejects.toThrow(/stock_movements_reverses_key/);
    const tables = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_name LIKE '%balance%'",
    );
    expect(tables.rows).toEqual([]);
  });
});
