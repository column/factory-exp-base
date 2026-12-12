#!/bin/sh
# The merge step, for serious repos: merges $PR only when the person OK'd
# merging this PR, with the label factory-merge-ok added by a person (not a
# bot), or a task answer or request note that says so ($FACTORY_CONDUCTOR
# merge-ok). Without one it ends with "outcome: awaiting-merge": the task
# succeeds, approved by column-reviewbot and waiting on them to merge. It
# merges only the head column-reviewbot approved: when the head moved or
# the approval lapsed, it goes back to checks (exit 1).
set -u
repo=$(echo "${PR:-}" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
head=$(gh pr view "$PR" --json headRefOid --jq .headRefOid) || exit 2
ok=$(gh api "repos/$repo/issues/${PR##*/}/events" --paginate | jq -rs '[add // [] | .[]
  | select((.event == "labeled" or .event == "unlabeled") and .label.name == "factory-merge-ok")] | last
  | select(.event == "labeled" and .actor.type != "Bot") | "\(.actor.login) labeled it factory-merge-ok"') || exit 2
if [ -z "$ok" ] && [ -n "${FACTORY_CONDUCTOR:-}" ]; then
	ok=$("$FACTORY_CONDUCTOR" merge-ok)
	case $? in
	0) ;;
	1) ok= ;;
	*) exit 2 ;;
	esac
fi
if ! HEAD_SHA=$head REVIEWBOT_WAIT=0 sh "$(dirname "$0")/reviewbot.sh"; then
	echo "column-reviewbot's approval doesn't hold for $head: checking again"
	exit 1
fi
if [ -z "$ok" ]; then
	echo "column-reviewbot approved $PR; nobody OK'd merging it, so it waits for that"
	echo "outcome: awaiting-merge"
	exit 0
fi
gh pr merge "$PR" --squash --match-head-commit "$head" || exit 2
echo "merged $PR: $ok"
echo "outcome: merged"
