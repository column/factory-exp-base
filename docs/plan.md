# Factory v1 plan

Snapshot of https://claude.ai/artifact/J1JSr52mbpXu1e87BNCbWH (rev 75, Dec 10, 2026). The doc is the source of truth.

## Summary

The factory runs one person's agent work in the cloud and improves itself every day. Your laptop only runs clients: a browser, Slack or ssh.

- **The conductor** is one always-on JPow session that you own. It wakes every few minutes, advances every run, starts worker sessions as you, and runs scripts.
- **The factory app**, an internal app, holds the record of every run, the board, and the inbox of runs that need you.
- **The mandate**, a daily run the conductor starts, reads every time you had to step in and proposes one fix to the factory.

v1 is done when:

1. `build-review` finishes a real task: a worker session opens a draft PR as you, the required checks pass, and a reviewer session approves.
2. A conductor whose box was stopped mid-run picks up on its next tick from the app's record and repeats nothing.
3. The inbox shows every run that needs you, and each answer, interrupt, hand fix and closed PR is recorded as an intervention.
4. The mandate reads the last day's interventions and opens at most one draft PR against the factory's repo, or none.

Nothing in the factory merges a PR or changes who can open the app. People do both.

## How the pieces connect

[Diagram in the doc: factory v1 · runner, app, JPow sessions, GitHub]

The conductor wakes on its schedule, advances every run from the app's record, and starts each worker session as you. Every change reaches GitHub as a draft PR that you merge.

## The conductor

The conductor is a JPow schedule you own: one session with one workspace, woken by a cron, carrying your identity.

- **One session.** A schedule always reuses the same session id, and JPow restores its workspace before each run. With `retain_session` on, it also keeps its conversation.
- **Always there.** JPow stops an idle box after its idle timeout, 30 minutes by default. It keeps a scheduled session's box while the next run is due inside that window, so a schedule every 5 to 15 minutes keeps the box warm. 5 minutes is JPow's minimum interval. If the box does stop, the next run starts a new one and restores the workspace.
- **Each run is one tick.** The schedule's prompt runs `loop tick`, which reads open runs from the app, advances each one, and exits. Ticks are idempotent, so a missed or repeated tick costs nothing.
- **As you.** JPow gives each session a signed identity token that names its requestor, and a schedule's requestor is its owner. Through the platform proxy, that token lets the conductor write to the factory app as you and, given your own grant on the Sessions API resource, start worker sessions as you. Sessions an app starts run as the app ([#35657](https://github.com/column/column/pull/35657)), which is why the conductor is a schedule and not part of the app.
- **Its own git.** Scheduled sessions use `jpow-column[bot]` for git, so the conductor reads PR checks as the bot. Worker sessions push as you.

Access and brakes:

- Worker sessions run on JPow's dev boxes with your GitHub token, the prod replica read role, and the org secrets in the box's environment.
- Workers open draft PRs only, and nothing in the factory merges. Both rules live in prompts because workers hold your token, and the experiment repos run without branch protection by choice.
- The schedule stays unshared. Anyone who edits a shared schedule runs prompts as its owner, a known gap noted in #35657.
- A JPow session has no ssh. You watch the conductor in Home or its Slack thread, and ssh stays for dev boxes through the bastion.

## Runs

A run is agent-loops walking a recipe on the conductor. Agent loops lives in `loops/` of the engine repo, `column/factory-exp-base`, pulled in with its history from the standalone repo. Its first slice has the recipe loader, the runner with replay, limits, timeouts and hand-offs, the shell, Claude, Codex and human providers, and the `loop` command.

Two of its choices already fit the factory. A provider's `Wait` works on a turn handle saved by an earlier process. And when the runner's context ends mid-turn, it leaves the turn running and reattaches on the next drive. So a tick is just a short drive of each open run.

The factory builds on it with five changes:

| Change | Where | Why |
| --- | --- | --- |
| Move the `recipe`, `runner` and `provider` packages out of internal/ | loops/ | The conductor sits outside loops/, so it can't import packages under `internal/` |
| Put the event log behind a `Store` interface, with today's file and flock as one implementation | loops/ | The factory keeps run events in the app, where a unique `(run, seq)` key stops a second writer the way the flock does on disk |
| Give script turns the run's workspace and the last agent output as environment variables | loops/ | The checks script needs the builder's PR link |
| Add a `jpow` provider | factory | Starts, waits on, resumes and aborts JPow sessions through `internalappsproxy-client`, which acts as you |
| Add `conductor tick` | factory | Applies new requests from the app, then drives each open run for a few seconds and leaves running turns for the next tick |

- **Outcomes.** The Sessions API has no structured-output flag, so the `jpow` hand-off asks the agent to end with one JSON line, such as `{"outcome": "approve", "note": "..."}`. A missing or invalid line counts as `error`.
- **Workspace.** A JPow turn names its repo and the run's branch, `factory/<run>`. The builder pushes to that branch, so the conductor never checks out the work repo.
- **Gates.** Gates stay shell turns on the conductor. The shell provider already runs turns detached and writes the exit code to disk, so `gh pr checks --watch` keeps running between ticks while the box stays warm. If the box was stopped, the turn reads as lost and the runner handles it like any lost turn.
- **Reviewer access.** JPow has no read-only mode for a person's session, so in v1 the reviewer is read-only only because its prompt says so.
- **Agents.** The API accepts Claude Code or Codex per session, but the platform guide asks callers to use its defaults. v1 uses the default for every role.

The reference recipe:

```yaml
name: build-review
roles:
  builder:  {prompt: builder.md, provider: jpow, resume: true}
  reviewer: {prompt: reviewer.md, provider: jpow}
start: build
escalate: you
max_turns: 20
states:
  build:     {actor: builder, next: checks}
  checks:    {run: 'gh pr checks "$PR" --required --watch', timeout: 30m, on: {ok: review, fail: fix}, max: 5}
  review:    {actor: reviewer, on: {approve: done, changes: fix}, max: 3}
  fix:       {actor: builder, next: checks}
  you:       {actor: human, on: {go: build, drop: cancelled}}
  done:      {final: succeeded}
  cancelled: {final: cancelled}
```

## The factory app

The factory app is an internal app with its own database schema. It holds every run's record and every request people make, and it never calls JPow.

- **Two tables, one writer each.** `events` holds each run's event log, one row per event with owner, run, seq and data. Only the conductor writes it, and `(run, seq)` is unique. `requests` holds what people ask for: start a run, answer one, or stop one. Only the app writes it.
- **API.** The conductor calls `GET /requests?pending=1`, `GET /events?run=` and `POST /events`. The pages use `GET /runs`, `GET /inbox` and `POST /requests`. The mandate run reads `GET /interventions?since=`.
- **Board.** One line per run with its recipe, current state and PR link, plus a form to start a run from a recipe and a task.
- **Inbox.** Each run waiting on you, with the state's outcomes as buttons and a note box. An answer or a stop becomes a request, and the next tick applies it to the run.
- **Slack.** When a run starts waiting on you, the conductor messages you through JPow's Slack skill, with a link to the inbox.
- **Owner.** Every row carries the email of the person behind the request, and each person sees only their own runs.

## Interventions

The mandate pushes down one number: interventions per merged PR, read from the events table.

| Intervention | Recorded when |
| --- | --- |
| Answer | You answer a run in the inbox |
| Interrupt | You stop a turn or a run |
| Hand fix | A commit without a `Factory-Run` trailer lands on the run's branch |
| Closed PR | A run's PR closes without merging |

Builders add a `Factory-Run: <run id>` trailer to every commit, so a commit without one is a hand fix. The app records answers and interrupts as they happen, and the conductor checks each run's PR for hand fixes until the PR merges or closes.

A closed PR weighs more than the others. A mandate that learned to stop asking would show fewer answers but more closed PRs, and the weight keeps that from looking like progress. Its value is listed under decisions.

## The mandate

Each morning the conductor starts a one-role mandate run with the last day's interventions in its hand-off. The session proposes one change to the factory, under a prompt that names the person it works for.

- **Composable.** The prompt is a template. `{person}` is the name of the person who owns the conductor, so each person who uses the factory gets their own mandate.
- **What it may change.** Recipes, role prompts and the runner's code, all in the factory's repo. It opens draft PRs, and nothing takes effect until you merge one and update the conductor or the app.
- **Brakes.** It changes nothing without evidence, reverts a change that did not lower the count, and never merges. The revert window is listed under decisions.

```text
You run {person}'s agent work. Every time {person} had to step in is a defect
in you: a question they answered, a run they interrupted, a fix they made by
hand, a PR they closed. Assume each one cost them real attention and that you
own it.

Read yesterday's interventions, listed below. Find the one that cost
{person} the most attention and trace it to a cause in your recipes, prompts
or runner. Fix it with one small change, opened as a draft PR with the
evidence: which runs, what happened, and what you expect to change.

If nothing cost {person} attention, change nothing. If a change of yours did
not lower the count within {revert_window}, open a draft PR that reverts it.
Never edit this mandate, the gates, access grants or secrets, and never merge.
```

## Build order

The prototype comes in three milestones, each usable on its own. Step 1 goes first because it decides whether the conductor works as described.

**Milestone 1: heartbeat.** The conductor ticks in the cloud and keeps its state in the app.

1. **Prove the conductor.** Create a private schedule every 10 minutes, with `retain_session` on, whose prompt runs a small script. It passes when the box stays up across ticks, the box can clone the factory repo and build Go, the script writes a row to a test app as you, and `gh pr checks` runs on the box.
2. In loops/, `first-slice` is in; move the packages out of internal/, add the `Store` interface, and pass the workspace and last output to scripts. Today's tests must still pass on the file store.
3. Register the app with its `events` and `requests` tables and the board.
4. Add `conductor tick` with the app store and the shell and human providers. Start a shell-only run from the board and answer it from the inbox.

**Milestone 2: one worker.**

5. Get your grant on the Remote Agent Sessions API resource. Then add the `jpow` provider, and have a one-state recipe open a draft PR in a scratch repo as you.

**Milestone 3: the loop.**

6. Run `build-review` on a real task. Then stop the conductor's box mid-run and confirm the next tick repeats nothing.
7. Add the Slack message for a waiting run, and record interventions. *Partly done:* JPow turns record a person's messages and aborts as interventions, and `GET /api/interventions` comes in its own PR. *Left:* the Slack message for a waiting run.
8. Add the daily mandate run, which opens a draft PR against the factory repo. *Done:* `mandate:` in factory.yaml starts `recipes/mandate` once a day; see [the conductor](conductor.md#the-daily-mandate). It reads `GET /api/interventions`, so it needs that endpoint live in the app.
9. Use the factory on real work and read the intervention count.

## After v1

These wait until the first version holds:

- **The chief of staff** may live in the conductor's session, which already keeps its conversation between ticks and sees every run.
- **Mandate PRs from the bot.** The conductor's own git runs as `jpow-column[bot]`. If the mandate ran inside the conductor and that bot can push to the factory repo, its PRs would come from the bot, and a required review from you would enforce "never merges".
- **Codex as the reviewer**, once the platform is fine with callers choosing the agent.
- **An enforced read-only reviewer**, when JPow offers a read-only mode for a person's session.
- **Other people.** Each person runs their own conductor and needs an entry in the JPow API's GitHub user map, a stored GitHub token, and their own grant on the Sessions API resource. Each person also registers their own factory repo, made from a template, holding their recipes, prompts, scripts and mandate settings; the engine (loops, the conductor and the app) stays one shared repo. The conductor needs read and write access to that repo: it reads recipes on every tick, and the mandate pushes its branches there. Giving jpow-column[bot] write on the repo means the mandate's PRs come from the bot, so the owner's required review keeps merging with people. Each mandate then changes only its owner's recipes, and shared recipes reach people through template updates.

## Decisions needed

- [ ] **Tape first.** [Tape](https://internalapps.column.com/home/apps/iapp_3N5VgegVLGfJ19L3te045oA1lpW) is Ben Doyle's internal app for running and supervising coding agents, with tasks, chats, diff review and PRs. Recommended: look at it before step 1, since it may already cover the board and the inbox.
- [ ] **Tick interval.** Each tick is a short agent turn, so the interval trades cost against how fast runs move. Recommended: 10 minutes, inside the 30-minute idle timeout.
- [x] **Name and repo.** Decided: two private repos in the column org, factory-exp-base (the engine, with agent loops in loops/) and factory-exp-cyu (your recipes, prompts and mandate settings). If the factory becomes first class, they become factory and factory-cyu.
- [ ] **Mandate settings.** The revert window and the weight of a closed PR. Proposed: one week, and a closed PR counts as three interventions.
