package provider

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// newRepo makes a git repository with one commit and a run branch.
func newRepo(t *testing.T) (Local, Workspace) {
	t.Helper()
	repo := t.TempDir()
	for _, args := range [][]string{
		{"init", "-q", "-b", "main"},
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "test"},
		{"commit", "-q", "--allow-empty", "-m", "base"},
	} {
		if _, err := git(repo, args...); err != nil {
			t.Fatal(err)
		}
	}
	base, err := CreateBranch(repo, "loop/t1", "main")
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	return Local{Home: home, RunDir: filepath.Join(home, "runs", "t1")},
		Workspace{Repo: repo, Branch: "loop/t1", Base: base}
}

func runShell(t *testing.T, s Shell, ws Workspace, turn int, command string) (Handle, Result) {
	t.Helper()
	h, err := s.Start(context.Background(), Handoff{Run: "t1", Turn: turn, Command: command, Workspace: ws})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	res, err := s.Wait(ctx, h)
	if err != nil {
		t.Fatal(err)
	}
	return h, res
}

func TestShellOutcomes(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{Local: l}
	cases := []struct{ cmd, want string }{
		{"true", "ok"},
		{"false", "fail"},
		{"exit 2", "error"},
		{"echo checking; echo 'outcome: skip'", "skip"},
		{"echo 'outcome: skip'; exit 1", "fail"},
		{`test "$LOOP_BRANCH" = loop/t1 && test "$LOOP_RUN" = t1 && test -n "$LOOP_BASE"`, "ok"},
		{"echo oops >&2; exit 1", "fail"},
	}
	for i, c := range cases {
		_, res := runShell(t, s, ws, i+1, c.cmd)
		if res.Status != Completed || res.Outcome != c.want {
			t.Errorf("%q: %+v, want %s", c.cmd, res, c.want)
		}
		if res.Head != ws.Base {
			t.Errorf("%q: head %s, want %s", c.cmd, res.Head, ws.Base)
		}
	}
	_, res := runShell(t, s, ws, 20, "echo oops >&2; exit 1")
	if res.Tail != "oops" || res.Log != "turns/20/output.log" {
		t.Fatalf("tail %q log %q", res.Tail, res.Log)
	}
	if b, err := os.ReadFile(l.path(res.Log)); err != nil || string(b) != "oops\n" {
		t.Fatalf("log = %q, %v", b, err)
	}
}

func TestShellReportsPR(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{Local: l}
	pr := "https://github.com/o/r/pull/7"
	cases := []struct{ cmd, want string }{
		{"echo opened; echo 'pr: " + pr + "'", pr},
		{"echo 'pr: " + pr + "'; echo done", ""},
		{"echo 'pr: " + pr + "'; exit 1", ""},
		{"echo 'pr: '", ""},
	}
	for i, c := range cases {
		_, res := runShell(t, s, ws, i+1, c.cmd)
		if res.Fields["pr"] != c.want || res.Outcome == "pr:" {
			t.Errorf("%q: %+v, want pr %q", c.cmd, res, c.want)
		}
	}
}

func TestShellRunsInWorktree(t *testing.T) {
	l, ws := newRepo(t)
	_, res := runShell(t, Shell{Local: l}, ws, 1, "git rev-parse --abbrev-ref HEAD")
	if res.Outcome != "ok" || res.Tail != "loop/t1" {
		t.Fatalf("%+v", res)
	}
}

func TestShellCancelStopsGroup(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{Local: l}
	marker := filepath.Join(t.TempDir(), "marker")
	h, err := s.Start(context.Background(), Handoff{Turn: 1, Command: "sleep 30; touch " + marker, Workspace: ws})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Cancel(context.Background(), h); err != nil {
		t.Fatal(err)
	}
	res, err := s.Wait(context.Background(), h)
	if err != nil || res.Status != Lost {
		t.Fatalf("after cancel: %+v, %v", res, err)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("the command ran on after cancel")
	}
}

func TestCancelKillsChildThatIgnoresTerm(t *testing.T) {
	defer func(g time.Duration) { cancelGrace = g }(cancelGrace)
	cancelGrace = 300 * time.Millisecond
	l, ws := newRepo(t)
	s := Shell{Local: l}
	h, err := s.Start(context.Background(), Handoff{Turn: 1, Command: "trap '' TERM; sleep 30", Workspace: ws})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond) // let the trap be set
	if err := s.Cancel(context.Background(), h); err != nil {
		t.Fatal(err)
	}
	p, _ := decodeProc(h)
	for range 20 {
		if !groupAlive(p.PID) {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	syscall.Kill(-p.PID, syscall.SIGKILL)
	t.Fatal("the turn's process group outlived cancel")
}

func TestForeignPidIsNotOurs(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{Local: l}
	h, err := s.Start(context.Background(), Handoff{Turn: 1, Command: "sleep 30", Workspace: ws})
	if err != nil {
		t.Fatal(err)
	}
	p, _ := decodeProc(h)
	defer syscall.Kill(-p.PID, syscall.SIGKILL)
	// The same pid stored for another turn, as after a reboot reused it.
	other := p
	other.Dir = filepath.Join(l.RunDir, "turns", "99")
	if ours(other) {
		t.Fatal("a pid with another command line passed as ours")
	}
	if err := cancelProc(context.Background(), other); err != nil || !groupAlive(p.PID) {
		t.Fatalf("cancel touched a process that is not ours: %v", err)
	}
	if res, err := s.Wait(context.Background(), mustHandle(t, other)); err != nil || res.Status != Lost {
		t.Fatalf("wait on a foreign pid: %+v, %v", res, err)
	}
	if !ours(p) {
		t.Fatal("our own turn is not ours")
	}
}

func mustHandle(t *testing.T, p proc) Handle {
	h, err := p.handle("")
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func TestShellWaitTimesOutWithoutKilling(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{Local: l}
	h, err := s.Start(context.Background(), Handoff{Turn: 1, Command: "sleep 1; echo late", Workspace: ws})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := s.Wait(ctx, h); err == nil {
		t.Fatal("wait returned before the turn ended")
	}
	// A later waiter, with the handle as stored in the event log, still
	// gets the result.
	var stored Handle
	b, _ := json.Marshal(h)
	json.Unmarshal(b, &stored)
	res, err := Shell{Local: l}.Wait(context.Background(), stored)
	if err != nil || res.Outcome != "ok" || res.Tail != "late" {
		t.Fatalf("%+v, %v", res, err)
	}
}

func TestShellKilledTurnIsLost(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{Local: l}
	h, err := s.Start(context.Background(), Handoff{Turn: 1, Command: "sleep 30", Workspace: ws})
	if err != nil {
		t.Fatal(err)
	}
	p, _ := decodeProc(h)
	syscall.Kill(-p.PID, syscall.SIGKILL)
	res, err := s.Wait(context.Background(), h)
	if err != nil || res.Status != Lost {
		t.Fatalf("%+v, %v", res, err)
	}
}

func TestCommitAll(t *testing.T) {
	l, ws := newRepo(t)
	wt, err := l.Worktree(ws)
	if err != nil {
		t.Fatal(err)
	}
	if head, err := commitAll(wt, "nothing"); err != nil || head != ws.Base {
		t.Fatalf("clean: %s, %v", head, err)
	}
	os.WriteFile(filepath.Join(wt, "a.txt"), []byte("a"), 0o644)
	head, err := commitAll(wt, "loop: turn 1")
	if err != nil || head == ws.Base {
		t.Fatalf("dirty: %s, %v", head, err)
	}
	msg, _ := git(wt, "log", "-1", "--format=%s")
	if !strings.HasPrefix(msg, "loop: turn 1") {
		t.Fatalf("message %q", msg)
	}
}

// unsetEnv clears names for the test, as a gate that runs these tests
// may export PR, and fields never replace the process's own variables.
func unsetEnv(t *testing.T, names ...string) {
	for _, n := range names {
		t.Setenv(n, "") // restored after the test
		os.Unsetenv(n)
	}
}

func TestShellEnv(t *testing.T) {
	unsetEnv(t, "PR", "LOOP_NOTE")
	l, ws := newRepo(t)
	ws.Head = ws.Base
	pr := "https://github.com/column/x/pull/7"
	h, err := Shell{Local: l}.Start(context.Background(), Handoff{Run: "t1", Turn: 1, Workspace: ws,
		Command:  `echo "$LOOP_RUN|$LOOP_REPO|$LOOP_BRANCH|$LOOP_HEAD|$PR|$LOOP_NOTE"; test "$PATH" != /evil`,
		Previous: &Output{Fields: map[string]string{"pr": pr, "path": "/evil", "loop_note": "x", "Bad-Key": "y"}}})
	if err != nil {
		t.Fatal(err)
	}
	res, err := Shell{Local: l}.Wait(context.Background(), h)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Join([]string{"t1", ws.Repo, "loop/t1", ws.Base, pr, ""}, "|")
	if res.Outcome != "ok" || res.Tail != want {
		t.Fatalf("%+v\nwant tail %s", res, want)
	}
}

// A runner's own variables come after an agent's fields, so a field can't
// replace one.
func TestShellRunnerEnv(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{Local: l, Env: []string{"FACTORY_X=runner"}}
	h, err := s.Start(context.Background(), Handoff{Run: "t1", Turn: 1, Workspace: ws, Command: `echo "$FACTORY_X"`,
		Previous: &Output{Fields: map[string]string{"factory_x": "agent"}}})
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.Wait(context.Background(), h)
	if err != nil || res.Tail != "runner" {
		t.Fatalf("%+v, %v; want tail runner", res, err)
	}
}

func TestFieldEnvRefusesRiskyNames(t *testing.T) {
	unsetEnv(t, "PR", "REVIEW_URL")
	env := fieldEnv(map[string]string{
		"pr": "7", "review_url": "u",
		"git_config_count": "1", "git_config_key_0": "core.fsmonitor", "ld_preload": "x",
		"bash_env": "x", "env": "x", "node_options": "x", "perl5opt": "x", "pythonpath": "x",
		"gotoolchain": "x", "https_proxy": "x", "loop_run": "x", "Bad-Key": "x",
	})
	slices.Sort(env)
	if want := []string{"PR=7", "REVIEW_URL=u"}; !slices.Equal(env, want) {
		t.Fatalf("env = %v, want %v", env, want)
	}
}

func TestShellRelativeDirs(t *testing.T) {
	t.Chdir(t.TempDir())
	os.MkdirAll("run", 0o755)
	_, res := runShell(t, Shell{Local: Local{Home: ".", RunDir: "run", Workdir: "run"}}, Workspace{Branch: "b"}, 1, "echo hi")
	if res.Outcome != "ok" || res.Tail != "hi" {
		t.Fatalf("%+v", res)
	}
}

func TestShellWorkdir(t *testing.T) {
	dir := t.TempDir()
	l := Local{Home: dir, RunDir: dir, Workdir: dir}
	_, res := runShell(t, Shell{Local: l}, Workspace{Branch: "factory/r1"}, 1, "pwd -P")
	want, _ := filepath.EvalSymlinks(dir)
	if res.Outcome != "ok" || res.Tail != want || res.Head != "" || res.Detail != "" {
		t.Fatalf("%+v, want tail %s", res, want)
	}
}
