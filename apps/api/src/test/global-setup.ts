import { Pool } from 'pg';
import { runMigrations } from '../db/migrate';

/**
 * Runs once around the api suite: the database in DATABASE_URL gets the current migrations
 * before, and the stock invariants are checked across every lot of every site after (step 6.2).
 * Tests never truncate: each test creates its own site (PRD 10.4), so runs do not interfere.
 */
export default async function setup(): Promise<() => Promise<void>> {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL is not set. Use `docker compose run --rm test`, or point it at a Postgres 16 database: DATABASE_URL=postgres://… npm test',
    );
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }

  return async function teardown() {
    const check = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      const { rows } = await check.query(`
        SELECT site_id, lot_id, sum(d_on_hand_pcs) AS on_hand, sum(d_reserved_pcs) AS reserved, sum(d_held_pcs) AS held,
               sum(d_on_hand_kg) AS kg
          FROM stock_movements GROUP BY site_id, lot_id
        HAVING sum(d_on_hand_pcs) - sum(d_reserved_pcs) - sum(d_held_pcs) < 0
            OR sum(d_on_hand_pcs) < 0 OR sum(d_reserved_pcs) < 0 OR sum(d_held_pcs) < 0 OR sum(d_on_hand_kg) < 0`);
      if (rows.length > 0) {
        throw new Error(
          `stock invariant broken after the suite (negative available or bucket): ${JSON.stringify(rows.slice(0, 5))}`,
        );
      }
      const perJob = await check.query(`
        SELECT site_id, lot_id, job_id, sum(d_reserved_pcs) AS reserved FROM stock_movements
         WHERE job_id IS NOT NULL GROUP BY site_id, lot_id, job_id HAVING sum(d_reserved_pcs) < 0`);
      if (perJob.rows.length > 0) {
        throw new Error(
          `stock invariant broken after the suite (negative reservation of a job): ${JSON.stringify(perJob.rows.slice(0, 5))}`,
        );
      }
      console.log(
        'stock invariant after the suite: no lot has a negative available, on hand, reserved, held or mass, no job a negative reservation',
      );
    } finally {
      await check.end();
    }
  };
}
