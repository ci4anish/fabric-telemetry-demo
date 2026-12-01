// Drizzle schema. Business ids are unique per site, so every table holding one keys it as
// (site_id, id) (PRD 10.3). Raw-SQL parts (extensions, EXCLUDE, triggers) are custom migrations.
import { integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

const utc = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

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
