package conductor

import (
	"fmt"
	"slices"
	"strings"

	"factory/loops/provider"
)

// Handoff renders a turn's hand-off as the message a JPow session gets. Its
// first line is the marker that tells the provider the message is the
// factory's. The session starts with no checkout, so it names the repo and
// the task's branch, and the rules every factory agent works under. person
// is whose factory it is, and fills in {person} in the role's prompt; vars
// fills in others, such as {revert_window}. In vibeRepos, the role's
// instructions may leave opening the PR to the factory's bot; in
// branchRepos there is no PR, and auto-merge merges the task's branch.
func Handoff(in provider.Handoff, marker, person string, vars map[string]string, vibeRepos, branchRepos []string) string {
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }

	p("%s\n\n", marker)
	p("You are taking one turn in %s's factory, as the %s on task %s. Work only on this turn, then end it as the last section says.\n\n", person, in.Role, in.Run)
	p("## Task\n\n%s\n\n", strings.TrimSpace(in.Task))
	prompt := strings.ReplaceAll(strings.TrimSpace(in.Prompt), "{person}", person)
	for _, k := range sortedKeys(vars) {
		prompt = strings.ReplaceAll(prompt, "{"+k+"}", vars[k])
	}
	p("## Step: %s\n\nYour role's instructions:\n\n%s\n\n", in.State, prompt)
	if in.Access != "write" {
		p("You are read-only for this step: do not change files, push, or comment on or approve anything on GitHub.\n\n")
	}

	ws := in.Workspace
	p("## Repo and branch\n\n")
	switch {
	case ws.Repo == "":
		p("The task names no repo. If it needs one and you can't tell which from the task, end the turn as stuck and say so.\n\n")
	default:
		base := ws.Base
		if base == "" {
			base = "the repo's default branch"
		}
		p("- Repo: %s (https://github.com/%s)\n", ws.Repo, ws.Repo)
		p("- Branch: %s. If it doesn't exist on GitHub yet, create it from %s. Work only on this branch.\n", ws.Branch, base)
		branch := slices.Contains(branchRepos, ws.Repo)
		switch {
		case branch && in.Access == "write":
			p("- No pull request: push %s and report \"branch\": \"%s\" instead of a PR. The conductor merges it into main once the gates pass.\n\n", ws.Branch, ws.Branch)
		case branch:
			p("- No pull request: the change is `git diff origin/main...origin/%s`.\n\n", ws.Branch)
		case slices.Contains(vibeRepos, ws.Repo):
			p("- The pull request goes in %s, against %s. If your instructions say the factory's bot opens it, don't open it yourself: push the branch and report what they ask for.\n\n", ws.Repo, base)
		default:
			p("- Open the pull request in %s, against %s.\n\n", ws.Repo, base)
		}
	}

	if o := in.Previous; o != nil {
		p("## Last output from the %s (step %s, outcome %s)\n\n%s\n%s\n", o.Role, o.State, o.Outcome, strings.TrimSpace(o.Note), fields(o.Fields))
	}
	if o := in.Own; o != nil {
		p("## Your last output (step %s, outcome %s)\n\n%s\n%s\n", o.State, o.Outcome, strings.TrimSpace(o.Note), fields(o.Fields))
	}
	if len(in.Scripts) > 0 {
		p("## Checks run since your last turn\n\n")
		for _, s := range in.Scripts {
			p("### %s: `%s`, outcome %s\n\nLast lines of its output:\n\n```\n%s\n```\n\n", s.State, s.Command, s.Outcome, strings.TrimSpace(s.Tail))
		}
	}
	if n := len(in.Scripts); n > 0 && openPRFailed(in.Scripts[n-1].Tail) {
		p("## Open the PR yourself\n\nThe factory's bot couldn't open the pull request. Open it as a draft yourself with gh, using your pr_title and pr_body, then report its URL as \"pr\" and leave out pr_title and pr_body. Do nothing else this turn: the next open-pr pass finds your PR.\n\n")
	}
	var do []string
	if n := len(in.Scripts); n > 0 {
		do = actions(in.Scripts[n-1].Tail)
	}
	if len(do) > 0 {
		p("## Do this as yourself\n\nThe factory's bot may only push, so the last check left these GitHub writes to you. Run them with your gh, as %s, exactly as written, and nothing else this turn: no commits, no other comments. They are the one exception to the rules below. If one fails, end the turn as stuck with its error; otherwise end it with outcome done.\n\n```sh\n%s\n```\n\n", person, strings.Join(do, "\n"))
	}
	if in.Note != "" {
		from := person
		if in.NoteBy != "" {
			from = fmt.Sprintf("%s, answering for %s", in.NoteBy, person)
		}
		p("## Note from %s\n\n%s\n\n", from, strings.TrimSpace(in.Note))
	}

	p("## Rules\n\n")
	if in.Access == "write" {
		p("- End every commit message with the trailer `Factory-Run: %s`. A commit without it counts as a fix made by hand.\n", in.Run)
		p("- Push %s. Never push to any other branch.\n", ws.Branch)
		if slices.Contains(branchRepos, ws.Repo) {
			p("- Open no pull request, and never push to main or merge anything.\n")
		} else if len(do) == 0 {
			p("- Open draft pull requests only. Never mark one ready for review, and never merge anything.\n")
		}
	} else {
		p("- Never push, merge, or mark anything ready for review.\n")
	}
	p("- Don't ask questions in this session: nobody is watching it. If you can't go on without a person, end the turn as stuck and say what you need.\n\n")

	p("## How to end your turn\n\n")
	p("End your reply with one line holding only a JSON object, and nothing after it:\n\n")
	p("    {\"outcome\": \"<outcome>\", \"note\": \"<your report>\"}\n\n")
	p("- outcome is one of: %s. Use \"stuck\" only if you cannot go on without a person.\n", strings.Join(in.Outcomes, ", "))
	p("- note is your full report for whoever acts next: what you did or found, and why.\n")
	p("- Add other string fields when your instructions ask for them, such as \"pr\" with the pull request's URL.\n")
	p("- Without that line, or with another outcome, the turn counts as an error.\n")
	return b.String()
}

// openPRFailed reports whether a script's output carries open-pr.sh's
// "open-pr:" line, which it prints when the bot can't open or update the PR.
func openPRFailed(tail string) bool {
	for _, l := range strings.Split(tail, "\n") {
		if strings.HasPrefix(strings.TrimSpace(l), "open-pr:") {
			return true
		}
	}
	return false
}

// actionPrefix starts each line of a script's output that is a GitHub write
// for the next agent turn to make as the person: the bot only decides.
const actionPrefix = "factory-do: "

// actions are the factory-do: commands in a script's output.
func actions(tail string) []string {
	var do []string
	for _, l := range strings.Split(tail, "\n") {
		if c, ok := strings.CutPrefix(strings.TrimSpace(l), actionPrefix); ok {
			do = append(do, c)
		}
	}
	return do
}

func fields(f map[string]string) string {
	if len(f) == 0 {
		return ""
	}
	var b strings.Builder
	for _, k := range sortedKeys(f) {
		fmt.Fprintf(&b, "- %s: %s\n", k, f[k])
	}
	return b.String() + "\n"
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
