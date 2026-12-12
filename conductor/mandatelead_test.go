package conductor

import (
	"context"
	"strings"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// waitRun records a run with no project that waits at you, after an infra
// failure the conductor's retries didn't fix when infra is set.
func waitRun(t *testing.T, c *Conductor, id string, infra bool) {
	t.Helper()
	recipes, _, _ := c.recipes()
	if err := c.snapshot(id, recipes["build-review"]); err != nil {
		t.Fatal(err)
	}
	events := []runner.Event{{Type: runner.RunStarted, Recipe: "build-review", Task: "decide " + id, Workspace: &provider.Workspace{}}}
	if infra {
		events = append(events, runner.Event{Type: runner.StateEntered, State: "build"})
		for range infraBackoff {
			events = append(events, runner.Event{Type: runner.Answered, Outcome: "go", Note: infraNote, By: "lead"})
		}
		events = append(events,
			runner.Event{Type: runner.TurnStarted, Turn: 1, State: "build", Role: "builder", Provider: "jpow"},
			runner.Event{Type: runner.TurnFinished, Turn: 1, State: "build", Role: "builder", Provider: "jpow", Infra: true,
				Result: &provider.Result{Status: provider.Failed, Note: "start: create a session: HTTP 502"}})
	}
	events = append(events, runner.Event{Type: runner.StateEntered, State: "you", Reason: "stuck"},
		runner.Event{Type: runner.Waiting, State: "you", Reason: "stuck"})
	for i, ev := range events {
		ev.Seq, ev.Time = i+1, time.Now()
		if err := c.App.Append(context.Background(), id, ev); err != nil {
			t.Fatal(err)
		}
	}
}

// With mandate_lead_project set, the mandate's waits, infra failures and
// ends go to that project's lead, as a task of its own would; other runs
// with no project still go to no one. Unset, nothing changes.
func TestMandateLeadProject(t *testing.T) {
	for _, set := range []bool{true, false} {
		c, _, f := leadsSetup(t, "factory-builder")
		if set {
			c.Config.MandateLeadProject = "factory-builder"
		}
		waitRun(t, c, "mandate-20261212", false)
		waitRun(t, c, "mandate-20261211", true)
		waitRun(t, c, "loose", false)
		endRun(t, c, "mandate-20261210", "", "failed", time.Now())
		for range 4 { // the lead takes one message a turn
			passOnce(t, c)
			if set {
				f.reply("lead-factory-builder", "ok")
			}
		}
		got := strings.Join(sent(f, "lead-factory-builder"), "\n---\n")
		if !set {
			if got != "" {
				t.Fatalf("unset, the lead got:\n%s", got)
			}
			continue
		}
		for _, want := range []string{"factory-question: mandate-20261212/", "A task in your project factory-builder is waiting",
			"factory-infra: mandate-20261211/", "factory-ended: mandate-20261210", "- Project: none (the daily mandate)"} {
			if !strings.Contains(got, want) {
				t.Errorf("the lead's messages lack %q:\n%s\n%s", want, got, c.Out)
			}
		}
		if strings.Contains(got, "loose") {
			t.Errorf("a run with no project went to the lead:\n%s", got)
		}
	}
}

// A mandate turn that runs past its limit is told to mandate_lead_project's
// lead, and to no one without it.
func TestMandateStallToLead(t *testing.T) {
	for _, set := range []bool{true, false} {
		c, _, f, now := stallWorld(t) // lead-1 leads docs
		if set {
			c.Config.MandateLeadProject = "docs"
		}
		f.sessions["worker"] = &fakeSession{status: "active"}
		f.add("worker", SessionEvent{Type: "tool_call", Title: "thinking", CreatedAtNS: now.Add(-time.Minute).UnixNano()})
		seedRunning(t, c, "mandate-20261212", "", runner.Event{State: "build", Role: "builder", Provider: "jpow", Session: "worker"}, now.Add(-3*time.Hour))
		checkStallsNow(t, c)
		got := stalledSent(f, "lead-1")
		if set && (len(got) != 1 || !strings.Contains(got[0], "factory-stalled: mandate-20261212/1") || !strings.Contains(got[0], "your project docs")) {
			t.Fatalf("set: told %q\n%s", got, c.Out)
		}
		if !set && len(got) != 0 {
			t.Fatalf("unset: told %q", got)
		}
		// A stall the lead doesn't clear reaches the chief, as a task's does.
		*now = now.Add(stallClear + time.Minute)
		runs, err := c.App.Runs(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		items := c.stallItems(context.Background(), runs)
		if set && (len(items) != 1 || !strings.Contains(items[0].line, "its lead hasn't cleared it")) {
			t.Fatalf("set: stall items %+v", items)
		}
		if !set && len(items) != 0 {
			t.Fatalf("unset: stall items %+v", items)
		}
	}
}
