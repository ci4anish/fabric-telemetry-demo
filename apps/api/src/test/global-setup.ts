import { Pool } from 'pg';
import { runMigrations } from '../db/migrate';

/**
 * Runs once before the api suite: the database in DATABASE_URL gets the current migrations.
 * Tests never truncate: each test creates its own site (PRD 10.4), so runs do not interfere.
 */
export default async function setup(): Promise<void> {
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
}
