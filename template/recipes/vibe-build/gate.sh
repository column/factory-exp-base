#!/bin/sh
# The gate: the run's PR ($PR, or the open one on the branch) must exist, be open and be a draft.
# Exit 1 sends it back to the builder. In the factory's own repos
# ($FACTORY_VIBE_REPOS) vibe-check.sh then checks it on this box. A diff of
# more than VIBE_REVIEW_LINES changed lines (default 150) goes to a quick
# review; a smaller one is done.
set -u
max=${VIBE_REVIEW_LINES:-150}
case "$max" in '' | *[!0-9]*) max=150 ;; esac
# Find the PR by its branch when the builder reported none: the open-pr
# step opened it.
if [ -z "${PR:-}" ]; then
	PR=$(gh pr list --repo "${LOOP_REPO:-}" --head "${LOOP_BRANCH:-}" --json url --jq '.[0].url // empty') || exit 2
fi
if [ -z "${PR:-}" ]; then
	echo "no PR: the builder reported none, and ${LOOP_BRANCH:-the branch} has no open one"
	exit 1
fi
info=$(gh pr view "$PR" --json state,isDraft,additions,deletions --jq '"\(.state) \(.isDraft) \(.additions + .deletions)"') || exit 1
set -- $info
if [ "$1" != OPEN ] || [ "$2" != true ]; then
	echo "$PR is $1, draft=$2: want an open draft PR"
	exit 1
fi
lines=$3
repo=$(echo "$PR" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in
*" $repo "*) if [ -n "$repo" ]; then PR=$PR sh "$(dirname "$0")/vibe-check.sh" || exit $?; fi ;;
esac
echo "$PR: $lines lines changed (review over $max)"
if [ "$lines" -le "$max" ] 2>/dev/null; then
	echo "outcome: small"
else
	echo "outcome: review"
fi
