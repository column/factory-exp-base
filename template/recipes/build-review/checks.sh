#!/bin/sh
# The checks step: the run's PR ($PR, or the open one on the branch) must be
# green with nothing left to answer. Exit 0 passes, 1 sends it to fix, 2
# escalates. In the factory's own repos ($FACTORY_VIBE_REPOS) vibe-check.sh
# checks it on this box. In every other repo, a serious one, it waits for
# every check on the PR's head, required or not, and fails on any failure.
# A PR with no checks gets past them once it has had none for a few looks:
# checks take a moment to show up after a push. Then it waits up to
# REVIEW_BOT_WAIT seconds in all for the review bots that reviewed one of
# the repo's recent PRs, and passes without one that never posts, saying so.
# Last, it fails on any unresolved review thread or review requesting
# changes, from anyone, and on a conflict with the base. column-reviewbot's
# counts only on the head: the reviewbot step asks it again after a fix.
# When the head moved meanwhile, it starts over.
# With vibe_merge: branch there is no PR in vibe repos, and vibe-check.sh
# checks $LOOP_BRANCH.
set -u
# branchmode is whether $LOOP_REPO's tasks merge with no PR: vibe_merge is
# branch ($FACTORY_VIBE_MERGE) and it is a vibe repo.
branchmode() {
	[ "${FACTORY_VIBE_MERGE:-pr}" = branch ] && [ -n "${LOOP_REPO:-}" ] &&
		case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in *" $LOOP_REPO "*) true ;; *) false ;; esac
}
if branchmode; then
	PR= exec sh "$(dirname "$0")/vibe-check.sh"
fi
looks=${CHECKS_LOOKS:-4}
first=${CHECKS_FIRST:-10}
delay=${CHECKS_DELAY:-30}
botwait=${REVIEW_BOT_WAIT:-900}
bots=${REVIEW_BOTS:-chatgpt-codex-connector column-reviewbot}
# Find the PR by its branch when the builder reported none: the open-pr
# step opened it.
if [ -z "${PR:-}" ]; then
	PR=$(gh pr list --repo "${LOOP_REPO:-}" --head "${LOOP_BRANCH:-}" --json url --jq '.[0].url // empty') || exit 2
fi
if [ -z "$PR" ]; then
	echo "no open PR for ${LOOP_BRANCH:-the branch}"
	exit 1
fi
repo=$(echo "$PR" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in
*" $repo "*) [ -n "$repo" ] && PR=$PR exec sh "$(dirname "$0")/vibe-check.sh" ;;
esac
head=$(gh pr view "$PR" --json headRefOid --jq .headRefOid) || exit 2
i=0
wait=$first
while :; do
	sleep "$wait"
	wait=$delay
	out=$(gh pr checks "$PR" --json bucket,name,link --jq '.[] | "\(.bucket) \(.name) \(.link)"' 2>&1)
	case "$out" in
	*"no checks reported"*)
		i=$((i + 1))
		if [ "$i" -ge "$looks" ]; then
			echo "no checks on $PR after $looks looks: nothing to wait for"
			break
		fi
		continue
		;;
	esac
	if [ -z "$out" ] || echo "$out" | grep -Evq '^(pass|fail|pending|skipping|cancel) '; then
		echo "gh pr checks $PR: $out"
		exit 2
	fi
	if echo "$out" | grep -Eq '^(fail|cancel) '; then
		echo "failing checks on $head; read their logs and fix them:"
		echo "$out" | grep -E '^(fail|cancel) '
		exit 1
	fi
	echo "$out" | grep -q '^pending ' || break
done
echo "checks on $head: done"
gql() {
	gh api graphql -F o="${repo%/*}" -F n="${repo#*/}" -F p="${PR##*/}" --jq "$1" -f query='
query($o: String!, $n: String!, $p: Int!) { repository(owner: $o, name: $n) {
  pullRequests(last: 30) { nodes { reviews(first: 30) { nodes { author { login } } } } }
  pullRequest(number: $p) {
    reviews(last: 100) { nodes { state author { login } commit { oid } } }
    reviewThreads(first: 100) { nodes { isResolved comments(first: 1) { nodes { author { login } url } } } }
} } }'
}
past=$(gql '[.data.repository.pullRequests.nodes[].reviews.nodes[].author.login] | unique | .[]') || exit 2
# One deadline for all the bots, not one each.
want=
for bot in $bots; do
	echo "$past" | grep -qx "$bot" && want="$want $bot"
done
deadline=$(($(date +%s) + botwait))
while [ -n "$want" ]; do
	got=$(gql "[.data.repository.pullRequest.reviews.nodes[] | select(.commit.oid == \"$head\") | .author.login] | unique | .[]") || got=
	still=
	for bot in $want; do
		echo "$got" | grep -qx "$bot" || still="$still $bot"
	done
	want=$still
	[ -n "$want" ] || break
	if [ "$(date +%s)" -ge "$deadline" ]; then
		for bot in $want; do
			echo "$bot reviewed $repo before but not $head after ${botwait}s: passing without it"
		done
		break
	fi
	sleep "$delay"
done
left=$(gql '.data.repository.pullRequest | [(.reviewThreads.nodes[] | select(.isResolved | not) | .comments.nodes[0] | "unresolved thread by \(.author.login): \(.url)"),
  (.reviews.nodes | map(select(.state != "COMMENTED" and .state != "PENDING")) | group_by(.author.login)[] | last | select(.state == "CHANGES_REQUESTED" and (.author.login != "column-reviewbot" or .commit.oid == "'"$head"'")) | "changes requested by \(.author.login)")] | .[]') || exit 2
if [ -n "$left" ]; then
	echo "answer each in its thread with the fix commit, and resolve it:"
	echo "$left"
	exit 1
fi
now=$(gh pr view "$PR" --json headRefOid,mergeable,baseRefName --jq '"\(.headRefOid) \(.mergeable) \(.baseRefName)"') || exit 2
set -- $now
if [ "$1" != "$head" ]; then
	echo "the head moved from $head to $1: checking again"
	exec sh "$0"
fi
if [ "$2" = CONFLICTING ]; then
	echo "$PR conflicts with $3: merge origin/$3 into the branch (a real merge, not a rebase), fix the conflicts and push"
	exit 1
fi
echo "$PR: every check green, nothing unresolved, mergeable: $2"
