#!/bin/sh
# The checks step: wait for the builder's PR ($PR) to finish its checks.
# Exit 0 passes, 1 fails. Required checks when the repo has any, else all of
# them; a repo with no checks at all passes, since there is nothing to wait
# for. Checks take a moment to show up after a push, so look after a pause.
set -u
sleep "${CHECKS_DELAY:-30}"
out=$(gh pr checks "$PR" --required 2>&1)
case "$out" in
*"no required checks"* | *"no checks reported"*) required= ;;
*) required=--required ;;
esac
out=$(gh pr checks "$PR" $required --watch --interval 30 2>&1)
code=$?
echo "$out"
case "$out" in
*"no checks reported"*)
	echo "no checks on $PR: nothing to wait for"
	exit 0
	;;
esac
[ "$code" -eq 0 ] && exit 0
exit 1
