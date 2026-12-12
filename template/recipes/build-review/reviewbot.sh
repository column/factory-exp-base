#!/bin/sh
# The reviewbot step, for serious repos: waits up to REVIEWBOT_WAIT seconds
# for column-reviewbot's review of $PR's head. Approved passes, changes
# requested sends it to fix (exit 1), and no answer escalates (exit 2).
# Its latest review counts, so a dismissed approval doesn't. merge.sh runs
# it with HEAD_SHA, the head it merges, and REVIEWBOT_WAIT=0.
set -u
delay=${CHECKS_DELAY:-30}
wait=${REVIEWBOT_WAIT:-1800}
repo=$(echo "${PR:-}" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
head=${HEAD_SHA:-$(gh pr view "$PR" --json headRefOid --jq .headRefOid)} || exit 2
deadline=$(($(date +%s) + wait))
while :; do
	got=$(gh api "repos/$repo/pulls/${PR##*/}/reviews" --paginate | jq -rs --arg head "$head" '[add // [] | .[]
	  | select((.user.login | startswith("column-reviewbot")) and .commit_id == $head and .state != "COMMENTED" and .state != "PENDING")]
	  | last | .state // empty') || exit 2
	case "$got" in
	APPROVED)
		echo "column-reviewbot approved $head"
		exit 0
		;;
	CHANGES_REQUESTED)
		echo "column-reviewbot requested changes on $head: answer each of its comments in its thread, fix them and push"
		exit 1
		;;
	esac
	if [ "$(date +%s)" -ge "$deadline" ]; then
		echo "column-reviewbot didn't review $head in ${wait}s"
		exit 2
	fi
	sleep "$delay"
done
