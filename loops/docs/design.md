# Agent loops: design

Snapshot of the design doc as of 2026-12-07 (https://claude.ai/artifact/7PwSeTSd4rDo5zRoLCoBTA). The doc's Peer reviews tab holds the three reviews and the advisor's distillation that shaped this version.

## Summary

Agent loops is a small language and runner for agent work that passes between several actors. A recipe describes the loop as a state machine, a runner walks it, and each turn is carried out by a provider (Claude, Codex, a script or a person) that a run can swap without editing the recipe. Today these loops live as prose in skills such as `/stacked-delivery`, which one agent is trusted to follow.

Four rules make a loop trustworthy:

- **Agents propose, scripts verify.** Tests and PR checks are script states, and only a passing gate leads to `done`.
- **Outcomes are structured.** A turn's last message is a small JSON object whose allowed outcomes come from the state, so the runner never parses prose or relies on an agent running a command.
- **Every run ends.** Every state has a timeout, every cycle has a limit, and every run has a turn cap.
- **One owner per run.** The event log is the only record of state, one runner holds each run, and recovery after a crash never repeats a side effect.

The project is standalone. The name is not chosen; this doc uses `loop` for the command.

## The recipe language

A recipe is one YAML file of roles and states. This build-and-review loop is the reference recipe: a Claude builder and a read-only Codex reviewer, gated by tests and by the PR's required checks.

```yaml
name: build-review
roles:
  builder:  {prompt: builder.md, provider: claude, access: write, resume: true}
  reviewer: {prompt: reviewer.md, provider: codex, access: read}
start: build
escalate: you       # where stuck, error and spent limits go
max_turns: 20
states:
  build:     {actor: builder, next: test}
  test:      {run: "go test ./...", on: {ok: review, fail: fix}, max: 5}
  review:    {actor: reviewer, on: {approve: push, changes: fix}, max: 3}
  fix:       {actor: builder, next: test}
  push:      {run: "./push-and-open-pr.sh", on: {ok: checks}, once: true}
  checks:    {run: "gh pr checks --required --watch", timeout: 30m, on: {ok: done, fail: fix}}
  you:       {actor: human, on: {go: build, drop: cancelled}}
  done:      {final: succeeded}
  cancelled: {final: cancelled}
```

The state diagram: build → test; test `ok` → review, `fail` → fix; review `approve` → push, `changes` → fix; fix → test; push `ok` → checks; checks `ok` → done, `fail` → fix; you `go` → build, `drop` → cancelled. `stuck`, `error` or a spent limit in any state goes to `you`. Only a reviewed change with passing tests and PR checks succeeds.

The rules the runner and the recipe loader enforce:

- **Transitions.** A state with `on:` accepts only the outcomes it lists. A state with `next:` has one way forward.
- **Implicit outcomes.** Every state can also end in `stuck` (the actor cannot continue) or `error` (the turn failed). Both go to the `escalate` state, or end the run as `failed` if the recipe has none.
- **Limits.** `max:` caps how often a state is entered in one run, and a spent limit goes to `escalate`. The loader rejects any cycle with no `max` on it. A person's answer resets the counts.
- **End results.** `final:` names the run's result. Only `succeeded` means every gate passed; dropping the work ends as `cancelled`.
- **Side effects.** `once: true` marks a state that recovery must never run twice, such as opening the PR.
- **Built-in actor.** `human` needs no role; it pauses the run until a person answers.

| Primitive | What it is |
| --- | --- |
| recipe | Roles, states, a start state, an escalation state and a turn cap, in one file |
| role | A prompt, a default provider, its `access` and `resume` settings, and for `jpow` its session's agent config |
| state | One actor or one `run:` script, with its transitions, `max`, `timeout` and `once` |
| outcome | The word a turn ends with; it picks the transition |
| provider | The adapter that carries out one turn |
| run | One walk through a recipe for one task, recorded as an event log |

## Turns

A turn takes a hand-off in and returns two separate things: an execution status the runner observes, and an outcome the actor reports. An outcome counts only when the turn completed.

**The hand-off** is the turn's prompt, and the runner saves a copy in the turn's directory. It holds:

- the task and the role's prompt
- the base and head commits of the run's branch
- the previous actor's full output
- this role's own last output, so a reviewer sees its earlier findings and can check them
- for each script that ran since this role last acted, the tail of its output and the path to the full log
- the person's note, when the run returns from `human`

**The outcome** is the turn's final message, a JSON object such as `{"outcome": "changes", "note": "..."}`. The runner builds its schema from the state's outcomes plus `stuck`, and passes it with each CLI's structured-output flag (`claude --json-schema`, `codex exec --output-schema`). A turn that completes without a valid outcome counts as `error`. A script reports through its exit code: 0 is `ok`, 1 is `fail`, and 2 or higher is `error`. A script may name another outcome by printing `outcome: <word>` as its last line, which counts only on exit 0.

Four more rules apply to every turn:

- **Access.** A `read` role runs in its CLI's read-only mode, so a reviewer cannot patch code and then approve it. A `write` role may change the run's worktree.
- **Sessions.** With `resume: true`, a role resumes its own earlier session in the same run, with the same provider. A session id is never reused by another role or provider. If a resume fails, the turn starts fresh from the hand-off, which stays the record.
- **Agent config.** A `jpow` role may set its session's `agent` (`claude-code` or `codex`), `model`, `effort`, `model_provider` (`openai`, `openrouter`, `fireworks` or `baseten`) and `fast`. Each is optional and one left out takes the platform's default. The loader rejects a bad agent or model provider, an empty model, a `codex` agent with a `claude-*` model, and a `claude-code` agent with a `gpt-*` model or `model_provider: openrouter`. The config applies when a session is created; a resumed session keeps its own.
- **Timeouts.** Every turn has a timeout, from the state's `timeout:` or the provider's default. When it passes, the runner cancels the turn (a local provider kills its process group) and the outcome is `error`.
- **Retries.** Infrastructure failures, such as a usage limit or a dropped connection, retry with backoff a few times before the turn counts as `error`. A wrong answer is never retried.

## Providers

The first version ships four providers; agy follows once the turn contract holds on two different agent CLIs.

| Provider | One turn is | Read-only and resume | When |
| --- | --- | --- | --- |
| `claude` | `claude -p` in the run's worktree, with `--json-schema` | Its read-only permission mode; `--resume` with the role's session | First slice |
| `shell` | The state's `run:` command; the exit code is the result | Not applicable | First slice |
| `human` | The run pauses until `loop answer <run> <outcome> "<note>"` | Not applicable | First slice |
| `codex` | `codex exec` in the run's worktree, with `--output-schema` | `-s read-only`; `codex exec resume` has no `--sandbox` flag, so a resumed read-only turn sets it through `-c` | End of first slice |
| `agy` | `agy -p` in the run's worktree, with `--json-schema` and `--print-timeout` | Still to check | Later |

A run can rebind a role without editing the recipe, for example `loop run build-review "<task>" --as reviewer=claude`. The runner checks a binding before the run starts: the provider must support the role's access mode and structured outcomes.

**Local or remote.** A provider is an interface, not a CLI wrapper, so the same recipe can later run on remote or distributed workers. The runner talks to providers only through four calls, and assumes nothing about where a turn runs:

- **start** takes a hand-off and returns a turn handle.
- **wait** returns the turn's status and, when it completes, its outcome and output.
- **cancel** stops the turn. A local CLI provider kills its process group; a remote provider calls its service's cancel.
- **resume** continues a role's earlier session where the provider supports it.

Three rules keep that possible. The hand-off and the output are data (JSON, plus references to stored artifacts), never paths on the runner's machine. The workspace is named by repository, branch and commit, so a remote worker can check it out. The event log records each turn handle, so recovery reattaches to a remote turn that is still running instead of killing it.

## Runs

A run's event log is its only source of truth. The runner rebuilds the run's state by replaying it, one runner owns a run at a time, and recovery after a crash never repeats a side effect.

| Path under `~/.loop/runs/<run-id>/` | Holds |
| --- | --- |
| `events.jsonl` | Append-only events: run started, state entered, turn started (with its turn handle and session id), turn finished (status, outcome, note), limit spent, answer given, run ended |
| `recipe/` | A copy of the recipe and its prompts taken when the run starts, so the record never depends on a checkout that may change |
| `turns/<n>/` | Each turn's hand-off, final output and full logs |
| `lock` | The process id of the runner that owns the run |

**Ownership and recovery.** A runner takes the lock before it acts, and a second runner refuses a run whose owner is still alive. On restart, the runner replays the log. A turn that started but never finished is reattached if its provider can still see it, or cancelled and run again. If that turn's state is `once: true`, the run goes to `escalate` instead, so a person checks whether the side effect already happened.

**Isolation.** Each run works in its own worktree on its own branch, so two runs in one repository share no files or branches. Runner files live outside the worktree, where actors cannot write.

**Ending.** Turn timeouts, a `max` on every cycle and the run's `max_turns` together guarantee that a run ends. A run is `running`, `waiting` (on a person, with no timeout and no cost), or ended as `succeeded`, `cancelled`, `exhausted` (a spent limit with nowhere to escalate) or `failed` (an error with nowhere to escalate).

## First slice

The first slice is done when `build-review` finishes a real task, and a run killed in the middle of a turn recovers without repeating anything. Each step depends on the one before it.

1. **Loader.** Parse and validate a recipe: every target exists, every cycle has a `max`, each state has exactly one form (`actor`, `run` or `final`), and `escalate` points at a real state.
2. **Runner.** Replay `events.jsonl` for state, take the run lock, enforce timeouts and `max_turns`, cancel turns, and build hand-offs.
3. **`shell` provider.** Exit codes to `ok`, `fail` and `error`, plus `outcome:` lines; then the `push` script and the watched `checks` state.
4. **`claude` provider and `human`.** Schema outcomes, `resume`, read and write access, and `loop answer`.
5. **Proof.** Run `build-review` on a real task with Claude in both roles, then kill a run mid-turn and confirm recovery repeats nothing.
6. **`codex` provider** as the reviewer, which makes `build-review` match its recipe.

Waiting until the slice holds: the agy provider, `--as` rebinding, parallel states, a shared recipe repository (each run copies its recipe instead), and a dashboard.

## Open questions

- **Name.** The project and its command need a name; `loop` is a placeholder.
- **Parallel states.** Multi-reviewer loops fan out to several reviewers and then join their findings. The language needs a fan-out and a rule for merging results before those recipes can be ported.
- **Sandboxes and worktrees.** A worktree's `.git` points into the main repository, outside a sandboxed CLI's writable root. A live run has to show whether Codex in `workspace-write` mode can commit in a run's worktree.

## Decisions taken

- Dropping the work ends a run as `cancelled`, not `succeeded`.
- Reviewer roles are read-only by default.
- The shared recipe repository waits; each run copies its recipe.
