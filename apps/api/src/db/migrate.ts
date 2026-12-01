import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';

/** apps/api/drizzle, from both src/db (tests) and dist/db (built app). */
export const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../drizzle');

// Arbitrary constant: serialises concurrent starts (several test workers, a rolling restart).
const MIGRATION_LOCK_KEY = 7_311_001;

/**
 * Applies pending migrations. Already-applied migrations are recorded in drizzle's journal table,
 * so a second run is a no-op. Returns the number of migrations recorded after the run.
 */
export async function runMigrations(pool: Pool): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
      const { rows } = await client.query<{ n: string }>(
        'SELECT count(*) AS n FROM drizzle.__drizzle_migrations',
      );
      return Number(rows[0]?.n ?? 0);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
