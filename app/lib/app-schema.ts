import {
  bigint,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

// The internal_apps_db schema this app owns. Schema names can't hold a
// hyphen, so it differs from the app name.
export const APP_DB_SCHEMA = 'factory_exp';

// events is each run's event log, written only by the conductor through POST
// /api/events. The unique (owner, run_id, seq) is what keeps two conductors
// from both driving a run: the second one's append fails. It holds the owner
// so nobody can block another person's run by writing its next seq first.
export const events = mysqlTable(
  'events',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    owner: varchar('owner', { length: 255 }).notNull(),
    runId: varchar('run_id', { length: 64 }).notNull(),
    seq: int('seq').notNull(),
    type: varchar('type', { length: 32 }).notNull(),
    data: json('data').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('events_owner_run_seq').on(t.owner, t.runId, t.seq)],
);

// requests are what people ask for on the board and in the inbox. The
// conductor applies them and marks them applied, with an error when one can
// never apply.
export const requests = mysqlTable(
  'requests',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    owner: varchar('owner', { length: 255 }).notNull(),
    runId: varchar('run_id', { length: 64 }),
    kind: mysqlEnum('kind', ['start', 'answer', 'stop']).notNull(),
    data: json('data').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    appliedAt: timestamp('applied_at'),
    error: varchar('error', { length: 1024 }),
  },
  (t) => [index('requests_owner_applied').on(t.owner, t.appliedAt)],
);
