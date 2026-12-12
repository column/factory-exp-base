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
  Both take JPow's defaults. A role can pin `agent` and `model` (Claude Fable 5.1
  is `agent: claude-code, model: claude-fable-5-1`), but Fable needs data
  retention enabled on the org, so the recipe doesn't use it.
- `mandate`: the daily mandate. With `mandate:` in factory.yaml set to a time
  of day and a zone (it ships `off`), the conductor starts it once a day: a
  script lists the last day's interventions and the score (weighted
  interventions per merged PR), one agent proposes at most one change to this
  repo as a draft PR with the evidence, or none, and `gate.sh` sends it back
  if it opened more than one PR, a PR that isn't a draft, or one that changes
  anything but prompts and recipe.yaml files, or touches `recipes/mandate/`,
  an `access`, `run:` or routing (`next:`, `on:`, `start:`, `escalate:`)
  line, a check, or a secret. Its scripts call the conductor that runs them
  (`$FACTORY_CONDUCTOR mandate brief|gate`), so the rules live in the engine.

Agent roles:

- `lead`: a project's lead. It holds the project's context, and the factory
  asks it first when a task in its project needs a person.
- `builder`: makes changes you give it in Home, as draft PRs.
- `chief_of_staff`: yours, one per person, on the app's first page. You
  delegate to it; it hands work to leads, makes projects with their leads,
  follows up, and tells you only what needs you.
