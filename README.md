# factory-exp-base

The shared engine of the factory, an experiment: an always-on conductor (a
private JPow schedule) ticks agent loops, starts worker sessions as its owner,
and keeps every run's record in an internal app. Each person's recipes,
prompts, scripts and mandate settings live in their own repo (for Charles,
`factory-exp-cyu`), which the conductor reads and the mandate improves by PR.
If this becomes first class, this repo becomes `factory` and the personal
repos `factory-<person>`.

| Folder | Holds |
| --- | --- |
| `loops/` | Agent loops: the recipe language, the runner and its providers (pulled in from the standalone agent-loops repo with its history) |
| `conductor/` | `conductor tick`: applies the app's requests, posts the recipes, and drives each open run, keeping run events in the app |
| `app/` | The factory internal app (factory-exp): the board, the inbox, and the API the conductor keeps runs in |
| `template/` | The starter contents of a person's repo: `factory.yaml` and `recipes/` |
| `scripts/conductor-tick.sh` | What the conductor's JPow schedule runs each tick |
| `docs/plan.md` | The v1 plan |
| `docs/conductor.md` | The schedule's prompt, the step 1 checks, and running a tick locally |

One Go module at the root: `go vet ./... && go test ./...`.

The plan lives at https://claude.ai/artifact/J1JSr52mbpXu1e87BNCbWH; `docs/plan.md` is a snapshot.
