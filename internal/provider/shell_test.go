package provider

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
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
	s := Shell{l}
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

func TestShellRunsInWorktree(t *testing.T) {
	l, ws := newRepo(t)
	_, res := runShell(t, Shell{l}, ws, 1, "git rev-parse --abbrev-ref HEAD")
	if res.Outcome != "ok" || res.Tail != "loop/t1" {
		t.Fatalf("%+v", res)
	}
}

func TestShellCancelStopsGroup(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{l}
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

func TestShellWaitTimesOutWithoutKilling(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{l}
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
	res, err := Shell{l}.Wait(context.Background(), stored)
	if err != nil || res.Outcome != "ok" || res.Tail != "late" {
		t.Fatalf("%+v, %v", res, err)
	}
}

func TestShellKilledTurnIsLost(t *testing.T) {
	l, ws := newRepo(t)
	s := Shell{l}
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
