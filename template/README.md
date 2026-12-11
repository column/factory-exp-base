# factory-exp-<person>

One person's factory: the settings, recipes, prompts and scripts that the
conductor in [column/factory-exp-base](https://github.com/column/factory-exp-base)
runs for them. The conductor reads a checkout of this repo on every tick, and
the mandate improves it by draft PR.

| Path | Holds |
| --- | --- |
| `factory.yaml` | The person, the engine repo and ref, the app, the tick interval, and the mandate's settings |
| `recipes/<name>/` | One recipe each: `recipe.yaml` with its prompts and scripts next to it |

Each run copies its recipe's directory when it starts. Script turns run in
the run's directory, so a recipe's own scripts are at `recipe/<script>`.

Recipes:

- `heartbeat`: a shell turn, then a wait in the inbox. It proves the conductor.
- `build-review`: a JPow builder and reviewer, gated by the PR's required checks.
