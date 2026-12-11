import 'server-only';

import mysql from 'mysql2/promise';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';

import { APP_DB_SCHEMA } from '@/lib/app-schema';

// getAppDb connects to internal_apps_db through internalappsproxy, with
// APP_DB_SCHEMA as the default database. The platform injects
// INTERNALAPPSPROXY_INTERNALAPPSDB_URL on deployed pods. For laptop dev set it
// in `.env.local`:
//   INTERNALAPPSPROXY_INTERNALAPPSDB_URL=mysql://me@internalappsproxy-internalappsdb-live.tail3d4e4.ts.net:3306/
// The URL carries no password: the proxy resolves who is connecting (the app
// on a pod, you as `me` on the tailnet) and mints the credential.
//
// The pool is created on first use so `next build` works without the URL.
let cachedAppDb: MySql2Database | null = null;

export function getAppDb(): MySql2Database {
  if (cachedAppDb) return cachedAppDb;
  const url = process.env.INTERNALAPPSPROXY_INTERNALAPPSDB_URL;
  if (!url) {
    throw new Error(
      'INTERNALAPPSPROXY_INTERNALAPPSDB_URL is not set — set it in .env.local for dev, or rebuild the deploy template',
    );
  }
  const pool = mysql.createPool({
    uri: `${url.replace(/\/$/, '')}/${APP_DB_SCHEMA}`,
    connectionLimit: 4,
    maxIdle: 0,
    idleTimeout: 60_000,
    enableKeepAlive: true,
  });
  cachedAppDb = drizzle(pool);
  return cachedAppDb;
}
