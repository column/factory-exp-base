# factory-exp-<person>

One person's factory: the settings, recipes, prompts and scripts that the
conductor in [column/factory-exp-base](https://github.com/column/factory-exp-base)
runs for them. The conductor reads a checkout of this repo on every tick, and
the mandate improves it by draft PR.

| Path | Holds |
| --- | --- |
| `factory.yaml` | The person, the engine repo and ref, the app, the tick interval, and the mandate's settings |
| `recipes/<name>/` | One workflow each: `recipe.yaml`, with a `description` of what it is for, and its prompts and scripts next to it. Leads pick, combine and write them; check one with `conductor check -repo .` from the engine |
| `agents/<role>.md` | The prompt of each role you can start a long-lived agent with from the app; `{person}` is filled in. Each tells the agent to name itself in the app, how to keep the notebook, and to keep a five-line brief there |

Each run copies its recipe's directory when it starts. Script turns run in
the run's directory, so a recipe's own scripts are at `recipe/<script>`.
A task works in its project's repo, or in any `column` repo its start names
with `repo` and `base`: `$LOOP_REPO` and `$LOOP_BASE` in scripts. The recipe
always comes from this repo.

Recipes:

- `heartbeat`: a shell turn, then a wait in the inbox. It proves the conductor.
- `build-review`: a JPow builder and reviewer, gated by the PR's required checks.

Agent roles:

- `lead`: a project's lead. It holds the project's context, and the factory
  asks it first when a task in its project needs a person.
- `builder`: makes changes you give it in Home, as draft PRs.
- `chief_of_staff`: yours, one per person, on the app's first page. You
  delegate to it; it hands work to leads, makes projects with their leads,
  follows up, and tells you only what needs you.
