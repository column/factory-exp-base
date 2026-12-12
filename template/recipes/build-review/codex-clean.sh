#!/bin/sh
# The codex-clean step, for serious repos (not in $FACTORY_VIBE_REPOS):
# every comment Codex left on $PR needs a later reply, and then Codex's
# review of the head must find no major issue: no P0 or P1 badge and no
# "major" finding in its latest review's body or inline comments alike.
# It never writes to GitHub: with no "@codex review" tag of the head yet,
# it ends with "outcome: tag", and the builder posts the tag as the person
# and comes back here. Once tagged, it waits up to CODEX_WAIT seconds for
# the review, a clean comment, or Codex's thumbs-up on the tag; a Codex
# that never answers passes, saying so. Exit 0 passes, 1 sends it to fix, 2 escalates. Vibe repos
# skip it with "outcome: skip".
set -u
# branchmode is whether $LOOP_REPO's tasks merge with no PR: vibe_merge is
# branch ($FACTORY_VIBE_MERGE) and it is a vibe repo.
branchmode() {
	[ "${FACTORY_VIBE_MERGE:-pr}" = branch ] && [ -n "${LOOP_REPO:-}" ] &&
		case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in *" $LOOP_REPO "*) true ;; *) false ;; esac
}
if branchmode; then
	echo "$LOOP_REPO merges with no PR (vibe_merge: branch): no Codex stage"
	echo "outcome: skip"
	exit 0
fi
delay=${CHECKS_DELAY:-30}
wait=${CODEX_WAIT:-1200}
repo=$(echo "${PR:-}" | sed -n 's#^https://github.com/\([^/]*/[^/]*\)/pull/[0-9]*$#\1#p')
if [ -z "$repo" ]; then
	echo "no GitHub PR to check: ${PR:-none}"
	exit 1
fi
case " ${FACTORY_VIBE_REPOS-${FACTORY_BOT_REPOS:-}} " in
*" $repo "*)
	echo "$repo is a vibe repo: no Codex stage"
	echo "outcome: skip"
	exit 0
	;;
esac
n=${PR##*/}
head=$(gh pr view "$PR" --json headRefOid --jq .headRefOid) || exit 2
get() { gh api "repos/$repo/$1" --paginate | jq -s 'add // []'; }
# One line per finding, or one word: clean, untagged, or "waiting <id>",
# tagged in comment <id> with no answer yet.
verdict='
def codex: .user.login | startswith("chatgpt-codex-connector");
def clean: (.body // "") | test("\\b(no|any) major issues"; "i");
def major: ((.body // "") | test("P[01] Badge|\\bmajor\\b"; "i")) and (clean | not);
def tag: (.body // "") | startswith("@codex review") and contains($head);
[$ic[] | select(tag)][0] as $tag
| $tag.created_at as $tagged
| [$rv[] | select(codex and .commit_id == $head)][-1:] as $reviews
| [$ic[] | select(codex and clean and $tagged != null and .created_at > $tagged)] as $cleans
| [($rc[] | select(codex) | . as $c
    | select(any($rc[]; (codex | not) and .in_reply_to_id == ($c.in_reply_to_id // $c.id) and .created_at > $c.created_at) | not)
    | "unanswered: \(.html_url)"),
   ($ic[] | select(codex and (clean | not)) | . as $c
    | select(any($ic[]; (codex | not) and (tag | not) and .created_at > $c.created_at) | not)
    | "unanswered: \(.html_url)")] as $open
| if $open != [] then $open[]
  elif $reviews == [] and $cleans == [] then (if $tag then "waiting \($tag.id)" else "untagged" end)
  else [$reviews[], ($rc[] | select(.pull_request_review_id as $r | any($reviews[]; .id == $r)))]
    | map(select(major) | "major: \(.html_url)") | if . == [] then "clean" else .[] end
  end'
deadline=$(($(date +%s) + wait))
while :; do
	ic=$(get "issues/$n/comments") && rc=$(get "pulls/$n/comments") && rv=$(get "pulls/$n/reviews") || exit 2
	out=$(jq -nr --argjson ic "$ic" --argjson rc "$rc" --argjson rv "$rv" --arg head "$head" "$verdict") || exit 2
	case "$out" in
	unanswered:*)
		echo "answer each Codex comment in its thread: what you fixed and the commit, or why it isn't a problem:"
		echo "$out"
		exit 1
		;;
	major:*)
		echo "Codex found major issues in $head: answer each in its thread, fix them and push:"
		echo "$out"
		exit 1
		;;
	waiting*)
		gh api "repos/$repo/issues/comments/${out#waiting }/reactions" --paginate | jq -se 'add // [] | any(.[]; .content == "+1" and (.user.login | startswith("chatgpt-codex-connector")))' >/dev/null && out=clean
		;;
	esac
	if [ "$out" = clean ]; then
		now=$(gh pr view "$PR" --json headRefOid --jq .headRefOid) || exit 2
		if [ "$now" != "$head" ]; then
			echo "the head moved from $head to $now: checking again"
			exec sh "$0"
		fi
		echo "Codex reviewed $head: every comment answered, no major issues"
		exit 0
	fi
	if [ "$out" = untagged ]; then
		echo "nobody asked Codex to review $head yet: the builder tags it, and this step waits for the review"
		echo "factory-do: gh pr comment $PR --body '@codex review <!-- factory: head $head -->'"
		echo "outcome: tag"
		exit 0
	fi
	if [ "$(date +%s)" -ge "$deadline" ]; then
		echo "Codex didn't review $head in ${wait}s: passing without it"
		exit 0
	fi
	sleep "$delay"
done
