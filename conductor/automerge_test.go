package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// mergeGH stands in for gh, git and vibe-check.sh in auto-merge: pr view
// answers view, graphql the count of unanswered threads, the base's sha
// each of bases in turn (the last repeats), and vibe-check.sh fails when
// red. A git call whose args hold a key of gitFails fails with its output.
type mergeGH struct {
	view     mergePR
	threads  string
	bases    []string
	red      bool
	gitFails map[string]string
	ghFails  map[string]string // gh pr <verb> fails with this stderr
	calls    []string
}

func (f *mergeGH) exec(_ context.Context, _ []byte, name string, args ...string) ([]byte, []byte, error) {
	f.calls = append(f.calls, name+" "+strings.Join(args, " "))
	switch {
	case name == "gh" && args[0] == "pr" && f.ghFails[args[1]] != "":
		return nil, []byte(f.ghFails[args[1]]), errors.New("exit status 1")
	case name == "gh" && args[0] == "pr" && args[1] == "view":
		b, _ := json.Marshal(f.view)
		return b, nil, nil
	case name == "gh" && args[0] == "api" && args[1] == "graphql":
		return []byte(f.threads + "\n"), nil, nil
	case name == "gh" && args[0] == "api":
		sha := f.bases[0]
		if len(f.bases) > 1 {
			f.bases = f.bases[1:]
		}
		return []byte(sha + "\n"), nil, nil
	case name == "env" && f.red:
		return []byte("$ go test ./...\n--- FAIL: TestX\nfailed on the PR merged onto origin/main\n"), nil, errors.New("exit status 1")
	case name == "git":
		for k, out := range f.gitFails {
			if slices.Contains(args, k) {
				return []byte(out), nil, errors.New("exit status 1")
			}
		}
	}
	return nil, nil, nil
}

// did reports whether a call starting with prefix was made.
func (f *mergeGH) did(prefix string) bool {
	return slices.ContainsFunc(f.calls, func(c string) bool { return strings.HasPrefix(c, prefix) })
}

// mergeWorld is the chief's world with auto_merge on, a lead for project
// docs, and a task of it that succeeded with vibePR, whose PR is open,
// green and answered.
func mergeWorld(t *testing.T) (*Conductor, *DevApp, *fakeSessions, *mergeGH) {
	t.Helper()
	c, dev, f := chiefWorld(t)
	addAgent(t, dev, f, "lead", "docs", "lead-1")
	c.Config.AutoMerge, c.Config.VibeRepos = "on", []string{"column/factory-exp-base"}
	gh := &mergeGH{threads: "0", bases: []string{"base1"}, view: mergePR{State: "OPEN", IsDraft: true, Mergeable: "MERGEABLE",
		HeadRefOid: "head1", HeadRefName: "factory/r1", BaseRefName: "main", Files: []struct{ Path string }{{"conductor/x.go"}}}}
	c.GH = gh.exec
	shipTo(t, dev, "r1", vibePR)
	return c, dev, f, gh
}

func shipTo(t *testing.T, dev *DevApp, run, pr string) {
	addRun(t, dev, run, "ship "+run, "docs",
		runner.Event{Type: runner.TurnFinished, Turn: 1, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": pr}}},
		runner.Event{Type: runner.RunEnded, End: "succeeded"})
}

func autoMergeNow(t *testing.T, c *Conductor) {
	t.Helper()
	if err := c.autoMerge(context.Background()); err != nil {
		t.Fatalf("auto-merge: %v\n%s", err, c.Out)
	}
}

// merged is the auto_merged events of a run.
func merged(t *testing.T, c *Conductor, run string) []prEvent {
	t.Helper()
	rows, err := c.App.eventRows(context.Background(), run)
	if err != nil {
		t.Fatal(err)
	}
	var out []prEvent
	for _, row := range rows {
		var d prEvent
		if json.Unmarshal(row.Data, &d) == nil && row.Type == evPRMerged && d.Kind == autoMerged {
			out = append(out, d)
		}
	}
	return out
}

// A green, answered, mergeable PR is checked on main, marked ready and
// merged for real, and the merge is recorded; a serious repo's PR is left
// alone, and so is everything with auto_merge off.
func TestAutoMergeOnGreen(t *testing.T) {
	c, dev, f, gh := mergeWorld(t)
	shipTo(t, dev, "serious", seriousPR)
	autoMergeNow(t, c)
	want := []string{
		"gh pr view " + vibePR + " --json state,isDraft,mergeable,headRefOid,headRefName,baseRefName,files",
		"gh api graphql -F o=column -F n=factory-exp-base -F p=1 -f query=" + lastCommentQuery + " --jq " + unansweredJQ,
		"gh api repos/column/factory-exp-base/commits/main --jq .sha",
		"env PR=" + vibePR + " sh ../template/recipes/build-review/vibe-check.sh",
		"gh api repos/column/factory-exp-base/commits/main --jq .sha",
		"gh pr ready " + vibePR,
		"gh pr merge " + vibePR + " --merge --match-head-commit head1",
	}
	if !slices.Equal(gh.calls, want) {
		t.Fatalf("calls:\n%s", strings.Join(gh.calls, "\n"))
	}
	if m := merged(t, c, "r1"); len(m) != 1 || m[0].SHA != "head1" || m[0].PR != vibePR || !strings.Contains(m[0].Detail, "vibe-check.sh green on main at base1") {
		t.Fatalf("merged = %+v", m)
	}
	if r := runOf(t, c, "r1"); r.PRState != "merged" || r.Status != "succeeded" {
		t.Fatalf("run = %+v", r)
	}
	if len(told(f, "lead-1")) != 0 {
		t.Fatalf("told the lead %q", told(f, "lead-1"))
	}
	// Merged: never looked at again.
	gh.calls = nil
	autoMergeNow(t, c)
	if len(gh.calls) != 0 {
		t.Fatalf("calls after the merge: %q", gh.calls)
	}

	shipTo(t, dev, "r2", "https://github.com/column/factory-exp-base/pull/2")
	c.Config.AutoMerge = "off"
	autoMergeNow(t, c)
	if len(gh.calls) != 0 {
		t.Fatalf("calls with auto_merge off: %q", gh.calls)
	}
}

// Open review threads, or one ending on Codex, go to the lead once per
// head, and nothing is checked or merged.
func TestAutoMergeRefusesUnanswered(t *testing.T) {
	c, _, f, gh := mergeWorld(t)
	gh.threads = "2"
	autoMergeNow(t, c)
	autoMergeNow(t, c)
	if gh.did("env ") || gh.did("gh pr merge") || gh.did("gh pr ready") {
		t.Fatalf("calls:\n%s", strings.Join(gh.calls, "\n"))
	}
	got := told(f, "lead-1")
	if len(got) != 1 || !strings.HasPrefix(got[0], "factory-automerge: "+vibePR) ||
		!strings.Contains(got[0], "2 review threads unresolved or ending on an unanswered Codex comment") {
		t.Fatalf("lead told %q", got)
	}
	// Answered and resolved, with no new push: it merges, and a PR that
	// isn't a draft isn't marked ready again.
	gh.threads, gh.view.IsDraft = "0", false
	autoMergeNow(t, c)
	if m := merged(t, c, "r1"); len(m) != 1 || m[0].SHA != "head1" || gh.did("gh pr ready") {
		t.Fatalf("merged = %+v\n%s", m, strings.Join(gh.calls, "\n"))
	}
}

// A conflict gets one clean merge of main into the branch, as the bot, and
// a later tick merges; a merge that isn't clean goes to the lead with its
// output.
func TestAutoMergeConflict(t *testing.T) {
	c, _, f, gh := mergeWorld(t)
	gh.view.Mergeable = "CONFLICTING"
	autoMergeNow(t, c)
	for _, want := range []string{"gh repo clone column/factory-exp-base ", "git -C ", "git -C "} {
		if !gh.did(want) {
			t.Fatalf("no %q in:\n%s", want, strings.Join(gh.calls, "\n"))
		}
	}
	merge := gh.calls[len(gh.calls)-2]
	if !strings.Contains(merge, "user.name=jpow-column[bot]") || !strings.Contains(merge, "merge --no-edit -m Merge origin/main into factory/r1\n\nFactory-Run: r1 origin/main") ||
		!strings.HasSuffix(gh.calls[len(gh.calls)-1], "push origin HEAD:factory/r1") {
		t.Fatalf("calls:\n%s", strings.Join(gh.calls, "\n"))
	}
	if gh.did("gh pr merge") || len(told(f, "lead-1")) != 0 {
		t.Fatalf("merged or told on the conflict: %q", told(f, "lead-1"))
	}
	gh.view.Mergeable, gh.view.HeadRefOid = "MERGEABLE", "head2"
	autoMergeNow(t, c)
	if m := merged(t, c, "r1"); len(m) != 1 || m[0].SHA != "head2" {
		t.Fatalf("merged = %+v", m)
	}

	c2, _, f2, gh2 := mergeWorld(t)
	gh2.view.Mergeable = "CONFLICTING"
	gh2.gitFails = map[string]string{"merge": "Auto-merging x.go\nCONFLICT (content): Merge conflict in x.go\n"}
	autoMergeNow(t, c2)
	autoMergeNow(t, c2)
	got := told(f2, "lead-1")
	if len(got) != 1 || !strings.Contains(got[0], "conflicts with main, and merging main in isn't clean") || !strings.Contains(got[0], "CONFLICT (content): Merge conflict in x.go") {
		t.Fatalf("lead told %q", got)
	}
	if gh2.did("git -C") && strings.Contains(strings.Join(gh2.calls, "\n"), "push origin") {
		t.Fatal("pushed a conflict")
	}
}

// A red vibe-check goes to the lead with its tail; a base that moved while
// it ran leaves the PR for the next tick.
func TestAutoMergeRedAndMovedBase(t *testing.T) {
	c, _, f, gh := mergeWorld(t)
	gh.red = true
	autoMergeNow(t, c)
	autoMergeNow(t, c) // the same head isn't checked again
	if n := len(slices.DeleteFunc(slices.Clone(gh.calls), func(c string) bool { return !strings.HasPrefix(c, "env ") })); n != 1 {
		t.Fatalf("vibe-check ran %d times", n)
	}
	if got := told(f, "lead-1"); len(got) != 1 || !strings.Contains(got[0], "vibe-check.sh failed on it merged onto main") || !strings.Contains(got[0], "--- FAIL: TestX") || gh.did("gh pr merge") {
		t.Fatalf("lead told %q", got)
	}

	c, _, f, gh = mergeWorld(t)
	gh.bases = []string{"base1", "base2"}
	autoMergeNow(t, c)
	if gh.did("gh pr ready") || gh.did("gh pr merge") || len(told(f, "lead-1")) != 0 {
		t.Fatalf("merged on a moved base:\n%s", strings.Join(gh.calls, "\n"))
	}
	autoMergeNow(t, c)
	if m := merged(t, c, "r1"); len(m) != 1 || !strings.Contains(m[0].Detail, "base2") {
		t.Fatalf("merged = %+v", m)
	}
}

// A bot that can't mark the PR ready or merge it, as with pr_author:
// person, tells the lead once per head, and later ticks stay quiet.
func TestAutoMergeNoPermission(t *testing.T) {
	for _, verb := range []string{"ready", "merge"} {
		c, _, f, gh := mergeWorld(t)
		gh.ghFails = map[string]string{verb: "GraphQL: Resource not accessible by integration"}
		for range 3 {
			autoMergeNow(t, c)
		}
		got := told(f, "lead-1")
		if len(got) != 1 || !strings.HasPrefix(got[0], "factory-automerge: "+vibePR) || !strings.Contains(got[0], "Resource not accessible by integration") {
			t.Fatalf("%s: lead told %q", verb, got)
		}
		if n := len(slices.DeleteFunc(slices.Clone(gh.calls), func(c string) bool { return !strings.HasPrefix(c, "gh pr "+verb) })); n != 1 || len(merged(t, c, "r1")) != 0 {
			t.Fatalf("%s: tried %d times:\n%s", verb, n, strings.Join(gh.calls, "\n"))
		}
	}
}

// A PR touching the mandate's brakes, secrets or grants is never merged:
// it wakes the chief once, and its lead isn't told.
func TestAutoMergeBrakes(t *testing.T) {
	for _, path := range []string{"template/recipes/mandate/recipe.yaml", "template/recipes/vibe-build/gate.sh", "factory.yaml", "app/lib/grants.ts", "deploy/secrets.env"} {
		if !brakes.MatchString(path) {
			t.Errorf("%s isn't a brake", path)
		}
	}
	for _, path := range []string{"conductor/automerge.go", "app/lib/desk.ts", "docs/conductor.md"} {
		if brakes.MatchString(path) {
			t.Errorf("%s is a brake", path)
		}
	}
	c, dev, f, gh := mergeWorld(t)
	addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	notifyNow(t, c) // seeds
	gh.view.Files = append(gh.view.Files, struct{ Path string }{"template/factory.yaml"})
	for range 2 {
		autoMergeNow(t, c)
		notifyNow(t, c)
		f.reply("chief-1", "ok")
	}
	if gh.did("env ") || gh.did("gh pr merge") || len(told(f, "lead-1")) != 0 {
		t.Fatalf("calls:\n%s\nlead: %q", strings.Join(gh.calls, "\n"), told(f, "lead-1"))
	}
	got := told(f, "chief-1")
	if len(got) != 1 || !strings.Contains(got[0], "- Auto-merge refused, its PR touches template/factory.yaml: task r1 (ship r1), project docs: "+vibePR) {
		t.Fatalf("chief told %q", got)
	}
}

// With auto-merge on, a vibe repo's approved PR doesn't wake the chief: the
// conductor merges it, and the next message counts it.
func TestChiefQuietOnAutoMerge(t *testing.T) {
	c, dev, f, gh := mergeWorld(t)
	addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	gh.view.Mergeable = "UNKNOWN" // not yet
	notifyNow(t, c)               // seeds
	shipTo(t, dev, "r2", "https://github.com/column/factory-exp-base/pull/2")
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 0 {
		t.Fatalf("chief told %q", got)
	}
	gh.view.Mergeable = "MERGEABLE"
	autoMergeNow(t, c)
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 0 {
		t.Fatalf("chief told %q", got)
	}
	putNote(t, dev, "factory", "plans/x", "---\nstatus: open\n---\n")
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 1 || !strings.Contains(got[0], "factory-notice: 1 new") ||
		!strings.Contains(got[0], "Handled since your last wake: 2 merged, 0 retried, 0 sent to leads") {
		t.Fatalf("chief told %q", got)
	}
}

// An unchanged deploy error isn't told again when main moves; a changed
// one is.
func TestChiefDeployErrorOnce(t *testing.T) {
	c, _, f, now := heartbeatWorld(t)
	hold := func(msg string) {
		t.Helper()
		if err := c.notify(context.Background(), errors.New(msg)); err != nil {
			t.Fatal(err)
		}
		f.reply("chief-1", "ok")
	}
	hold("upload the app from 1a2b3c4: internalappsapi: HTTP 403: resource_grant_missing")
	hold("upload the app from 5d6e7f8: internalappsapi: HTTP 403: resource_grant_missing")
	// The hold lasting past the heartbeat isn't a digest: nothing else waits on the chief.
	for range 3 {
		*now = now.Add(time.Hour)
		hold("upload the app from 9a8b7c6: internalappsapi: HTTP 403: resource_grant_missing")
	}
	if got := told(f, "chief-1"); len(got) != 1 || !strings.Contains(got[0], "resource_grant_missing") {
		t.Fatalf("told %q", got)
	}
	// Clear: one Recovered line, then quiet.
	for range 2 {
		*now = now.Add(time.Hour)
		notifyNow(t, c)
		f.reply("chief-1", "ok")
	}
	if got := told(f, "chief-1"); len(got) != 2 || !strings.Contains(got[1], "Recovered") {
		t.Fatalf("told %q", got)
	}
	hold("upload the app from 5d6e7f8: internalappsapi: HTTP 500: boom")
	if got := told(f, "chief-1"); len(got) != 3 || !strings.Contains(got[2], "boom") {
		t.Fatalf("told %q", got)
	}
}

func TestAutoMergeSetting(t *testing.T) {
	for _, tc := range []struct{ line, want, err string }{
		{"", "off", ""},
		{"auto_merge: on\n", "on", ""},
		{"auto_merge: maybe\n", "", "want on or off"},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"+tc.line), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" && (err == nil || !strings.Contains(err.Error(), tc.err)) || tc.err == "" && (err != nil || cfg.AutoMerge != tc.want) {
			t.Errorf("%q: %q, %v", tc.line, cfg.AutoMerge, err)
		}
	}
	if cfg, err := LoadConfig("../template"); err != nil || cfg.AutoMerge != "off" {
		t.Fatalf("template: %q, %v", cfg.AutoMerge, err)
	}
}
