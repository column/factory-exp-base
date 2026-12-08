package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"agentloops/internal/runner"
)

// The test binary doubles as the loop command, so a test can SIGKILL a real
// runner process.
func TestMain(m *testing.M) {
	if os.Getenv("LOOP_TEST_MAIN") == "1" {
		main()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

type env struct {
	t                  *testing.T
	home, repo, recipe string
	marks              string
}

func setup(t *testing.T) *env {
	t.Helper()
	e := &env{t: t, home: t.TempDir(), repo: t.TempDir(), marks: t.TempDir()}
	for _, args := range [][]string{
		{"init", "-q", "-b", "main"},
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "test"},
		{"commit", "-q", "--allow-empty", "-m", "base"},
	} {
		if out, err := exec.Command("git", append([]string{"-C", e.repo}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	// work and push each append a line to a marker file, then sleep, so a
	// test can kill the runner while they run and count how often they ran.
	src := strings.ReplaceAll(`name: kill
start: work
escalate: you
max_turns: 10
states:
  work: {run: "echo x >> MARKS/work; sleep 2", on: {ok: push}}
  push: {run: "echo x >> MARKS/push; sleep 2", on: {ok: done}, once: true}
  you:  {actor: human, on: {go: work, drop: cancelled}}
  done: {final: succeeded}
  cancelled: {final: cancelled}
`, "MARKS", e.marks)
	e.recipe = filepath.Join(t.TempDir(), "recipe.yaml")
	if err := os.WriteFile(e.recipe, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	return e
}

func (e *env) cmd(args ...string) *exec.Cmd {
	c := exec.Command(os.Args[0], args...)
	c.Env = append(os.Environ(), "LOOP_TEST_MAIN=1", "LOOP_HOME="+e.home)
	return c
}

func (e *env) loop(args ...string) (string, error) {
	out, err := e.cmd(args...).CombinedOutput()
	return string(out), err
}

func (e *env) runID() string {
	ids, _ := filepath.Glob(filepath.Join(e.home, "runs", "*"))
	if len(ids) != 1 {
		e.t.Fatalf("runs: %v", ids)
	}
	return filepath.Base(ids[0])
}

func (e *env) events() []runner.Event {
	data, _ := os.ReadFile(filepath.Join(e.home, "runs", e.runID(), "events.jsonl"))
	var out []runner.Event
	for _, line := range bytes.Split(bytes.TrimSpace(data), []byte("\n")) {
		var ev runner.Event
		if json.Unmarshal(line, &ev) == nil {
			out = append(out, ev)
		}
	}
	return out
}

func (e *env) started(state string) []runner.Event {
	var out []runner.Event
	for _, ev := range e.events() {
		if ev.Type == runner.TurnStarted && ev.State == state {
			out = append(out, ev)
		}
	}
	return out
}

func (e *env) count(name string) int {
	b, _ := os.ReadFile(filepath.Join(e.marks, name))
	return bytes.Count(b, []byte("\n"))
}

// handle returns the logged handle of the first turn in state, if any.
func (e *env) handle(state string) *runner.Event {
	started := e.started(state)
	if len(started) == 0 {
		return nil
	}
	for _, ev := range e.events() {
		if ev.Type == runner.TurnHandle && ev.Turn == started[0].Turn {
			return &ev
		}
	}
	return nil
}

// startUntil starts a runner and returns it once a turn in state is running
// and its handle is logged.
func (e *env) startUntil(state string) *exec.Cmd {
	c := e.cmd("run", "-repo", e.repo, e.recipe, "count to one")
	if err := c.Start(); err != nil {
		e.t.Fatal(err)
	}
	deadline := time.Now().Add(20 * time.Second)
	for {
		if ids, _ := filepath.Glob(filepath.Join(e.home, "runs", "*")); len(ids) == 1 && e.handle(state) != nil {
			return c
		}
		if time.Now().After(deadline) {
			c.Process.Kill()
			e.t.Fatalf("no %s turn started", state)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestKilledRunnerRecoversWithoutRepeating(t *testing.T) {
	e := setup(t)
	c := e.startUntil("work")

	// While the runner lives, a second one is refused.
	if out, err := e.loop("resume", e.runID()); err == nil || !strings.Contains(out, "owned by another runner") {
		t.Fatalf("second runner: %v %s", err, out)
	}

	c.Process.Kill() // SIGKILL: no cleanup, the turn is mid-sleep
	c.Wait()

	out, err := e.loop("resume", e.runID())
	if err != nil || !strings.Contains(out, "run ended: succeeded") {
		t.Fatalf("resume: %v\n%s", err, out)
	}
	if n := len(e.started("work")); n != 1 {
		t.Fatalf("work started %d times\n%s", n, out)
	}
	if n := e.count("work"); n != 1 {
		t.Fatalf("work ran %d times", n)
	}
	if n := e.count("push"); n != 1 {
		t.Fatalf("push ran %d times", n)
	}
}

func TestKilledOnceTurnEscalates(t *testing.T) {
	e := setup(t)
	c := e.startUntil("push")
	for e.count("push") == 0 {
		time.Sleep(20 * time.Millisecond) // let the side effect happen
	}
	c.Process.Kill()
	c.Wait()
	// The push turn dies too, so nobody knows whether its side effect
	// finished. Recovery must not run it again.
	var data struct{ PID int }
	json.Unmarshal(e.handle("push").Handle.Data, &data)
	syscall.Kill(-data.PID, syscall.SIGKILL)

	out, err := e.loop("resume", e.runID())
	if err != nil || !strings.Contains(out, "waiting on a person in you") || !strings.Contains(out, "once") {
		t.Fatalf("resume: %v\n%s", err, out)
	}
	if n := e.count("push"); n != 1 {
		t.Fatalf("push ran %d times", n)
	}
	out, err = e.loop("status", e.runID())
	if err != nil || !strings.Contains(out, "status: waiting") {
		t.Fatalf("status: %v\n%s", err, out)
	}
	out, err = e.loop("answer", e.runID(), "drop", "checked by hand")
	if err != nil || !strings.Contains(out, "run ended: cancelled") {
		t.Fatalf("answer: %v\n%s", err, out)
	}
}
