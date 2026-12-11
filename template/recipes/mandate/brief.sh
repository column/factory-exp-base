#!/bin/sh
# The mandate's first step: print the last day's interventions with the
# score (weighted interventions per merged PR, a closed PR weighing
# factory.yaml's closed_pr_weight), and the mandate's own PRs from the revert
# window with the score before and after each merged. The agent's hand-off
# gets the output. The conductor that runs this script does the work.
exec "${FACTORY_CONDUCTOR:?run by the conductor, which sets FACTORY_CONDUCTOR}" mandate brief
