// Drizzle schema. Business ids are unique per site, so every table holding one keys it as
// (site_id, id) (PRD 10.3). Raw-SQL parts (extensions, EXCLUDE, triggers) are custom migrations.
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const utc = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const sites = pgTable('sites', {
  site_id: text('site_id').primaryKey(),
  name: text('name').notNull(),
  scenario: text('scenario').notNull(),
  created_at: utc('created_at').notNull(),
});

export const machines = pgTable(
  'machines',
  {
    site_id: text('site_id')
      .notNull()
      .references(() => sites.site_id),
    machine_id: text('machine_id').notNull(),
    name: text('name').notNull(),
    /** null = no plausibility check (PRD 2.5). */
    max_parts_per_minute: integer('max_parts_per_minute'),
    heartbeat_interval_s: integer('heartbeat_interval_s').notNull().default(10),
    created_at: utc('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.site_id, t.machine_id] })],
);

/**
 * Telemetry event store (PRD 1.3): append-only, insert only. The primary key on event_id is the
 * dedup (PRD 1.4). Timelines are always read ORDER BY observed_at, source_sequence.
 */
export const telemetryEvents = pgTable(
  'telemetry_events',
  {
    event_id: uuid('event_id').primaryKey(),
    schema_version: smallint('schema_version').notNull(),
    site_id: text('site_id').notNull(),
    machine_id: text('machine_id').notNull(),
    adapter_instance_id: text('adapter_instance_id').notNull(),
    source_sequence: bigint('source_sequence', { mode: 'number' }).notNull(),
    observed_at: utc('observed_at').notNull(),
    received_at: utc('received_at').notNull().defaultNow(),
    signal: text('signal').notNull(),
    value: jsonb('value').notNull(),
    unit: text('unit').notNull(),
    quality: text('quality').notNull(),
    mapping_version: text('mapping_version').notNull(),
    /** SHA-256 of the canonical envelope without event_id and received_at. */
    payload_hash: bytea('payload_hash').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.site_id, t.machine_id],
      foreignColumns: [machines.site_id, machines.machine_id],
    }),
    index('telemetry_events_timeline_idx').on(
      t.site_id,
      t.machine_id,
      t.observed_at,
      t.source_sequence,
    ),
    index('telemetry_events_signal_idx').on(
      t.site_id,
      t.machine_id,
      t.signal,
      t.observed_at,
      t.source_sequence,
    ),
    check(
      'telemetry_events_signal_check',
      sql`${t.signal} IN ('state', 'parts_count', 'heartbeat')`,
    ),
    check('telemetry_events_quality_check', sql`${t.quality} IN ('good', 'uncertain', 'bad')`),
  ],
);

/** One row per request, machine and status; insert-only, counters are sums (PRD 1.4). */
export const ingestReceipts = pgTable(
  'ingest_receipts',
  {
    receipt_id: bigint('receipt_id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    /** Null only for a malformed event without a readable site_id. */
    site_id: text('site_id'),
    machine_id: text('machine_id'),
    status: text('status').notNull(),
    count: integer('count').notNull(),
    received_at: utc('received_at').notNull(),
  },
  (t) => [
    index('ingest_receipts_site_idx').on(t.site_id, t.received_at),
    check(
      'ingest_receipts_status_check',
      sql`${t.status} IN ('accepted', 'duplicate', 'conflict', 'quarantined', 'rejected')`,
    ),
    check('ingest_receipts_count_check', sql`${t.count} > 0`),
  ],
);

/**
 * Quarantined and rejected events in one table (PRD 1.5). No foreign keys on purpose: it holds
 * exactly the events we could not tie to the registries. Insert-only.
 */
export const parkedEvents = pgTable(
  'parked_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    /** As written in the event, if readable; scopes the list per site (PRD 10.3). */
    site_id: text('site_id'),
    kind: text('kind').notNull(),
    event_id: uuid('event_id'),
    machine_id: text('machine_id'),
    reason: text('reason').notNull(),
    errors: jsonb('errors'),
    raw: jsonb('raw').notNull(),
    received_at: utc('received_at').notNull(),
  },
  (t) => [
    uniqueIndex('parked_events_event_id_key')
      .on(t.event_id)
      .where(sql`${t.event_id} IS NOT NULL`),
    index('parked_events_site_idx').on(t.site_id, t.received_at),
    check('parked_events_kind_check', sql`${t.kind} IN ('quarantined', 'rejected')`),
  ],
);

/** Jobs and their routing (PRD 4.1). Created by the simulator via POST /v1/jobs. */
export const jobs = pgTable(
  'jobs',
  {
    site_id: text('site_id')
      .notNull()
      .references(() => sites.site_id),
    job_id: text('job_id').notNull(),
    description: text('description').notNull(),
    quantity_ordered_pcs: integer('quantity_ordered_pcs').notNull(),
    due_at: utc('due_at'),
    created_at: utc('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.site_id, t.job_id] }),
    check('jobs_quantity_check', sql`${t.quantity_ordered_pcs} > 0`),
  ],
);

export const operations = pgTable(
  'operations',
  {
    operation_id: uuid('operation_id').primaryKey().defaultRandom(),
    site_id: text('site_id').notNull(),
    job_id: text('job_id').notNull(),
    op_no: integer('op_no').notNull(),
    name: text('name').notNull(),
    planned_qty_pcs: integer('planned_qty_pcs').notNull(),
    planned_effort_min: integer('planned_effort_min').notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.site_id, t.job_id], foreignColumns: [jobs.site_id, jobs.job_id] }),
    unique('operations_job_op_no_key').on(t.site_id, t.job_id, t.op_no),
    // lets sessions and confirmations reference (site_id, operation_id), so a row can never point
    // at another site's operation
    unique('operations_site_operation_key').on(t.site_id, t.operation_id),
    check(
      'operations_planned_check',
      sql`${t.planned_qty_pcs} > 0 AND ${t.planned_effort_min} > 0`,
    ),
  ],
);
