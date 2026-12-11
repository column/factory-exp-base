import {
  bigint,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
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
    kind: mysqlEnum('kind', ['start', 'answer', 'stop', 'create_agent']).notNull(),
    data: json('data').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    appliedAt: timestamp('applied_at'),
    error: varchar('error', { length: 1024 }),
  },
  (t) => [index('requests_owner_applied').on(t.owner, t.appliedAt)],
);

// recipes is the recipe list each person's conductor last posted, graphs
// included. The recipes live in the person's repo; this is a cache of the
// last post, so the pages have them after a restart.
export const recipes = mysqlTable('recipes', {
  owner: varchar('owner', { length: 255 }).primaryKey(),
  data: json('data').notNull(),
  roles: json('roles'), // the agent roles in the person's repo, agents/<role>.md
  updatedAt: timestamp('updated_at').notNull().defaultNow().onUpdateNow(),
});

// heartbeats holds the latest report from each person's conductor: one row
// for its last tick and one for its watcher.
export const heartbeats = mysqlTable(
  'heartbeats',
  {
    owner: varchar('owner', { length: 255 }).notNull(),
    source: mysqlEnum('source', ['tick', 'watch']).notNull(),
    at: timestamp('at').notNull(),
    durationMs: int('duration_ms').notNull(),
    intervalS: int('interval_s').notNull(),
    error: varchar('error', { length: 1024 }),
  },
  (t) => [primaryKey({ columns: [t.owner, t.source] })],
);

// projects are what a person's tasks belong to. A run's effort label is its
// project's name, so a name is unique per owner and never changes. repo is
// where its tasks work, unless a task names another. Its lead is its newest
// agent with the lead role; lead_session_id is from before agents, unused.
export const projects = mysqlTable(
  'projects',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    owner: varchar('owner', { length: 255 }).notNull(),
    name: varchar('name', { length: 64 }).notNull(),
    brief: varchar('brief', { length: 1000 }).notNull(),
    repo: varchar('repo', { length: 200 }),
    leadSessionId: varchar('lead_session_id', { length: 255 }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    archivedAt: timestamp('archived_at'),
  },
  (t) => [uniqueIndex('projects_owner_name').on(t.owner, t.name)],
);

// agents are long-lived JPow sessions the person starts from the app, each
// with a role from their repo's agents/ and maybe a project. The app writes
// the row and a create_agent request; the conductor creates the session as
// the person and records its id here. name is what the agent (or the
// person) calls it; until one is set, the app names it from its role and
// project.
export const agents = mysqlTable(
  'agents',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    owner: varchar('owner', { length: 255 }).notNull(),
    role: varchar('role', { length: 64 }).notNull(),
    name: varchar('name', { length: 64 }),
    projectId: bigint('project_id', { mode: 'number', unsigned: true }),
    sessionId: varchar('session_id', { length: 255 }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    archivedAt: timestamp('archived_at'),
  },
  (t) => [index('agents_owner').on(t.owner, t.archivedAt)],
);

// asks are the questions the conductor put to a project's lead: one per
// wait of a run, unique so it asks once. The lead answers through POST
// /api/requests like anyone, or leaves the question for the person with a
// one-line why.
export const asks = mysqlTable(
  'asks',
  {
    owner: varchar('owner', { length: 255 }).notNull(),
    runId: varchar('run_id', { length: 64 }).notNull(),
    waitSeq: int('wait_seq').notNull(),
    agentId: bigint('agent_id', { mode: 'number', unsigned: true }).notNull(),
    askedAt: timestamp('asked_at').notNull().defaultNow(),
    leftAt: timestamp('left_at'),
    why: varchar('why', { length: 500 }),
  },
  (t) => [primaryKey({ columns: [t.owner, t.runId, t.waitSeq] })],
);
