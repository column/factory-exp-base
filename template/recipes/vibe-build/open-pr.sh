#!/bin/sh
# The open-pr step. In a repo that factory.yaml's vibe_repos lists
# ($FACTORY_VIBE_REPOS, or $FACTORY_BOT_REPOS, its old name), the builder
# pushes its branch and reports pr_title and pr_body, and this opens the
# draft PR as the conductor's GitHub identity, or updates the open one's
# body when the builder sent one. Its last line, "pr: <url>", records the
# run's PR. It never falls back to the builder's identity: a gh failure
# exits 2 and escalates. In other repos, or everywhere when factory.yaml's
# pr_author is person ($FACTORY_PR_AUTHOR), the builder opened the PR
# itself, and this passes its $PR on to the next step.
set -u
[ "${FACTORY_PR_AUTHOR:-bot}" != person ] &&
case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in
*" ${LOOP_REPO:-} "*) [ -n "${LOOP_REPO:-}" ] ;;
*) false ;;
esac || {
	echo "${LOOP_REPO:-the repo} gets no bot PR (not in vibe_repos, or pr_author is person): the builder opens its own PR"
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
	out=$(gh pr create "$@") || exit 2
	pr=$(echo "$out" | tail -n 1)
	echo "opened $pr"
elif [ -n "${PR_BODY:-}" ]; then
	gh pr edit "$pr" --repo "$LOOP_REPO" --body "$PR_BODY" >/dev/null || exit 2
	echo "updated the body of $pr"
fi
echo "pr: $pr"
