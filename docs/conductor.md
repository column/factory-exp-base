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
5. records itself in the app (`PUT /api/heartbeat`): how long it took, whether it failed, and the schedule's interval, so the command view can say the conductor is alive and when the next tick is due;
6. exits.

## The watcher

JPow runs the schedule every 10 minutes, so an answer or a stop made in the
app would wait up to that long. `conductor watch` does a tick's work every
few seconds (`-every`, default 3s, driving each run for 1s), so they take
effect in seconds. It posts the recipes only when they change, and a
heartbeat every 30 seconds, which the health dot shows as the watcher being alive.

The tick script supervises it. If `factory/state/watch.pid` names no live
`conductor watch`, it starts one in the background with `nohup` (and
`setsid`, where the box has it), logging to `factory/state/watch.log`, then
does its normal tick and exits. A watcher holds `watch.pid` locked for its
life, so a box runs one. When the tick script builds a different conductor,
the watcher finishes its pass and restarts into the new binary.

A tick and the watcher take turns: each pass holds `factory/state/tick.lock`,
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
asked. `PUT /api/asks` records each question, so it is asked once. Until
the lead answers, Needs you shows the task "with lead"; the person can
answer at any time, and the first answer wins: the app refuses an answer
while another is pending or once the task moved on.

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

Mandate runs belong to no project. When one waits, the person answers, not
a lead: a lead answering for the mandate would be the factory grading its
own change, and a lead's answer doesn't count as an intervention. The run's
own answers, failures and stalls don't count against it either (its brief
leaves out run ids starting `mandate-`), except a PR of its own that a
person closes, which counts as a closed PR.

The recipe (`template/recipes/mandate/`) is three steps:

- **brief** (`brief.sh`) reads `GET /api/interventions?since=` for the last
  day and prints the score: weighted interventions per merged PR, a closed
  PR weighing `closed_pr_weight`. It lists the interventions, and the
  mandate's own PRs from the last `revert_window` with the score over equal
  spans before and after each merged. It stays under the 40 lines a script's
  output keeps in the next hand-off.
- **propose**, one JPow agent with write access, whose prompt is the plan's
  with `{person}` and `{revert_window}` filled in. It opens at most one draft
  PR against the person's repo with the evidence, or changes nothing and
  ends with no `pr`.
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
brief` and `gate`: every script turn gets `FACTORY_CONDUCTOR`,
`FACTORY_REPO_DIR`, `FACTORY_STATE` and `FACTORY_DEV`, and an agent's
outcome fields never set `LOOP_` or `FACTORY_` variables, so an agent
can't point the gate elsewhere. The rules live in the
engine, which the mandate's PRs never reach. The gate reads the PRs with
the conductor's `gh` (`jpow-column[bot]`), which needs read access to the
person's repo.

## Agent turns

A role with `provider: jpow` takes its turns in JPow sessions owned by the
person (`conductor/jpow.go`), through `internalappsproxy-client
remoteagentapi /api/sessions/...`, which acts as the conductor's owner:

- **Start** creates a session and sends the hand-off (`conductor/handoff.go`)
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
- **Cancel** aborts the session's turn.

The hand-off's first line, `factory-turn: <task>/<turn>/<nonce>`, marks it as
the factory's. Any other message in the session since the factory's last turn
there, the person talking to the agent in Home, and an abort of the turn,
are recorded in the turn's result as interventions.

Each agent turn's handle holds its session id and its link in Home,
`https://internalapps.column.com/home/jpow/sessions/<session id, escaped>`,
which the command view shows as the task's agent. A start request names the
task's repo (`owner/name`) and, optionally, the base branch; without one the
agent branches from the repo's default branch. Dev mode has no jpow
provider, so recipes that use it can't start there.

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
- **Holds an app that needs a migration.** Apps can't change their own
  schema: only owners have DDL, and never from a deployed pod. When the
  newest migration in `app/drizzle` is newer than what the running app
  reports (`GET /api/schema`), the tick waits until the person runs
  `npm run db:migrate` in `app/`, then deploys.

With `app_deploy: off` in factory.yaml, the tick does neither: something
else deploys the app and runs its migrations, and they never show in the
tick's heartbeat. The default is `conductor`.

Whatever holds an update back goes first in the tick's heartbeat error: the
health dot turns red and a red line above the lead in the command view says why.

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
`/tmp/conductor watch -dev` applies requests as they come instead, until you
stop it.
