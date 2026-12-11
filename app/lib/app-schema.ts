import { int, mysqlTable, timestamp, varchar } from 'drizzle-orm/mysql-core';

// The internal_apps_db schema this app owns. Replace 'my_app' with the schema
// you created in Home ("New database"). Schema names must match
// ^[a-z][a-z0-9_]{0,63}$ — lowercase, starting with a letter, underscores not
// hyphens — so they won't always equal your app name.
//
// getAppDb() (lib/db.ts) connects with this as the default database and
// drizzle-kit (npm run db:generate + db:migrate) manages these tables, so your
// own tables are plain mysqlTable. To read another team's schema you've been
// granted, qualify it with mysqlSchema('their_schema') instead — you don't own
// it, so don't migrate it.
export const APP_DB_SCHEMA = 'my_app';

export const notes = mysqlTable('notes', {
  id: int('id').autoincrement().primaryKey(),
  body: varchar('body', { length: 1024 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});
