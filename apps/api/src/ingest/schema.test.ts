import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

/** Step 2.1: the migrated event store matches PRD 1.3–1.7. */
describe('event store schema (step 2.1)', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());

  const columns = async (table: string) =>
    (
      await pool.query<{ column_name: string; data_type: string; is_nullable: string }>(
        `SELECT column_name, data_type, is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
        [table],
      )
    ).rows.map((c) => `${c.column_name} ${c.data_type}${c.is_nullable === 'YES' ? ' null' : ''}`);

  const indexes = async (table: string) =>
    (
      await pool.query<{ indexdef: string }>(
        'SELECT indexdef FROM pg_indexes WHERE tablename = $1',
        [table],
      )
    ).rows.map((r) => r.indexdef.replace(/^.* USING /, ''));

  it('telemetry_events has the PRD 1.3 columns, PK on event_id and both timeline indexes', async () => {
    expect(await columns('telemetry_events')).toEqual([
      'event_id uuid',
      'schema_version smallint',
      'site_id text',
      'machine_id text',
      'adapter_instance_id text',
      'source_sequence bigint',
      'observed_at timestamp with time zone',
      'received_at timestamp with time zone',
      'signal text',
      'value jsonb',
      'unit text',
      'quality text',
      'mapping_version text',
      'payload_hash bytea',
    ]);
    expect(await indexes('telemetry_events')).toEqual(
      expect.arrayContaining([
        'btree (event_id)',
        'btree (site_id, machine_id, observed_at, source_sequence)',
        'btree (site_id, machine_id, signal, observed_at, source_sequence)',
      ]),
    );
  });

  it('ingest_receipts and parked_events match PRD 1.4 / 1.5', async () => {
    expect(await columns('ingest_receipts')).toEqual([
      'receipt_id bigint',
      'site_id text null',
      'machine_id text null',
      'status text',
      'count integer',
      'received_at timestamp with time zone',
    ]);
    expect(await columns('parked_events')).toEqual([
      'id bigint',
      'site_id text null',
      'kind text',
      'event_id uuid null',
      'machine_id text null',
      'reason text',
      'errors jsonb null',
      'raw jsonb',
      'received_at timestamp with time zone',
    ]);
    expect(await indexes('parked_events')).toContain(
      'btree (event_id) WHERE (event_id IS NOT NULL)',
    );
  });

  it('parked_events has no foreign keys; telemetry_events references its machine', async () => {
    const fks = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.table_constraints
        WHERE constraint_type = 'FOREIGN KEY' AND table_name IN ('parked_events', 'telemetry_events')`,
    );
    expect(fks.rows.map((r) => r.table_name)).toEqual(['telemetry_events']);
  });

  it('the three tables refuse UPDATE and DELETE of an existing row', async () => {
    const site = `schema-${Date.now()}`;
    await pool.query("INSERT INTO sites VALUES ($1, 'schema test', 'test', now())", [site]);
    await pool.query(
      "INSERT INTO machines (site_id, machine_id, name, created_at) VALUES ($1, 'm1', 'm1', now())",
      [site],
    );
    await pool.query(
      `INSERT INTO telemetry_events (event_id, schema_version, site_id, machine_id, adapter_instance_id,
         source_sequence, observed_at, signal, value, unit, quality, mapping_version, payload_hash)
       VALUES (gen_random_uuid(), 1, $1, 'm1', 'gw:boot-1', 1, now(), 'heartbeat', 'null', 'none', 'good', 'v1', '\\x00')`,
      [site],
    );
    await pool.query(
      "INSERT INTO ingest_receipts (site_id, machine_id, status, count, received_at) VALUES ($1, 'm1', 'accepted', 1, now())",
      [site],
    );
    await pool.query(
      "INSERT INTO parked_events (site_id, kind, reason, raw, received_at) VALUES ($1, 'rejected', 'invalid_envelope', '{}', now())",
      [site],
    );

    for (const table of ['telemetry_events', 'ingest_receipts', 'parked_events']) {
      await expect(
        pool.query(`UPDATE ${table} SET received_at = now() WHERE site_id = $1`, [site]),
      ).rejects.toThrow(/insert-only/);
      await expect(pool.query(`DELETE FROM ${table} WHERE site_id = $1`, [site])).rejects.toThrow(
        /insert-only/,
      );
    }
  });
});
