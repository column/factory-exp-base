import 'server-only';

import mysql from 'mysql2/promise';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';

import { APP_DB_SCHEMA } from '@/lib/app-schema';

// internalappsproxy exposes two MySQL listeners, each injected on every
// internal-app web pod as its own env var:
//
//   - INTERNALAPPSPROXY_DB_URL — read-only API DB replica (`getDb`). The proxy
//     forwards via the `ai_agents_readonly` user and rejects writes at the wire.
//   - INTERNALAPPSPROXY_INTERNALAPPSDB_URL — read/write internal_apps_db
//     (`getAppDb`) for your app's own data. We pin APP_DB_SCHEMA as the default
//     database so your own tables can stay unqualified and drizzle-kit can
//     manage them (npm run db:generate + db:migrate).
//
// Both URLs carry a placeholder username and no password — the proxy resolves
// your identity and mints the real upstream credential. Where you connect from
// picks the principal: a deployed pod connects as its app (`iapp_*`, username
// ignored); on the tailnet the username selects it — `me` for your own
// principal (`user_*`, DDL on schemas you own) or an app name to act as that app.
//
// For laptop dev set the URLs in `.env.local`, e.g.
//   INTERNALAPPSPROXY_DB_URL=mysql://factory-exp@internalappsproxy-db-live.tail3d4e4.ts.net:3306/apiserverprod
// (the live API DB is named `apiserverprod`; sandbox uses `column_api`), and
//   INTERNALAPPSPROXY_INTERNALAPPSDB_URL=mysql://me@internalappsproxy-internalappsdb-live.tail3d4e4.ts.net:3306/
// (note the `me` username; swap `live` for `sandbox` to hit sandbox data).
//
// Pools are created lazily on first use so that `next build` (which imports
// server modules to register routes) doesn't fail when the env vars are unset
// in the build environment.
let cachedDb: MySql2Database | null = null;
let cachedAppDb: MySql2Database | null = null;

function poolFromUrl(url: string): MySql2Database {
  const pool = mysql.createPool({
    uri: url,
    connectionLimit: 4,
    maxIdle: 0,
    idleTimeout: 60_000,
    enableKeepAlive: true,
  });
  return drizzle(pool);
}

export function getDb(): MySql2Database {
  if (cachedDb) return cachedDb;
  const url = process.env.INTERNALAPPSPROXY_DB_URL;
  if (!url) {
    throw new Error(
      'INTERNALAPPSPROXY_DB_URL is not set — set it in .env.local for dev, or rebuild the deploy template',
    );
  }
  cachedDb = poolFromUrl(url);
  return cachedDb;
}

export function getAppDb(): MySql2Database {
  if (cachedAppDb) return cachedAppDb;
  const url = process.env.INTERNALAPPSPROXY_INTERNALAPPSDB_URL;
  if (!url) {
    throw new Error(
      'INTERNALAPPSPROXY_INTERNALAPPSDB_URL is not set — set it in .env.local for dev, or rebuild the deploy template',
    );
  }
  // The injected URL selects no default database; pin APP_DB_SCHEMA so
  // unqualified tables resolve and drizzle-kit can manage them.
  cachedAppDb = poolFromUrl(`${url.replace(/\/$/, '')}/${APP_DB_SCHEMA}`);
  return cachedAppDb;
}
