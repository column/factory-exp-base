package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"factory/loops/provider"
	"factory/loops/runner"
)

// remote is a fake GitHub repo: a bare repo, and a clone to push to it from.
type remote struct {
	t          *testing.T
	bare, work string
}

func newRemote(t *testing.T) *remote {
	t.Helper()
	r := &remote{t: t, bare: filepath.Join(t.TempDir(), "origin.git"), work: filepath.Join(t.TempDir(), "work")}
	r.git("", "init", "-q", "--bare", "-b", "main", r.bare)
	r.git("", "clone", "-q", r.bare, r.work)
	r.commit("main", "main", "README.md", "x\n", "main")
	return r
}

// git runs git in dir ("" for none) and returns its trimmed output.
func (r *remote) git(dir string, args ...string) string {
	r.t.Helper()
	if dir != "" {
		args = append([]string{"-C", dir}, args...)
	}
	out, err := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@t"}, args...)...).CombinedOutput()
	if err != nil {
		r.t.Fatalf("git %s: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// commit writes file on branch, starting it from main when it's new, and
// pushes it.
func (r *remote) commit(branch, from, file, body, msg string) {
	r.t.Helper()
	r.git(r.work, "fetch", "-q", "origin")
	if from == branch && branch != "main" {
		from = "origin/" + branch
	} else if r.git(r.work, "branch", "-r") != "" {
		from = "origin/" + from
	} else {
		from = ""
	}
	if from == "" {
		r.git(r.work, "checkout", "-q", "-b", branch)
	} else {
		r.git(r.work, "checkout", "-q", "-B", branch, from)
	}
	os.MkdirAll(filepath.Dir(filepath.Join(r.work, file)), 0o755)
	os.WriteFile(filepath.Join(r.work, file), []byte(body), 0o644)
	r.git(r.work, "add", ".")
	r.git(r.work, "commit", "-qm", msg)
	r.git(r.work, "push", "-q", "origin", branch)
}

// head is a branch's sha on the remote, or "".
func (r *remote) head(branch string) string {
	out, _ := exec.Command("git", "-C", r.bare, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch).Output()
	return strings.TrimSpace(string(out))
}

// branchGH stands in for gh and vibe-check.sh in branch mode: repo clone
// clones the remote, vibe-check.sh (env ...) passes unless red, after
// calling onCheck, and git runs for real.
type branchGH struct {
	remote  *remote
	red     bool
	pushErr string // what a push to main fails with, if anything
	onCheck func()
	calls   []string
}

func (g *branchGH) exec(ctx context.Context, stdin []byte, name string, args ...string) ([]byte, []byte, error) {
	g.calls = append(g.calls, name+" "+strings.Join(args, " "))
	switch {
	case name == "gh" && len(args) > 5 && args[0] == "repo" && args[1] == "clone":
		return RunCommand(ctx, nil, "git", append(append([]string{"clone"}, args[5:]...), g.remote.bare, args[3])...)
	case name == "git" && g.pushErr != "" && slices.Contains(args, "HEAD:main"):
		return nil, []byte(g.pushErr), errors.New("exit status 128")
	case name == "env":
		if g.onCheck != nil {
			g.onCheck()
		}
		if g.red {
			return []byte("--- FAIL: TestX\n"), nil, errors.New("exit status 1")
		}
		return nil, nil, nil
	}
	return RunCommand(ctx, stdin, name, args...)
}

func (g *branchGH) count(prefix string) int {
	n := 0
	for _, c := range g.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

// branchWorld is mergeWorld in branch mode: task r1 (ship-r1) in project
// docs succeeded on factory/r1, which adds docs/x.md, with no PR.
func branchWorld(t *testing.T) (*Conductor, *DevApp, *fakeSessions, *branchGH) {
	t.Helper()
	c, dev, f := chiefWorld(t)
	addAgent(t, dev, f, "lead", "docs", "lead-1")
	c.Config.AutoMerge, c.Config.VibeMerge, c.Config.VibeRepos = "on", "branch", []string{"column/factory-exp-base"}
	gh := &branchGH{remote: newRemote(t)}
	gh.remote.commit("factory/r1", "main", "docs/x.md", "x\n", "add x\n\nFactory-Run: r1")
	c.GH = gh.exec
	shipBranch(t, dev, "r1", "ship r1", runner.Event{Type: runner.RunEnded, End: "succeeded"})
	return c, dev, f, gh
}

// shipBranch writes run's events: started on factory/<run> in
// column/factory-exp-base, a builder turn that reported the branch, then evs.
func shipBranch(t *testing.T, dev *DevApp, run, task string, evs ...runner.Event) {
	t.Helper()
	ws := &provider.Workspace{Repo: "column/factory-exp-base", Branch: "factory/r1"}
	evs = append([]runner.Event{
		{Type: runner.RunStarted, Recipe: "vibe-build", Task: task, Name: "ship-" + run, Effort: "docs", Workspace: ws},
		{Type: runner.TurnFinished, Turn: 1, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"branch": ws.Branch}}},
	}, evs...)
	appendEvents(t, dev, run, evs...)
}

// appendEvents adds evs to run after the events it has.
func appendEvents(t *testing.T, dev *DevApp, run string, evs ...runner.Event) {
	t.Helper()
	st, err := dev.load()
	if err != nil {
		t.Fatal(err)
	}
	seq := 0
	for _, e := range st.Events {
		if e.RunID == run {
			seq = max(seq, e.Seq)
		}
	}
	for _, ev := range evs {
		seq++
		ev.Seq = seq
		data, _ := json.Marshal(ev)
		body, _ := json.Marshal(eventRow{RunID: run, Seq: seq, Type: ev.Type, Data: data})
		if _, err := dev.Do(context.Background(), "POST", "/api/events", body); err != nil {
			t.Fatal(err)
		}
	}
}

// A green branch is merged into main with a real merge commit, recorded
// and deleted, and never looked at again.
func TestBranchMergeOnGreen(t *testing.T) {
	c, _, f, gh := branchWorld(t)
	autoMergeNow(t, c)
	main := gh.remote.head("main")
	msg := gh.remote.git(gh.remote.bare, "log", "-1", "--format=%B", "main")
	if msg != "Merge task ship-r1 (r1)\n\nFactory-Run: r1" {
		t.Fatalf("merge commit message %q", msg)
	}
	if parents := strings.Fields(gh.remote.git(gh.remote.bare, "log", "-1", "--format=%P", "main")); len(parents) != 2 {
		t.Fatalf("parents %q: want a real merge", parents)
	}
	if author := gh.remote.git(gh.remote.bare, "log", "-1", "--format=%an", "main"); author != "jpow-column[bot]" {
		t.Fatalf("author %q", author)
	}
	if gh.remote.head("factory/r1") != "" {
		t.Fatal("the branch wasn't deleted")
	}
	if r := runOf(t, c, "r1"); r.PRState != "merged" || r.MergeSHA != main || r.Branch != "factory/r1" || r.Repo != "column/factory-exp-base" {
		t.Fatalf("run = %+v", r)
	}
	rows, _ := c.App.eventRows(context.Background(), "r1")
	var d prEvent
	if last := rows[len(rows)-1]; last.Type != evBranchMerged || json.Unmarshal(last.Data, &d) != nil || d.SHA != main || d.Branch != "factory/r1" {
		t.Fatalf("last event %s %s", last.Type, last.Data)
	}
	if gh.count("env ") != 1 || gh.count("gh pr") != 0 || len(told(f, "lead-1")) != 0 || c.merged != 1 {
		t.Fatalf("calls:\n%s\ntold %q", strings.Join(gh.calls, "\n"), told(f, "lead-1"))
	}
	gh.calls = nil
	autoMergeNow(t, c)
	if len(gh.calls) != 0 {
		t.Fatalf("looked again: %q", gh.calls)
	}
}

// When main moves between the clone and the push, it merges again on top,
// checks again and pushes once more.
func TestBranchMergeMainMoved(t *testing.T) {
	c, _, _, gh := branchWorld(t)
	moved := ""
	gh.onCheck = func() {
		if moved == "" {
			gh.remote.commit("main", "main", "other.md", "y\n", "meanwhile")
			moved = gh.remote.head("main")
		}
	}
	autoMergeNow(t, c)
	if parents := strings.Fields(gh.remote.git(gh.remote.bare, "log", "-1", "--format=%P", "main")); len(parents) != 2 || parents[0] != moved {
		t.Fatalf("parents %q, want %s first", parents, moved)
	}
	if gh.count("env ") != 2 || runOf(t, c, "r1").MergeSHA != gh.remote.head("main") {
		t.Fatalf("calls:\n%s", strings.Join(gh.calls, "\n"))
	}
}

// A conflict starts one integrate task on the same branch. When that
// fails, or succeeds and still conflicts, the lead hears, once.
func TestBranchMergeConflict(t *testing.T) {
	for _, end := range []string{"failed", "succeeded"} {
		t.Run(end, func(t *testing.T) {
			c, dev, f, gh := branchWorld(t)
			gh.remote.commit("factory/r1", "factory/r1", "README.md", "branch\n", "edit\n\nFactory-Run: r1")
			gh.remote.commit("main", "main", "README.md", "main\n", "edit on main")
			main := gh.remote.head("main")
			autoMergeNow(t, c)
			in := runOf(t, c, "r1-integrate")
			if in.Recipe != "vibe-build" || in.Branch != "factory/r1" || in.Name != "ship-r1-integrate" || in.Effort != "docs" ||
				integrated(in) != "r1" || gh.remote.head("main") != main || len(told(f, "lead-1")) != 0 {
				t.Fatalf("integrate run %+v, told %q", in, told(f, "lead-1"))
			}
			autoMergeNow(t, c) // it's running: nothing new
			if runs, _ := c.App.Runs(context.Background()); len(runs) != 2 || len(told(f, "lead-1")) != 0 {
				t.Fatalf("runs %+v, told %q", runs, told(f, "lead-1"))
			}
			appendEvents(t, dev, "r1-integrate", runner.Event{Type: runner.RunEnded, End: end})
			autoMergeNow(t, c)
			autoMergeNow(t, c)
			want := map[string]string{"failed": "the integrate task r1-integrate ended failed", "succeeded": "still conflicts with main"}[end]
			if got := told(f, "lead-1"); len(got) != 1 || !strings.Contains(got[0], "factory-automerge: https://github.com/column/factory-exp-base/compare/main...factory/r1") || !strings.Contains(got[0], want) {
				t.Fatalf("told %q", got)
			}
			if runs, _ := c.App.Runs(context.Background()); len(runs) != 2 || gh.remote.head("main") != main {
				t.Fatalf("runs %+v", runs)
			}
			// Someone merges main in by hand: the new head merges, for the task.
			w := gh.remote.work
			gh.remote.git(w, "fetch", "-q", "origin")
			gh.remote.git(w, "checkout", "-q", "-B", "factory/r1", "origin/factory/r1")
			gh.remote.git(w, "merge", "-q", "-X", "ours", "-m", "merge main\n\nFactory-Run: r1-integrate", "origin/main")
			gh.remote.git(w, "push", "-q", "origin", "factory/r1")
			autoMergeNow(t, c)
			if msg := gh.remote.git(gh.remote.bare, "log", "-1", "--format=%B", "main"); msg != "Merge task ship-r1 (r1)\n\nFactory-Run: r1" {
				t.Fatalf("merge commit message %q", msg)
			}
			if r := runOf(t, c, "r1"); r.PRState != "merged" || r.MergeSHA != gh.remote.head("main") {
				t.Fatalf("run %+v", r)
			}
			if r := runOf(t, c, "r1-integrate"); end == "succeeded" && r.MergeSHA != gh.remote.head("main") || end == "failed" && r.PRState != "" {
				t.Fatalf("integrate run %+v", r)
			}
		})
	}
}

// A branch touching the brakes is never merged: it goes to the chief.
func TestBranchMergeBrakes(t *testing.T) {
	c, _, f, gh := branchWorld(t)
	gh.remote.commit("factory/r1", "factory/r1", "recipes/mandate/gate.sh", "exit 0\n", "brake\n\nFactory-Run: r1")
	main := gh.remote.head("main")
	autoMergeNow(t, c)
	if len(c.refused) != 1 || !strings.Contains(c.refused[0].line, "Auto-merge refused, its branch touches recipes/mandate/gate.sh") ||
		!strings.HasSuffix(c.refused[0].line, "/compare/main...factory/r1") {
		t.Fatalf("refused %+v", c.refused)
	}
	if gh.remote.head("main") != main || gh.count("env") != 0 || len(told(f, "lead-1")) != 0 || runOf(t, c, "r1").PRState != "" {
		t.Fatalf("calls:\n%s", strings.Join(gh.calls, "\n"))
	}
}

// With vibe_merge: pr, a task with no PR is left alone, as before; so is
// a failed check, after one message to the lead.
func TestBranchMergeModes(t *testing.T) {
	c, _, f, gh := branchWorld(t)
	c.Config.VibeMerge = "pr"
	autoMergeNow(t, c)
	if len(gh.calls) != 0 || c.branchRun(runOf(t, c, "r1")) {
		t.Fatalf("pr mode: calls %q", gh.calls)
	}
	c.Config.VibeMerge = "branch"
	if r := runOf(t, c, "r1"); c.branchRun(Run{Recipe: "mandate", Repo: r.Repo, Branch: r.Branch}) || !c.branchRun(r) {
		t.Fatal("only build recipes merge their branch")
	}
	gh.red = true
	main := gh.remote.head("main")
	autoMergeNow(t, c)
	autoMergeNow(t, c)
	if got := told(f, "lead-1"); len(got) != 1 || !strings.Contains(got[0], "vibe-check.sh failed") || !strings.Contains(got[0], "--- FAIL: TestX") ||
		gh.remote.head("main") != main || gh.count("env") != 1 {
		t.Fatalf("told %q\ncalls:\n%s", got, strings.Join(gh.calls, "\n"))
	}
}

// In branch mode the PR check reads the branch's commits: each without the
// task's trailer, or its integrate task's, is a hand fix, once.
func TestHandFixOnBranchCommits(t *testing.T) {
	if _, err := exec.LookPath("jq"); err != nil {
		t.Skip("no jq")
	}
	c, dev, _ := newConductor(t, "../template")
	c.Config.VibeMerge, c.Config.VibeRepos = "branch", []string{"column/factory-exp-base"}
	shipBranch(t, dev, "r1", "ship r1")
	compare := `{"commits":[
 {"sha":"aaaaaaa1","commit":{"message":"add x\n\nFactory-Run: r1","author":{"name":"jpow-column[bot]"},"committer":{"date":"2026-12-12T01:00:00Z"}},"author":null},
 {"sha":"ccccccc3","commit":{"message":"merge main\n\nFactory-Run: r1-integrate","author":{"name":"jpow-column[bot]"},"committer":{"date":"2026-12-12T01:30:00Z"}},"author":null},
 {"sha":"bbbbbbb2","commit":{"message":"fix typo","author":{"name":"Charles Yu"},"committer":{"date":"2026-12-12T02:00:00Z"}},"author":{"login":"cyu"}}]}`
	var calls []string
	c.GH = func(ctx context.Context, _ []byte, name string, args ...string) ([]byte, []byte, error) {
		calls = append(calls, name+" "+strings.Join(args, " "))
		if name == "gh" && args[1] == "repos/column/factory-exp-base/compare/main...factory/r1" && args[2] == "--jq" {
			return RunCommand(ctx, []byte(compare), "jq", "-c", args[3])
		}
		return nil, []byte("unexpected"), errors.New("exit status 1")
	}
	for range 2 {
		if err := c.checkPRs(context.Background()); err != nil {
			t.Fatalf("check: %v\ncalls %q", err, calls)
		}
	}
	rows, _ := c.App.eventRows(context.Background(), "r1")
	var fixes []prEvent
	for _, row := range rows {
		var d prEvent
		if row.Type == evIntervention && json.Unmarshal(row.Data, &d) == nil {
			fixes = append(fixes, d)
		}
	}
	if len(fixes) != 1 || fixes[0].Kind != "hand_fix" || fixes[0].SHA != "bbbbbbb2" || fixes[0].Detail != "bbbbbbb by cyu: fix typo" ||
		!fixes[0].Time.Equal(parseTime("2026-12-12T02:00:00Z")) {
		t.Fatalf("hand fixes %+v", fixes)
	}
	// A failed task's branch, or a pr-mode one, isn't looked at.
	calls = nil
	appendEvents(t, dev, "r1", runner.Event{Type: runner.RunEnded, End: "failed"})
	if err := c.checkPRs(context.Background()); err != nil || len(calls) != 0 {
		t.Fatalf("failed task: %v, calls %q", err, calls)
	}
	c.Config.VibeMerge, calls = "pr", nil
	if err := c.checkPRs(context.Background()); err != nil || len(calls) != 0 {
		t.Fatalf("pr mode: %v, calls %q", err, calls)
	}
}

func TestVibeMergeSetting(t *testing.T) {
	for _, tc := range []struct{ line, want, err string }{
		{"", "pr", ""},
		{"vibe_merge: branch\n", "branch", ""},
		{"vibe_merge: pr\n", "pr", ""},
		{"vibe_merge: yolo\n", "", "want branch or pr"},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\nvibe_repos: [a/b]\n"+tc.line), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" && (err == nil || !strings.Contains(err.Error(), tc.err)) || tc.err == "" && (err != nil || cfg.VibeMerge != tc.want) {
			t.Errorf("%q: %q, %v", tc.line, cfg.VibeMerge, err)
		}
		if tc.want == "branch" && (cfg.BotPRRepos() != nil || !slices.Equal(cfg.BranchRepos(), []string{"a/b"})) ||
			tc.want == "pr" && (cfg.BranchRepos() != nil || !slices.Equal(cfg.BotPRRepos(), []string{"a/b"})) {
			t.Errorf("%q: bot PR repos %q, branch repos %q", tc.line, cfg.BotPRRepos(), cfg.BranchRepos())
		}
	}
	if cfg, err := LoadConfig("../template"); err != nil || cfg.VibeMerge != "pr" {
		t.Fatalf("template: %q, %v", cfg.VibeMerge, err)
	}
}

// In branch mode the builder's hand-off asks for the branch, not a PR, and
// the reviewer's names the diff to read.
func TestHandoffBranchMode(t *testing.T) {
	in := provider.Handoff{Run: "r1", State: "build", Role: "builder", Access: "write", Outcomes: []string{"done"},
		Workspace: provider.Workspace{Repo: "column/factory-exp-base", Branch: "factory/r1"}}
	repos := []string{"column/factory-exp-base"}
	got := Handoff(in, "m", "Charles Yu", nil, nil, repos)
	for _, want := range []string{`- No pull request: push factory/r1 and report "branch": "factory/r1"`, "- Open no pull request"} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q:\n%s", want, got)
		}
	}
	in.Role, in.Access = "reviewer", ""
	if got := Handoff(in, "m", "Charles Yu", nil, nil, repos); !strings.Contains(got, "`git diff origin/main...origin/factory/r1`") {
		t.Fatalf("reviewer:\n%s", got)
	}
	in.Workspace.Repo = "column/column"
	if got := Handoff(in, "m", "Charles Yu", nil, nil, repos); strings.Contains(got, "No pull request") {
		t.Fatalf("serious repo:\n%s", got)
	}
}

// In branch mode open-pr does nothing, and the gate and checks check the
// branch merged onto main with no PR, sizing git diff origin/main...branch.
func TestBranchModeScripts(t *testing.T) {
	branch := []string{"FACTORY_VIBE_MERGE=branch", vibeEnv, "LOOP_REPO=column/factory-exp-base"}
	code, out, calls := runScript(t, "build-review/open-pr.sh", "", false, append(branch, "PR_TITLE=t")...)
	if code != 0 || !strings.Contains(out, "no PR for factory/r1") || calls != "" || strings.Contains(out, "pr: ") {
		t.Fatalf("open-pr: exit %d, calls %q\n%s", code, calls, out)
	}
	// build-review's Codex and ready steps have no PR to read: they skip.
	for _, script := range []string{"build-review/codex-clean.sh", "build-review/ready.sh"} {
		code, out, calls := runScript(t, script, "", false, branch...)
		if code != 0 || !strings.Contains(out, "merges with no PR") || !strings.HasSuffix(strings.TrimSpace(out), "outcome: skip") || calls != "" {
			t.Fatalf("%s: exit %d, calls %q\n%s", script, code, calls, out)
		}
	}
	if code, out, _ := runScript(t, "build-review/codex-clean.sh", "", false, vibeEnv, "LOOP_REPO=column/factory-exp-base"); code != 1 {
		t.Fatalf("codex-clean in pr mode with no PR: exit %d\n%s", code, out)
	}
	for _, tc := range []struct {
		script, file string
		conflict     bool
		code         int
		want         string
	}{
		{"vibe-build/gate.sh", "notes.md", false, 0, "factory/r1: 1 lines changed (review over 150)\noutcome: small"},
		{"build-review/checks.sh", "notes.md", false, 0, "factory/r1 merged onto origin/main: mergeable"},
		{"vibe-build/gate.sh", "README.md", true, 1, "factory/r1 doesn't merge onto origin/main: merge origin/main into the branch"},
	} {
		dir := t.TempDir()
		origin(t, dir, tc.file, "y\n")
		git := func(args ...string) {
			if out, err := exec.Command("git", append([]string{"-C", filepath.Join(dir, "origin"), "-c", "user.name=t", "-c", "user.email=t@t"}, args...)...).CombinedOutput(); err != nil {
				t.Fatalf("git %s: %v\n%s", args, err, out)
			}
		}
		git("branch", "factory/r1", "pr")
		if tc.conflict {
			os.WriteFile(filepath.Join(dir, "origin", "README.md"), []byte("z\n"), 0o644)
			git("commit", "-qam", "main moved")
		}
		code, out, calls := runChecksIn(t, dir, os.Getenv("PATH"), tc.script, nil, branch...)
		if code != tc.code || !strings.Contains(out, tc.want) || strings.Contains(calls, "pr ") {
			t.Fatalf("%s: exit %d, want %d and %q\n%s\ncalls:\n%s", tc.script, code, tc.code, tc.want, out, calls)
		}
	}
}

// A push the bot is denied isn't retried or an error: the lead gets the
// merge once, with the commands, as a merge_handoff. When the lead merges
// it by hand, a later tick records branch_merged, then stops looking.
func TestBranchMergeHandoff(t *testing.T) {
	c, _, f, gh := branchWorld(t)
	gh.pushErr = "remote: Permission to column/factory-exp-base.git denied to jpow-column[bot].\nfatal: unable to access: The requested URL returned error: 403"
	base, head := gh.remote.head("main"), gh.remote.head("factory/r1")
	autoMergeNow(t, c)
	autoMergeNow(t, c)
	if gh.count("git -C") == 0 || countPush(gh) != 1 {
		t.Fatalf("pushes %d, want 1:\n%s", countPush(gh), strings.Join(gh.calls, "\n"))
	}
	got := told(f, "lead-1")
	if len(got) != 1 || !strings.HasPrefix(got[0], "factory-merge: task ship-r1 (r1)") {
		t.Fatalf("told %q", got)
	}
	for _, want := range []string{"https://github.com/column/factory-exp-base/compare/main...factory/r1", "?run=r1",
		"git fetch origin main factory/r1\ngit checkout -B main origin/main\n" +
			`git merge --no-ff origin/factory/r1 -m "Merge task ship-r1 (r1)" -m "Factory-Run: r1"` +
			"\ngit push origin main\ngit push origin --delete factory/r1\n"} {
		if !strings.Contains(got[0], want) {
			t.Fatalf("missing %q:\n%s", want, got[0])
		}
	}
	var h prEvent
	rows, _ := c.App.eventRows(context.Background(), "r1")
	if last := rows[len(rows)-1]; last.Type != evMergeHandoff || json.Unmarshal(last.Data, &h) != nil ||
		h.Branch != "factory/r1" || h.Base != base || h.Head != head || !strings.Contains(h.Reason, "Permission to") {
		t.Fatalf("last event %s %s", last.Type, last.Data)
	}
	if r := runOf(t, c, "r1"); r.Status != "succeeded" || r.PRState != "" || gh.remote.head("main") != base {
		t.Fatalf("run %+v", r)
	}
	// The lead runs the commands.
	w := gh.remote.work
	gh.remote.git(w, "fetch", "-q", "origin", "main", "factory/r1")
	gh.remote.git(w, "checkout", "-q", "-B", "main", "origin/main")
	gh.remote.git(w, "merge", "-q", "--no-ff", "origin/factory/r1", "-m", "Merge task ship-r1 (r1)", "-m", "Factory-Run: r1")
	gh.remote.git(w, "push", "-q", "origin", "main")
	gh.remote.commit("main", "main", "later.md", "z\n", "later") // main moves on after it
	merge := gh.remote.git(gh.remote.bare, "rev-parse", "main~1")
	autoMergeNow(t, c)
	if r := runOf(t, c, "r1"); r.PRState != "" {
		t.Fatalf("merged while the branch is still there: %+v", r)
	}
	gh.remote.git(w, "push", "-q", "origin", "--delete", "factory/r1")
	autoMergeNow(t, c)
	if r := runOf(t, c, "r1"); r.PRState != "merged" || r.MergeSHA != merge {
		t.Fatalf("run %+v, want merged as %s", r, merge)
	}
	gh.calls = nil
	autoMergeNow(t, c)
	if len(gh.calls) != 0 || len(told(f, "lead-1")) != 1 {
		t.Fatalf("looked again: %q", gh.calls)
	}
}

// Any other push failure is retried once, then goes to the lead once.
func TestBranchMergePushFails(t *testing.T) {
	c, _, f, gh := branchWorld(t)
	gh.pushErr = " ! [rejected]        HEAD -> main (non-fast-forward)\nerror: failed to push some refs"
	main := gh.remote.head("main")
	autoMergeNow(t, c)
	autoMergeNow(t, c)
	if countPush(gh) != 2 || gh.remote.head("main") != main {
		t.Fatalf("pushes %d, want 2", countPush(gh))
	}
	if got := told(f, "lead-1"); len(got) != 1 || !strings.Contains(got[0], "factory-automerge:") || !strings.Contains(got[0], "failed twice") {
		t.Fatalf("told %q", got)
	}
	rows, _ := c.App.eventRows(context.Background(), "r1")
	if slices.ContainsFunc(rows, func(r eventRow) bool { return r.Type == evMergeHandoff }) {
		t.Fatal("handed off a push that wasn't denied")
	}
}

// countPush is how many pushes to main gh saw.
func countPush(g *branchGH) int {
	n := 0
	for _, c := range g.calls {
		if strings.HasPrefix(c, "git ") && strings.HasSuffix(c, " HEAD:main") {
			n++
		}
	}
	return n
}

// handMerge merges factory/r1 into main as a person would, with the
// Factory-Run trailer, and deletes the branch unless keep.
func handMerge(gh *branchGH, keep bool) string {
	w := gh.remote.work
	gh.remote.git(w, "fetch", "-q", "origin")
	gh.remote.git(w, "checkout", "-q", "-B", "main", "origin/main")
	gh.remote.git(w, "merge", "-q", "--no-ff", "origin/factory/r1", "-m", "Merge task ship-r1 (r1)", "-m", "Factory-Run: r1")
	gh.remote.git(w, "push", "-q", "origin", "main")
	merge := gh.remote.head("main")
	gh.remote.commit("main", "main", "later.md", "z\n", "later\n\nFactory-Run: r10") // main moves on after it
	if !keep {
		gh.remote.git(w, "push", "-q", "origin", "--delete", "factory/r1")
	}
	return merge
}

// A branch a person merged by hand, with no handoff, is recorded quietly,
// whether or not the branch is still there, and a remaining branch deleted.
func TestBranchHandMerged(t *testing.T) {
	for _, keep := range []bool{false, true} {
		t.Run(map[bool]string{false: "gone", true: "kept"}[keep], func(t *testing.T) {
			c, _, f, gh := branchWorld(t)
			merge := handMerge(gh, keep)
			main := gh.remote.head("main")
			autoMergeNow(t, c)
			if r := runOf(t, c, "r1"); r.PRState != "merged" || r.MergeSHA != merge {
				t.Fatalf("run %+v, want merged as %s", r, merge)
			}
			var d prEvent
			rows, _ := c.App.eventRows(context.Background(), "r1")
			if last := rows[len(rows)-1]; last.Type != evBranchMerged || json.Unmarshal(last.Data, &d) != nil || d.By != "hand" || d.Branch != "factory/r1" {
				t.Fatalf("last event %s %s", last.Type, last.Data)
			}
			if len(told(f, "lead-1")) != 0 || countPush(gh) != 0 || gh.remote.head("main") != main || gh.remote.head("factory/r1") != "" || c.merged != 0 {
				t.Fatalf("told %q, calls:\n%s", told(f, "lead-1"), strings.Join(gh.calls, "\n"))
			}
		})
	}
}

// A branch that's gone with no hand merge on main tells the lead once; a
// hand merge that shows up later is still recorded.
func TestBranchGoneNotMerged(t *testing.T) {
	c, _, f, gh := branchWorld(t)
	gh.remote.git(gh.remote.work, "push", "-q", "origin", "--delete", "factory/r1")
	autoMergeNow(t, c)
	autoMergeNow(t, c)
	if got := told(f, "lead-1"); len(got) != 1 || !strings.Contains(got[0], "isn't on GitHub") {
		t.Fatalf("told %q", got)
	}
	if r := runOf(t, c, "r1"); r.PRState != "" {
		t.Fatalf("run %+v", r)
	}
	// Within a tick, main is read once a repo: no clone for a known gone branch.
	gh.calls = nil
	c.trailed = map[string]map[string]string{"column/factory-exp-base": {}}
	if err := c.mergeBranch(context.Background(), runOf(t, c, "r1"), nil); err != nil || len(gh.calls) != 0 {
		t.Fatalf("err %v, calls %q", err, gh.calls)
	}
	gh.remote.git(gh.remote.work, "push", "-q", "origin", "factory/r1:factory/r1")
	merge := handMerge(gh, false)
	autoMergeNow(t, c)
	if r := runOf(t, c, "r1"); r.PRState != "merged" || r.MergeSHA != merge || len(told(f, "lead-1")) != 1 {
		t.Fatalf("run %+v, want merged as %s", r, merge)
	}
}
