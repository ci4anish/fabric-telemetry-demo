import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { runMigrations } from './migrate';

describe('migrations', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());

  it('a second run on an up-to-date database is a no-op', async () => {
    const before = await pool.query(
      'SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id',
    );
    const recorded = await runMigrations(pool);
    const after = await pool.query('SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id');
    expect(recorded).toBe(before.rowCount);
    expect(after.rows).toEqual(before.rows);
  });

  it('the first migration enabled btree_gist', async () => {
    const { rows } = await pool.query("SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'");
    expect(rows).toHaveLength(1);
  });
});
