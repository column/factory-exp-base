# agent loops

A small language and runner for agent work that passes between several actors.
A recipe describes the loop as a state machine. The runner walks it, and a
provider (Claude, Codex, a script or a person) carries out each turn. The
design is in [docs/design.md](docs/design.md); this is its first slice.

## Build

```sh
go build -o loop ./cmd/loop
```

## Use

```sh
loop run [-repo DIR] [-base REF] <recipe.yaml or dir> "<task>"
loop resume <run>                       # continue after a crash or Ctrl-C
loop answer <run> <outcome> ["<note>"]  # answer a run waiting on a person
loop status <run>
```

`loop run` makes the branch `loop/<run>` at `-base` (default `HEAD`) in the
repository and works in a worktree of it. Runs live under `$LOOP_HOME`
(default `~/.loop`):

| Path | Holds |
| --- | --- |
| `runs/<run>/events.jsonl` | The event log, the run's only record of state |
| `runs/<run>/recipe/` | The run's own copy of the recipe and its prompts |
| `runs/<run>/turns/<n>/` | Each turn's hand-off, prompt, result and logs |
| `runs/<run>/lock` | The pid of the runner that owns the run (an flock) |
| `worktrees/loop-<run>/` | The run's worktree |

Ctrl-C stops the runner but not the running turn; `loop resume` reattaches
to it. A killed runner (even `kill -9`) recovers the same way.

## Example

[examples/build-review](examples/build-review) holds the reference recipe
from the design (a Claude builder and a read-only Codex reviewer, gated by
`go test` and the PR's required checks) and two proof variants that replace
`push` and `checks` with local scripts:

- `proof-claude.yaml`: Claude in both roles
- `proof-codex.yaml`: Codex as the reviewer

## Providers

| Provider | One turn | Read access | Write access |
| --- | --- | --- | --- |
| `shell` | `sh -c '<run:>'` in the worktree; exit 0 ok, 1 fail, 2+ error, or a last line `outcome: <word>` on exit 0. It gets `LOOP_RUN`, `LOOP_REPO`, `LOOP_BRANCH`, `LOOP_BASE` and `LOOP_HEAD`, and the last agent's extra outcome fields uppercased (`"pr"` becomes `$PR`; a field never replaces a variable already set) | n/a | n/a |
| `claude` | `claude -p --json-schema` with the user's settings left out (`--setting-sources project,local`) | `--permission-mode plan` | `--permission-mode acceptEdits` |
| `codex` | `codex exec --output-schema` | `-s read-only`; on resume `-c sandbox_mode="read-only"` | `-s workspace-write` |
| `human` | built in: the run waits until `loop answer` | | |

A role for the conductor's `jpow` provider may also pick its session's agent:

| Field | Value |
| --- | --- |
| `agent` | `claude-code` or `codex` |
| `model` | the model's id, such as `claude-fable-5-1`; not empty |
| `effort` | the agent's effort level, such as `high` |
| `model_provider` | `openai`, `openrouter`, `fireworks` or `baseten` |
| `fast` | `true` or `false` |

Each is optional; one left out takes the platform's default. The field is
`model_provider` because `provider` already names the turn's provider. A
`codex` agent can't take a `claude-*` model, nor `claude-code` a `gpt-*`
model or `openrouter`, and the loader says so, as it does for these fields
on a role with any other provider.

After a write turn the provider commits what the agent left in the worktree
(`loop: turn <n> (<state>)`), so the next hand-off can name the head commit.
A read turn gets the branch diff (base to head) in its prompt.

## Test

```sh
go vet ./... && go test ./...
```

Unit tests drive the runner with an in-process fake provider. The shell
provider is tested with real commands (`true`, `false`, `sleep`, `sh -c`),
and `cmd/loop` kills a real runner process mid-turn and checks that resume
repeats nothing.
