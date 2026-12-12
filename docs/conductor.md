# The conductor

The conductor is one private JPow schedule that its owner creates. Each run of
the schedule is one tick: its prompt runs
[`scripts/conductor-tick.sh`](../scripts/conductor-tick.sh), which brings the
person's repo and this engine repo up to date in the session's workspace,
builds `conductor`, starts a watcher if none is alive, and runs
`conductor tick` against the person's repo.

A tick:

1. posts the recipes in the person's repo to the factory app (`PUT /api/recipes`), each with its graph (states, their kind and max, transitions, and the escalate state), so the app can offer and draw them;
2. applies the requests people made in the app (start, answer, stop), and marks each one applied, with an error if it can never apply;
3. starts the day's [mandate](#the-daily-mandate) run, once its time has come;
4. drives each open run for a few seconds (`-drive`, default 5s), leaving a turn that is still running for the next pass;
5. tells the chief of staff what may need the person (see below);
6. records itself in the app (`PUT /api/heartbeat`): how long it took, whether it failed, and the schedule's interval, so the app can say the conductor is alive and when the next tick is due;
7. exits.

## The watcher

JPow runs the schedule every 10 minutes, so an answer or a stop made in the
app would wait up to that long. `conductor watch` does a tick's work every
few seconds (`-every`, default 3s, driving each run for 1s), so they take
effect in seconds. It posts the recipes only when they change, and a
heartbeat every 30 seconds, which the health dot shows as the watcher being alive.

To read the conductor's health without the app, query its database:
`internalappsproxy-client sql "SELECT * FROM factory_exp.heartbeats"` returns
the owner's `tick` and `watch` rows, each with when it last ran and its last
error. There's no GET route for heartbeats.

The tick script supervises it. If `factory/state/watch.pid` names no live
`conductor watch`, it starts one in the background with `nohup` (and
`setsid`, where the box has it), logging to `factory/state/watch.log`, then
does its normal tick and exits. A watcher holds `watch.pid` locked for its
life, so a box runs one. When the tick script builds a different conductor,
the watcher finishes its pass and restarts into the new binary.

A tick and the watcher take turns: each pass holds `factory/state/tick.lock`,
and a run whose agent turn is still starting is skipped (see
[Starts don't block a pass](#starts-dont-block-a-pass)),
and a tick waits up to a minute for the watcher's pass to end. Without that,
a pass that reads a run between another pass's `turn_started` and
`turn_handle` would call the turn lost and start it again. The tick script
checks out the person's repo under the same lock (where the box has
`flock`), so a pass never reads a recipe mid-checkout. Between boxes, the
app's unique `(owner, run, seq)` stops a second writer.

If JPow kills background processes when a turn ends, there is no watcher
between ticks, and the factory falls back to tick speed: answers and stops
take effect at the next tick. Nothing else changes.

Every run's events live in the app, which keeps each person's `(run, seq)`
unique, and a tick holds a lock in the state directory while it runs, so a
missed, repeated or overlapping tick repeats nothing. Each run's copy of its
recipe and its turn files (hand-offs, results, script logs) stay on the box
under `factory/state/runs/<run>/`. Script turns run in that directory; a
recipe's own scripts are at `recipe/<script>`.

## Agents

People start long-lived agents from the app: New agent picks a role, the
base name of an `agents/<role>.md` in the person's repo (the tick posts the
list with the recipes), an optional project and a first message. The app
writes the agent's row and a `create_agent` request; the conductor applies
it by creating a JPow session as the person, recording its id
(`POST /api/agents/:id/session`), and sending the role's prompt, the
project's name, brief and repo, and the first message. Each step checks
whether an earlier pass did it. A role's prompt may use `{person}` and
`{workflows}`, which becomes the list of recipes in the person's repo, each
with its `description`. A project's lead is its newest agent with the
`lead` role; New project always creates one.

Leads, not people, pick workflows: they start tasks with
`POST /api/requests {kind: start}`, follow them with `GET /api/runs`, and
write new recipes in the person's repo when none fits. `conductor check
-repo DIR` loads every recipe and role the way a tick would, lists them, and
fails when one doesn't load, so a lead can check a recipe before merging
it.

`conductor canary -repo DIR [-recipes a,b]` goes further, for the recipes
named (all without `-recipes`):

- **One turn per role.** Each jpow role gets a new session with its
  agent config, is sent "reply with the single word ok", and has 3 minutes
  to reply (creating the session has the usual 5). A session that closes,
  errors or replies anything else fails, with the session's text. The
  Sessions API can't close a session, so the canary aborts it after and it
  idles out.
- **Outcome lint.** Every outcome a `run:` script can produce (its
  `outcome: X` lines; exit 0 ok, 1 fail, 2 or more error) must be in the
  state's `on:`. stuck and error are implicit only in a recipe with
  `escalate:`: the runner sends them there, and without one it ends the
  run failed.
- **GitHub-write lint.** A `run:` script calling `gh pr
  create|ready|merge|comment|edit`, or `gh api` with a non-GET method (or
  fields, which make it POST, outside graphql), fails: the bot may only
  push. Printed `factory-do:` lines are the agent's to run and don't count;
  a line that must write says `# bot-write-ok: <reason>`, as open-pr.sh's
  create and edit do.

`vibe-check.sh` runs the canary on the merged checkout when the diff
touches `recipes/**`, `template/recipes/**`, `agents/**` or
`template/agents/**`, with `-repo` the directory holding them and
`-recipes` the recipes touched; an `agents/<role>.md` change canaries each
recipe with a role of that name. A failing canary fails the check (exit 1,
back to the builder) with its output, so a recipe, prompt or model change
can't merge until each changed role has taken one real turn. The
conductor's own merge-time runs of `vibe-check.sh` (auto-merge and branch
mode) get `FACTORY_CONDUCTOR` for it too.

## Questions go to the lead first

When a task waits on a person and its project has a lead, the conductor
puts the question to the lead first (`conductor/leads.go`), once per wait:
the task, the step and why it stopped, the answers it takes and where each
leads, the last agent output, and the exact calls to answer it or leave it
for the person:

```sh
internalappsproxy-client --app factory-exp --data @- /api/requests <<'EOF'
{"kind": "answer", "run_id": "...", "wait_seq": 7, "outcome": "go", "note": "...", "by": "lead"}
EOF
internalappsproxy-client --app factory-exp --data @- /api/asks/leave <<'EOF'
{"run_id": "...", "wait_seq": 7, "why": "one line for the person"}
EOF
```

The lead's session acts as the person, so the app takes its answer like
theirs, but marked `by: lead`: the runner records who answered, the next
agent's hand-off says the note is the lead's, and the answer doesn't count
as the person stepping in. When the lead is busy (its session refuses the
message), the next pass asks again; a lead whose session has closed isn't
asked: the next pass asks the project's next newest lead, if it has one.
A lead's session that is gone (a 404) counts as closed. `PUT /api/asks`
records each question, so it is asked once.

When the task escalated because its turn could not start (an infra
failure, see [Failed starts are retried](#failed-starts-are-retried)), the
question says so: it is not a question about the work, the lead can answer
`go` to try the step again, and an `Infra failure` section gives the error
and each attempt with its time and error. The question goes to the person
only when the lead leaves it for them, or when the task has no project or
its project has no lead. Until
the lead answers, Needs you shows the task "with lead"; the person can
answer at any time, and the first answer wins: the app refuses an answer
while another is pending or once the task moved on.

## Waking the chief of staff

The chief of staff runs only when the person messages it, so each tick
(never the watcher) messages its session when something needs its judgment
(`conductor/notify.go`). The mechanical work is the conductor's: it merges
the vibe repos' PRs ([Auto-merge](#auto-merge)), retries tasks parked on an
infra failure ([Failed starts are retried](#failed-starts-are-retried)),
regenerates `factory/now`, and tells leads of task ends, stalls, conflicts
and failed checks. None of that wakes the chief. The chief is the newest agent with the
`chief_of_staff` role that has a session; with none, the tick skips this
quietly. Each item is one line, with its task, project and the PR or the
task's page in the app, and has a key so it is sent once:

| Item | Key |
|---|---|
| A task waits on the person with no lead to ask, or its lead left the question for them (`left_at` on its ask) | `wait:<run>:<wait_seq>` |
| A task succeeded with a PR, once it is ready: for the person to review, or, in the factory's repos while `auto_merge` is off, for the chief to merge | `ready:<run>:<pr>` |
| A PR auto-merge refused because it touches the mandate's brakes, secrets or grants, each head | `automerge:<pr>:<head>` |
| What held the tick back: a failed engine commit, a deploy or migration hold. Keyed on the text without commit SHAs, timestamps and `vN`, so an unchanged error isn't told again when main moves; the key stays until the tick is clear, which sends one `Recovered` line | `tick:<hash of the reason>` |
| A stall its lead was told of (`factory-stalled:`, below) and didn't clear in 15m: the turn still runs. Its key stays while the turn runs | `stalled:<run>:<turn>` |
| A `decisions/*` or `plans/*` document whose front matter says `status: open`, each version: in the `factory` notebook, or in a project's when the front matter names column/column, infra, grants or prod | `doc:<id>:<version>` |
| A lead whose session is idle, with messages queued for it in the chief's JSON doc `agent:<chief id>` / `queue` (`[{"to": <agent id>, "message", "since"}]`) | `queue:<agent>:<hash of its messages>` |

Task ends, ready or merged PRs in the vibe repos (with `auto_merge: on`),
infra retries, conflicts and requests that couldn't apply are not items:
leads, the conductor and the app have them.

The keys sent live in the app, in a JSON document in the chief's own
notebook, `agent:<chief id>` / `conductor/notices`, not in the state
directory, because the box a tick runs on can change. The notebook needs no
new table or migration, which matters while the app isn't deployed with the
engine, and the chief can read what it was told. Ticks on one box take
turns on `state/notify.lock`, and write the document with `base_version`.
It keeps only the keys still current, so it doesn't grow with every wait,
and it is written only when they change; a hold that clears and comes back
is sent again.

- **No flood on the first tick.** With no document yet (a fresh deploy, or a
  new chief), the tick records every current item as sent and sends nothing.
- **A failed send is retried.** The keys are recorded only after the session
  took the message. A busy chief (409) gets everything new at the next tick,
  in one message. A crash between sending and recording sends those items
  again.
- **An app with no notebook** (404) is logged and skipped. Nothing here
  turns the tick's heartbeat red: a chief that can't be told is logged in
  the tick's output.

### The heartbeat and the wake cap

When nothing has gone to the chief for `chief_heartbeat` (default `30m`)
and an item is still pending (sent and still current, or waiting on the
cap), the tick sends a `factory-digest:` instead, so the chief runs its wake
routine (its prompt) without waiting on the person: tasks by project, idle
leads, open PRs from tasks, and open decision and plan docs. Overnight,
22:00 to 07:00 Pacific, the wait is `chief_heartbeat_night` (default
`2h`), and with nothing running or waiting there is no digest at all.
Either is a duration of a minute or more, or `off`.

- **Events first.** A digest goes only on a tick with no new item; a notice
  resets the wait the same way.
- **Never interrupt.** A busy chief (409) keeps everything for the next
  tick, which sends one message; a refused digest is just tried again.
- **One line of what was handled.** Every message ends with one line of
  what the conductor did since the chief's last wake: PRs auto-merged,
  retries (`turn_retry` events and its infra answers, in tasks touched
  since), messages to leads (`lead_told` and `lead_stalled` told), the
  sends the chief refused (409), and `N/cap wakes today`.
- **The cap.** `chief_wake_cap` (default 60) bounds the messages a Pacific
  day. At the cap, only `wait:` items and tick holds go; the rest stay
  unsent, and go in one message the next day, and no digest goes.

The notices document keeps it: `wake` (the last message), `day` and `wakes`
(the count that Pacific day), `busy` (409s since `wake`) and `auto`
(auto-merges since `wake`). Seeding sets
`wake`, so a fresh chief gets its first digest after one heartbeat.

Turn it off with `notify_chief: off` in factory.yaml; the default is `on`.
Dev mode has no JPow sessions, so it never sends.

## The now doc

Each tick also regenerates `factory/now`, the notebook's live view: the
inbox count from GET /api/desk, then each project in GET /api/tree with its
live tasks (state, age, PR) or `idle`, and its three latest finished tasks.
It writes only when the doc changed beyond the ages and the `Last:` line, or
when the last write is 30 minutes old, and skips a tick whose write gets a
409. Errors are only logged. Turn it off with `now_doc: off` in factory.yaml;
the default is `on`.

## The daily mandate

`mandate:` in factory.yaml is when the conductor starts the person's daily
mandate run: a time of day and an IANA zone, such as
`mandate: 07:00 America/Los_Angeles` (a time alone is UTC), or `off`, the
default and what the template ships, so nobody gets one unasked. A value
that doesn't parse turns the mandate off and shows as the tick's error (the
watcher says it once); everything else goes on. Once the
time has passed on a day in that zone, the next pass, a tick's or the
watcher's, starts `recipes/mandate` as run `mandate-<yyyymmdd>`, with the
person's repo (from its checkout's origin) as the run's repo and
`factory/mandate-<yyyymmdd>` as its branch. A day the conductor missed
entirely isn't made up. A repo without `recipes/mandate` gets no run, and the
pass says so once a day.

The run id is the day, so a day never gets two: a pass that finds the run's
events in the app starts nothing, a restarted conductor or a new box reads
the same events, and passes racing to start it (a tick and the watcher, or
two boxes) all append its first event, where the app's unique
`(owner, run, seq)` lets one through. The losers start nothing and report
nothing.

Mandate runs belong to no project. When one waits, the person answers,
unless factory.yaml's `mandate_lead_project` names a project: then that
project's lead gets the mandate's asks, infra failures, stalls, ends and
merge hand-offs, as for a task of its own, and a lead's answer doesn't
count as an intervention. The run's
own answers, failures and stalls don't count against it either (its brief
leaves out run ids starting `mandate-`), except a PR of its own that a
person closes, which counts as a closed PR.

The recipe (`template/recipes/mandate/`) is a retro, then housekeeping, then
at most one fix:

- **brief** (`brief.sh`) leads with the headline, today's and yesterday's:
  attention per merge (the person's messages in agents' sessions, which the
  brief reads through the Sessions API, plus new desk items plus their
  answers, over the PRs and branches merged) and merge lag p50/p90 (task
  end to merge, with the tasks still unmerged counted apart), from `GET
  /api/interventions?since=&until=`. Then it reads the last day's
  interventions and prints the score: weighted interventions per merged PR, a closed
  PR weighing `closed_pr_weight`. It lists the interventions, and the
  mandate's own PRs from the last `revert_window` with the score over equal
  spans before and after each merged. Then, a line each, what the retro
  reads: each project's notebook `state` doc and its age, open PRs from
  tasks, notebook docs untouched for 14 days,
  projects idle for 14 days with nothing running, and yesterday's
  `factory/retro/<date>` with the branch of its fix PR. A part it can't read
  is left out or says so. The parts are read at once and printed in order,
  each within 3m: one past that prints `<part>: skipped` and the rest go on. It stays under the 40 lines a script's output
  keeps in the next hand-off, so the agents fetch the rest themselves: the
  retro reads the person's messages to the chief of staff (its session's
  events, through the Sessions API) and `GET /api/workflows/stats`, and
  housekeeping finds merged `factory/*` branches with `gh`.
- **retro** (`retro.md`), a JPow agent, checks whether yesterday's fix
  helped with the same counts before and after, then writes the notebook
  doc `factory/retro/<date>` (today in the mandate's zone, YYYY-MM-DD): what
  hurt, ranked by the person's attention, the root cause, one fix, and an
  empty `## Housekeeping` log. "Nothing to fix" needs a one-line reason.
- **housekeeping** (`housekeeping.md`), a JPow agent working only in
  GitHub (the person's and the engine's repos) and the factory app, closes
  stale or superseded task PRs with a note, deletes merged `factory/*`
  branches, renames notebook docs older than 30 days and not linked from a
  state doc or the briefing to `archive/<name>`, refreshes
  `factory/roadmap`, `desk` and `briefing`, and retires projects idle for 14
  days with nothing running (`DELETE /api/projects/:id`, which is
  reversible). It logs each action under `## Housekeeping` in the retro doc,
  one per line: `close-pr <url>`, `delete-branch <owner/repo> <branch>`,
  `archive-doc <id> <name>`, `refresh-doc <scope>/<name>` or
  `retire-project <id> <name>`.
- **housekeeping-check** (`housekeeping-check.sh`) fails, sending the agent
  back to housekeeping (at most three times, then to the person), when the
  retro doc is missing, or when a log line names an action it doesn't know,
  anything in column/column, a branch outside the two repos, not
  `factory/*` or whose PR never merged (from `gh pr list --head`), a closed
  PR that isn't closed, isn't on a `factory/*` branch or was approved (`gh pr
  view`), or a retired project logged without its name or with a running or
  waiting task (`GET /api/runs`). The person, once it escalates, can send it
  back to housekeeping or on to propose. It
  verifies only logged actions, so an action left out of the log gets past
  it; housekeeping.md requires every action logged, and only the prompt
  enforces that. A log line `- undone: <action>` is an action taken back,
  checked in reverse: the PR is open again, the branch exists again, the
  project is back in `GET /api/projects`. "Approved" means any approving
  review in `latestReviews`, since `reviewDecision` stays empty on a branch
  that doesn't require reviews. A retired project's logged id and name must
  both be gone from `GET /api/projects`.
- **propose**, one JPow agent with write access, whose prompt is the plan's
  with `{person}` and `{revert_window}` filled in. It makes the retro's one
  fix as at most one draft PR against the person's repo with the evidence,
  or changes nothing and ends with no `pr`.
- **gate** (`gate.sh`) fails, sending the agent back (at most three times,
  then to the person), when the run opened more than one PR (from its
  branch, or naming the run), when its PR isn't a draft or was merged, or
  when the diff changes anything but prompts (`.md`) and recipes'
  `recipe.yaml`, or in those touches `recipes/mandate/`, an `access`,
  `run:`, `next:`, `on:`, `start:` or `escalate:` line of a recipe.yaml (its
  grants, the script steps that gate it, and the routes into them), a
  `check*` file, a grant, or anything that looks like a secret. A PR the
  agent closed without merging doesn't count, so it can take one back.
  factory.yaml, scripts and `.github/` are the person's. A run with no PR
  passes.
  The gate knows a run's PRs by branch, run id and the reported `pr`; a PR
  the agent opened from another branch without naming the run gets past it,
  and only the prompt forbids that.

The scripts call the conductor that runs them, `$FACTORY_CONDUCTOR mandate
brief`, `housekeeping-check` and `gate`: every script turn gets `FACTORY_CONDUCTOR`,
`FACTORY_REPO_DIR`, `FACTORY_STATE`, `FACTORY_DEV` and `FACTORY_VIBE_REPOS`
(see "Factory PRs come from the bot"), and an agent's
outcome fields never set `LOOP_` or `FACTORY_` variables, so an agent
can't point the gate elsewhere. The rules live in the
engine, which the mandate's PRs never reach. The gate reads the PRs with
the conductor's `gh` (`jpow-column[bot]`), which needs read access to the
person's repo.

## Leads hear when tasks end

When a task in a project ends (succeeded, failed, cancelled, or exhausted:
out of turns), the conductor tells the project's lead, so leads end their
turns instead of polling `/api/runs`. Each pass sends each lead one message
for all its tasks that ended since the last: for each, the task's id (and
name, when it has one), how it ended and why, its PR, the last agent's note
cut to a few lines, and the command for the whole history:

```sh
internalappsproxy-client --app factory-exp '/api/events?run=<task id>'
```

A task with no project, or whose project has no lead with a session, tells
no one.

Each end is told once, whichever of a tick, the watcher or another box gets
to it. The record is in the app, as `lead_told` events on the run, appended
through `POST /api/events`. Before it sends, the conductor claims the end
with outcome `telling`: the app's unique (run, seq) refuses a second claim
with a 409. Then it records `told`, or, when the Sessions API refused the
message (a busy lead's 409), `not_told`, and a later pass tries again. A
lead whose session is running a turn isn't claimed for until it is idle. A
crash between the claim and the send, or a send that fails without a clear
refusal, leaves the end claimed and untold rather than risk telling it
twice. The app's runs and histories skip `lead_told`: it is a note on the
run, not a step.

So that the first pass doesn't tell leads about every task that ever ended,
only ends after the box first told leads (`<state>/tell-leads-since`), or in
the last hour, are told.

## Stalled turns go to the lead

Nothing else wakes a lead for a task stuck inside a turn, so each pass
looks at every running turn of a task with a project (`conductor/stalls.go`).
A turn is stalled when either:

- **time**: it has run past `max(15m, 2 × p90)` of its recipe step's turns
  that completed in the last 30 days, or past 30m when the step has fewer
  than 5 of them. The finished turns of ended runs are cached in
  `stall-samples.json` in the state directory, and a step's limit for 10
  minutes, so only the runs still open are read again.
- **quiet**: its session's newest event (Sessions API, `created_at_ns`) is
  10 minutes old while the turn still runs. Only sessions of running agent
  turns are read, at most once a minute each; script steps stall only by
  time.

The project's lead gets one message per turn and kind, starting
`factory-stalled: <task>/<turn>`: the task (id and name), the step and role
(or the script), how long it has run against the step's normal, the session
link and its last 5 events one line each, and what the lead can do: message
the worker's session to nudge it (a session mid-turn refuses that with a
409), or stop the task and start it again with a better one:

```sh
internalappsproxy-client --app factory-exp --data @- /api/requests <<'EOF'
{"kind": "stop", "run_id": "...", "note": "why", "by": "lead"}
EOF
```

A lead's stop ends the run with "stopped by the project's lead", which
doesn't count as the person stepping in.

Each stall is recorded in the run's events as `lead_stalled`: under the
run's `drive.lock`, a pass appends it with outcome `telling` before it
sends, so the app's unique (run, seq) lets one pass claim it across a tick,
a watcher and a restart; then `told`, or `not_told` when the lead's session
refused the message, and the next pass tries again. A busy lead is told on
a later pass; a closed one isn't. The runner, the app's runs and the
interventions skip these events. Runs with no project or no lead are left
alone, and so are runs waiting on a person: only a running turn can stall.

## Agent turns

A role with `provider: jpow` takes its turns in JPow sessions owned by the
person (`conductor/jpow.go`), through `internalappsproxy-client
remoteagentapi /api/sessions/...`, which acts as the conductor's owner:

- **Start** creates a session with the role's agent config, then sends the
  hand-off (`conductor/handoff.go`)
  as its first message: the task, the step, the role's prompt, the repo and
  the task's branch, `factory/<task id>` from its base, earlier outputs and
  the person's note. Its rules: commit with a `Factory-Run: <task id>`
  trailer, push the task's branch, open draft PRs only, never merge, and end
  the reply with one JSON line, `{"outcome": "...", "note": "..."}`, plus
  string fields such as `"pr"`.
- **Wait** reads the session's events after the hand-off until its
  `turn_complete`, and takes the outcome from the reply's last line. A
  missing line, or an outcome the step doesn't allow, is `error`, which the
  runner escalates. A session that is gone is a lost turn; one that closes
  mid-turn is a failed one, which the runner retries.
- **Resume** (a role with `resume: true`) sends the hand-off to the role's
  session from its last turn. When that session has closed, or is busy
  because the person is talking to it, the runner starts a fresh one.
  A resumed session keeps the agent config it was created with.
- **Cancel** aborts the session's turn.

The role's `agent`, `model`, `effort`, `model_provider` and `fast` go on the
create as `{"agent_config": {"agent", "model", "effort_level", "provider",
"fast_mode"}}`, with only the fields the role sets; a role with none of them
sends `{}`, and each field left out takes the platform's default. Agents
started from the app take the defaults.

### Starts don't block a pass

Creating a session and sending it the hand-off can take minutes while the
session's box boots, so an agent turn's start runs in the background. The
runner logs `turn_started`, hands the provider call to a goroutine, and the
drive returns `starting`; the rest of the pass (other runs' turns and
hand-offs, requests, questions to leads) goes on at once. When the call
returns, the goroutine records the turn the same way an inline start does:
`turn_handle`, a retry of the start (see
[Failed starts are retried](#failed-starts-are-retried)), or a failed turn.
Script turns still start inline: their start is a fork.

Until then the goroutine holds the run's `runs/<run>/drive.lock`, and every
pass on the box, the watcher's or a tick's, skips the run and leaves its
requests (an answer or a stop) pending for a later pass. That keeps one start
per turn: no pass reads the run between `turn_started` and `turn_handle` and
calls the turn lost. Between boxes, the app's unique `(owner, run, seq)` still
stops a second writer, and a start that loses its seq cancels the session.

A tick waits for its own starts before it exits, and a watcher before it
ends or restarts into a new binary, so a start never outlives its process
with its turn unrecorded. If the process is killed anyway, the kernel drops
the lock, and the next pass finds the turn without a handle, calls it lost
and runs it again as a new turn, as it always has.

### Failed starts are retried

A start fails when creating the session or sending it the hand-off fails.
`conductor/retry.go` sorts the error (`Transient`):

- **Transient**: HTTP 5xx, 408 and 429 from the Sessions API or the proxy, a
  timeout (including the 5-minute deadline on creating a session or sending
  its first message), and connections reset or refused. The proxy client
  reports what it met only as text, so its wording counts too (`bad
  gateway`, `connection reset`, ...).
- **Permanent**: any other 4xx, and anything else, such as bad config.

A transient failure is tried again as the same turn, up to four attempts,
after about 15s, 45s and 2m (each with up to a fifth of jitter). Each retry
is an event on the run, `turn_retry`, with the attempt, its error and
`retry_at`, so `GET /api/events` shows it. The wait never blocks a pass:
the start that failed records `turn_retry` and ends, and the first pass
after `retry_at` makes the next attempt, in the background like any start.
Since the schedule lives in the run's events, a restarted watcher or a tick
picks it up where it was. The run's `drive.lock` keeps one live start per
turn on the box, whether the tick's pass or the watcher's gets there first.

When the attempts run out, or on a permanent error, the turn finishes as
failed with `infra: true`, its detail the error and what was tried
(`gave up after 4 attempts`, or `not retried`), and the run escalates at once
as it does today, with the reason `<step>: infra failure: ...`. It is not
also put through the retries of a failed turn.

The conductor then retries it itself: when the waiting state takes `go`,
it answers `go` 10 minutes after the wait, then 20 and 30 minutes after
the next ones, three in all (`infraBackoff`), with the note `conductor:
retry after an infra failure`. It answers as `lead`, so the app doesn't
count it as the person stepping in. A turn that starts resets the count.
Until those run out, neither the lead nor the chief hears of the wait.
Then the lead gets it once, as a `factory-infra: <task>/<wait_seq>`
question (see [Questions go to the lead first](#questions-go-to-the-lead-first)),
and the chief never does.

The hand-off's first line, `factory-turn: <task>/<turn>/<nonce>`, marks it as
the factory's. Any other message in the session since the factory's last turn
there, the person talking to the agent in Home, and an abort of the turn,
are recorded in the turn's result as interventions.

Each agent turn's handle holds its session id and its link in Home,
`https://internalapps.column.com/home/jpow/sessions/<session id, escaped>`,
which the app shows as the task's agent. A start request names the
task's repo (`owner/name`): its project's, or any repo in the `column` org
the start names with `repo`, and optionally a `base` branch; without one the
agent branches from the repo's default branch. The tick refuses a repo
outside the org, a base with `..` or a leading `-`, and a base with no repo. `run_started`'s
workspace carries them, script turns get them as `LOOP_REPO` and
`LOOP_BASE`, and the builder's hand-off names them, so the builder clones
that repo, pushes the task's branch there and opens its draft PR against
base. The recipe still comes from the person's repo. If the session's GitHub
identity can't push to the repo, the builder ends its turn stuck. The PR
check and the recipes' scripts read the repo from the PR's URL, so they work
in any repo. Dev mode has no jpow provider, so recipes that use it can't
start there.

## The PR check

Each tick, after it drives the runs, the conductor reads every run's PR
(`conductor/prs.go`) with `gh pr view <pr> --json
state,mergedAt,closedAt,commits`, until the PR merges or closes. Only ticks check, not the watcher, so gh is called once
per open PR per tick. It appends to the run, through `POST /api/events` with
the run's next seq:

- `intervention` with `kind: "hand_fix"` for each commit on the PR with no
  `Factory-Run:` trailer, once per sha, unless jpow-column[bot] wrote it.
  Builders add the trailer to every commit, so a commit without it is a fix
  made by hand. A commit with another task's trailer is that task's, merged
  in. `GET /api/interventions` counts a sha once across tasks.
- `intervention` with `kind: "closed_pr"` when the PR closed without
  merging, and `pr_merged` when it merged. Either one ends the check for the
  run (`GET /api/runs` shows it as `pr_state`).

Each is dated when it happened on GitHub: a hand fix at its commit's
committed date, a close or merge when the PR closed or merged. So the first
check of old PRs, or one after the conductor was down, doesn't count old
work in today's window. These events don't move the run: a run waiting on you stays waiting, and an
answer to its wait still applies. `GET /api/interventions` counts them with
the answers and stops already in the events. A gh failure (not installed,
not signed in, a PR it can't see) fails the tick's heartbeat and leaves the
other runs' checks alone. Dev mode has no PR check.

## Updating itself

Merging to main is the only step. Each tick:

- **Moves the engine only to a commit that passes its checks.** The script
  checks out main's latest commit in `factory/candidate/` and builds the
  conductor there, then runs `go vet ./...`, the conductor's tests and
  `sh -n` on itself. Only if all pass do `factory/engine/` (which the
  schedule runs this script from) and `bin/conductor` move to it, and the
  watcher restarts into the new binary. Otherwise the last good engine,
  binary and watcher keep running, `state/engine-failed` holds the commit
  and the end of the output. That commit isn't checked again: the next one
  on main is, so an idle box builds and tests nothing.
- **Deploys the factory app from the engine's `app/`** when its git tree
  differs from what the app runs, if `engine_ref` is `main` and the person
  owns the app. It uploads `git archive HEAD:app` through
  `internalappsproxy-client internalappsapi`, with `app/catalog.json` as the
  catalog entry and the commits since the last deploy as the description,
  and `state/deploy.json` remembers what went out. The platform keeps the
  running version until a new one is ready, so one that fails to build
  changes nothing; that `app/` isn't sent again.
- **Applies the app's migrations first.** Apps can't change their own
  schema: only owners have DDL, and never from a deployed pod. So the tick
  applies each migration in `app/drizzle` newer than what the running app
  reports (`GET /api/schema`), oldest first, as the person: each statement
  through `internalappsproxy-client sql`, its tables qualified with the
  app's schema (the connection selects none), then a row in
  `__drizzle_migrations` with the file's sha256 and the journal's `when`,
  as `drizzle-kit migrate` writes. A statement that fails holds the upload
  and puts the error, and how far the migration got, in the heartbeat; the
  next tick goes on from that statement (`state/deploy.json` keeps the
  count, since MySQL commits DDL statement by statement). It applies only
  the DDL drizzle-kit writes (tables and indexes); a migration with
  anything else holds the upload for the person to apply by hand.

With `app_deploy: off` in factory.yaml, the tick does neither: something
else deploys the app and runs its migrations, and they never show in the
tick's heartbeat. The default is `conductor`.

Whatever holds an update back goes first in the tick's heartbeat error: the
health dot turns red and a red line under the Chief of staff page's header says why.

## Factory PRs come from the bot

Worker sessions hold the person's GitHub token, so a PR a builder opens is
theirs, and GitHub notifies them of every comment, review and merge on it.
Script steps run on the conductor's box, as `jpow-column[bot]`. So in the
repos factory.yaml's `vibe_repos` lists (owner/name, checked when the
config loads; the template lists the factory and engine repos; `bot_repos`
is its old name, read for one release), the bot opens task PRs:

- The builder commits as `jpow-column[bot]`, keeping the `Factory-Run`
  trailer and adding `Co-authored-by:` the person, pushes the branch, and
  reports `pr_title` and `pr_body` instead of `pr`. Builders see the list
  as `{vibe_repos}` in their prompt, and in those repos the hand-off leaves
  opening the PR to the role's instructions (the mandate still opens its
  own).
- In vibe repos, build-review skips codex-clean and the reviewbot stage;
  elsewhere the conductor's bot only ever runs `git push`, and each other
  GitHub write is a builder turn, as the person.
- The recipes' `open-pr` step (`open-pr.sh`, after `build` and `fix` in
  build-review and vibe-build) gets the list as `FACTORY_VIBE_REPOS` (and
  `FACTORY_BOT_REPOS`, its old name). In a
  listed repo it opens the draft PR for `$LOOP_BRANCH` with `gh pr create
  --draft`, or updates the open one's body when the builder sent a new
  one. A gh failure, such as the bot lacking `pull_requests: write`,
  escalates; it never falls back to the person. Elsewhere, such as
  column/column, it only passes the builder's `pr` on: the builder opened
  a draft as the person.
- A script that passes with a last line `pr: <url>` sets the run's PR, as
  an agent's `pr` field does. `checks.sh` and `gate.sh` find the PR by
  `$LOOP_BRANCH` when the builder reported none.
- factory.yaml's `pr_author: person` (default `bot`; scripts get `FACTORY_PR_AUTHOR`) keeps `vibe_repos` for the gates but has the builder open its own PR there, as in serious repos: `open-pr` passes, and builders see `{bot_pr_repos}` as no repo.
- With factory.yaml's `vibe_merge: branch`, tasks in vibe repos open no PR: the builder pushes the task's branch, and the conductor merges it into main as `jpow-column[bot]` with a merge commit carrying the run's `Factory-Run` trailer. When GitHub denies the bot the push, the conductor sends the lead a `factory-merge:` message with the commands to make that merge by hand ([Branch mode](#branch-mode-no-prs)).

## Ready means green and conflict-free

Every repo outside `vibe_repos` is serious. Its build-review `checks.sh`
waits for every GitHub check on the PR's head, required or not, and fails
on any failure; then waits up to 15 minutes for each review bot
(`REVIEW_BOTS`) that reviewed one of the repo's last 30 PRs, passing with
a note when one never posts; then fails on any unresolved review thread or
review requesting changes. In a vibe repo, build-review's `checks.sh` and
vibe-build's `gate.sh` run `vibe-check.sh` instead: on the conductor's box
it fails on a conflict, an unresolved thread, or `go test`, the app's `npm
run check` or `next build` on the PR merged onto its base, each run when
the PR touches it, and `conductor canary` on a recipe or agents/ change
(see Agents). Without go or node it escalates; it never passes
unchecked.

Each tick's PR check also records a `pr_state` event (mergeable, checks,
unresolved, at) on a run whose PR is open, when that changed. The chief
of staff hears of a ready PR only once gh says it is open, mergeable, green
and has no unresolved thread, and the desk shows the rest as "PR needs
work" with why.
- The PR check keys hand fixes on the trailer and the bot: a commit with
  any task's trailer, or by jpow-column[bot], isn't one; a commit by anyone
  else without a trailer is.

No factory PR requests reviewers, assigns or @-mentions anyone.

## Auto-merge

With `auto_merge: on` in factory.yaml (the template's default is `off`),
each tick, after the PR check, merges the PRs of tasks that succeeded in a
`vibe_repos` repo (`conductor/automerge.go`), never any other repo. For an
open PR, in order:

1. **Brakes.** A PR whose files touch `recipes/mandate/`, a `gate.sh`, a
   `factory.yaml`, or anything named like a secret or grant is never
   merged: it is an `automerge:` item for the chief, once per head.
2. **Answered.** Every review thread is resolved and none ends on a Codex
   (`chatgpt-codex-connector`) comment.
3. **Conflicts.** A conflicting PR gets one merge of `origin/<base>` into
   its branch as jpow-column[bot], with the run's `Factory-Run` trailer,
   pushed only when it is clean; a later tick checks the new head.
4. **Checks.** `recipes/build-review/vibe-check.sh` passes on the PR merged
   onto its base, and the base's sha is the same after it as before.
   When the base moved, a later tick checks again.
5. **Ready.** The bot may only push: it never marks a PR ready or merges
   it. The lead hears once per head that the PR is ready, with the
   command to run as the person: `gh pr ready` (for a draft), then
   `gh pr merge --merge --match-head-commit <head>`.

Each of 2 to 5 goes to the project's lead once per head, as
`factory-automerge: <pr>`, with the reason and the last 20 lines of
output, recorded as a `lead_stalled` event with reason `automerge` (the app
folds it without moving the run). A failed check, an unclean conflict or a
ready PR isn't looked at again until a push makes a new head; review
threads are read again each tick, since resolving one pushes nothing. A
lead pushes a fix, starts an integrate task, or merges.

In build-review, the scripts decide and builder turns write: codex-clean
ends with `tag`, ready with `publish` and merge with `merge-now`, each with
`factory-do:` lines that the next builder turn's hand-off tells it to run
as the person (the `@codex review` tag, ready and the reviewbot label, the
merge). The conductor reads factory.yaml again each pass, so a watcher
applies a change to `vibe_repos` or `pr_author` without a restart.

### Branch mode: no PRs

With `vibe_merge: branch` in factory.yaml (the template's default is `pr`,
everything above; scripts get `FACTORY_VIBE_MERGE`), tasks in `vibe_repos`
open no PR, so `pr_author` doesn't matter there and nobody is notified on
GitHub. Serious repos are unchanged.

- The builder commits as the bot with the `Factory-Run` trailer, pushes the
  task's branch and reports `"branch"`. Builders and reviewers see the
  repos as `{branch_repos}` (and `{bot_pr_repos}` as no repo), and the
  hand-off says so: the reviewer reads `git diff origin/main...<branch>`.
- `open-pr.sh`, and build-review's `codex-clean.sh` and `ready.sh`, do
  nothing (`outcome: skip` for the last two). build-review's `checks.sh` and vibe-build's
  `gate.sh` run `vibe-check.sh` with no `$PR`: it merges `$LOOP_BRANCH`
  onto origin/main in a temp clone and runs the same checks, with no
  threads to read. `gate.sh` sizes `git diff origin/main...$LOOP_BRANCH`.
- The PR check reads the branch's commits (GitHub's compare with main):
  each without a trailer or the bot as author is a `hand_fix`, until it merges or the
  task fails or is cancelled.
- With `auto_merge: on`, each tick merges the branch of each build-review
  or vibe-build task that succeeded (`conductor/branchmerge.go`): clone main, skip on the brakes
  above (an `automerge:` item for the chief), `git merge --no-ff` with
  `Merge task <name> (<run>)` and a `Factory-Run: <run>` trailer,
  `vibe-check.sh` on that checkout (`CHECK_DIR`), then push main as the
  bot, merging again once on top when main moved. It records
  `branch_merged {sha, branch}`, which the app folds as `pr_state: merged`
  with `merge_sha`, and deletes the branch.
- On a conflict it starts one vibe-build task itself, `<run>-integrate`,
  on the same branch, whose text starts `factory-integrate: <run>`: merge
  origin/main in and pass the gates; auto-merge then merges it, and
  records the merge on both tasks. When that task fails or conflicts
  again, or the checks fail, or a push fails twice, the lead gets one
  `factory-automerge:` message per head.
- When GitHub denies the bot the push (403, `Permission to … denied`,
  `Authentication failed`, `Resource not accessible`), it doesn't retry or
  fail the tick: it records `merge_handoff {branch, head, base, reason}`
  and the lead gets one `factory-merge:` message per task, with the compare
  link and the commands to make the same merge as a person. Later ticks
  record `branch_merged` with the merge on main once the branch is gone
  and its head is on main.
- `GET /api/runs` has each task's `repo`, `branch`, `compare` (the branch
  against main, or the merge commit) and `merge_sha`; factory/now shows
  "merged <sha>" for them, and they never show as PR-ready.

## The schedule

Create it private (never shared: whoever can edit a schedule runs prompts as
its owner), every 10 minutes, with `retain_session` on. The prompt:

```text
You are the factory conductor for column/factory-exp-cyu. Run one tick.

From the session's workspace root, run exactly:

  test -d factory/engine || git clone -q https://github.com/column/factory-exp-base.git factory/engine
  sh factory/engine/scripts/conductor-tick.sh column/factory-exp-cyu

Then report the command's exit status and its full output, word for word.
Do nothing else: do not fix errors, edit files, push, open PRs or send
messages. If the command fails, report the failure and stop.
```

The script exits non-zero when anything in the tick failed, and prints what
it did for each request and run.

## Step 1 checks

Plan step 1 proves the conductor before anything depends on it. For the first
few runs, add this to the end of the prompt:

```text
After the tick, also run and report each of these:

  hostname; cat /proc/sys/kernel/random/boot_id; uptime
  cat factory/state/watch.pid; ps -o pid,lstart,args -p "$(cat factory/state/watch.pid)"
  tail -5 factory/state/watch.log
  ls -la factory/state/runs
  go version
  gh auth status
  gh pr checks https://github.com/column/factory-exp-base/pull/<any open PR> --required; echo "exit $?"
  git -C factory/engine log --oneline -1; cat factory/state/deploy.json; cat factory/state/engine-failed
```

It passes when:

- **The box stays warm across ticks.** `boot_id` and `hostname` stay the same from one run to the next, and `uptime` keeps growing. A new `boot_id` means JPow stopped the box between ticks; then check that `factory/` (the workspace) came back with the state directory in it.
- **The box clones and builds.** The tick script got past `go build`. `go version` must be 1.26 or later, or able to download it (`GOTOOLCHAIN=auto`).
- **A row lands in the app as the owner.** Start a `heartbeat` run in a project. Once the conductor applies it, the run waits in `you`: its project gets a dot, its question shows above the lead, and its rows in `events` carry the owner's email. Answer `done`; the run then shows succeeded under Tasks. The health dot shows the tick that applied it. The session reaches the app as an agent acting for its owner, which the platform blocks unless the app was registered with `"disable_user_access": false`.
- **The watcher survives between ticks.** The tick reports `watcher: running as pid N` with the same pid and start time as the last tick (unless the conductor binary changed, which restarts it under the same pid), `watch.log` shows passes from between the ticks, and the health dot says the watcher is alive. If each tick has to start a new watcher, JPow ended it with the turn: the factory still works, at tick speed. Also check that the watcher's calls to the app keep working after the turn that started it ends, since it keeps that turn's environment.
- **Merging deploys.** After a merge to main, the next tick prints `engine: at <commit>` (its checks, `go test` included, passed on the box) and, if `app/` changed, `uploaded the app from <commit> as vN`. A later tick prints `app vN is live`, and the app's Versions page shows it described "From main <commit>". There is no `engine-failed`.
- **`gh pr checks` runs on the box.** It prints the PR's checks and exits 0, 1 or 8, not an authentication error. Scheduled sessions use `jpow-column[bot]` for git and `gh`, which needs read access to the repos whose checks it watches.

## Running a tick locally

`-dev` keeps the app in a file (`~/.factory-dev/app.json`) and reads recipes
from `template/`, so the whole loop runs on a laptop with no app and no proxy.
Its `GET /api/interventions` stands in for the app's: answers, stops, failed
and stalled runs from the events, and no hand fixes, closed PRs or merges,
which need GitHub:

```sh
go build -o /tmp/conductor ./conductor/cmd/conductor
/tmp/conductor request start heartbeat "say hello"
/tmp/conductor tick -dev            # the run says hello and waits on you
/tmp/conductor runs -dev
/tmp/conductor request answer <run> done "looks alive"
/tmp/conductor tick -dev            # the run ends: succeeded
```

`conductor request stop <run>` stops a run the same way the app's Stop does.
`conductor request -task-repo column/column -task-base main start ...`
starts a task in another repo, as a lead's start with `repo` and `base` does.
`/tmp/conductor watch -dev` applies requests as they come instead, until you
stop it.
