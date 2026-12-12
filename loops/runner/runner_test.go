package runner

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/recipe"
)

// fake is an in-process provider. Its turns outlive a runner, like a detached
// local turn or a remote one, so a second runner can reattach to them.
type fake struct {
	mu         sync.Mutex
	plan       map[string][]provider.Result // results per state, in order; the last repeats
	turns      map[string]provider.Result   // live turns; a zero Status never finishes
	starts     []provider.Handoff
	resumes    []string
	cancels    int
	failResume bool
	onStart    func(provider.Handoff)
}

func newFake(plan map[string][]provider.Result) *fake {
	return &fake{plan: plan, turns: map[string]provider.Result{}}
}

func (f *fake) Start(_ context.Context, in provider.Handoff) (provider.Handle, error) {
	f.mu.Lock()
	f.starts = append(f.starts, in)
	id := fmt.Sprint(len(f.starts))
	n := 0
	for _, s := range f.starts {
		if s.State == in.State {
			n++
		}
	}
	rs := f.plan[in.State]
	if len(rs) == 0 {
		f.mu.Unlock()
		return provider.Handle{}, fmt.Errorf("no plan for %s", in.State)
	}
	f.turns[id] = rs[min(n, len(rs))-1]
	hook := f.onStart
	f.mu.Unlock()
	if hook != nil {
		hook(in)
	}
	return provider.Handle{ID: id}, nil
}

func (f *fake) Resume(ctx context.Context, session string, in provider.Handoff) (provider.Handle, error) {
	f.mu.Lock()
	f.resumes = append(f.resumes, session)
	fail := f.failResume
	f.mu.Unlock()
	if fail {
		return provider.Handle{}, errors.New("no such session")
	}
	return f.Start(ctx, in)
}

func (f *fake) Wait(ctx context.Context, h provider.Handle) (provider.Result, error) {
	f.mu.Lock()
	res, ok := f.turns[h.ID]
	f.mu.Unlock()
	if !ok {
		return provider.Result{Status: provider.Lost}, nil
	}
	if res.Status == "" {
		<-ctx.Done()
		return provider.Result{}, ctx.Err()
	}
	return res, nil
}

func (f *fake) Cancel(_ context.Context, h provider.Handle) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cancels++
	delete(f.turns, h.ID)
	return nil
}

func (f *fake) startsIn(state string) []provider.Handoff {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []provider.Handoff
	for _, s := range f.starts {
		if s.State == state {
			out = append(out, s)
		}
	}
	return out
}

func done(outcome, note string) provider.Result {
	return provider.Result{Status: provider.Completed, Outcome: outcome, Note: note}
}

// happy is a plan that takes build-review straight through.
func happy() map[string][]provider.Result {
	return map[string][]provider.Result{
		"build":  {done("done", "built it")},
		"fix":    {done("done", "fixed it")},
		"test":   {{Status: provider.Completed, Outcome: "ok", Tail: "PASS", Log: "turns/2/output.log"}},
		"review": {done("approve", "looks right")},
		"push":   {done("ok", "")},
		"checks": {done("ok", "")},
	}
}

func newRunner(t *testing.T, r *recipe.Recipe, f *fake) *Runner {
	t.Helper()
	return &Runner{
		ID: "r1", Dir: t.TempDir(), Recipe: r,
		Providers: map[string]provider.Provider{"claude": f, "codex": f, "shell": f},
	}
}

func reference(t *testing.T) *recipe.Recipe {
	t.Helper()
	r, err := recipe.Load("../examples/build-review/recipe.yaml")
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func begin(t *testing.T, r *Runner) string {
	t.Helper()
	got, err := r.Begin(context.Background(), "fix the bug", provider.Workspace{Repo: "repo", Branch: "b", Base: "c0"})
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func events(t *testing.T, r *Runner, typ string) []Event {
	t.Helper()
	all, _, err := readEvents(r.Dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []Event
	for _, ev := range all {
		if ev.Type == typ {
			out = append(out, ev)
		}
	}
	return out
}

func TestHappyPath(t *testing.T) {
	f := newFake(happy())
	r := newRunner(t, reference(t), f)
	r.Effort, r.Name = "bugs", "fix-bugs"
	if got := begin(t, r); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	if got := events(t, r, RunStarted)[0]; got.Effort != "bugs" || got.Name != "fix-bugs" {
		t.Fatalf("effort, name = %q, %q", got.Effort, got.Name)
	}
	// A script turn names its command; an agent turn does not.
	for _, ev := range events(t, r, TurnStarted) {
		if want := r.Recipe.States[ev.State].Run; ev.Command != want {
			t.Fatalf("turn %d in %s: command = %q, want %q", ev.Turn, ev.State, ev.Command, want)
		}
	}
	var states []string
	for _, ev := range events(t, r, StateEntered) {
		states = append(states, ev.State)
	}
	if got := strings.Join(states, " "); got != "build test review push checks done" {
		t.Fatalf("states = %s", got)
	}
	if _, err := os.Stat(filepath.Join(r.Dir, "turns", "3", "handoff.json")); err != nil {
		t.Fatal(err)
	}
}

func TestReviewLoopHandoff(t *testing.T) {
	plan := happy()
	plan["review"] = []provider.Result{done("changes", "handle nil"), done("approve", "fixed")}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	if got := begin(t, r); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	fix := f.startsIn("fix")
	if len(fix) != 1 {
		t.Fatalf("fix turns = %d", len(fix))
	}
	in := fix[0]
	if in.Previous == nil || in.Previous.Note != "handle nil" || in.Previous.Role != "reviewer" {
		t.Fatalf("previous = %+v", in.Previous)
	}
	if in.Own == nil || in.Own.Note != "built it" {
		t.Fatalf("own = %+v", in.Own)
	}
	if len(in.Scripts) != 1 || in.Scripts[0].Tail != "PASS" || in.Scripts[0].Command != "go test ./..." {
		t.Fatalf("scripts = %+v", in.Scripts)
	}
	rev := f.startsIn("review")
	if rev[1].Own == nil || rev[1].Own.Note != "handle nil" {
		t.Fatalf("second review should see its own findings: %+v", rev[1].Own)
	}
	if got := strings.Join(rev[0].Outcomes, ","); got != "approve,changes,stuck" {
		t.Fatalf("outcomes = %s", got)
	}
}

func TestKilledMidTurnReattaches(t *testing.T) {
	plan := happy()
	plan["review"] = []provider.Result{{}} // still running when the runner dies
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	ctx, kill := context.WithCancel(context.Background())
	f.onStart = func(in provider.Handoff) {
		if in.State == "review" {
			kill()
		}
	}
	if got, _ := r.Begin(ctx, "task", provider.Workspace{Base: "c0"}); got != "running" {
		t.Fatalf("result = %s", got)
	}
	// The turn finishes while no runner is watching.
	f.mu.Lock()
	f.turns["3"] = done("approve", "ok")
	f.onStart = nil
	f.mu.Unlock()

	if got, err := r.Drive(context.Background()); err != nil || got != "succeeded" {
		t.Fatalf("resume = %s, %v", got, err)
	}
	if n := len(f.startsIn("review")); n != 1 {
		t.Fatalf("review started %d times", n)
	}
	if n := len(events(t, r, TurnStarted)); n != 5 {
		t.Fatalf("turn_started events = %d", n)
	}
}

func TestLostTurnRunsAgain(t *testing.T) {
	plan := happy()
	plan["review"] = []provider.Result{{}}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	ctx, kill := context.WithCancel(context.Background())
	f.onStart = func(in provider.Handoff) {
		if in.State == "review" {
			kill()
		}
	}
	r.Begin(ctx, "task", provider.Workspace{})
	f.mu.Lock()
	delete(f.turns, "3") // the provider lost it
	f.plan["review"] = []provider.Result{{}, done("approve", "")}
	f.onStart = nil
	f.mu.Unlock()
	if got, _ := r.Drive(context.Background()); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("review")); n != 2 {
		t.Fatalf("review started %d times", n)
	}
}

func TestLostOnceTurnEscalates(t *testing.T) {
	plan := happy()
	plan["push"] = []provider.Result{{}}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	ctx, kill := context.WithCancel(context.Background())
	f.onStart = func(in provider.Handoff) {
		if in.State == "push" {
			kill()
		}
	}
	r.Begin(ctx, "task", provider.Workspace{})
	f.mu.Lock()
	delete(f.turns, "4")
	f.mu.Unlock()
	if got, _ := r.Drive(context.Background()); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("push")); n != 1 {
		t.Fatalf("push started %d times", n)
	}
	w := events(t, r, Waiting)
	if len(w) != 1 || w[0].State != "you" || !strings.Contains(w[0].Reason, "once") {
		t.Fatalf("waiting = %+v", w)
	}
}

// seed writes events as a runner that died at that point would have left them.
func seed(t *testing.T, r *Runner, events ...Event) {
	t.Helper()
	log, _, err := openLog(r.Dir)
	if err != nil {
		t.Fatal(err)
	}
	defer log.f.Close()
	for i, ev := range append([]Event{{Type: RunStarted, Workspace: &provider.Workspace{}}}, events...) {
		ev.Seq = i + 1
		if err := log.Append(ev); err != nil {
			t.Fatal(err)
		}
	}
}

func TestDiedWhileStartingATurn(t *testing.T) {
	future := time.Now().Add(time.Hour)
	// The runner logged the turn, then died before it logged a handle. The
	// turn may be running untracked, so it runs again under a new number.
	f := newFake(happy())
	r := newRunner(t, reference(t), f)
	seed(t, r, Event{Type: StateEntered, State: "review"},
		Event{Type: TurnStarted, Turn: 1, State: "review", Role: "reviewer", Provider: "codex", Deadline: future})
	if got, _ := r.Drive(context.Background()); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	if rev := f.startsIn("review"); len(rev) != 1 || rev[0].Turn != 2 {
		t.Fatalf("review starts = %+v", rev)
	}

	// In a once state nobody knows whether the side effect happened.
	f = newFake(happy())
	r = newRunner(t, reference(t), f)
	seed(t, r, Event{Type: StateEntered, State: "push"},
		Event{Type: TurnStarted, Turn: 1, State: "push", Provider: "shell", Deadline: future})
	if got, _ := r.Drive(context.Background()); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("push")); n != 0 {
		t.Fatalf("push started %d times", n)
	}
}

func TestLostAfterDeadlineIsTimeout(t *testing.T) {
	// A runner cancelled a late turn and died before recording it.
	f := newFake(happy())
	r := newRunner(t, reference(t), f)
	seed(t, r, Event{Type: StateEntered, State: "review"},
		Event{Type: TurnStarted, Turn: 1, State: "review", Role: "reviewer", Provider: "codex", Deadline: time.Now().Add(-time.Minute)},
		Event{Type: TurnHandle, Turn: 1, Handle: &provider.Handle{ID: "gone"}})
	if got, _ := r.Drive(context.Background()); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("review")); n != 0 {
		t.Fatalf("review ran again %d times", n)
	}
	fin := events(t, r, TurnFinished)
	if fin[0].Result.Status != provider.TimedOut {
		t.Fatalf("result = %+v", fin[0].Result)
	}
}

func TestOnceActorIsNotRetried(t *testing.T) {
	rec := reference(t)
	st := rec.States["build"]
	st.Once = true
	rec.States["build"] = st
	plan := happy()
	plan["build"] = []provider.Result{{Status: provider.Failed, Detail: "dropped connection"}}
	f := newFake(plan)
	r := newRunner(t, rec, f)
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("build")); n != 1 {
		t.Fatalf("build starts = %d", n)
	}
}

func TestNoteSurvivesRetry(t *testing.T) {
	plan := happy()
	plan["review"] = []provider.Result{done("changes", "no")}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	begin(t, r) // review's max is spent; the run waits
	f.mu.Lock()
	f.plan["build"] = []provider.Result{done("done", ""), {Status: provider.Failed, Detail: "usage limit"}, done("done", "")}
	f.plan["review"] = []provider.Result{done("changes", ""), done("changes", ""), done("changes", ""), done("approve", "")}
	f.mu.Unlock()
	if got, err := r.Answer(context.Background(), "go", "keep it small"); err != nil || got != "succeeded" {
		t.Fatalf("answer = %s, %v", got, err)
	}
	builds := f.startsIn("build")
	if len(builds) != 3 || builds[1].Note != "keep it small" || builds[2].Note != "keep it small" {
		t.Fatalf("builds after the answer = %+v", builds[1:])
	}
}

func TestTimeoutCancelsTurn(t *testing.T) {
	rec := reference(t)
	st := rec.States["checks"]
	st.Timeout = 50 * time.Millisecond
	rec.States["checks"] = st
	plan := happy()
	plan["checks"] = []provider.Result{{}}
	f := newFake(plan)
	r := newRunner(t, rec, f)
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if f.cancels != 1 {
		t.Fatalf("cancels = %d", f.cancels)
	}
	fin := events(t, r, TurnFinished)
	if last := fin[len(fin)-1].Result; last.Status != provider.TimedOut {
		t.Fatalf("last result = %+v", last)
	}
}

func TestLimitEscalatesAndAnswerResets(t *testing.T) {
	plan := happy()
	plan["review"] = []provider.Result{done("changes", "no")}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("review")); n != 3 {
		t.Fatalf("review turns = %d, want its max of 3", n)
	}
	if _, err := r.Answer(context.Background(), "ship", ""); err == nil {
		t.Fatal("accepted an outcome the state does not list")
	}
	if got, err := r.Answer(context.Background(), "go", "try a smaller fix"); err != nil || got != "waiting" {
		t.Fatalf("answer = %s, %v", got, err)
	}
	builds := f.startsIn("build")
	if len(builds) != 2 || builds[1].Note != "try a smaller fix" {
		t.Fatalf("build after answer = %+v", builds)
	}
	if n := len(f.startsIn("review")); n != 6 {
		t.Fatalf("review turns = %d; the answer should reset the counts", n)
	}
	if got, _ := r.Answer(context.Background(), "drop", ""); got != "cancelled" {
		t.Fatalf("drop = %s", got)
	}
}

func TestInvalidOutcomeIsError(t *testing.T) {
	plan := happy()
	plan["build"] = []provider.Result{done("approve", "")}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if w := events(t, r, Waiting); !strings.Contains(w[0].Reason, "not one of") {
		t.Fatalf("reason = %s", w[0].Reason)
	}
}

func TestStuckWithNoEscalateFails(t *testing.T) {
	rec := reference(t)
	rec.Escalate = ""
	plan := happy()
	plan["build"] = []provider.Result{done("stuck", "need a key")}
	r := newRunner(t, rec, newFake(plan))
	if got := begin(t, r); got != "failed" {
		t.Fatalf("result = %s", got)
	}
}

func TestResumeSession(t *testing.T) {
	plan := happy()
	plan["build"] = []provider.Result{{Status: provider.Completed, Outcome: "done", Session: "s1"}}
	plan["test"] = []provider.Result{done("fail", ""), done("ok", "")}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	if got := begin(t, r); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	if len(f.resumes) != 1 || f.resumes[0] != "s1" {
		t.Fatalf("resumes = %v", f.resumes)
	}
	if ev := events(t, r, TurnHandle); !ev[2].Resumed {
		t.Fatalf("fix turn = %+v", ev[2])
	}

	// A resume that fails starts fresh from the hand-off.
	f = newFake(plan)
	f.failResume = true
	r = newRunner(t, reference(t), f)
	if got := begin(t, r); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("fix")); n != 1 {
		t.Fatalf("fix starts = %d", n)
	}
}

func TestRetriesInfrastructureFailures(t *testing.T) {
	plan := happy()
	failed := provider.Result{Status: provider.Failed, Detail: "usage limit"}
	plan["build"] = []provider.Result{failed, failed, done("done", "")}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	if got := begin(t, r); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("build")); n != 3 {
		t.Fatalf("build starts = %d", n)
	}

	plan["build"] = []provider.Result{failed}
	f = newFake(plan)
	r = newRunner(t, reference(t), f)
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("build")); n != maxAttempts {
		t.Fatalf("build starts = %d", n)
	}
}

func TestMaxTurns(t *testing.T) {
	rec := reference(t)
	rec.MaxTurns = 2
	r := newRunner(t, rec, newFake(happy()))
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(events(t, r, TurnStarted)); n != 2 {
		t.Fatalf("turns = %d", n)
	}
	if l := events(t, r, LimitSpent); len(l) != 1 || l[0].Reason != "max_turns" {
		t.Fatalf("limits = %+v", l)
	}
}

func TestLockRefusesSecondRunner(t *testing.T) {
	dir := t.TempDir()
	a, err := lockRun(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lockRun(dir); err == nil {
		t.Fatal("second lock taken")
	}
	unlockRun(a)
	b, err := lockRun(dir)
	if err != nil {
		t.Fatal(err)
	}
	unlockRun(b)
}

func TestTornLastLineIsDropped(t *testing.T) {
	f := newFake(happy())
	r := newRunner(t, reference(t), f)
	log, _, _ := openLog(r.Dir)
	log.Append(Event{Seq: 1, Type: RunStarted, Workspace: &provider.Workspace{}})
	log.f.WriteString(`{"seq":2,"type":"state_ent`)
	log.f.Close()
	if got, err := r.Drive(context.Background()); err != nil || got != "succeeded" {
		t.Fatalf("result = %s, %v", got, err)
	}
	all, _, err := readEvents(r.Dir)
	if err != nil || all[1].Type != StateEntered || all[1].Seq != 2 {
		t.Fatalf("events = %+v, %v", all[:2], err)
	}
}

// memStore has no lock, like a remote store: only a unique seq stops a
// second writer. steal is a seq another writer takes first.
type memStore struct {
	mu     sync.Mutex
	events []Event
	steal  int
}

func (m *memStore) Open(context.Context) (Log, []Event, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m, append([]Event(nil), m.events...), nil
}

func (m *memStore) Events(context.Context) ([]Event, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Event(nil), m.events...), nil
}

func (m *memStore) Append(ev Event) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ev.Seq == m.steal {
		m.events = append(m.events, Event{Seq: ev.Seq, Type: StateEntered, State: "build"})
	}
	if ev.Seq != len(m.events)+1 {
		return ErrSeqTaken
	}
	m.events = append(m.events, ev)
	return nil
}

func (m *memStore) SaveTurn(int, string, []byte) error { return nil }
func (m *memStore) Close() error                       { return nil }

func TestSecondWriterStartsNothing(t *testing.T) {
	f := newFake(happy())
	r := newRunner(t, reference(t), f)
	r.Store = &memStore{steal: 3} // run_started, state_entered, then turn_started is taken
	if _, err := r.Begin(context.Background(), "task", provider.Workspace{}); !errors.Is(err, ErrSeqTaken) {
		t.Fatalf("err = %v", err)
	}
	if len(f.starts) != 0 {
		t.Fatalf("a turn started: %+v", f.starts)
	}
}

func TestTurnWithoutAHandleIsCancelled(t *testing.T) {
	f := newFake(happy())
	r := newRunner(t, reference(t), f)
	r.Store = &memStore{steal: 4} // the turn starts, then its turn_handle is taken
	if _, err := r.Begin(context.Background(), "task", provider.Workspace{}); !errors.Is(err, ErrSeqTaken) {
		t.Fatalf("err = %v", err)
	}
	if len(f.starts) != 1 || f.cancels != 1 {
		t.Fatalf("starts = %d, cancels = %d", len(f.starts), f.cancels)
	}
}

func TestScriptsGetTheLastActorOutput(t *testing.T) {
	plan := happy()
	plan["build"] = []provider.Result{{Status: provider.Completed, Outcome: "done", Note: "opened", Fields: map[string]string{"pr": "https://github.com/o/r/pull/1"}}}
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	if got := begin(t, r); got != "succeeded" {
		t.Fatalf("result = %s", got)
	}
	test := f.startsIn("test")[0]
	if p := test.Previous; p == nil || p.Role != "builder" || p.Fields["pr"] != "https://github.com/o/r/pull/1" {
		t.Fatalf("previous = %+v", test.Previous)
	}
	if p := f.startsIn("push")[0].Previous; p == nil || p.Role != "reviewer" {
		t.Fatalf("push previous = %+v", p)
	}
}

func TestStop(t *testing.T) {
	plan := happy()
	plan["review"] = []provider.Result{{}} // never finishes
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	ctx, kill := context.WithCancel(context.Background())
	f.onStart = func(in provider.Handoff) {
		if in.State == "review" {
			kill()
		}
	}
	if got, _ := r.Begin(ctx, "task", provider.Workspace{}); got != "running" {
		t.Fatalf("result = %s", got)
	}
	f.onStart = nil
	if got, err := r.Stop(context.Background(), "stopped by a person"); err != nil || got != "cancelled" {
		t.Fatalf("stop = %s, %v", got, err)
	}
	if f.cancels != 1 {
		t.Fatalf("cancels = %d", f.cancels)
	}
	fin := events(t, r, TurnFinished)
	if last := fin[len(fin)-1].Result; last.Status != provider.Stopped {
		t.Fatalf("last turn = %+v", last)
	}
	if e := events(t, r, RunEnded); len(e) != 1 || e[0].End != "cancelled" || e[0].Reason != "stopped by a person" {
		t.Fatalf("run_ended = %+v", e)
	}
	// Stopping or driving an ended run changes nothing.
	if got, err := r.Stop(context.Background(), "again"); err != nil || got != "cancelled" || f.cancels != 1 {
		t.Fatalf("second stop = %s, %v, cancels %d", got, err, f.cancels)
	}
	if got, _ := r.Drive(context.Background()); got != "cancelled" || len(f.startsIn("review")) != 1 {
		t.Fatalf("drive after stop = %s", got)
	}
}

func TestStopWaitingRun(t *testing.T) {
	plan := happy()
	plan["review"] = []provider.Result{done("changes", "no")}
	r := newRunner(t, reference(t), newFake(plan))
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if got, err := r.Stop(context.Background(), "dropped"); err != nil || got != "cancelled" {
		t.Fatalf("stop = %s, %v", got, err)
	}
}

func TestDiedWhileStopping(t *testing.T) {
	// The runner recorded the stopped turn and died before ending the run.
	f := newFake(happy())
	r := newRunner(t, reference(t), f)
	seed(t, r, Event{Type: StateEntered, State: "review"},
		Event{Type: TurnStarted, Turn: 1, State: "review", Role: "reviewer", Provider: "codex", Deadline: time.Now().Add(time.Hour)},
		Event{Type: TurnFinished, Turn: 1, Result: &provider.Result{Status: provider.Stopped, Detail: "stopped"}})
	if got, _ := r.Drive(context.Background()); got != "cancelled" || len(f.starts) != 0 {
		t.Fatalf("result = %s, starts %d", got, len(f.starts))
	}
}

// background hands every start to a goroutine, and returns a channel that
// closes when the last one handed off has returned.
func background(t *testing.T, r *Runner) (out *strings.Builder, returned func() <-chan struct{}) {
	out = &strings.Builder{}
	var done chan struct{}
	r.Go = func(_ string, start func(io.Writer) error) bool {
		done = make(chan struct{})
		ch := done
		go func() {
			if err := start(out); err != nil {
				t.Errorf("start: %v", err)
			}
			close(ch)
		}()
		return true
	}
	return out, func() <-chan struct{} { return done }
}

func TestBackgroundStart(t *testing.T) {
	f := newFake(happy())
	release := make(chan struct{})
	f.onStart = func(provider.Handoff) { <-release }
	r := newRunner(t, reference(t), f)
	_, returned := background(t, r)
	if got := begin(t, r); got != "starting" {
		t.Fatalf("result = %s", got)
	}
	if n, h := len(events(t, r, TurnStarted)), len(events(t, r, TurnHandle)); n != 1 || h != 0 {
		t.Fatalf("while starting: %d started, %d handles", n, h)
	}
	// The start holds the run's log until it has recorded the turn.
	if _, err := r.Drive(context.Background()); err == nil || !strings.Contains(err.Error(), "owned by another runner") {
		t.Fatalf("a drive while starting: %v", err)
	}
	close(release)
	<-returned()
	if h := events(t, r, TurnHandle); len(h) != 1 || h[0].Turn != 1 {
		t.Fatalf("handles = %+v", h)
	}
	r.Go = nil
	if got, err := r.Drive(context.Background()); err != nil || got != "succeeded" {
		t.Fatalf("drive = %s, %v", got, err)
	}
	if n := len(f.startsIn("build")); n != 1 {
		t.Fatalf("build started %d times", n)
	}
}

func TestBackgroundStartFails(t *testing.T) {
	plan := happy()
	delete(plan, "build")
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	out, returned := background(t, r)
	if got := begin(t, r); got != "starting" {
		t.Fatalf("result = %s", got)
	}
	<-returned()
	fin := events(t, r, TurnFinished)
	if len(fin) != 1 || fin[0].Result.Status != provider.Failed || !strings.HasPrefix(fin[0].Result.Detail, "start: no plan for build") {
		t.Fatalf("finished = %+v", fin)
	}
	if !strings.Contains(out.String(), "turn 1: failed (start: no plan for build)") {
		t.Fatalf("out = %q", out.String())
	}
}

// With RetryStart, a failed start is retried as the same turn, logged as
// turn_retry, and once it gives up the run escalates as an infra failure,
// not through the failed-turn retries.
func TestRetryStart(t *testing.T) {
	plan := happy()
	delete(plan, "build") // every start fails
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	var attempts []int
	r.RetryStart = func(err error, attempt int) (time.Duration, bool) {
		attempts = append(attempts, attempt)
		return 0, attempt < 3
	}
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if n := len(f.startsIn("build")); n != 3 || fmt.Sprint(attempts) != "[1 2 3]" {
		t.Fatalf("build starts = %d, attempts %v", n, attempts)
	}
	retries := events(t, r, TurnRetry)
	if len(retries) != 2 || retries[0].Turn != 1 || retries[1].Attempt != 2 || !strings.Contains(retries[0].Error, "no plan for build") {
		t.Fatalf("retries = %+v", retries)
	}
	fin := events(t, r, TurnFinished)
	if len(fin) != 1 || !fin[0].Infra || !strings.Contains(fin[0].Result.Detail, "gave up after 3 attempts") {
		t.Fatalf("finished = %+v", fin)
	}
	s, _ := r.Summary(context.Background())
	if s.State != "you" || !strings.Contains(s.Reason, "build: infra failure: start: no plan for build") {
		t.Fatalf("summary = %+v", s)
	}

	// A retry waits for its time, across drives.
	f = newFake(plan)
	r = newRunner(t, reference(t), f)
	r.RetryStart = func(error, int) (time.Duration, bool) { return time.Hour, true }
	if got := begin(t, r); got != "retrying" {
		t.Fatalf("result = %s", got)
	}
	if got, err := r.Drive(context.Background()); got != "retrying" || err != nil {
		t.Fatalf("drive = %s, %v", got, err)
	}
	if n := len(f.startsIn("build")); n != 1 {
		t.Fatalf("build starts = %d", n)
	}

	// A permanent failure isn't retried.
	f = newFake(plan)
	r = newRunner(t, reference(t), f)
	r.RetryStart = func(error, int) (time.Duration, bool) { return 0, false }
	if got := begin(t, r); got != "waiting" {
		t.Fatalf("result = %s", got)
	}
	if fin := events(t, r, TurnFinished); len(fin) != 1 || !strings.Contains(fin[0].Result.Detail, "(not retried)") || len(events(t, r, TurnRetry)) != 0 {
		t.Fatalf("finished = %+v", fin)
	}
}

// A run stopped while its start waits to be retried ends, and the retry is
// never made; one whose deadline passed while it waited gives up.
func TestRetryStartStopAndDeadline(t *testing.T) {
	plan := happy()
	delete(plan, "build")
	f := newFake(plan)
	r := newRunner(t, reference(t), f)
	r.RetryStart = func(error, int) (time.Duration, bool) { return time.Hour, true }
	if got := begin(t, r); got != "retrying" {
		t.Fatalf("result = %s", got)
	}
	if got, err := r.Stop(context.Background(), "stopped"); got != "cancelled" || err != nil {
		t.Fatalf("stop = %s, %v", got, err)
	}
	if got, _ := r.Drive(context.Background()); got != "cancelled" || len(f.startsIn("build")) != 1 {
		t.Fatalf("drive = %s, starts %d", got, len(f.startsIn("build")))
	}

	f = newFake(plan)
	r = newRunner(t, reference(t), f)
	rec := r.Recipe
	b := rec.States["build"]
	b.Timeout = 10 * time.Millisecond
	rec.States["build"] = b
	r.RetryStart = func(error, int) (time.Duration, bool) { return 20 * time.Millisecond, true }
	if got := begin(t, r); got != "retrying" {
		t.Fatalf("result = %s", got)
	}
	time.Sleep(30 * time.Millisecond)
	if got, err := r.Drive(context.Background()); got != "waiting" || err != nil {
		t.Fatalf("drive = %s, %v", got, err)
	}
	if fin := events(t, r, TurnFinished); len(fin) != 1 || !fin[0].Infra || !strings.Contains(fin[0].Result.Detail, "deadline passed") || len(f.startsIn("build")) != 1 {
		t.Fatalf("finished = %+v", fin)
	}
}
