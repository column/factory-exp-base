#!/bin/sh
# The checks step: wait for the builder's PR ($PR) to finish its checks.
# Exit 0 passes, 1 fails. Required checks when the repo has any, else all of
# them. A PR with no checks passes, since there is nothing to wait for, but
# only once it has had none for a few looks: checks take a moment to show up
# after a push. A repo with no workflows has nothing to wait for at all.
set -u
looks=${CHECKS_LOOKS:-4}
first=${CHECKS_FIRST:-10}
delay=${CHECKS_DELAY:-30}
repo=$(echo "$PR" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/.*#\1#p')
head=$(gh pr view "$PR" --json headRefOid --jq .headRefOid 2>/dev/null)
if [ -n "$repo" ] && [ -n "$head" ] && gh api "repos/$repo" --jq .full_name >/dev/null 2>&1; then
	# Only a confirmed absent or empty workflows dir at the PR's head skips the wait.
	n=$(gh api "repos/$repo/contents/.github/workflows?ref=$head" --jq 'length' 2>&1)
	case "$n" in
	0 | *"Not Found"*"404"* | *"HTTP 404"*)
		echo "$repo has no workflows at $head: nothing to wait for"
		exit 0
		;;
	esac
fi
i=0
wait=$first
while :; do
	sleep "$wait"
	wait=$delay
	out=$(gh pr checks "$PR" 2>&1)
	case "$out" in
	*"no checks reported"*) ;;
	*) break ;;
	esac
	i=$((i + 1))
	if [ "$i" -ge "$looks" ]; then
		echo "$out"
		echo "no checks on $PR after $looks looks: nothing to wait for"
		exit 0
	fi
done
required=--required
case "$(gh pr checks "$PR" --required 2>&1)" in
*"no required checks"* | *"no checks reported"*) required= ;;
esac
gh pr checks "$PR" $required --watch --interval 30 && exit 0
exit 1
