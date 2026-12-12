package conductor

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

func minutes(ms ...int) []time.Duration {
	out := make([]time.Duration, len(ms))
	for i, m := range ms {
		out[i] = time.Duration(m) * time.Minute
	}
	return out
}

func TestP90(t *testing.T) {
	for _, c := range []struct {
		in   []time.Duration
		want time.Duration
	}{
		{nil, 0},
		{minutes(7), 7 * time.Minute},
		{minutes(10, 9, 8, 7, 6, 5, 4, 3, 2, 1), 9 * time.Minute},
		{minutes(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11), 10 * time.Minute},
		{minutes(1, 1, 1, 1, 60), 60 * time.Minute},
		{minutes(20, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19), 18 * time.Minute},
	} {
		if got := p90(c.in); got != c.want {
			t.Errorf("p90(%v) = %v, want %v", c.in, got, c.want)
		}
	}
}

func TestTimeLimit(t *testing.T) {
	for _, c := range []struct {
		name string
		in   []time.Duration
		want stepLimit
	}{
		{"none", nil, stepLimit{Max: 30 * time.Minute}},
		{"few", minutes(1, 1, 1, 1), stepLimit{Max: 30 * time.Minute, Samples: 4}},
		{"many, short", minutes(2, 3, 4, 5, 6), stepLimit{Max: 15 * time.Minute, P90: 6 * time.Minute, Samples: 5}},
		{"many, long", minutes(10, 12, 14, 16, 18, 20, 20, 20, 20, 25), stepLimit{Max: 40 * time.Minute, P90: 20 * time.Minute, Samples: 10}},
	} {
		if got := timeLimit(c.in); got != c.want {
			t.Errorf("%s: timeLimit = %+v, want %+v", c.name, got, c.want)
		}
	}
}

// Quiet is read from the Sessions events API, newest first.
func TestQuietFor(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	at := func(ago time.Duration) int64 { return now.Add(-ago).UnixNano() }
	f := newFakeSessions()
	api := f.api()
	quiet := func(id string, evs ...SessionEvent) (time.Duration, bool) {
		f.sessions[id] = &fakeSession{status: "active"}
		f.add(id, evs...)
		newest, _, err := api.Before(context.Background(), id, "")
		if err != nil {
			t.Fatal(err)
		}
		return quietFor(newest, now)
	}
	d, ok := quiet("s1", SessionEvent{Type: "user_message_chunk", CreatedAtNS: at(30 * time.Minute)}, SessionEvent{Type: "tool_call", Title: "go test", CreatedAtNS: at(11 * time.Minute)})
	if !ok || d != 11*time.Minute || !isQuiet(d, ok) {
		t.Errorf("11m: %v %v", d, ok)
	}
	if d, ok := quiet("s2", SessionEvent{Type: "tool_call", CreatedAtNS: at(9 * time.Minute)}); !ok || isQuiet(d, ok) {
		t.Errorf("9m: %v %v", d, ok)
	}
	if d, ok := quiet("s3", SessionEvent{Type: "turn_complete", CreatedAtNS: at(time.Hour)}); ok || isQuiet(d, ok) {
		t.Errorf("a finished turn is not quiet: %v %v", d, ok)
	}
	if d, ok := quiet("s4", SessionEvent{Type: "tool_call"}); ok || isQuiet(d, ok) {
		t.Errorf("no time is not quiet: %v %v", d, ok)
	}
	if d, ok := quiet("s5"); ok || isQuiet(d, ok) {
		t.Errorf("no events is not quiet: %v %v", d, ok)
	}
}

func TestStalledMessage(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	at := func(ago time.Duration) int64 { return now.Add(-ago).UnixNano() }
	c := &Conductor{AppName: "factory-exp"}
	s := &stall{
		run:   Run{ID: "r1", Name: "tighten README", Task: "Tighten the README.\nAll of it.", Effort: "docs", PR: "https://github.com/o/r/pull/7"},
		turn:  RunTurn{Turn: 3, State: "build", Role: "builder", Provider: "jpow", Session: "api-1", URL: HomeURL("api-1")},
		kinds: []string{stallTime, stallQuiet},
		ran:   47 * time.Minute,
		limit: stepLimit{Max: 40 * time.Minute, P90: 20 * time.Minute, Samples: 12},
		quiet: 12 * time.Minute,
		// Newest first, as the API lists them.
		newest: []SessionEvent{
			{Type: "tool_call", Title: "go test ./...", Status: "in_progress", CreatedAtNS: at(12 * time.Minute)},
			{Type: "agent_message_chunk", Text: "the tests.", CreatedAtNS: at(13 * time.Minute)},
			{Type: "agent_message_chunk", Text: "Now I'll run\n", CreatedAtNS: at(14 * time.Minute)},
			{Type: "tool_call", Title: "edit README.md", Status: "completed", CreatedAtNS: at(20 * time.Minute)},
			{Type: "tool_call", Title: "read README.md", Status: "completed", CreatedAtNS: at(25 * time.Minute)},
			{Type: "agent_thought_chunk", Text: strings.Repeat("x", 300), CreatedAtNS: at(30 * time.Minute)},
			{Type: "user_message_chunk", Text: "factory-turn: r1/3/abc", CreatedAtNS: at(47 * time.Minute)},
		},
	}
	msg := c.stalledMessage(s, now)
	if !strings.HasPrefix(msg, "factory-stalled: r1/3\n") {
		t.Errorf("first line:\n%s", msg)
	}
	for _, want := range []string{
		"project docs", "it has run 47m, past its limit of 40m, and its session has shown nothing new for 12m",
		"- Task r1 (tighten README): Tighten the README.\n",
		"- Step: build, by the builder\n",
		"- Running: 47m; normal: p90 20m over 12 finished turns in 30 days, so its limit is 40m\n",
		"- Session: https://internalapps.column.com/home/jpow/sessions/api-1\n",
		"- PR: https://github.com/o/r/pull/7\n",
		"\n- 25m ago, tool_call: read README.md [completed]\n- 20m ago, tool_call: edit README.md [completed]\n- 13m ago, agent_message_chunk: Now I'll run the tests.\n- 12m ago, tool_call: go test ./... [in_progress]\n",
		"agent_thought_chunk: " + strings.Repeat("x", 160) + "...\n",
		"remoteagentapi /api/sessions/api-1/messages", `{"message":"<what it seems stuck on, and what to do>"}`,
		"--app factory-exp --data @- /api/requests", `{"by":"lead","kind":"stop","note":"<why>","run_id":"r1"}`,
		"start it again with a better task", "chief of staff only if it is still stuck",
	} {
		if !strings.Contains(msg, want) {
			t.Errorf("message lacks %q:\n%s", want, msg)
		}
	}
	if strings.Contains(msg, "factory-turn") {
		t.Errorf("more than the last 5 events:\n%s", msg)
	}

	// A script has no session to nudge, and few turns give the default limit.
	s.turn = RunTurn{Turn: 4, State: "checks", Provider: "shell", Command: "npm test"}
	s.kinds, s.ran, s.limit, s.quiet = []string{stallTime}, 31*time.Minute, stepLimit{Max: 30 * time.Minute, Samples: 2}, 0
	msg = c.stalledMessage(s, now)
	for _, want := range []string{"- Step: checks, a script: npm test\n", "normal: unknown, with 2 finished turns of this step in 30 days, so its limit is 30m"} {
		if !strings.Contains(msg, want) {
			t.Errorf("script message lacks %q:\n%s", want, msg)
		}
	}
	for _, not := range []string{"Session:", "Nudge", "Last session events", "nothing new"} {
		if strings.Contains(msg, not) {
			t.Errorf("script message has %q:\n%s", not, msg)
		}
	}
}

// stallWorld is a project with a lead, and a conductor whose clock the test
// moves.
func stallWorld(t *testing.T) (*Conductor, *DevApp, *fakeSessions, *time.Time) {
	t.Helper()
	c, dev, _ := newConductor(t, buildReviewRepo(t))
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles", Poll: 10 * time.Millisecond}
	c.Drive = 200 * time.Millisecond
	lead := Agent{Role: "lead", Session: "lead-1"}
	lead.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"docs", "", ""}
	dev.AddAgent(lead, "")
	f.sessions["lead-1"] = &fakeSession{status: "idle"}
	dev.Do(context.Background(), "POST", "/api/requests/1/applied", []byte(`{}`)) // the lead exists already
	now := time.Now()
	c.Now = func() time.Time { return now }
	return c, dev, f, &now
}

// stalledSent are the stall messages a session got.
func stalledSent(f *fakeSessions, session string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, ev := range f.sessions[session].events {
		if strings.HasPrefix(ev.Text, "factory-stalled: ") {
			out = append(out, ev.Text)
		}
	}
	return out
}

// stallEvents are a run's lead_stalled events, as "reason outcome".
func stallEvents(t *testing.T, app App, run string) []string {
	t.Helper()
	events, err := app.Events(context.Background(), run)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, ev := range events {
		if ev.Type == leadStalled {
			out = append(out, ev.Reason+" "+ev.Outcome)
		}
	}
	return out
}

// A task's turn that runs too long, and then goes quiet, is told to its
// project's lead once per kind, however many passes see it and across a
// restart; the run moves on as before.
func TestStalledTurnIsTold(t *testing.T) {
	c, dev, f, now := stallWorld(t)
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "tighten the README", "effort": "docs"})
	tick(t, c)
	builder := "api-1"
	if f.sessions[builder] == nil {
		t.Fatal("no builder session")
	}
	*now = now.Add(29 * time.Minute)
	tick(t, c)
	if got := stalledSent(f, "lead-1"); len(got) != 0 {
		t.Fatalf("told at 29m:\n%s", got)
	}

	*now = now.Add(2 * time.Minute) // 31m: past the 30m of a step with no history
	tick(t, c)
	sent := stalledSent(f, "lead-1")
	if len(sent) != 1 {
		t.Fatalf("told %d times", len(sent))
	}
	for _, want := range []string{"factory-stalled: " + start.RunID + "/1", "past its limit of 30m", "- Step: build, by the builder", "- Running: 31m", HomeURL(builder),
		"remoteagentapi /api/sessions/" + builder + "/messages", `"run_id":"` + start.RunID + `"`} {
		if !strings.Contains(sent[0], want) {
			t.Errorf("message lacks %q:\n%s", want, sent[0])
		}
	}
	if got := stallEvents(t, c.App, start.RunID); strings.Join(got, ",") != "time telling,time told" {
		t.Fatalf("lead_stalled = %q", got)
	}
	f.reply("lead-1", "Looking.")
	tick(t, c)
	tick(t, c)
	// A restarted conductor reads what was told from the app.
	c2 := &Conductor{Repo: c.Repo, State: c.State, App: c.App, Drive: c.Drive, Out: c.Out, JPow: c.JPow, Now: c.Now}
	tick(t, c2)
	if n := len(stalledSent(f, "lead-1")); n != 1 {
		t.Fatalf("told %d times", n)
	}

	// The worker's session goes quiet: the lead hears that too, once.
	*now = now.Add(time.Minute)
	f.add(builder, SessionEvent{Type: "tool_call", Title: "go test ./...", CreatedAtNS: now.Add(-11 * time.Minute).UnixNano()})
	tick(t, c2)
	tick(t, c2)
	sent = stalledSent(f, "lead-1")
	if len(sent) != 2 || !strings.Contains(sent[1], "nothing new for 11m") || !strings.Contains(sent[1], "11m ago, tool_call: go test ./...") {
		t.Fatalf("told %d times:\n%s", len(sent), strings.Join(sent, "\n---\n"))
	}
	if strings.Contains(sent[1], "past its limit") {
		t.Errorf("time told twice:\n%s", sent[1])
	}

	// The run goes on: the builder finishes, and its run doesn't count the
	// notes as steps.
	f.reply(builder, `{"outcome": "done", "note": "opened it", "pr": "https://github.com/column/factory-exp-cyu/pull/7"}`)
	tick(t, c2)
	tick(t, c2)
	if run := runOf(t, c2, start.RunID); run.State != "review" || run.Status != "running" {
		t.Fatalf("run = %+v", run)
	}
}

// A lead that refuses the message (a 409) is told on the next pass, and a
// busy one isn't sent anything until it's idle.
func TestStallRetriedAfterA409(t *testing.T) {
	c, dev, f, now := stallWorld(t)
	var mu sync.Mutex
	refuse := 1
	c.JPow.API = Sessions{Do: func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		mu.Lock()
		r := method == "POST" && path == "/api/sessions/lead-1/messages" && refuse > 0
		if r {
			refuse--
		}
		mu.Unlock()
		if r {
			return nil, &StatusError{Status: 409, Body: "error: internal-apps proxy returned HTTP 409: Conflict"}
		}
		return f.Do(ctx, method, path, body)
	}}
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "tighten the README", "effort": "docs"})
	tick(t, c)
	*now = now.Add(31 * time.Minute)
	tick(t, c)
	if n := len(stalledSent(f, "lead-1")); n != 0 {
		t.Fatalf("told %d times", n)
	}
	if got := stallEvents(t, c.App, start.RunID); strings.Join(got, ",") != "time telling,time not_told" {
		t.Fatalf("lead_stalled = %q", got)
	}
	// Busy now: nothing is claimed.
	f.add("lead-1", SessionEvent{Type: "user_message_chunk", Text: "what's next?"})
	tick(t, c)
	if got := stallEvents(t, c.App, start.RunID); len(got) != 2 {
		t.Fatalf("lead_stalled = %q", got)
	}
	f.reply("lead-1", "Next is the README.")
	tick(t, c)
	if n := len(stalledSent(f, "lead-1")); n != 1 {
		t.Fatalf("told %d times", n)
	}
	if got := stallEvents(t, c.App, start.RunID); strings.Join(got, ",") != "time telling,time not_told,time telling,time told" {
		t.Fatalf("lead_stalled = %q", got)
	}
}

// No lead hears of a task with no project, or of one waiting on a person.
func TestStallSkipsNoProjectAndHumanWaits(t *testing.T) {
	c, dev, f, now := stallWorld(t)
	loose, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "no project"})
	tick(t, c)
	waiting, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "which README?", "effort": "docs"})
	tick(t, c)
	f.reply("api-2", `{"outcome": "stuck", "note": "which README?"}`)
	tick(t, c)
	tick(t, c)
	if run := runOf(t, c, waiting.RunID); run.Status != "waiting" {
		t.Fatalf("run = %+v", run)
	}
	*now = now.Add(3 * time.Hour)
	f.add("api-1", SessionEvent{Type: "tool_call", CreatedAtNS: now.Add(-time.Hour).UnixNano()})
	tick(t, c)
	tick(t, c)
	if got := stalledSent(f, "lead-1"); len(got) != 0 {
		t.Fatalf("told:\n%s", got)
	}
	for _, run := range []string{loose.RunID, waiting.RunID} {
		if got := stallEvents(t, c.App, run); len(got) != 0 {
			t.Fatalf("run %s: lead_stalled = %q", run, got)
		}
	}
}

// seedTurns adds an ended run of a recipe whose turns at state each took
// the given time, finishing at end.
func seedTurns(t *testing.T, app App, run, recipe, state string, end time.Time, took ...time.Duration) {
	t.Helper()
	ws := provider.Workspace{}
	evs := []runner.Event{{Type: runner.RunStarted, Recipe: recipe, Task: "seeded", Workspace: &ws}, {Type: runner.StateEntered, State: state}}
	for i, d := range took {
		evs = append(evs,
			runner.Event{Type: runner.TurnStarted, Turn: i + 1, State: state, Role: "builder", Provider: "jpow", Time: end.Add(-d)},
			runner.Event{Type: runner.TurnFinished, Turn: i + 1, State: state, Time: end, Result: &provider.Result{Status: provider.Completed, Outcome: "done"}})
	}
	evs = append(evs, runner.Event{Type: runner.RunEnded, End: "succeeded", Time: end})
	for i, ev := range evs {
		ev.Seq = i + 1
		if ev.Time.IsZero() {
			ev.Time = end
		}
		if err := app.Append(context.Background(), run, ev); err != nil {
			t.Fatal(err)
		}
	}
}

// seedRunning adds a run in a turn that started at started, with its run
// directory, as checkStalls finds it.
func seedRunning(t *testing.T, c *Conductor, run, effort string, turn runner.Event, started time.Time) {
	t.Helper()
	ws := provider.Workspace{}
	turn.Type, turn.Turn, turn.Time = runner.TurnStarted, 1, started
	handle := runner.Event{Type: runner.TurnHandle, Turn: 1, Session: turn.Session, Time: started}
	turn.Session = ""
	if handle.Session != "" {
		handle.Handle = &provider.Handle{Session: handle.Session, URL: HomeURL(handle.Session)}
	}
	for i, ev := range []runner.Event{{Type: runner.RunStarted, Recipe: "build-review", Task: "seeded", Effort: effort, Workspace: &ws, Time: started},
		{Type: runner.StateEntered, State: turn.State, Time: started}, turn, handle} {
		ev.Seq = i + 1
		if err := c.App.Append(context.Background(), run, ev); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(c.runDir(run), 0o755); err != nil {
		t.Fatal(err)
	}
}

func checkStallsNow(t *testing.T, c *Conductor) {
	t.Helper()
	runs, err := c.App.Runs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := c.checkStalls(context.Background(), runs); err != nil {
		t.Fatal(err)
	}
}

// With enough history a step's limit is twice its p90; old turns and other
// steps don't count. A script step stalls only by time.
func TestStallLimitFromHistory(t *testing.T) {
	c, _, f, now := stallWorld(t)
	for i := range 6 {
		seedTurns(t, c.App, fmt.Sprintf("old-%d", i), "build-review", "build", now.Add(-time.Duration(i+1)*24*time.Hour), 20*time.Minute)
	}
	seedTurns(t, c.App, "ancient", "build-review", "build", now.Add(-40*24*time.Hour), 3*time.Hour)
	seedTurns(t, c.App, "other-step", "build-review", "review", now.Add(-time.Hour), 3*time.Hour, 3*time.Hour, 3*time.Hour, 3*time.Hour, 3*time.Hour)
	f.sessions["worker"] = &fakeSession{status: "active"}
	f.add("worker", SessionEvent{Type: "tool_call", Title: "thinking", CreatedAtNS: now.Add(-time.Minute).UnixNano()})
	seedRunning(t, c, "busy", "docs", runner.Event{State: "build", Role: "builder", Provider: "jpow", Session: "worker"}, now.Add(-35*time.Minute))
	seedRunning(t, c, "script", "docs", runner.Event{State: "checks", Provider: "shell", Command: "npm test"}, now.Add(-29*time.Minute))

	checkStallsNow(t, c)
	if got := stalledSent(f, "lead-1"); len(got) != 0 {
		t.Fatalf("told at 35m with a 40m limit:\n%s", got)
	}
	*now = now.Add(6 * time.Minute)
	checkStallsNow(t, c)
	sent := stalledSent(f, "lead-1")
	if len(sent) != 1 || !strings.Contains(sent[0], "factory-stalled: busy/1") || !strings.Contains(sent[0], "p90 20m over 6 finished turns in 30 days, so its limit is 40m") {
		t.Fatalf("told:\n%s", strings.Join(sent, "\n---\n"))
	}
	// The lead is busy with that one; the script's stall waits for it.
	f.reply("lead-1", "Looking.")
	checkStallsNow(t, c)
	sent = stalledSent(f, "lead-1")
	if len(sent) != 2 || !strings.Contains(sent[1], "factory-stalled: script/1") || !strings.Contains(sent[1], "a script: npm test") {
		t.Fatalf("told:\n%s", strings.Join(sent, "\n---\n"))
	}
	if got := stallEvents(t, c.App, "script"); strings.Join(got, ",") != "time telling,time told" {
		t.Fatalf("script: lead_stalled = %q", got)
	}
	if b, err := os.ReadFile(c.State + "/stall-samples.json"); err != nil || !strings.Contains(string(b), "old-0") || strings.Contains(string(b), "ancient") {
		t.Fatalf("samples cache: %s %v", b, err)
	}
}

// A stop the lead asks for says so, and isn't the person stepping in.
func TestLeadStop(t *testing.T) {
	c, dev, out := newConductor(t, slowRepo(t, "sleep 30"))
	c.Drive = 300 * time.Millisecond
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "slow", "task": "x"})
	tick(t, c)
	dev.AddRequest("stop", start.RunID, map[string]string{"note": "stuck on a flaky test", "by": "lead"})
	tick(t, c)
	if run := runOf(t, c, start.RunID); run.Status != "cancelled" || run.Reason != "stopped by the project's lead: stuck on a flaky test" {
		t.Fatalf("after stop: %+v\n%s", run, out)
	}
	st, _ := dev.load()
	if list, _ := deriveInterventions(st.Events, time.Now().Add(-time.Hour), time.Now()); len(list) != 0 {
		t.Fatalf("interventions = %+v", list)
	}
}
