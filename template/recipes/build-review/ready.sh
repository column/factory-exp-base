#!/bin/sh
# The ready step, for serious repos: marks $PR ready for review and labels
# it reviewbot, which column-reviewbot approves on. A reviewbot label left
# from an earlier round comes off first, so the bot looks again. Vibe repos
# are done once reviewed, so they skip it with "outcome: skip".
set -u
repo=$(echo "${PR:-}" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in
*" $repo "*)
	echo "$repo is a vibe repo: it stays as reviewed"
	echo "outcome: skip"
	exit 0
	;;
esac
now=$(gh pr view "$PR" --json isDraft,labels --jq '"\(.isDraft) \(any(.labels[]; .name == "reviewbot"))"') || exit 2
set -- $now
if [ "$1" = true ]; then
	gh pr ready "$PR" >/dev/null || exit 2
fi
if [ "$2" = true ]; then
	gh pr edit "$PR" --remove-label reviewbot >/dev/null || exit 2
fi
gh pr edit "$PR" --add-label reviewbot >/dev/null || exit 2
echo "$PR: ready for review, labeled reviewbot"
