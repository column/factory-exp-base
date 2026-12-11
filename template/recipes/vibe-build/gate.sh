#!/bin/sh
# The gate: the builder's PR ($PR) must exist, be open and be a draft.
# Exit 1 sends it back to the builder. A diff of more than VIBE_REVIEW_LINES
# changed lines (default 150) goes to a quick review; a smaller one is done.
set -u
max=${VIBE_REVIEW_LINES:-150}
case "$max" in '' | *[!0-9]*) max=150 ;; esac
if [ -z "${PR:-}" ]; then
	echo "the builder reported no PR"
	exit 1
fi
info=$(gh pr view "$PR" --json state,isDraft,additions,deletions --jq '"\(.state) \(.isDraft) \(.additions + .deletions)"') || exit 1
set -- $info
if [ "$1" != OPEN ] || [ "$2" != true ]; then
	echo "$PR is $1, draft=$2: want an open draft PR"
	exit 1
fi
echo "$PR: $3 lines changed (review over $max)"
if [ "$3" -le "$max" ] 2>/dev/null; then
	echo "outcome: small"
else
	echo "outcome: review"
fi
