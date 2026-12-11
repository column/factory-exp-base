# factory-exp

The Factory's internal app. People start tasks (runs) here, follow them, and
answer the ones that wait on them. Each person's conductor (a JPow schedule, see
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

The UI says project, task, step and agent; the code and API say effort, run,
state and session. Workflows (recipes) are for the agents, through
`GET /api/recipes`, and the UI shows them on the Workflows page only; it
never names the conductor.

Three pages, in a slim sidebar.

**Chief of staff** (`/`), the top:

- **A chat with your chief of staff** on the left: an agent with the
  `chief_of_staff` role, one per person, made the first time you come
  here (when your repo has the role). You delegate to it; it hands work to
  leads, makes projects with their leads when work fits none, follows up,
  and tells you only what needs you. Its name renames in place; Notebook
  opens its own.
- **Your factory as a tree** on the right (`FactoryTree`, from `tree()` in
  `lib/view.ts`): you and your chief of staff at the root, then each
  project with its lead, its tasks, and each task's agent and step. Every
  level folds (kept per browser); a dot shows the most urgent thing under
  a node, so a task waiting on you marks its project and the root. Arrow
  keys move and fold. A click opens the node's side panel over the chat,
  and the tree stays clickable: you opens your factory's notebook, an
  agent its chat and notebook, a project its notebook, a task its
  details, and a task's agent its chat.

Agent and project panels show one mode at a time (`PanelModes`), Brief
first; `1`-`4` switch, and each agent and project reopens on its last
mode. An agent's: **Brief**, **Chat** (the compact embed, with its
density toggle), **Activity** (from the factory's records: tasks it
started, questions put to it and its answers, its notebook writes, each
task's step, outcome and PR; `activity()` in `lib/view.ts`) and
**Notebook**. A project's: **Brief**, **Lead chat**, **Tasks** and
**Notebook**.

Briefs (`lib/brief.ts`): every agent keeps a brief in its notebook (a
`brief` document in `agent:<id>`: Goal, Now, Decided, Needs you, Next),
every lead keeps its project's (`project:<id>`), and the chief of staff
keeps the factory's (`factory`: Needs you, Stuck, Moving, most important
first). Each opens its agent's or project's panel; the factory's brief
tops the Chief of staff page; and each node in the tree reads in one line
from its brief: what it needs from you, in blue, else what it's doing
now. A brief that needs you marks its node like a task waiting on you.

**Command** (`/command`), the projects and their leads:

- **Projects** down the left, with New project and New agent at the top
  and a dot on each project where something needs you (a task waiting on
  you, one that failed or ran out of turns, or a request that couldn't
  apply). `j`/`k` move between them. Tasks under no project show as
  Unfiled while they're recent. Your agents are listed at the foot by
  name; a click opens one in a side panel (`?agent=`) with its chat and
  its notebook, and a double-click renames it. New agent starts one from a
  role in your repo's `agents/`; New project creates the project with its
  lead.
- **The project's lead** (its newest agent with the `lead` role) fills the
  rest: its Home session in a frame, to talk to in place (`LeadSlot`),
  with its name under it, renamed in place.
  Without one, a line offers Create lead.
- **Asks**: only while something in the project waits on you, a thin line
  above the lead with the question and its answers. Answer it, or leave it
  to the lead.
- **Notebook**, in the project's header: a side panel (`?proj=`) with
  the project's brief, repo and lead, and its notebook to browse and edit.
- **Tasks**, folded away below the lead: each task opens in a side panel
  with its history, its agent, and Stop.
- **A health dot** in the corner: green, or red when the last tick failed
  or none came for two intervals (click it for the last tick, the next one,
  and whether the watcher is alive). A failed tick also shows as a red line
  above the lead.

**Workflows** (`/workflows`), the recipes in your repo as your conductor
last posted them, one card each: its description, its roles (the steps
each takes, its provider and access, and the agent, model, effort and
fast when the recipe sets them), and its flow as a diagram drawn from the
graph (`layout()` in `lib/graph.ts`): agent, script, human and final steps
each drawn their own way, edges labelled with outcomes, `max` on capped
steps, and edges that loop back dashed under the rest.
`/workflows/<name>` adds how the workflow runs over the last 7 or 30 days
or all time (`?window=`), from the events (`lib/workflows.ts`): runs,
success rate (succeeded against failed, cancelled and out of turns;
running and waiting ones left out), median and p90 wall time of finished
runs, the median time of each step (a turn from start to finish, a wait
until its answer), interventions per merged PR (— until the app counts
interventions), and the latest 20 runs, each linking to its panel on `/`.

`/inbox` goes to `/`. Side panels are search params on
either page (`components/panels.tsx`): `?run=`, `?turn=<task>` (the
task's agent), `?agent=` (`&tab=notebook`), `?proj=` and
`?notebook=factory`.

The pages only record requests. Nothing happens to a task until your
conductor picks it up. Nothing in the app sends messages to sessions.

API, for the conductor (`internalappsproxy-client --app factory-exp <path>`):

| Route | What it does |
|---|---|
| `GET /api/requests?pending=1` | Requests not yet applied, oldest first |
| `POST /api/requests/:id/applied` | Marks one applied; `{"error": "..."}` when it can never apply |
| `PUT /api/recipes`, `GET /api/recipes` | The recipes in your repo, with each state's kind, max, transitions and `actor`, and each recipe's `roles` (`name`, and optional `provider`, `access`, `agent`, `model`, `effort`, `model_provider`, `fast`), as your conductor last posted them; the PUT also takes the agent roles in `agents/` |
| `GET /api/workflows/stats?recipe=&since=` | How a workflow's runs went since `since` (`7d`, `30d`, the default, `all`, or an RFC 3339 time), your runs only: `{runs, running, succeeded, failed, success_rate, wall_ms: {median, p90}, steps: [{state, runs, median_ms}], interventions: {count, merged_prs, per_pr} or null, latest}`. Without `recipe`, every workflow you have; 404 for one you have neither posted nor run |
| `POST /api/requests` | A request from outside the pages, such as a lead's. A start: `{kind: "start", recipe, task, project?, by?: "lead"}`, which returns the task's `run_id` and works in the project's repo. An answer: `{kind: "answer", run_id, wait_seq, outcome, note, by?: "lead"}`; 409 when the task moved on or already has an answer on its way |
| `GET /api/asks`, `PUT /api/asks` | The questions the conductor put to leads, one per wait |
| `POST /api/asks/leave` | A lead leaves a question for you: `{run_id, wait_seq, why}` |
| `GET /api/tree` | Your factory as the Chief of staff page draws it: your chief of staff, each project with its lead, its tasks, and each task's agent and step, with a dot (`you`, `failed`, `lead`, `working`) where something is and each brief's one-line `status` |
| `GET /api/projects` | Your projects, each with its lead's id, name and session |
| `POST /api/projects` | A project and its lead, together: `{name, brief, repo?, message?}`; `message` is the lead's first message. The reply names the lead's agent id; 409 when the name is taken |
| `GET /api/agents` | Your agents, each with its name, and its project's name, brief and repo |
| `PATCH /api/agents/:id` | Names an agent: `{"name": "..."}`, one line of at most 64 characters; `null` or empty goes back to the name from its role and project. Agents name themselves this way |
| `POST /api/agents/:id/session` | Records the session the conductor created for an agent; 409 when it already has another |
| `PUT /api/heartbeat` | One tick or watcher pass: `{source, duration_ms, interval_s, error}` |
| `GET /api/schema` | The newest migration the database has, so the tick holds back an app that needs a newer one |
| `GET /api/notebook?scope=` | The documents in a notebook, without bodies: `factory`, `project:<id or name>` or `agent:<id>`; no scope lists every scope |
| `PUT /api/notebook` | Writes a document: `{scope, name, body, format?, base_version?, by?}` makes or updates it by name, `{id, body, ...}` by id. `format` is `markdown` (default) or `json`, and a JSON body may be the JSON itself. `base_version` refuses a write on top of one the writer hasn't read (409), and `0` only makes a new one. `by` is the writing agent's id |
| `GET /api/notebook/:id` | A document with its body; `?version=n` for an earlier version |
| `GET /api/notebook/:id/history` | Every version, newest first, even after a delete |
| `PATCH /api/notebook/:id` | Renames: `{name, base_version?, by?}`; 409 when the scope has one by that name |
| `DELETE /api/notebook/:id?by=&base_version=` | Deletes a document; its history stays |
| `GET /api/events?run=` | A run's event log |
| `POST /api/events` | Appends one event; 409 when the run already has that seq |
| `GET /api/runs` | One line per run, folded from the events |

The handlers are plain functions in `lib/api.ts`; `lib/view.ts` and
`lib/graph.ts` shape them for the pages. `conductor/dev.go` emulates this API
in a file for the conductor's dev mode, so keep the two in step.
`test/recipes.json` is what the conductor posts for the template's recipes;
a Go test keeps it current.

Data lives in the `factory_exp` schema of internal_apps_db (`lib/app-schema.ts`,
migrations in `drizzle/`):

- `events`: each run's event log, unique on `(owner, run_id, seq)`. That key
  is what stops two conductors (or a tick and a watcher) from driving one run.
- `requests`: starts, answers, stops and new agents (`create_agent`), with
  when each was applied and the error when it couldn't be.
- `recipes`: the recipe graphs and agent roles your conductor last posted,
  one row per owner.
- `heartbeats`: the last tick and the last watcher pass, for health.
- `projects`: name, brief and repo. A run's `effort` is its project's name,
  and a task started in it works in its repo. `lead_session_id` is from
  before agents and unused.
- `agents`: role, name, project and JPow session of each agent you
  started here. A project's lead is its newest agent with the `lead` role.
  An agent with no name goes by one from its role and project, such as
  "Payments lead".
- `notes`: the notebook. Named documents, markdown or JSON, under a scope
  (`factory`, `project:<id>` or `agent:<id>`), unique by name in it.
  Agents keep them as they like; nothing imposes sections.
- `note_versions`: every write, rename and delete of a note, with the note
  as it was after it.
- `asks`: each question the conductor put to a lead (a run's wait), and
  whether and why the lead left it for you. Needs you shows a task "with
  lead" until the lead answers or leaves it.

Every row's `owner` is the `X-Column-User` of whoever wrote it, and every
read is scoped to the caller, so each person sees only their own runs.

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

## Catalog entry

`catalog.json` is the app's catalog entry. Each version the conductor
uploads sends it, so edit it there when what the app does changes.

## Dependencies

Exactly the template's, with its lockfile unchanged. On 2026-12-10 every pinned
version was more than a week old and `npm audit` found nothing. The
[dependencies guide](https://internalapps.column.com/home/documentation/apps#dependencies)
has the rules for changing them.

## UI

Built from the vendored Column UI kit in `components/ui`, which stays as
synced. `AGENTS.md` has the rules.
