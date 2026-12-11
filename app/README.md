# factory-exp

A starter project for a Column `web` internal app, built with Next.js, Tailwind
CSS, the Column UI kit, Drizzle ORM, mysql2, and pino.

The [internal apps documentation](https://internalapps.column.com/home/documentation)
is the source of truth for registering, deploying, configuring, and granting
access to apps. Start with the [web app guide](https://internalapps.column.com/home/documentation/apps).

Rewrite this file as the app takes shape so it describes the app rather than the
starter, and keep it concise.

## Where this lives

Replace this section with the app's provenance: the git repo and path this source
is checked into, or a note that it isn't checked in anywhere and the platform
holds the only copy. It's the first thing anyone — or any agent — picking the app
up later needs, since the platform can serve the deployed source on request. See
the [app README contract](https://internalapps.column.com/home/documentation/apps#app-readme).

## Run locally

You need Node.js 20.9+ and npm 10+. Tailscale is also required when the app calls
Column resources through internalappsproxy.

```sh
nvm install  # installs and selects the version in .nvmrc
npm ci       # installs the exact versions in package-lock.json
npm run dev
```

Open http://localhost:3000. Run `npm run build` before deploying.

Add only the local settings your app needs to `.env.local`:

- [Existing databases](https://internalapps.column.com/home/documentation/database-existing)
  for the API DB, Trellis, ALM, or Dashboard.
- [Internal Apps DB](https://internalapps.column.com/home/documentation/database-app)
  for app-owned read/write tables.
- [Resources](https://internalapps.column.com/home/documentation/resources)
  for internal APIs and other Column-managed services.
- [Proxy identity](https://internalapps.column.com/home/documentation/proxy#identity-headers)
  for exercising user-dependent behavior locally.
- [Environments](https://internalapps.column.com/home/documentation/environments)
  for live and sandbox proxy URLs.

The platform supplies production environment variables. Do not set `BASE_PATH`
locally; it is compiled into deployed builds by the platform.

## Starter project

The starter demonstrates a transfer dashboard, a documents table with an S3
download, and common Column UI components. Replace or delete examples as your
app takes shape.

Files to edit first:

- `app/page.tsx` — replace the example dashboard with your main workflow.
- `components/sidebar.tsx` — update navigation for your routes.
- `lib/schema.ts` — declare the existing-database columns your app reads.
- `lib/app-schema.ts` — declare app-owned tables when using Internal Apps DB.
- `app/components/page.tsx` and `app/documents/page.tsx` — keep, adapt, or remove
  the example routes.

Reusable helpers:

- `lib/db.ts` exposes `getDb()` for existing databases and `getAppDb()` for
  Internal Apps DB.
- `lib/resource-proxy.ts` builds proxy URLs and supplies the local-dev app
  identity header.
- `lib/session.ts` reads the signed-in user's proxy identity.
- `lib/logger.ts` provides structured server-side logging; see the
  [logging guide](https://internalapps.column.com/home/documentation/logging).
- `lib/google.ts` and `components/google-error-modal.tsx` support the
  [Google OAuth flow](https://internalapps.column.com/home/documentation/google-oauth).

Keep `column.yaml`, `next.config.js`, and `app/health/route.ts` in place. They
carry the app identity and web runtime settings expected by the platform.

## Dependencies

`package-lock.json` is required: the platform installs from it with `npm ci`
and rejects uploads without it. Keep every dependency in `package.json` pinned
to an exact version, and ship the updated lockfile with any dependency change.
Before adding or bumping a package, confirm the version is at least a week old
and has no open advisories ([osv.dev](https://osv.dev), `npm audit`). Keep the
`overrides` block; it patches vulnerable transitive dependencies. See the
[dependencies guide](https://internalapps.column.com/home/documentation/apps#dependencies).

## UI

Build every screen from the vendored Column UI kit so the app looks like
dashboard.column.com. `AGENTS.md` has the rules.
