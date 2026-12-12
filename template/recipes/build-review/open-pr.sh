#!/bin/sh
# The open-pr step. In a repo that factory.yaml's vibe_repos lists
# ($FACTORY_VIBE_REPOS, or $FACTORY_BOT_REPOS, its old name), the builder
# pushes its branch and reports pr_title and pr_body, and this opens the
# draft PR as the conductor's GitHub identity, or updates the open one's
# body when the builder sent one. Its last line, "pr: <url>", records the
# run's PR. It never falls back to the builder's identity itself: when
# create or edit fails, it prints one "open-pr:" line and exits 1, and the
# fix turn opens the draft PR as the person. Only a failed read of GitHub
# (gh pr list) exits 2 and escalates. In other repos, or everywhere when
# factory.yaml's pr_author is person ($FACTORY_PR_AUTHOR), the builder
# opened the PR itself, and this passes its $PR on to the next step. So
# does a run with a PR and no pr_title or pr_body from the builder, as after an
# open-pr: fallback: the bot never edits a PR the person opened. With
# vibe_merge: branch, vibe repos get no PR, and this does nothing.
set -u
# branchmode is whether $LOOP_REPO's tasks merge with no PR: vibe_merge is
# branch ($FACTORY_VIBE_MERGE) and it is a vibe repo.
branchmode() {
	[ "${FACTORY_VIBE_MERGE:-pr}" = branch ] && [ -n "${LOOP_REPO:-}" ] &&
		case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in *" $LOOP_REPO "*) true ;; *) false ;; esac
}
if branchmode; then
	echo "vibe_merge is branch: no PR for ${LOOP_BRANCH:-the branch}; the conductor merges it into main once the gates pass"
	exit 0
fi
# cant says why the bot couldn't open or update the PR, and sends the
# builder back to open it as the person.
cant() {
	echo "open-pr: the bot couldn't open the PR ($(echo "$1" | tr '\n' ' ' | sed 's/ *$//')); open the draft PR yourself with gh as the person, using your pr_title and pr_body, then report the PR URL as pr and omit pr_title/pr_body"
	exit 1
}
[ "${FACTORY_PR_AUTHOR:-bot}" != person ] && { [ -z "${PR:-}" ] || [ -n "${PR_TITLE:-}${PR_BODY:-}" ]; } &&
case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in
*" ${LOOP_REPO:-} "*) [ -n "${LOOP_REPO:-}" ] ;;
*) false ;;
esac || {
	echo "${LOOP_REPO:-the repo} gets no bot PR (not in vibe_repos, pr_author is person, or the builder opened it): the builder opens its own PR"
	if [ -n "${PR:-}" ]; then
		echo "pr: $PR"
	fi
	exit 0
}
pr=$(gh pr list --repo "$LOOP_REPO" --head "$LOOP_BRANCH" --state open --json url --jq '.[0].url // empty') || exit 2
if [ -z "$pr" ]; then
	if [ -z "${PR_TITLE:-}" ]; then
		echo "no open PR for $LOOP_BRANCH, and the builder reported no pr_title"
		exit 1
	fi
	set -- --repo "$LOOP_REPO" --draft --head "$LOOP_BRANCH" --title "$PR_TITLE" --body "${PR_BODY:-}"
	if [ -n "${LOOP_BASE:-}" ]; then
		set -- "$@" --base "$LOOP_BASE"
	fi
	out=$(gh pr create "$@" 2>&1) || cant "$out" # bot-write-ok: pr_author bot opens vibe-repo PRs; a failure goes to the builder
	pr=$(echo "$out" | tail -n 1)
	echo "opened $pr"
elif [ -n "${PR_BODY:-}" ]; then
	out=$(gh pr edit "$pr" --repo "$LOOP_REPO" --body "$PR_BODY" 2>&1) || cant "$out" # bot-write-ok: as above
	echo "updated the body of $pr"
fi
echo "pr: $pr"
