#!/bin/sh
# The mandate's gate. It fails, sending the agent back with what it found,
# when the run opened more than one PR, when its PR isn't a draft, or when the
# diff touches the mandate (recipes/mandate/), a gate or check script,
# factory.yaml, an access: line or grant, or anything that looks like a
# secret. A run that opened no PR passes. The conductor that runs this script
# does the work.
exec "${FACTORY_CONDUCTOR:?run by the conductor, which sets FACTORY_CONDUCTOR}" mandate gate
