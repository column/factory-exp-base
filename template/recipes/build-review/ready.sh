#!/bin/sh
# The ready step, for serious repos: decides how $PR gets marked ready for
# review and labeled reviewbot, which column-reviewbot approves on, and
# ends with "outcome: publish": the builder runs its factory-do: lines as
# the person, since the bot may only push. A reviewbot label left from an
# earlier round comes off first, so the bot looks again. Vibe repos are
# done once reviewed, so they skip it with "outcome: skip".
set -u
# branchmode is whether $LOOP_REPO's tasks merge with no PR: vibe_merge is
# branch ($FACTORY_VIBE_MERGE) and it is a vibe repo.
branchmode() {
	[ "${FACTORY_VIBE_MERGE:-pr}" = branch ] && [ -n "${LOOP_REPO:-}" ] &&
		case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in *" $LOOP_REPO "*) true ;; *) false ;; esac
}
if branchmode; then
	echo "$LOOP_REPO merges with no PR (vibe_merge: branch): nothing to mark ready"
	echo "outcome: skip"
	exit 0
fi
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
echo "$PR is approved: the builder marks it ready for review and labels it reviewbot"
if [ "$1" = true ]; then
	echo "factory-do: gh pr ready $PR"
fi
if [ "$2" = true ]; then
	echo "factory-do: gh pr edit $PR --remove-label reviewbot"
fi
echo "factory-do: gh pr edit $PR --add-label reviewbot"
echo "outcome: publish"
