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
  numeric,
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

export const operators = pgTable(
  'operators',
  {
    site_id: text('site_id')
      .notNull()
      .references(() => sites.site_id),
    operator_id: text('operator_id').notNull(),
    name: text('name').notNull(),
    badge_code: text('badge_code').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.site_id, t.operator_id] }),
    unique('operators_badge_key').on(t.site_id, t.badge_code),
  ],
);

/**
 * "From now on this machine works on this operation, run by this operator" (PRD 4). Written twice:
 * insert on open, closed_at once on close. No overlap per machine: EXCLUDE in a custom migration.
 * Telemetry joins it by time, never by a stored session id.
 */
export const sessions = pgTable(
  'sessions',
  {
    session_id: uuid('session_id').primaryKey().defaultRandom(),
    site_id: text('site_id').notNull(),
    machine_id: text('machine_id').notNull(),
    operation_id: uuid('operation_id').notNull(),
    operator_id: text('operator_id').notNull(),
    opened_at: utc('opened_at').notNull(),
    closed_at: utc('closed_at'),
    closed_by: text('closed_by'),
    close_reason: text('close_reason'),
  },
  (t) => [
    foreignKey({
      columns: [t.site_id, t.machine_id],
      foreignColumns: [machines.site_id, machines.machine_id],
    }),
    foreignKey({
      columns: [t.site_id, t.operation_id],
      foreignColumns: [operations.site_id, operations.operation_id],
    }),
    foreignKey({
      columns: [t.site_id, t.operator_id],
      foreignColumns: [operators.site_id, operators.operator_id],
    }),
    index('sessions_machine_idx').on(t.site_id, t.machine_id, t.opened_at),
    index('sessions_operation_idx').on(t.site_id, t.operation_id),
    check(
      'sessions_closed_after_opened',
      sql`${t.closed_at} IS NULL OR ${t.closed_at} >= ${t.opened_at}`,
    ),
    check(
      'sessions_close_fields',
      sql`(${t.closed_at} IS NULL) = (${t.closed_by} IS NULL) AND (${t.closed_at} IS NULL) = (${t.close_reason} IS NULL)`,
    ),
    check(
      'sessions_close_reason_check',
      sql`${t.close_reason} IN ('operator', 'replaced_by_new_scan', 'supervisor')`,
    ),
  ],
);

/**
 * What a person confirmed for an operation (PRD 8.2): additive and insert-only; a mistake is
 * corrected by a negative row. The only human write of the demo.
 */
export const operationConfirmations = pgTable(
  'operation_confirmations',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    site_id: text('site_id').notNull(),
    operation_id: uuid('operation_id').notNull(),
    good_pcs: integer('good_pcs').notNull(),
    rejected_pcs: integer('rejected_pcs').notNull().default(0),
    session_id: uuid('session_id').references(() => sessions.session_id),
    reason: text('reason'),
    confirmed_by: text('confirmed_by').notNull(),
    confirmed_at: utc('confirmed_at').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.site_id, t.operation_id],
      foreignColumns: [operations.site_id, operations.operation_id],
    }),
    index('operation_confirmations_operation_idx').on(t.site_id, t.operation_id),
    check('operation_confirmations_not_empty', sql`${t.good_pcs} <> 0 OR ${t.rejected_pcs} <> 0`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Stock ledger (PRD 5): an append-only journal of movements; balances are sums over it.
// Mass and money are numeric, strings in TypeScript, computed with decimal.js. Never float.
// ---------------------------------------------------------------------------------------------

export const materials = pgTable(
  'materials',
  {
    site_id: text('site_id')
      .notNull()
      .references(() => sites.site_id),
    material_id: text('material_id').notNull(),
    grade: text('grade').notNull(),
    density_kg_per_m3: numeric('density_kg_per_m3', { precision: 10, scale: 3 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.site_id, t.material_id] }),
    check('materials_density_check', sql`${t.density_kg_per_m3} > 0`),
  ],
);

/** Every plate is its own lot (own heat number); cutting creates new lots that point at their parent. */
export const lots = pgTable(
  'lots',
  {
    site_id: text('site_id').notNull(),
    lot_id: text('lot_id').notNull(),
    kind: text('kind').notNull(),
    material_id: text('material_id').notNull(),
    heat_number: text('heat_number'),
    parent_lot_id: text('parent_lot_id'),
    thickness_mm: numeric('thickness_mm', { precision: 10, scale: 1 }),
    length_mm: numeric('length_mm', { precision: 10, scale: 1 }),
    width_mm: numeric('width_mm', { precision: 10, scale: 1 }),
    job_id: text('job_id'),
    created_at: utc('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.site_id, t.lot_id] }),
    foreignKey({
      columns: [t.site_id, t.material_id],
      foreignColumns: [materials.site_id, materials.material_id],
    }),
    foreignKey({ columns: [t.site_id, t.parent_lot_id], foreignColumns: [t.site_id, t.lot_id] }),
    foreignKey({ columns: [t.site_id, t.job_id], foreignColumns: [jobs.site_id, jobs.job_id] }),
    check('lots_kind_check', sql`${t.kind} IN ('plate', 'remnant', 'part_batch', 'scrap')`),
    check(
      'lots_shape_check',
      sql`CASE ${t.kind}
            WHEN 'plate' THEN ${t.parent_lot_id} IS NULL AND ${t.thickness_mm} > 0 AND ${t.length_mm} > 0 AND ${t.width_mm} > 0
            WHEN 'remnant' THEN ${t.parent_lot_id} IS NOT NULL AND ${t.thickness_mm} > 0 AND ${t.length_mm} > 0 AND ${t.width_mm} > 0
            WHEN 'part_batch' THEN ${t.parent_lot_id} IS NOT NULL AND ${t.job_id} IS NOT NULL AND ${t.thickness_mm} > 0
            ELSE true END`,
    ),
  ],
);

/** One business command, keyed by the client's idempotency key (PRD 5.2). */
export const stockCommands = pgTable(
  'stock_commands',
  {
    command_id: uuid('command_id').primaryKey().defaultRandom(),
    site_id: text('site_id')
      .notNull()
      .references(() => sites.site_id),
    idempotency_key: text('idempotency_key').notNull(),
    type: text('type').notNull(),
    /** Same key + different request → 422. */
    request_hash: bytea('request_hash').notNull(),
    /** The first response, returned on every retry; written in the command's own transaction. */
    result: jsonb('result'),
    status_code: integer('status_code'),
    created_by: text('created_by').notNull(),
    created_at: utc('created_at').notNull(),
  },
  (t) => [unique('stock_commands_idempotency_key').on(t.site_id, t.idempotency_key)],
);

export const STOCK_MOVEMENT_TYPES = [
  'receive',
  'reserve',
  'release',
  'issue',
  'consume',
  'transform',
  'scrap',
  'hold',
  'release_hold',
] as const;

/** Insert-only journal; each row is a signed delta per balance bucket (PRD 5.1). */
export const stockMovements = pgTable(
  'stock_movements',
  {
    movement_id: bigint('movement_id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    site_id: text('site_id').notNull(),
    command_id: uuid('command_id')
      .notNull()
      .references(() => stockCommands.command_id),
    type: text('type').notNull(),
    lot_id: text('lot_id').notNull(),
    job_id: text('job_id'),
    d_on_hand_pcs: integer('d_on_hand_pcs').notNull().default(0),
    d_reserved_pcs: integer('d_reserved_pcs').notNull().default(0),
    d_held_pcs: integer('d_held_pcs').notNull().default(0),
    d_on_hand_kg: numeric('d_on_hand_kg', { precision: 12, scale: 3 }).notNull().default('0'),
    d_value: numeric('d_value', { precision: 14, scale: 2 }).notNull().default('0'),
    currency: text('currency').notNull(),
    /** Corrections only; each movement can be reversed at most once. */
    reverses_movement_id: bigint('reverses_movement_id', { mode: 'number' }),
    reason: text('reason'),
    created_by: text('created_by').notNull(),
    created_at: utc('created_at').notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.site_id, t.lot_id], foreignColumns: [lots.site_id, lots.lot_id] }),
    foreignKey({ columns: [t.site_id, t.job_id], foreignColumns: [jobs.site_id, jobs.job_id] }),
    foreignKey({ columns: [t.reverses_movement_id], foreignColumns: [t.movement_id] }),
    unique('stock_movements_reverses_key').on(t.reverses_movement_id),
    index('stock_movements_lot_idx').on(t.site_id, t.lot_id),
    index('stock_movements_command_idx').on(t.command_id),
    check(
      'stock_movements_type_check',
      sql.raw(`type IN (${STOCK_MOVEMENT_TYPES.map((x) => `'${x}'`).join(', ')})`),
    ),
  ],
);
