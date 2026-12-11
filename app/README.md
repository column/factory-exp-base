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
`GET /api/recipes`: the UI never shows or names them, nor the
conductor.

In a slim sidebar: Desk, first, with a badge counting what's on it; then
Chief of staff and Briefing.

**Chief of staff** (`/`), the top:

- **The briefing** on the left, where you land (see Briefing below), with
  a **Chat** tab beside it: the chat with your chief of staff, an agent with the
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
  and Done. The app can't see a PR's state, so one stays until Done, which
  records it in the JSON doc `desk-done` in the `factory` scope. A PR the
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

`/workflows` and `/inbox` go to `/`. Side panels are search params on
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
| `PUT /api/recipes`, `GET /api/recipes` | The recipes in your repo, with each state's kind, max and transitions, as your conductor last posted them; the PUT also takes the agent roles in `agents/` |
| `POST /api/requests` | A request from outside the pages, such as a lead's. A start: `{kind: "start", recipe, task, project?, by?: "lead"}`, which returns the task's `run_id` and works in the project's repo. An answer: `{kind: "answer", run_id, wait_seq, outcome, note, by?: "lead"}`; 409 when the task moved on or already has an answer on its way. A decide: `{kind: "decide", project, note_id, note_version, choice, note?}` marks a decision doc decided; 409 when it already is or has moved past `note_version` |
| `GET /api/asks`, `PUT /api/asks` | The questions the conductor put to leads, one per wait |
| `POST /api/asks/leave` | A lead leaves a question for you: `{run_id, wait_seq, why}` |
| `GET /api/desk` | Your desk as `/desk` shows it: `{doc?, items, count}`, where items are the desk doc's numbered items (`doc`), tasks waiting on you (`task`), PRs ready to merge (`pr`) and open decisions (`decision`), and count is the nav's badge |
| `GET /api/tree` | Your factory as the Chief of staff page draws it: your chief of staff, each project with its lead, its tasks, and each task's agent and step, with a dot (`you`, `failed`, `lead`, `working`) where something is |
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
- `requests`: starts, answers, stops, new agents (`create_agent`) and
  decisions (`decide`), with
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
