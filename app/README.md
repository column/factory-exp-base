# factory-exp

The Factory's internal app. People start runs here, follow them, and answer
the runs that wait on them. Each person's conductor (a JPow schedule, see
`docs/conductor.md` at the repo root) reads their requests from here, applies
them, and keeps every run's event log here.

## Where this lives

The source is checked into [column/factory-exp-base](https://github.com/column/factory-exp-base),
in `app/`. Work from the repo, not from the deployed tarball. The plan is
`docs/plan.md` there, and the conductor that calls this app is `conductor/`.

On live it is `factory-exp` (`iapp_3NJ8u97hcZ4qqtoV56mfFXc2hcT`), registered
with `disable_user_access: false` so a conductor's JPow session can call it
for its owner. Its data is the `factory_exp` schema
(`iapr_3NJ8ueZ32CtmxHjVKqU1B4adh9P`). Deploy by uploading
`git archive --format=tar.gz HEAD:app`.

## What it does

Pages:

- **Runs** (`/`): one line per run (recipe, task, state, status, PR), a form
  to start a run, and your latest requests with what became of them.
- **Inbox** (`/inbox`): the runs waiting on you, with a button per outcome,
  a note for the next turn, and Stop.

The pages only record requests. Nothing happens to a run until your conductor
ticks.

API, for the conductor (`internalappsproxy-client --app factory-exp <path>`):

| Route | What it does |
|---|---|
| `GET /api/requests?pending=1` | Requests not yet applied, oldest first |
| `POST /api/requests/:id/applied` | Marks one applied; `{"error": "..."}` when it can never apply |
| `PUT /api/recipes`, `GET /api/recipes` | The recipes in your repo, as your conductor last posted them |
| `GET /api/events?run=` | A run's event log |
| `POST /api/events` | Appends one event; 409 when the run already has that seq |
| `GET /api/runs` | One line per run, folded from the events |
| `GET /api/inbox` | The runs waiting on you, with their outcomes |

The handlers are plain functions in `lib/api.ts`. `conductor/dev.go` emulates
this API in a file for the conductor's dev mode, so keep the two in step.

Data lives in the `factory_exp` schema of internal_apps_db (`lib/app-schema.ts`,
migrations in `drizzle/`):

- `events`: each run's event log, unique on `(owner, run_id, seq)`. That key
  is what stops two conductors from driving one run.
- `requests`: starts, answers and stops, with when each was applied and the
  error when it couldn't be.

Every row's `owner` is the `X-Column-User` of whoever wrote it, and every
read is scoped to the caller, so each person sees only their own runs.

Recipes aren't stored: they live in each person's repo, and the conductor
posts them each tick. The app keeps them in memory, so after a restart the
start form is empty until the next tick.

## Run locally

You need Node.js 20.9+ and Tailscale. Put this in `.env.local`:

```sh
LOCAL_USER=you@column.com
INTERNALAPPSPROXY_INTERNALAPPSDB_URL=mysql://me@internalappsproxy-internalappsdb-live.tail3d4e4.ts.net:3306/
```

```sh
npm ci
npm test       # the API handlers, without a database
npm run dev
```

Schema changes: edit `lib/app-schema.ts`, then `npm run db:generate` and
`npm run db:migrate` as `me`, which needs owner rights on `factory_exp`.

## Catalog entry (draft)

```json
{
  "description": "Start Factory runs from your recipes, follow their state and pull requests, and answer the runs waiting on you.",
  "details": "**What you can do**\n- Start a run from one of your recipes, with a task\n- See every run with its recipe, state and pull request\n- Answer a run that is waiting on you, with a note for its next turn\n- Stop a run\n- Check whether your conductor applied each request, and why not",
  "aliases": ["factory", "factory runs", "agent runs", "conductor inbox"],
  "category": "Core Eng"
}
```

## Dependencies

Exactly the template's, with its lockfile unchanged. On 2026-12-10 every pinned
version was more than a week old and `npm audit` found nothing. The
[dependencies guide](https://internalapps.column.com/home/documentation/apps#dependencies)
has the rules for changing them.

## UI

Built from the vendored Column UI kit in `components/ui`, which stays as
synced. `AGENTS.md` has the rules.
