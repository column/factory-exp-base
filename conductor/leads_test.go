package conductor

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// leadsSetup is a conductor with a fake Sessions API and a lead for each
// project named, whose sessions are lead-<project>.
func leadsSetup(t *testing.T, projects ...string) (*Conductor, *DevApp, *fakeSessions) {
	t.Helper()
	c, dev, _ := newConductor(t, buildReviewRepo(t))
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles"}
	for _, p := range projects {
		addLead(t, dev, f, p)
	}
	return c, dev, f
}

func addLead(t *testing.T, dev *DevApp, f *fakeSessions, project string) {
	t.Helper()
	lead := Agent{Role: "lead", Session: "lead-" + project}
	lead.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{project, "", ""}
	_, req, err := dev.AddAgent(lead, "")
	if err != nil {
		t.Fatal(err)
	}
	// The lead exists already.
	dev.Do(context.Background(), "POST", fmt.Sprintf("/api/requests/%d/applied", req.ID), []byte(`{}`))
	f.sessions[lead.Session] = &fakeSession{status: "idle"}
}

// endRun records a run that a builder took to a PR and that ended at at.
func endRun(t *testing.T, c *Conductor, id, project, end string, at time.Time) {
	t.Helper()
	res := &provider.Result{Status: provider.Completed, Outcome: "done",
		Note:   "opened the PR\n\nline two\nline three\nline four\nline five\nline six\nline seven",
		Fields: map[string]string{"pr": "https://github.com/column/x/pull/" + id}}
	events := []runner.Event{
		{Type: runner.RunStarted, Recipe: "build-review", Task: "fix " + id, Effort: project, Workspace: &provider.Workspace{}},
		{Type: runner.StateEntered, State: "build"},
		{Type: runner.TurnStarted, Turn: 1, State: "build", Role: "builder", Provider: "jpow"},
		{Type: runner.TurnFinished, Turn: 1, State: "build", Role: "builder", Provider: "jpow", Result: res},
		{Type: runner.RunEnded, End: end, Reason: "why " + id},
	}
	for i, ev := range events {
		ev.Seq, ev.Time = i+1, at
		if err := c.App.Append(context.Background(), id, ev); err != nil {
			t.Fatal(err)
		}
	}
}

func passOnce(t *testing.T, c *Conductor) {
	t.Helper()
	if err := c.pass(context.Background(), false); err != nil {
		t.Fatalf("pass: %v\n%s", err, c.Out)
	}
}

// sent is every message a session got from the factory, oldest first.
func sent(f *fakeSessions, session string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	if s := f.sessions[session]; s != nil {
		for _, ev := range s.events {
			if ev.Type == "user_message_chunk" {
				out = append(out, ev.Text)
			}
		}
	}
	return out
}

// Each way a task can end reaches its lead, once, with its outcome, PR,
// last note cut short, and how to read the rest.
func TestLeadToldOfEachEnd(t *testing.T) {
	for end, says := range map[string]string{"succeeded": "succeeded", "failed": "failed",
		"cancelled": "was cancelled", "exhausted": "ran out of turns"} {
		t.Run(end, func(t *testing.T) {
			c, _, f := leadsSetup(t, "docs")
			endRun(t, c, "r-"+end, "docs", end, time.Now())
			passOnce(t, c)
			msgs := sent(f, "lead-docs")
			if len(msgs) != 1 {
				t.Fatalf("%d messages\n%s", len(msgs), c.Out)
			}
			m := msgs[0]
			for _, want := range []string{"factory-ended: r-" + end, "## Task r-" + end + " " + says, "- Project: docs", "fix r-" + end,
				"- Why: why r-" + end, "- PR: https://github.com/column/x/pull/r-" + end,
				"from the builder at build (outcome done)", "  > opened the PR\n  > line two", "  > line six\n  > ...",
				"`internalappsproxy-client --app factory-exp '/api/events?run=r-" + end + "'`"} {
				if !strings.Contains(m, want) {
					t.Errorf("message lacks %q:\n%s", want, m)
				}
			}
			if strings.Contains(m, "line seven") {
				t.Errorf("the note isn't cut:\n%s", m)
			}
			if r := runOf(t, c, "r-"+end); r.Status != end {
				t.Fatalf("telling the lead changed the run: %+v", r)
			}
		})
	}
}

// Ends in one pass go to each lead in one message; a task with no project,
// or whose project has no lead, tells no one.
func TestLeadEndsBatched(t *testing.T) {
	c, dev, f := leadsSetup(t, "docs", "api")
	now := time.Now()
	endRun(t, c, "d1", "docs", "succeeded", now)
	endRun(t, c, "d2", "docs", "failed", now)
	endRun(t, c, "a1", "api", "succeeded", now)
	endRun(t, c, "loose", "", "succeeded", now)
	endRun(t, c, "orphan", "nolead", "succeeded", now)
	// A lead still being created has no session.
	nosession := Agent{Role: "lead"}
	nosession.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"nolead", "", ""}
	dev.AddAgent(nosession, "")
	passOnce(t, c)
	docs, api := sent(f, "lead-docs"), sent(f, "lead-api")
	if len(docs) != 1 || len(api) != 1 {
		t.Fatalf("docs got %d, api got %d\n%s", len(docs), len(api), c.Out)
	}
	if !strings.HasPrefix(docs[0], "factory-ended: d1 d2\n") || !strings.Contains(docs[0], "2 tasks in your project ended") ||
		!strings.Contains(docs[0], "## Task d2 failed") || strings.Contains(docs[0], "a1") {
		t.Fatalf("docs:\n%s", docs[0])
	}
	if !strings.HasPrefix(api[0], "factory-ended: a1\n") {
		t.Fatalf("api:\n%s", api[0])
	}
	for _, id := range []string{"loose", "orphan"} {
		events, _ := c.App.Events(context.Background(), id)
		if len(events) != 5 {
			t.Fatalf("%s: %+v", id, events[len(events)-1])
		}
	}
	if len(f.sessions) != 2 {
		t.Fatalf("sessions: %v", f.calls)
	}
}

// An end is told once: across passes, a restart, a tick and a watcher, and
// another box, even when two of them tell at the same moment.
func TestLeadToldOnce(t *testing.T) {
	c, _, f := leadsSetup(t, "docs")
	endRun(t, c, "r1", "docs", "succeeded", time.Now())
	passOnce(t, c)
	f.reply("lead-docs", "noted")
	passOnce(t, c)
	tick(t, c)
	// The watcher, or the conductor after a restart: the same box, a fresh
	// process.
	watcher := &Conductor{Repo: c.Repo, State: c.State, App: c.App, Drive: c.Drive, Out: c.Out, JPow: c.JPow}
	passOnce(t, watcher)
	// Another box.
	other := &Conductor{Repo: c.Repo, State: t.TempDir(), App: c.App, Drive: c.Drive, Out: c.Out, JPow: c.JPow}
	passOnce(t, other)
	if n := len(sent(f, "lead-docs")); n != 1 {
		t.Fatalf("told %d times\n%s", n, c.Out)
	}
	if events, _ := c.App.Events(context.Background(), "r1"); tellState(events) != toldLead {
		t.Fatalf("last event: %+v", events[len(events)-1])
	}

	// Two conductors that both see the end untold.
	endRun(t, c, "r2", "docs", "failed", time.Now())
	runs, _ := c.App.Runs(context.Background())
	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i, cc := range []*Conductor{watcher, other} {
		wg.Add(1)
		go func() { defer wg.Done(); errs[i] = cc.tellLeads(context.Background(), runs) }()
	}
	wg.Wait()
	if errs[0] != nil || errs[1] != nil {
		t.Fatal(errs)
	}
	passOnce(t, c)
	passOnce(t, other)
	if n := strings.Count(strings.Join(sent(f, "lead-docs"), "\n"), "factory-ended: r2"); n != 1 {
		t.Fatalf("r2 told %d times\n%s", n, c.Out)
	}
}

// A busy lead, whether its session says so or refuses the message, is told
// on a later pass.
func TestBusyLeadToldLater(t *testing.T) {
	c, _, f := leadsSetup(t, "docs")
	endRun(t, c, "r1", "docs", "succeeded", time.Now())

	// Its session is running a turn: nothing is claimed.
	f.add("lead-docs", SessionEvent{Type: "user_message_chunk", Text: "what's next?"})
	passOnce(t, c)
	if events, _ := c.App.Events(context.Background(), "r1"); len(events) != 5 {
		t.Fatalf("claimed while busy: %+v", events[len(events)-1])
	}
	f.reply("lead-docs", "the README")

	// Idle, but a turn starts before the message lands: a 409.
	f.sessions["lead-docs"].refuse = 1
	passOnce(t, c)
	if n := len(sent(f, "lead-docs")); n != 1 {
		t.Fatalf("%d messages", n)
	}
	events, _ := c.App.Events(context.Background(), "r1")
	if tellState(events) != notTold || events[len(events)-2].Outcome != telling {
		t.Fatalf("after a 409: %+v", events[len(events)-1])
	}
	passOnce(t, c)
	passOnce(t, c)
	msgs := sent(f, "lead-docs")
	if len(msgs) != 2 || !strings.HasPrefix(msgs[1], "factory-ended: r1") {
		t.Fatalf("messages: %q\n%s", msgs, c.Out)
	}
}

// A conductor that starts telling leads doesn't tell them about every run
// that ever ended: only ends in the last hour, or since it first told.
func TestLeadEndsNoFlood(t *testing.T) {
	c, _, f := leadsSetup(t, "docs")
	now := time.Now()
	endRun(t, c, "old", "docs", "succeeded", now.Add(-2*time.Hour))
	endRun(t, c, "recent", "docs", "succeeded", now.Add(-30*time.Minute))
	passOnce(t, c)
	msgs := sent(f, "lead-docs")
	if len(msgs) != 1 || !strings.HasPrefix(msgs[0], "factory-ended: recent\n") {
		t.Fatalf("messages: %q", msgs)
	}

	// A box that has told leads since three hours ago tells an end from two
	// hours ago, but not one from before it started.
	c2, _, f2 := leadsSetup(t, "docs")
	os.WriteFile(filepath.Join(c2.State, "tell-leads-since"), []byte(now.Add(-3*time.Hour).Format(time.RFC3339Nano)), 0o644)
	endRun(t, c2, "older", "docs", "succeeded", now.Add(-4*time.Hour))
	endRun(t, c2, "since", "docs", "succeeded", now.Add(-2*time.Hour))
	passOnce(t, c2)
	msgs = sent(f2, "lead-docs")
	if len(msgs) != 1 || !strings.HasPrefix(msgs[0], "factory-ended: since\n") {
		t.Fatalf("messages: %q", msgs)
	}
}

// A lead that refuses a question is asked again on the next pass, and the
// pass still asks other leads and tells ends.
func TestBusyLeadAskedLater(t *testing.T) {
	c, _, f := leadsSetup(t, "docs", "api")
	recipes, _, _ := c.recipes()
	for _, id := range []string{"w-docs", "w-api"} {
		if err := c.snapshot(id, recipes["build-review"]); err != nil {
			t.Fatal(err)
		}
		for i, ev := range []runner.Event{
			{Type: runner.RunStarted, Recipe: "build-review", Task: "decide " + id, Effort: strings.TrimPrefix(id, "w-"), Workspace: &provider.Workspace{}},
			{Type: runner.StateEntered, State: "you", Reason: "stuck"},
			{Type: runner.Waiting, State: "you", Reason: "stuck"},
		} {
			ev.Seq, ev.Time = i+1, time.Now()
			c.App.Append(context.Background(), id, ev)
		}
	}
	endRun(t, c, "e-api", "api", "succeeded", time.Now())
	f.sessions["lead-docs"].refuse = 1
	passOnce(t, c)
	if n := len(sent(f, "lead-docs")); n != 0 {
		t.Fatalf("docs got %d", n)
	}
	api := strings.Join(sent(f, "lead-api"), "\n---\n")
	if !strings.Contains(api, "factory-question: w-api/3") {
		t.Fatalf("api:\n%s", api)
	}
	f.reply("lead-api", "ok")
	passOnce(t, c) // the api lead hears of the end once it's idle
	passOnce(t, c)
	if docs := sent(f, "lead-docs"); len(docs) != 1 || !strings.HasPrefix(docs[0], "factory-question: w-docs/3") {
		t.Fatalf("docs: %q", docs)
	}
	if api := strings.Join(sent(f, "lead-api"), "\n"); !strings.Contains(api, "factory-ended: e-api") {
		t.Fatalf("api:\n%s\n%s", api, c.Out)
	}
}

// A pass that sees another's claim leaves the end alone, but reads it again
// later, and tells it if the claim was given back. A send that fails without
// a clear refusal keeps its claim: the lead may have the message.
func TestLeadClaims(t *testing.T) {
	c, _, f := leadsSetup(t, "docs")
	endRun(t, c, "r1", "docs", "succeeded", time.Now())
	ctx := context.Background()
	claim := func(seq int, outcome string) {
		if err := c.App.Append(ctx, "r1", runner.Event{Seq: seq, Type: leadTold, Outcome: outcome}); err != nil {
			t.Fatal(err)
		}
	}
	claim(6, telling) // another box's claim
	passOnce(t, c)
	if n := len(sent(f, "lead-docs")); n != 0 {
		t.Fatalf("told under another's claim")
	}
	claim(7, notTold) // its lead was busy
	passOnce(t, c)
	if n := len(sent(f, "lead-docs")); n != 1 {
		t.Fatalf("not told after the claim was given back\n%s", c.Out)
	}

	endRun(t, c, "r2", "docs", "failed", time.Now())
	f.reply("lead-docs", "ok")
	f.sessions["lead-docs"].lose = 1
	runs, _ := c.App.Runs(ctx)
	if err := c.tellLeads(ctx, runs); err == nil || !strings.Contains(err.Error(), "502") {
		t.Fatalf("tellLeads: %v", err)
	}
	passOnce(t, c)
	passOnce(t, c)
	if strings.Contains(strings.Join(sent(f, "lead-docs"), ""), "r2") {
		t.Fatalf("sent again after an unclear failure")
	}
	if events, _ := c.App.Events(ctx, "r2"); tellState(events) != telling {
		t.Fatalf("last event: %+v", events[len(events)-1])
	}
}
