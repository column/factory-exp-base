package conductor

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// coldBoxes holds session creates the way a cold box does: while held is
// set, the next create waits until release, or fails with fail.
type coldBoxes struct {
	f       *fakeSessions
	mu      sync.Mutex
	hold    chan struct{} // the next create waits on it; nil lets creates through
	fail    error         // what a held create returns once released
	entered chan struct{} // closed when a create starts waiting
	creates int
}

func (b *coldBoxes) Do(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	if method == "POST" && path == "/api/sessions" {
		b.mu.Lock()
		b.creates++
		hold, fail, entered := b.hold, b.fail, b.entered
		b.hold = nil
		b.mu.Unlock()
		if hold != nil {
			close(entered)
			<-hold
			if fail != nil {
				return nil, fail
			}
		}
	}
	return b.f.Do(ctx, method, path, body)
}

// coldNext makes the next create wait; release lets it go.
func (b *coldBoxes) coldNext(fail error) (entered <-chan struct{}, release func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	hold := make(chan struct{})
	b.hold, b.fail, b.entered = hold, fail, make(chan struct{})
	return b.entered, func() { close(hold) }
}

func (b *coldBoxes) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.creates
}

// startsRepo is build-review plus hello, a script that waits on a person.
func startsRepo(t *testing.T) string {
	repo := buildReviewRepo(t)
	dir := filepath.Join(repo, "recipes", "hello")
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, "recipe.yaml"), []byte(`name: hello
start: beat
max_turns: 5
states:
  beat: {run: 'echo hi', next: you}
  you:  {actor: human, on: {done: done}}
  done: {final: succeeded}
`), 0o644)
	return repo
}

func startsConductor(t *testing.T) (*Conductor, *DevApp, *coldBoxes) {
	c, dev, _ := newConductor(t, startsRepo(t))
	boxes := &coldBoxes{f: newFakeSessions()}
	c.JPow = &JPow{API: Sessions{Do: boxes.Do}, Person: "Charles", Poll: 10 * time.Millisecond}
	c.Drive = 200 * time.Millisecond
	return c, dev, boxes
}

// passNow runs one pass and fails if it doesn't end within a few seconds,
// as a pass blocked on a start wouldn't.
func passNow(t *testing.T, c *Conductor) {
	t.Helper()
	done := make(chan error, 1)
	go func() { done <- c.pass(context.Background(), false) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("pass: %v\n%s", err, c.Out)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("the pass blocked\n%s", c.Out)
	}
}

func eventsOf(t *testing.T, c *Conductor, run, typ string) []runner.Event {
	t.Helper()
	all, err := c.App.Events(context.Background(), run)
	if err != nil {
		t.Fatal(err)
	}
	var out []runner.Event
	for _, ev := range all {
		if ev.Type == typ {
			out = append(out, ev)
		}
	}
	return out
}

// While one run's session waits on a cold box, the same pass applies a new
// request, notices another run's finished turn and hands it to the next
// step, and leaves a stop of the starting run for later. Another process's
// pass doesn't start the turn again. Once released, the turn's handle is
// recorded and the stop applies.
func TestStartDoesNotBlockThePass(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	b, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "b"})
	passNow(t, c)
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	if h := eventsOf(t, c, b.RunID, runner.TurnHandle); len(h) != 1 || h[0].Session != "api-1" {
		t.Fatalf("b's handle = %+v\n%s", h, c.Out)
	}

	entered, release := boxes.coldNext(nil)
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a"})
	passNow(t, c)
	<-entered
	if n := len(eventsOf(t, c, a.RunID, runner.TurnStarted)); n != 1 {
		t.Fatalf("a's turns started = %d", n)
	}

	boxes.f.reply("api-1", `{"outcome": "done", "note": "built", "pr": "https://github.com/x/y/pull/1"}`)
	hello, _ := dev.AddRequest("start", "", map[string]string{"recipe": "hello", "task": "hi"})
	stop, _ := dev.AddRequest("stop", a.RunID, map[string]string{})
	passNow(t, c)
	if run := runOf(t, c, hello.RunID); run.Status != "waiting" {
		t.Fatalf("hello = %+v\n%s", run, c.Out)
	}
	if fin := eventsOf(t, c, b.RunID, runner.TurnFinished); len(fin) != 2 || fin[0].Result.Outcome != "done" || fin[1].State != "checks" {
		t.Fatalf("b's finished turns = %+v\n%s", fin, c.Out)
	}
	if run := runOf(t, c, b.RunID); run.State != "review" {
		t.Fatalf("b = %+v\n%s", run, c.Out)
	}
	if h := eventsOf(t, c, a.RunID, runner.TurnHandle); len(h) != 0 {
		t.Fatalf("a has a handle while its box is cold: %+v", h)
	}
	if p := pending(t, c); len(p) != 1 || p[0].ID != stop.ID {
		t.Fatalf("pending = %+v", p)
	}

	// A tick's process, on the same box, skips the starting run too.
	other := &Conductor{Repo: c.Repo, State: c.State, App: c.App, JPow: c.JPow, Drive: c.Drive, Out: c.Out, quiet: true}
	passNow(t, other)
	if err := other.settle(); err != nil {
		t.Fatal(err)
	}
	if n := len(eventsOf(t, c, a.RunID, runner.TurnStarted)); n != 1 {
		t.Fatalf("a's turns started = %d", n)
	}
	if p := pending(t, c); len(p) != 1 {
		t.Fatalf("pending = %+v", p)
	}

	release()
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	h := eventsOf(t, c, a.RunID, runner.TurnHandle)
	if len(h) != 1 || h[0].Turn != 1 || h[0].Session == "" {
		t.Fatalf("a's handle = %+v\n%s", h, c.Out)
	}
	passNow(t, c)
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	if run := runOf(t, c, a.RunID); run.Status != "cancelled" {
		t.Fatalf("a after the stop = %+v\n%s", run, c.Out)
	}
	if n := len(eventsOf(t, c, a.RunID, runner.TurnStarted)); n != 1 {
		t.Fatalf("a's turns started = %d", n)
	}
	// b's builder, b's reviewer, and a.
	if n := boxes.count(); n != 3 {
		t.Fatalf("%d sessions created", n)
	}
}

// A start that fails is recorded as a failed turn, as before, and the
// runner retries it.
func TestStartFailsInTheBackground(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	_, release := boxes.coldNext(&StatusError{Status: 503, Body: "no boxes"})
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a"})
	passNow(t, c)
	release()
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	fin := eventsOf(t, c, a.RunID, runner.TurnFinished)
	if len(fin) != 1 || fin[0].Result.Status != provider.Failed || !strings.Contains(fin[0].Result.Detail, "start: create a session") {
		t.Fatalf("finished = %+v\n%s", fin, c.Out)
	}
	if !strings.Contains(c.Out.(interface{ String() string }).String(), "turn 1: failed (start: create a session") {
		t.Fatalf("out:\n%s", c.Out)
	}
	passNow(t, c)
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	if h := eventsOf(t, c, a.RunID, runner.TurnHandle); len(h) != 1 || h[0].Turn != 2 {
		t.Fatalf("retry's handle = %+v\n%s", h, c.Out)
	}
}

// A watcher that restarts into a new binary first lets its starts record
// their turns.
func TestWatcherRestartWaitsForStarts(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	entered, release := boxes.coldNext(nil)
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a"})
	done := make(chan error, 1)
	go func() { done <- c.Watch(context.Background(), time.Hour, func() bool { return true }) }()
	<-entered
	select {
	case err := <-done:
		t.Fatalf("the watcher ended mid-start: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	release()
	if err := <-done; !errors.Is(err, ErrRestart) {
		t.Fatalf("watch = %v", err)
	}
	if h := eventsOf(t, c, a.RunID, runner.TurnHandle); len(h) != 1 || h[0].Turn != 1 {
		t.Fatalf("handle = %+v", h)
	}
}

// A conductor killed mid-start leaves a turn with no handle and no lock: the
// next pass calls it lost and starts it once more, as a new turn.
func TestKilledMidStart(t *testing.T) {
	c, _, boxes := startsConductor(t)
	recipes, _, _ := c.recipes()
	const run = "killed-mid-start"
	if err := c.snapshot(run, recipes["build-review"]); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	for i, ev := range []runner.Event{
		{Type: runner.RunStarted, Task: "a", Recipe: "build-review", Workspace: &provider.Workspace{Branch: "factory/" + run}},
		{Type: runner.StateEntered, State: "build"},
		{Type: runner.TurnStarted, Turn: 1, State: "build", Role: "builder", Provider: "jpow", Deadline: now.Add(time.Hour)},
	} {
		ev.Seq, ev.Time = i+1, now
		if err := c.App.Append(context.Background(), run, ev); err != nil {
			t.Fatal(err)
		}
	}
	passNow(t, c)
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	passNow(t, c)
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	if fin := eventsOf(t, c, run, runner.TurnFinished); len(fin) != 1 || fin[0].Result.Status != provider.Lost {
		t.Fatalf("finished = %+v\n%s", fin, c.Out)
	}
	if h := eventsOf(t, c, run, runner.TurnHandle); len(h) != 1 || h[0].Turn != 2 {
		t.Fatalf("handles = %+v\n%s", h, c.Out)
	}
	if n := boxes.count(); n != 1 {
		t.Fatalf("%d sessions created", n)
	}
}

// A start whose handle the app won't take cancels its session and is
// reported; the next pass calls the turn lost and runs it again.
func TestStartThatCannotRecordItsHandle(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	var mu sync.Mutex
	down := false
	do := c.App.Do
	c.App.Do = func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		mu.Lock()
		d := down
		mu.Unlock()
		if d && method == "POST" && path == "/api/events" && strings.Contains(string(body), `"turn_handle"`) {
			return nil, &StatusError{Status: 503, Body: "unavailable"}
		}
		return do(ctx, method, path, body)
	}
	_, release := boxes.coldNext(nil)
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a"})
	passNow(t, c)
	mu.Lock()
	down = true
	mu.Unlock()
	release()
	if err := c.settle(); err == nil || !strings.Contains(err.Error(), "run "+a.RunID+": start: ") || !strings.Contains(err.Error(), "503") {
		t.Fatalf("settle = %v", err)
	}
	if s := boxes.f.sessions["api-1"]; s.events[len(s.events)-1].StopReason != "cancelled" {
		t.Fatalf("the unrecorded session wasn't cancelled: %+v", s.events)
	}
	mu.Lock()
	down = false
	mu.Unlock()
	tick(t, c)
	if fin := eventsOf(t, c, a.RunID, runner.TurnFinished); len(fin) != 1 || fin[0].Result.Status != provider.Lost {
		t.Fatalf("finished = %+v\n%s", fin, c.Out)
	}
	if h := eventsOf(t, c, a.RunID, runner.TurnHandle); len(h) != 1 || h[0].Turn != 2 || h[0].Session != "api-2" {
		t.Fatalf("handles = %+v\n%s", h, c.Out)
	}
}
