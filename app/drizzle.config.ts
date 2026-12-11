import { defineConfig } from 'drizzle-kit';

import { APP_DB_SCHEMA } from './lib/app-schema';

// Migrations for your internal_apps_db schema. Run from your laptop on the
// tailnet as `me` (your owner principal — deployed pods have DML only, not
// DDL):
//   npm run db:generate   # diff schema → reviewable SQL in ./drizzle (no DB)
//   npm run db:migrate    # apply un-applied migrations (records them)
// Prefer generate+migrate over `push`: push applies unreviewed, keeps no
// history, and re-creates composite PKs on every run. Migrations are tracked
// in your schema's __drizzle_migrations table.
//
// Reuses INTERNALAPPSPROXY_INTERNALAPPSDB_URL from .env.local (use the `me`
// username) and selects APP_DB_SCHEMA as the default database, which
// drizzle-kit requires.
const base = process.env.INTERNALAPPSPROXY_INTERNALAPPSDB_URL;
if (!base) {
  throw new Error(
    'INTERNALAPPSPROXY_INTERNALAPPSDB_URL is not set — set it in .env.local using the `me` username',
  );
}

export default defineConfig({
  dialect: 'mysql',
  out: './drizzle',
  schema: './lib/app-schema.ts',
  dbCredentials: { url: `${base.replace(/\/$/, '')}/${APP_DB_SCHEMA}` },
});
