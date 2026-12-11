#!/bin/sh
# The checks step: wait for the builder's PR ($PR) to finish its checks.
# Exit 0 passes, 1 fails. Required checks when the repo has any, else all of
# them. A PR with no checks passes, since there is nothing to wait for, but
# only once it has had none for a few looks: checks take a moment to show up
# after a push.
set -u
looks=${CHECKS_LOOKS:-4}
delay=${CHECKS_DELAY:-30}
i=0
while :; do
	sleep "$delay"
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
