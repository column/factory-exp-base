#!/bin/sh
# The mandate's first step: print the headline, today's and yesterday's:
# attention per merge (the person's messages to agents + new desk items +
# their answers, over merged PRs and branches) and merge lag p50/p90 (task
# end to merge, unmerged tasks counted apart). Then the last day's
# interventions with the score (weighted interventions per merged PR, a closed PR weighing
# factory.yaml's closed_pr_weight), and the mandate's own PRs from the revert
# window with the score before and after each merged. Then what the retro
# reads: each project's state doc, open task PRs, stale docs, idle projects
# and yesterday's retro. The agent's hand-off gets the last 40
# lines. The conductor that runs this script does the work.
exec "${FACTORY_CONDUCTOR:?run by the conductor, which sets FACTORY_CONDUCTOR}" mandate brief
