package conductor

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"factory/loops/provider"
)

// fakeGHScript logs each call to $FIXTURES/calls and answers pr list with
// $FIXTURES/list (or fails when $LIST_FAIL is set), pr create with
// a new PR's URL and pr edit with nothing (both fail when $FIXTURES/deny
// exists), and pr view the way gate.sh needs.
const fakeGHScript = `#!/bin/sh
echo "$*" >> "$FIXTURES/calls"
case "$1 $2" in
"pr list") [ -n "${LIST_FAIL:-}" ] && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
	cat "$FIXTURES/list" 2>/dev/null; exit 0 ;;
"pr create") [ -e "$FIXTURES/deny" ] && { echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; }
	echo "Creating draft pull request"; echo "https://github.com/column/factory-exp-base/pull/9" ;;
"pr edit") if [ -e "$FIXTURES/deny" ]; then echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi ;;
"pr view") echo "OPEN true 12" ;;
*) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`

// runScript runs a template recipe script with a fake gh on PATH, and
// returns its exit code, output and gh calls.
func runScript(t *testing.T, script, list string, deny bool, env ...string) (int, string, string) {
	t.Helper()
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "gh"), []byte(fakeGHScript), 0o755)
	if list != "" {
		os.WriteFile(filepath.Join(dir, "list"), []byte(list+"\n"), 0o644)
	}
	if deny {
		os.WriteFile(filepath.Join(dir, "deny"), nil, 0o644)
	}
	abs, _ := filepath.Abs(filepath.Join("../template/recipes", script))
	cmd := exec.Command("sh", abs)
	cmd.Dir = dir
	cmd.Env = append([]string{"FIXTURES=" + dir, "PATH=" + dir + string(os.PathListSeparator) + os.Getenv("PATH"),
		"LOOP_REPO=column/factory-exp-base", "LOOP_BRANCH=factory/r1", "LOOP_BASE=main"}, env...)
	out, err := cmd.CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "calls"))
	return code, string(out), strings.TrimSpace(string(calls))
}

func TestOpenPRScript(t *testing.T) {
	const (
		bots   = "FACTORY_BOT_REPOS=column/factory-exp-base column/factory-exp-cyu"
		open   = "https://github.com/column/factory-exp-base/pull/3"
		list   = "pr list --repo column/factory-exp-base --head factory/r1 --state open --json url --jq .[0].url // empty"
		create = "pr create --repo column/factory-exp-base --draft --head factory/r1 --title Add x --body Why x --base main"
	)
	for _, c := range []struct {
		name, list string
		deny       bool
		env        []string
		code       int
		pr, calls  string // calls joined with |
	}{
		{name: "not a bot repo", env: []string{"FACTORY_BOT_REPOS=column/factory-exp-cyu", "PR_TITLE=t"}},
		{name: "passes the builder's PR on", env: []string{"FACTORY_BOT_REPOS=column/factory-exp-cyu", "PR=" + open}, pr: open},
		{name: "no bot repos", env: []string{"FACTORY_BOT_REPOS=", "LOOP_REPO="}},
		{name: "opens the draft", env: []string{bots, "PR_TITLE=Add x", "PR_BODY=Why x"},
			pr: "https://github.com/column/factory-exp-base/pull/9", calls: list + "|" + create},
		{name: "no title", env: []string{bots}, code: 1, calls: list},
		{name: "no grant", env: []string{bots, "PR_TITLE=Add x", "PR_BODY=Why x"}, deny: true, code: 1, calls: list + "|" + create},
		// The fix turn opened the PR as the person and dropped pr_title and pr_body:
		// no gh call at all.
		{name: "passes the person's PR on", list: open, env: []string{bots, "PR=" + open}, deny: true, pr: open},
		{name: "no grant to edit", list: open, env: []string{bots, "PR_BODY=New"}, deny: true, code: 1,
			calls: list + "|pr edit " + open + " --repo column/factory-exp-base --body New"},
		{name: "updates the body", list: open, env: []string{bots, "PR_BODY=New"}, pr: open,
			calls: list + "|pr edit " + open + " --repo column/factory-exp-base --body New"},
		{name: "leaves the body", list: open, env: []string{bots, "PR_TITLE=Add x"}, pr: open, calls: list},
		{name: "person opens it", env: []string{bots, "FACTORY_PR_AUTHOR=person", "PR_TITLE=Add x", "PR=" + open}, pr: open},
		{name: "person with no PR yet", env: []string{bots, "FACTORY_PR_AUTHOR=person", "PR_TITLE=Add x"}},
		{name: "bot opens it", env: []string{bots, "FACTORY_PR_AUTHOR=bot", "PR_TITLE=Add x", "PR_BODY=Why x"},
			pr: "https://github.com/column/factory-exp-base/pull/9", calls: list + "|" + create},
	} {
		t.Run(c.name, func(t *testing.T) {
			code, out, calls := runScript(t, "build-review/open-pr.sh", c.list, c.deny, c.env...)
			if code != c.code {
				t.Fatalf("exit %d, want %d\n%s", code, c.code, out)
			}
			lines := strings.Split(strings.TrimSpace(out), "\n")
			pr, ok := strings.CutPrefix(lines[len(lines)-1], "pr: ")
			if !ok {
				pr = ""
			}
			if pr != c.pr {
				t.Fatalf("pr %q, want %q\n%s", pr, c.pr, out)
			}
			if got := strings.ReplaceAll(calls, "\n", "|"); got != c.calls {
				t.Fatalf("gh calls\n%s\nwant\n%s", got, c.calls)
			}
		})
	}
	// A failed create sends the builder back with one line naming gh's error.
	code, out, _ := runScript(t, "build-review/open-pr.sh", "", true, bots, "PR_TITLE=Add x")
	want := "open-pr: the bot couldn't open the PR (HTTP 403: Resource not accessible by integration); open the draft PR yourself with gh as the person, using your pr_title and pr_body, then report the PR URL as pr and omit pr_title/pr_body"
	if code != 1 || strings.TrimSpace(out) != want {
		t.Fatalf("no grant: exit %d\n%s", code, out)
	}
	// Only a failed read of GitHub escalates.
	if code, out, _ := runScript(t, "build-review/open-pr.sh", "", false, bots, "PR_TITLE=Add x", "LIST_FAIL=1"); code != 2 {
		t.Fatalf("list fails: exit %d\n%s", code, out)
	}
	// vibe-build runs the same script.
	a, _ := os.ReadFile("../template/recipes/build-review/open-pr.sh")
	b, _ := os.ReadFile("../template/recipes/vibe-build/open-pr.sh")
	if !bytes.Equal(a, b) {
		t.Fatal("vibe-build/open-pr.sh differs from build-review/open-pr.sh")
	}
}

// With no $PR from the builder, the gate and the checks step find the PR
// open-pr opened by the run's branch.
func TestScriptsFindPRByBranch(t *testing.T) {
	const pr = "https://github.com/column/factory-exp-base/pull/9"
	code, out, calls := runScript(t, "vibe-build/gate.sh", pr, false)
	if code != 0 || !strings.Contains(out, pr+": 12 lines changed") || !strings.HasPrefix(calls, "pr list --repo column/factory-exp-base --head factory/r1") {
		t.Fatalf("gate: exit %d\n%s\ncalls %s", code, out, calls)
	}
	if code, out, _ := runScript(t, "vibe-build/gate.sh", "", false); code != 1 || !strings.Contains(out, "no PR") {
		t.Fatalf("gate with no PR: exit %d\n%s", code, out)
	}
	if code, out, _ := runScript(t, "build-review/checks.sh", "", false); code != 1 || !strings.Contains(out, "no open PR for factory/r1") {
		t.Fatalf("checks with no PR: exit %d\n%s", code, out)
	}
	// A failed lookup escalates instead of sending the builder back.
	if code, out, _ := runScript(t, "build-review/checks.sh", "", false, "PATH=/nonexistent"); code != 2 {
		t.Fatalf("checks with no gh: exit %d\n%s", code, out)
	}
}

// In a bot repo the hand-off leaves opening the PR to the role's
// instructions; elsewhere it tells the agent to open it.
func TestHandoffInBotRepo(t *testing.T) {
	in := provider.Handoff{Run: "r1", Role: "builder", Access: "write", Outcomes: []string{"done"},
		Workspace: provider.Workspace{Repo: "column/factory-exp-base", Branch: "factory/r1"}}
	bots := []string{"column/factory-exp-base"}
	got := Handoff(in, "m", "Charles Yu", nil, bots, nil)
	if strings.Contains(got, "- Open the pull request in") || !strings.Contains(got, "don't open it yourself") {
		t.Fatalf("bot repo hand-off:\n%s", got)
	}
	in.Workspace.Repo = "column/column"
	if got := Handoff(in, "m", "Charles Yu", nil, bots, nil); !strings.Contains(got, "- Open the pull request in column/column") {
		t.Fatalf("column/column hand-off:\n%s", got)
	}
}

// With pr_author person, a vibe repo's hand-off and builder prompt read as
// a serious repo's: the builder opens the PR.
func TestHandoffPRAuthor(t *testing.T) {
	prompt, err := os.ReadFile("../template/recipes/vibe-build/builder.md")
	if err != nil {
		t.Fatal(err)
	}
	in := provider.Handoff{Run: "r1", Role: "builder", Access: "write", Outcomes: []string{"done"}, Prompt: string(prompt),
		Workspace: provider.Workspace{Repo: "column/factory-exp-base", Branch: "factory/r1"}}
	render := func(author string) string {
		cfg := Config{VibeRepos: []string{"column/factory-exp-base"}, PRAuthor: author}
		botPR := strings.Join(cfg.BotPRRepos(), ", ")
		if botPR == "" {
			botPR = "no repo"
		}
		vars := map[string]string{"vibe_repos": "column/factory-exp-base", "bot_pr_repos": botPR}
		return Handoff(in, "m", "Charles Yu", vars, cfg.BotPRRepos(), nil)
	}
	bot, person := render("bot"), render("person")
	if bot == person {
		t.Fatal("hand-off is the same for bot and person")
	}
	if !strings.Contains(bot, "In column/factory-exp-base, the factory's bot opens the PR") || !strings.Contains(bot, "don't open it yourself") {
		t.Fatalf("bot hand-off:\n%s", bot)
	}
	if !strings.Contains(person, "In no repo, the factory's bot opens the PR") || strings.Contains(person, "don't open it yourself") ||
		!strings.Contains(person, "- Open the pull request in column/factory-exp-base") ||
		!strings.Contains(person, "keep the Factory-Run trailer, and\n  open the draft PR yourself") {
		t.Fatalf("person hand-off:\n%s", person)
	}
}

// After open-pr's "open-pr:" line, the fix turn's hand-off tells the
// builder to open the PR itself and do nothing else.
func TestHandoffOpenPRFailed(t *testing.T) {
	in := provider.Handoff{Run: "r1", Role: "builder", Access: "write", Outcomes: []string{"done"},
		Workspace: provider.Workspace{Repo: "column/factory-exp-base", Branch: "factory/r1"},
		Scripts: []provider.ScriptRun{{State: "open-pr", Outcome: "fail",
			Tail: "open-pr: the bot couldn't open the PR (HTTP 403); open the draft PR yourself"}}}
	if got := Handoff(in, "m", "Charles Yu", nil, nil, nil); !strings.Contains(got, "## Open the PR yourself") {
		t.Fatalf("hand-off after open-pr failed:\n%s", got)
	}
	in.Scripts[0].Tail = "no open PR for factory/r1, and the builder reported no pr_title"
	if got := Handoff(in, "m", "Charles Yu", nil, nil, nil); strings.Contains(got, "## Open the PR yourself") {
		t.Fatalf("hand-off after another failure:\n%s", got)
	}
}

// A script that decided on GitHub writes leaves them, as factory-do:
// lines, to the next builder turn, which makes them as the person.
func TestHandoffActions(t *testing.T) {
	in := provider.Handoff{Run: "r1", Role: "builder", Access: "write", Outcomes: []string{"done"},
		Workspace: provider.Workspace{Repo: "column/column", Branch: "factory/r1"},
		Scripts: []provider.ScriptRun{{State: "merge", Outcome: "merge-now",
			Tail: "cyu labeled it factory-merge-ok: the builder merges\nfactory-do: gh pr merge " + seriousPR + " --squash --match-head-commit abc123\noutcome: merge-now"}}}
	got := Handoff(in, "m", "Charles Yu", nil, nil, nil)
	if !strings.Contains(got, "## Do this as yourself") || !strings.Contains(got, "```sh\ngh pr merge "+seriousPR+" --squash --match-head-commit abc123\n```") ||
		strings.Contains(got, "never merge anything") {
		t.Fatalf("hand-off after merge-now:\n%s", got)
	}
	in.Scripts[0].Tail = "column-reviewbot approved abc123\noutcome: awaiting-merge"
	if got := Handoff(in, "m", "Charles Yu", nil, nil, nil); strings.Contains(got, "Do this as yourself") || !strings.Contains(got, "never merge anything") {
		t.Fatalf("hand-off with nothing to do:\n%s", got)
	}
}
