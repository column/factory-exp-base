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

In a slim sidebar: Desk, first, with a badge counting what's on it; then
Chief of staff, Briefing and Workflows.

**Chief of staff** (`/`), the top:

- **The briefing** on the left, where you land (see Briefing below), with
  a **Chat** tab beside it: the chat with your chief of staff, an agent with the
  `chief_of_staff` role, one per person, made the first time you come
  here (when your repo has the role). You delegate to it; it hands work to
  leads, makes projects with their leads when work fits none, follows up,
  and tells you only what needs you. Its name renames in place; Notebook
  opens its own.
- **A health dot** in the chat's header: green, or red when the last tick
  failed or none came for two intervals (click it for the last tick, the
  next one, and whether the watcher is alive). A failed tick also shows as
  a red line under the header.
- **Your factory as a tree** on the right (`FactoryTree`, from `tree()` in
  `lib/view.ts`): you and your chief of staff at the root, then each
  project with its lead, its tasks, and each task's agent and step. Tasks
  under no project show as Unfiled while they're recent; tasks that ended
  a while ago are counted, not shown. Every level folds (kept per
  browser); a dot shows the most urgent thing under a node: `you` on a
  task waiting on you (or one its lead left for you) and on a project with
  a request that couldn't apply, `failed`, `lead` while a question is with
  the lead, `working`. It marks its project and the root. Arrow keys move
  and fold. A click opens the node's side panel over the chat, and the
  tree stays clickable: you opens your factory's notebook, an agent its
  chat and notebook, a project its notebook, a task its details (where a
  waiting task is answered, and any task stopped), and a task's agent its
  chat. Tasks show by name, with their whole text in the details.
- **New project** and **New agent**, in the tree's header. New project
  creates the project with its lead; New agent starts one from a role in
  your repo's `agents/`.

Agent and project panels show one mode at a time (`PanelModes`), Brief
first; `1`-`4` switch, and each agent and project reopens on its last
mode. An agent's: **Brief**, **Chat** (the compact embed, with its
density toggle), **Activity** (from the factory's records: tasks it
started, questions put to it and its answers, its notebook writes, each
task's step, outcome and PR; `activity()` in `lib/view.ts`) and
**Notebook**. A project's: **Brief**, **Lead chat**, **Tasks** and
**Notebook**. A project's header has Retire: after a confirm, it retires
the project (`DELETE /api/projects/:id`) and goes back to `/`; while a
task of it is running or waiting, it says which instead. A retired
project leaves the tree with its agents, and its tasks don't come back as
Unfiled.

**Desk** (`/desk`, full width): what explicitly needs you, each with its
action (`components/desk.tsx`, `desk()` in `lib/api.ts`, the pure parts in
`lib/desk.ts`). The briefing is status; the desk is actions. With nothing
on it, it says "Nothing needs you." and the nav shows no badge.

- **The chief of staff's doc**: the notebook doc `desk` in the `factory`
  scope, rendered with the notebook's markdown. Under `## On the desk`,
  each numbered item gets a Done button, which removes it through the
  notebook as you, on top of the version the page read, so history keeps
  it; when the doc changed since, it says "Changed, reload". The
  `## What goes on the desk` section, the rule, shows folded.
- **Tasks to answer**: tasks waiting on you with no lead on them, or that
  a lead left for you; Answer opens the task's panel on `/` with its
  answer form.
- **Ready to merge**: the PRs of tasks that succeeded, each with Open PR
  and Done. One leaves once the conductor's PR check sees it merged or
  closed (`pr_state`), or on Done, which records it in the JSON doc `desk-done` in the `factory` scope. A PR the
  doc names shows once, as the doc's item; that item's Done marks the PR
  done too.
- **Decisions**: open decision docs, as on the briefing, with their
  buttons and note, through the same `decide` request.

The badge counts the doc's numbered items and the live ones, worked out
on the server in the layout (`deskCount` in `lib/desk.ts`). The briefing's
Needs you links to the desk. `GET /api/desk` returns the same items for
agents.

**Briefing** (`/briefing`, full width, and the main page's first tab):
one place to review status and decide (`components/briefing.tsx`,
`briefing()` in `lib/api.ts`).

- **The chief of staff's doc**: the notebook doc `briefing` in the
  `factory` scope, with sections Needs you, In flight and Done, which the
  chief keeps current. Without one, an empty state says the chief writes
  it.
- **Open decisions** under Needs you: every project notebook doc named
  `decisions/<slug>` whose header says `status: open`, oldest first, with
  its body. A lead writes one instead of asking in chat:

  ```
  ---
  status: open
  options: [a, b]
  recommend: a
  ---
  ## Options ...
  ```

  Each gets a button per option (approve and reject when it lists none;
  the recommended one is blue) and a note. A click is a `decide` request:
  it rewrites the header to `status: decided` and `choice: <option>`
  through the notebook, so the doc's history keeps it, and records
  `{project, note_id, note_version, choice, note}`. The conductor applies
  it by sending the project's lead the choice and note as a message that
  starts `factory-decision: <id>/<version>`, the way it sends leads their
  asks; a busy lead gets it after its turn.

Notebook markdown (`components/markdown.tsx`) renders GFM tables, and:

- **Task links**: `[name](task:name)` opens the task on the main page,
  `/?task=<name>`. Other links go only to http(s) and mailto.
- **Diagrams**, inline: a ```` ```mermaid ```` block (mermaid, loaded only
  when a doc has one, in strict mode), a ```` ```svg ```` block, and an image
  link to an `.svg` on internalapps or on the app's own origin, such as one from the
  diagram app. Inline SVG and mermaid's output go through `sanitizeSvg`
  (`lib/briefing.ts`), which keeps the drawing and drops scripts, event
  handlers, foreign objects, outside references and doctypes; every
  diagram is drawn as an `<img>`, where nothing in it runs.

Briefs (`lib/brief.ts`): every agent keeps a brief in its notebook (a
`brief` document in `agent:<id>`: Goal, Now, Decided, Needs you, Next),
every lead keeps its project's (`project:<id>`), and the chief of staff
keeps the factory's (`factory`: Needs you, Stuck, Moving, most important
first). Each opens its agent's or project's panel; the factory's brief
tops the Chief of staff page; and each node in the tree reads in one line
from its brief: what it needs from you, in blue, else what it's doing
now. A brief that needs you marks its node like a task waiting on you.

`/command` and `/inbox` go to `/`; `/command` keeps the side panel its
link had open. Side panels are search params
(`components/panels.tsx`): `?run=`, `?turn=<task>` (the task's agent),
`?agent=` (`&tab=notebook`), `?proj=` and `?notebook=factory`.

**Task names.** Every task goes by a short name, a lowercase slug such as
`screenshot-paste` (2 to 40 of `a-z`, `0-9` and `-`), unique in its
project. A start without one gets one from its first few meaningful words,
with `-2`, `-3` on when taken. Runs from before names get one the same way
when read, in the order they started, so it stays put.

**Links into the tree** (`resolveLink` in `lib/names.ts`). The root takes
`?task=<name>&project=<project>` (an empty project for a task under
no project), `?task=<name>` (when one project has
that name; else it lists the matches), `?project=<name>` and
`?agent=<name or id>`. Each redirects to the node's panel, which the tree
unfolds to and selects: a task's agent's chat (`?turn=`) while one is on
it, or else the task's details (`?run=`). The API's `link` fields are
these URLs, absolute: `https://internalapps.column.com/factory-exp/?task=...`.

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
until its answer), interventions per merged PR (from `interventions()`, — with no merged
PR), and the latest 20 runs, each linking to its panel on `/` by name.

The pages only record requests. Nothing happens to a task until your
conductor picks it up. Nothing in the app sends messages to sessions.

API, for the conductor (`internalappsproxy-client --app factory-exp <path>`):

| Route | What it does |
|---|---|
| `GET /api/requests?pending=1` | Requests not yet applied, oldest first |
| `POST /api/requests/:id/applied` | Marks one applied; `{"error": "..."}` when it can never apply |
| `PUT /api/recipes`, `GET /api/recipes` | The recipes in your repo, with each state's kind, max, transitions and `actor`, and each recipe's `roles` (`name`, and optional `provider`, `access`, `agent`, `model`, `effort`, `model_provider`, `fast`), as your conductor last posted them; the PUT also takes the agent roles in `agents/` |
| `GET /api/workflows/stats?recipe=&since=` | How a workflow's runs went since `since` (`7d`, `30d`, the default, `all`, or an RFC 3339 time), your runs only: `{runs, running, succeeded, failed, success_rate, wall_ms: {median, p90}, steps: [{state, runs, median_ms}], interventions: {count, merged_prs, per_pr} or null, latest}`. Without `recipe`, every workflow you have; 404 for one you have neither posted nor run |
| `POST /api/requests` | A request from outside the pages, such as a lead's. A start: `{kind: "start", recipe, task, name?, project?, repo?, base?, by?: "lead"}`, which returns the task's `run_id`, `name` and `link`, and works in `repo` (owner/name) from `base` (a branch; default the repo's default branch), or else in the project's repo; 400 for a repo outside the `column` org. `name` is the task's short name; 409 when the project has a task by it, and one is made from the task without it. An answer: `{kind: "answer", run_id, wait_seq, outcome, note, by?: "lead"}`; 409 when the task moved on or already has an answer on its way, or a start names a retired project. A decide: `{kind: "decide", project, note_id, note_version, choice, note?}` marks a decision doc decided; 409 when it already is or has moved past `note_version` |
| `GET /api/asks`, `PUT /api/asks` | The questions the conductor put to leads, one per wait |
| `POST /api/asks/leave` | A lead leaves a question for you: `{run_id, wait_seq, why}` |
| `GET /api/desk` | Your desk as `/desk` shows it: `{doc?, items, count}`, where items are the desk doc's numbered items (`doc`), tasks waiting on you (`task`), PRs ready to merge (`pr`) and open decisions (`decision`), and count is the nav's badge |
| `GET /api/tree` | Your factory as the Chief of staff page draws it: your chief of staff, each project with its lead, its tasks (each with its `name` and `description`), and each task's agent and step, with a dot (`you`, `failed`, `lead`, `working`) where something is and each brief's one-line `status`. Every task, project and agent has its `link` |
| `GET /api/projects` | Your projects, each with its `link` and its lead's id, name, session and `link` |
| `POST /api/projects` | A project and its lead, together: `{name, brief, repo?, message?}`; `message` is the lead's first message. The reply names the lead's agent id; 409 when the name is taken, by a retired project too |
| `DELETE /api/projects/:id` | Retires a project: it and its agents, lead included, leave the projects, agents and tree, and its agents still starting get no session. Its runs, events and notebooks stay. 409 with the task ids (`runs`) while any of its tasks is running, waiting or about to start; 404 for no such project; retiring it again is a 200 |
| `GET /api/agents` | Your agents, each with its name, `link`, and its project's name, brief and repo |
| `PATCH /api/agents/:id` | Names an agent: `{"name": "..."}`, one line of at most 64 characters; `null` or empty goes back to the name from its role and project. Agents name themselves this way |
| `POST /api/agents/:id/session` | Records the session the conductor created for an agent; 409 when it already has another, or its project is retired |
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
| `GET /api/runs` | One line per run, folded from the events, with its `name`, `description` (the task's whole text, also `task`) and `link` |
| `GET /api/interventions?since=<RFC3339>` | Every time you had to step in since then (default: the last 24 hours), for the mandate: `{since, interventions: [{kind, run_id, project, at, pr, detail}], merged_prs}`, sorted by `at`. `kind` is `answer` (yours, not a lead's), `interrupt` (a stop, or what you did in an agent's session during its turn), `hand_fix` and `closed_pr` (from the conductor's PR check), `failed` (ended failed or out of turns), or `stalled`: running or waiting with no event for 24 hours, or succeeded with its PR still open 3 days after. A stall is listed while it lasts, at the time it began, which may be before `since`. `merged_prs` counts run PRs merged since. Weights are the reader's |

The handlers are plain functions in `lib/api.ts`; `lib/view.ts` and
`lib/graph.ts` shape them for the pages. `conductor/dev.go` emulates this API
in a file for the conductor's dev mode, so keep the two in step.
`test/recipes.json` is what the conductor posts for the template's recipes;
a Go test keeps it current.

Data lives in the `factory_exp` schema of internal_apps_db (`lib/app-schema.ts`,
migrations in `drizzle/`):

- `events`: each run's event log, unique on `(owner, run_id, seq)`. That key
  is what stops two conductors (or a tick and a watcher) from driving one run.
  A run's `run_started` carries its task's `name`, as the conductor got it
  in the start. Besides the runner's events, the conductor's PR check appends
  `intervention` (`kind` `hand_fix` or `closed_pr`, with `pr`, `sha` and
  `detail`) and `pr_merged`, which don't move the run. Interventions are
  read from here: answers and stops are already events, so there is no
  table of their own.
- `requests`: starts, answers, stops, new agents (`create_agent`) and
  decisions (`decide`), with when each was applied and the error when it
  couldn't be. A start's data holds its task's `name`.
- `recipes`: the recipe graphs and agent roles your conductor last posted,
  one row per owner.
- `heartbeats`: the last tick and the last watcher pass, for health.
- `projects`: name, brief and repo. A run's `effort` is its project's name,
  and a task started in it works in its repo unless the start names
  another. `retired_at` is set when it
  is retired: the row stays, rather than being deleted, because runs name
  it by name and notebooks by `project:<id>` and its agents' `agent:<id>`,
  and so it can be undone. `lead_session_id` is from before agents and
  unused; `archived_at` hides a row everywhere and nothing sets it.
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
  whether and why the lead left it for you. The tree shows a task "with
  lead" until the lead answers or leaves it.

Every row's `owner` is the `X-Column-User` of whoever wrote it, and every
read is scoped to the caller, so each person sees only their own runs.

## Install

The app installs as a standalone app (a PWA): it opens in its own window,
with no browser tab strip or URL bar, from your dock, taskbar or home screen.

- **Chrome or Edge** (desktop): open https://internalapps.column.com/factory-exp,
  then the install icon at the right of the address bar, or ⋮ > Cast, save,
  and share > Install page as app.
- **Safari on macOS**: File > Add to Dock.
- **Safari on iOS or iPadOS**: Share > Add to Home Screen.

Installed, the sidebar shows a back arrow (there's no browser back button)
and Copy link at its foot copies the view you're on, with its open panel, to
share. Links to GitHub and Home sessions open in your browser.

The manifest is `app/manifest.ts`, with its icons in `public/`. It's fetched
with credentials (`crossorigin="use-credentials"`, in `app/layout.tsx`) so the
auth proxy lets it through. Chrome and Edge install without a service
worker, and the app has no offline mode.

There is a service worker, `public/sw.js`, for one reason: it keeps the portal
from injecting its nav bar. The internalapps proxy adds the nav only to
requests sent with `Sec-Fetch-Mode: navigate`; the worker re-fetches each page
load itself, so the proxy sees a plain fetch. That relies on proxy behavior,
not a supported switch. The worker caches nothing, and redirects (such as an
expired session's sign-in) still go through. It registers only in production
builds. Two kill switches:

- **One browser:** open any page with `?sw=off`. It unregisters the worker and
  stays off in that browser (localStorage) until you open a page with
  `?sw=on`. Reload once afterwards.
- **Everyone:** set `VERSION` in `public/sw.js` to `'off'` and deploy. On its
  next update check each browser's worker unregisters itself and reloads its
  open windows. To bring it back, set `VERSION` to anything else.

## Run locally

You need Node.js 20.9+ and Tailscale. Put this in `.env.local`:

```sh
LOCAL_USER=you@column.com
INTERNALAPPSPROXY_INTERNALAPPSDB_URL=mysql://me@internalappsproxy-internalappsdb-live.tail3d4e4.ts.net:3306/
```

```sh
npm ci
npm test       # the API handlers, without a database
npm run typecheck  # tsc --noEmit
npm run check  # both; run this before pushing
npm run dev
```

Schema changes: edit `lib/app-schema.ts`, then `npm run db:generate` and
`npm run db:migrate` as `me`, which needs owner rights on `factory_exp`.

## Catalog entry

`catalog.json` is the app's catalog entry. Each version the conductor
uploads sends it, so edit it there when what the app does changes.

## Dependencies

The template's, plus `mermaid` 12.4.1 for diagrams. On 2026-12-10 every
pinned version was more than a week old and `npm audit` found nothing; on
2026-12-11 mermaid (released 2026-12-01) went in with
`npm install --before=2026-12-04`, and `npm audit` and osv.dev found
nothing in it or the 105 packages it brings. The
[dependencies guide](https://internalapps.column.com/home/documentation/apps#dependencies)
has the rules for changing them.

## UI

Built from the vendored Column UI kit in `components/ui`, which stays as
synced. `AGENTS.md` has the rules.
