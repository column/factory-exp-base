#!/bin/sh
# The mandate's first step: print the last day's interventions with the
# score (weighted interventions per merged PR, a closed PR weighing
# factory.yaml's closed_pr_weight), and the mandate's own PRs from the revert
# window with the score before and after each merged. Then what the retro
# reads: the person's messages to the chief of staff, each project's state
# doc, stats per recipe, open task PRs, merged factory/* branches, stale docs,
# idle projects and yesterday's retro. The agent's hand-off gets the last 40
# lines. The conductor that runs this script does the work.
exec "${FACTORY_CONDUCTOR:?run by the conductor, which sets FACTORY_CONDUCTOR}" mandate brief
