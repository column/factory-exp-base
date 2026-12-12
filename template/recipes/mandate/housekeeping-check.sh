#!/bin/sh
# The mandate's housekeeping gate. It fails, sending the agent back to
# housekeeping with what it found, when today's retro doc
# (factory/retro/<date>) is missing, or when its housekeeping log names an
# action it doesn't know, anything in column/column, a branch outside the
# person's and the engine's repos, not under factory/ or never merged, a
# closed PR that isn't a task's (factory/* branch) or that was approved, or a
# retired project with live tasks. The conductor that runs this script does
# the work.
exec "${FACTORY_CONDUCTOR:?run by the conductor, which sets FACTORY_CONDUCTOR}" mandate housekeeping-check
