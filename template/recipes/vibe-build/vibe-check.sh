#!/bin/sh
# Checks $PR, in one of the factory's own repos (vibe_repos), on this box:
# build-review's checks step and vibe-build's gate run it. Exit 0 passes, 1
# sends it to fix, 2 escalates. It fails when the PR conflicts with its base
# (the builder merges the base in, a real merge), on any unresolved review
# thread, and when the PR merged onto the current base fails go test, the
# app's npm run check or next build. Each runs only where the repo has
# it: go test with a go.mod at the root, the app's with app/package.json.
# The app's run only when the PR touches app/, go test when it touches
# anything else but docs, and all do when that can't be told; when none
# apply it passes and says so. Without go or node it escalates: it never
# passes without checking. A change to recipes/, agents/ or template/'s
# runs $FACTORY_CONDUCTOR canary on the recipes it touches, and fails with
# its output when a role can't take a turn. With vibe_merge: branch and no
# $PR, it checks $LOOP_BRANCH merged onto origin/main the same way, with no
# threads to read; auto-merge has it check its own merge, in $CHECK_DIR, as
# it is.
set -u
if [ -z "${PR:-}" ] && [ "${FACTORY_VIBE_MERGE:-pr}" = branch ] && [ -n "${LOOP_REPO:-}" ] && [ -n "${LOOP_BRANCH:-}" ]; then
	repo=$LOOP_REPO base=${LOOP_BASE:-main} what=$LOOP_BRANCH
	conflict="merge origin/$base into the branch (a real merge, not a rebase), fix the conflicts and push"
else
# A PR: GitHub says whether it merges, and which threads are open.
what=${PR:-}
repo=$(echo "${PR:-}" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
if [ -z "$repo" ]; then
	echo "no GitHub PR or branch to check: ${PR:-none}"
	exit 1
fi
# GitHub says UNKNOWN until it has worked out a new head.
for i in 1 2 3 4 5 6; do
	m=$(gh pr view "$PR" --json mergeable,baseRefName --jq '"\(.mergeable) \(.baseRefName)"') || exit 2
	case "$m" in UNKNOWN*) sleep "${CHECKS_DELAY:-10}" ;; *) break ;; esac
done
set -- $m
base=$2
conflict="merge origin/$base into the branch (a real merge, not a rebase), fix the conflicts and push"
case "$1" in
MERGEABLE) ;;
CONFLICTING)
	echo "$PR conflicts with $base: $conflict"
	exit 1
	;;
*)
	echo "GitHub can't say whether $PR merges: $m"
	exit 2
	;;
esac
left=$(gh api graphql -F o="${repo%/*}" -F n="${repo#*/}" -F p="${PR##*/}" --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | .comments.nodes[0] | "unresolved thread by \(.author.login): \(.url)"' -f query='
query($o: String!, $n: String!, $p: Int!) { repository(owner: $o, name: $n) { pullRequest(number: $p) {
  reviewThreads(first: 100) { nodes { isResolved comments(first: 1) { nodes { author { login } url } } } }
} } }') || exit 2
if [ -n "$left" ]; then
	echo "answer each in its thread with the fix commit, and resolve it:"
	echo "$left"
	exit 1
fi
fi
if [ -n "${CHECK_DIR:-}" ]; then
	cd "$CHECK_DIR" || exit 2
else
	tmp=$(mktemp -d) || exit 2
	trap 'rm -rf "$tmp"' EXIT
	gh repo clone "$repo" "$tmp" -- --quiet --filter=blob:none --branch "$base" || exit 2
	cd "$tmp" || exit 2
	if [ -n "${PR:-}" ]; then
		git fetch --quiet origin "pull/${PR##*/}/head" || exit 2
	elif ! git fetch --quiet origin "$what"; then
		echo "no branch $what on $repo: push it"
		exit 1
	fi
	if ! git -c user.name=factory -c user.email=factory@localhost merge --quiet --no-edit FETCH_HEAD >/dev/null 2>&1; then
		echo "$what doesn't merge onto origin/$base: $conflict"
		exit 1
	fi
fi
# The checks run as on any box: $PR is the script's, not theirs.
unset PR
files=$(git diff --name-only "origin/$base" HEAD) || files='unsure.go
app/'
need() {
	command -v "$1" >/dev/null || {
		echo "$1 is not on this box, so $what can't be checked"
		exit 2
	}
}
run() {
	echo "\$ $*"
	"$@" || {
		echo "failed on $what merged onto origin/$base: $*"
		exit 1
	}
}
checked=
if [ -f go.mod ] && echo "$files" | grep -Evq '^app/|\.md$'; then
	need go
	run go test ./...
	checked=1
fi
# canary DIR PREFIX: a change to $PREFIX/recipes/<name>/ or to an agents/
# prompt (canarying the recipes with a role of that name) runs conductor
# canary on those recipes in DIR: each role takes one real turn.
canary() {
	names=
	for n in $(echo "$files" | sed -n "s#^$2recipes/\([^/]*\)/.*#\1#p") \
		$(echo "$files" | sed -n "s#^$2agents/\([^/]*\)\.md\$#\1#p" | while read -r role; do
			grep -l "^  $role:" "$1"/recipes/*/recipe.yaml 2>/dev/null | sed 's#.*/recipes/\([^/]*\)/recipe.yaml$#\1#'
		done); do
		[ -f "$1/recipes/$n/recipe.yaml" ] || continue
		case ",$names," in *",$n,"*) ;; *) names=${names:+$names,}$n ;; esac
	done
	[ -n "$names" ] || return 0
	[ -n "${FACTORY_CONDUCTOR:-}" ] || {
		echo "FACTORY_CONDUCTOR isn't set, so the recipe change in $what can't be canaried"
		exit 2
	}
	echo "\$ conductor canary -repo $1 -recipes $names"
	"$FACTORY_CONDUCTOR" canary -repo "$1" -recipes "$names" 2>&1 || {
		echo "the canary failed on $what merged onto origin/$base: each changed role must take one real turn"
		exit 1
	}
	checked=1
}
canary template template/
canary . ''
if [ -f app/package.json ] && echo "$files" | grep -q '^app/'; then
	need node
	need npm
	cd app || exit 2
	run npm ci --prefer-offline --no-audit --no-fund
	run npm run check
	run env BASE_PATH=/factory-exp npx next build
	checked=1
fi
[ -n "$checked" ] || echo "no checks apply to $what: nothing it touches has go test (go.mod) or the app's (app/package.json)"
echo "$what merged onto origin/$base: mergeable, nothing unresolved, checks pass"
