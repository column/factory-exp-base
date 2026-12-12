#!/bin/sh
# The merge step, for serious repos: decides to merge $PR only when the person OK'd
# merging this PR, with the label factory-merge-ok added by a person (not a
# bot), or a task answer or request note that says so ($FACTORY_CONDUCTOR
# merge-ok). Without one it ends with "outcome: awaiting-merge": the task
# succeeds, approved by column-reviewbot and waiting on them to merge. It
# merges only the head column-reviewbot approved: when the head moved or
# the approval lapsed, it goes back to checks (exit 1). The bot may only
# push, so it never merges: with the OK it ends with "outcome: merge-now"
# and a factory-do: line the builder runs as the person, and comes back
# here, which finds the PR merged ("outcome: merged").
set -u
repo=$(echo "${PR:-}" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
now=$(gh pr view "$PR" --json state,headRefOid --jq '"\(.state) \(.headRefOid)"') || exit 2
set -- $now
head=$2
if [ "$1" = MERGED ]; then
	echo "merged $PR"
	echo "outcome: merged"
	exit 0
fi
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
echo "$ok: the builder merges $PR at $head"
echo "factory-do: gh pr merge $PR --squash --match-head-commit $head"
echo "outcome: merge-now"
