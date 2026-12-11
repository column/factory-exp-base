#!/bin/sh
# The mandate's gate. It fails, sending the agent back with what it found,
# when the run opened more than one PR, when its PR isn't a draft, or when the
# diff changes anything but prompts (.md) and recipe.yaml files, or touches
# the mandate (recipes/mandate/), an access, run:, next:, on:, start: or
# escalate: line (grants, the script steps that gate a recipe, and the routes
# into them), a check, or anything that looks like a secret. A run that
# opened no PR passes, and a PR it closed without merging doesn't count. The conductor that runs this script
# does the work.
exec "${FACTORY_CONDUCTOR:?run by the conductor, which sets FACTORY_CONDUCTOR}" mandate gate
