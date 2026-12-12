package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"factory/loops/provider"
	"factory/loops/runner"
)

// chiefWorld is a conductor with JPow sessions and the chief of staff's
// notices turned on, over the template's recipes.
func chiefWorld(t *testing.T) (*Conductor, *DevApp, *fakeSessions) {
	t.Helper()
	c, dev, _ := newConductor(t, "../template")
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles"}
	c.NotifyChief = true
	return c, dev, f
}

// addAgent records an agent that already has its session, as if its
// create_agent request was applied long ago.
func addAgent(t *testing.T, dev *DevApp, f *fakeSessions, role, project, session string) Agent {
	t.Helper()
	a := Agent{Role: role, Session: session}
	if project != "" {
		a.Project = &struct {
			Name  string `json:"name"`
			Brief string `json:"brief"`
			Repo  string `json:"repo"`
		}{project, "", ""}
	}
	st, err := dev.load()
	if err != nil {
		t.Fatal(err)
	}
	a.ID = int64(len(st.Agents) + 1)
	st.Agents = append(st.Agents, a)
	if err := dev.save(st); err != nil {
		t.Fatal(err)
	}
	f.sessions[session] = &fakeSession{status: "idle"}
	return a
}

// addRun writes a run's events straight into the app: started, then evs.
// The conductor has no local copy of it, as for a run another box drove.
func addRun(t *testing.T, dev *DevApp, run, task, project string, evs ...runner.Event) {
	t.Helper()
	evs = append([]runner.Event{{Type: runner.RunStarted, Recipe: "build-review", Task: task, Effort: project}}, evs...)
	for i, ev := range evs {
		ev.Seq = i + 1
		data, _ := json.Marshal(ev)
		body, _ := json.Marshal(eventRow{RunID: run, Seq: ev.Seq, Type: ev.Type, Data: data})
		if _, err := dev.Do(context.Background(), "POST", "/api/events", body); err != nil {
			t.Fatal(err)
		}
	}
}

// told is every message the chief's session got.
func told(f *fakeSessions, session string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, ev := range f.sessions[session].events {
		if ev.Type == "user_message_chunk" {
			out = append(out, ev.Text)
		}
	}
	return out
}

// sentKeys is what the chief's notices document records as sent.
func sentKeys(t *testing.T, dev *DevApp) []string {
	t.Helper()
	st, _ := dev.load()
	for _, n := range st.Notes {
		if n.Name == noticesDoc {
			var doc notices
			if err := json.Unmarshal([]byte(n.Body), &doc); err != nil {
				t.Fatal(err)
			}
			var keys []string
			for k := range doc.Sent {
				keys = append(keys, k)
			}
			return keys
		}
	}
	return nil
}

// waitAt is a run's events from entering a person's state to waiting there:
// its wait is seq 3.
func waitAt(state string) []runner.Event {
	return []runner.Event{{Type: runner.StateEntered, State: state}, {Type: runner.Waiting, State: state, Reason: "builder: stuck"}}
}

func TestChiefIsTold(t *testing.T) {
	c, dev, f := chiefWorld(t)
	ctx := context.Background()
	addRun(t, dev, "old-wait", "an old question", "", waitAt("you")...)
	addRun(t, dev, "old-fail", "an old failure", "docs", runner.Event{Type: runner.RunEnded, End: "failed"})

	// No chief of staff: nothing to tell, and nothing recorded.
	tick(t, c)
	if st, _ := dev.load(); len(st.Notes) != 0 {
		t.Fatalf("notes without a chief: %+v", st.Notes)
	}
	// A chief with no session yet is skipped too.
	addAgent(t, dev, f, "chief_of_staff", "", "")
	tick(t, c)
	if st, _ := dev.load(); len(st.Notes) != 0 {
		t.Fatalf("notes without a session: %+v", st.Notes)
	}

	// The first tick with a chief seeds what is already there, and sends nothing.
	chief := addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	tick(t, c)
	if got := told(f, "chief-1"); len(got) != 0 {
		t.Fatalf("seeding sent %q", got)
	}
	if keys := strings.Join(sentKeys(t, dev), " "); !strings.Contains(keys, "wait:old-wait:3") || strings.Contains(keys, "old-fail") {
		t.Fatalf("seeded = %s", keys)
	}
	st, _ := dev.load()
	if st.Notes[0].Scope != fmt.Sprintf("agent:%d", chief.ID) {
		t.Fatalf("notices in %s", st.Notes[0].Scope)
	}
	tick(t, c)
	if got := told(f, "chief-1"); len(got) != 0 {
		t.Fatalf("an idle tick sent %q", got)
	}

	// Each kind of item, new since then. A wait its lead holds is not one.
	addAgent(t, dev, f, "lead", "docs", "lead-1")
	addRun(t, dev, "nolead", "fix the docs", "", waitAt("you")...)
	addRun(t, dev, "withlead", "pick a README", "docs", waitAt("you")...)
	dev.Do(ctx, "PUT", "/api/asks", []byte(`{"run_id":"withlead","wait_seq":3,"agent_id":2}`))
	addRun(t, dev, "broke", "build it", "docs", runner.Event{Type: runner.RunEnded, End: "failed", Reason: "build: turn 3 failed"})
	addRun(t, dev, "long", "loop forever", "docs", runner.Event{Type: runner.RunEnded, End: "exhausted"})
	addRun(t, dev, "shipped", "tighten the README", "docs",
		runner.Event{Type: runner.TurnFinished, Turn: 1, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": "https://github.com/o/r/pull/7"}}},
		runner.Event{Type: runner.RunEnded, End: "succeeded"})
	addRun(t, dev, "noPR", "say hi", "docs", runner.Event{Type: runner.RunEnded, End: "succeeded"})
	nope, _ := dev.AddRequest("start", "", map[string]string{"recipe": "nope", "task": "x"})
	os.WriteFile(filepath.Join(c.State, engineFailed), []byte("abc123\ndef456\ngo test failed\n"), 0o644)
	if err := c.Tick(ctx); err == nil {
		t.Fatal("a held tick passed")
	}
	got := told(f, "chief-1")
	if len(got) != 1 {
		t.Fatalf("told %d messages: %q", len(got), got)
	}
	msg := got[0]
	f.reply("chief-1", "Told Charles about the PR.")
	for _, want := range []string{
		"factory-notice: 3 new",
		"Tell Charles only what needs them.",
		"- Waits on Charles at you, with no lead to ask: task nolead (fix the docs): https://internalapps.column.com/factory-exp/?run=nolead",
		"- Approved, with a PR for Charles to review: task shipped (tighten the README), project docs: https://github.com/o/r/pull/7",
		"- The tick is held back: engine abc123 failed its checks; def456 keeps running: go test failed",
	} {
		if !strings.Contains(msg, want) {
			t.Errorf("message lacks %q:\n%s", want, msg)
		}
	}
	// Task ends and requests are the leads' and the person's, not the chief's.
	for _, not := range []string{"withlead", "noPR", "old-wait", "old-fail", "task broke", "task long", nope.RunID} {
		if strings.Contains(msg, not) {
			t.Errorf("message names %s:\n%s", not, msg)
		}
	}

	// The same items never go twice.
	c.Tick(ctx)
	if got := told(f, "chief-1"); len(got) != 1 {
		t.Fatalf("a second tick sent again: %q", got[1:])
	}

	// The engine failure clears: its key goes, so it is sent again if it
	// comes back, and the chief hears once that it recovered.
	os.Remove(filepath.Join(c.State, engineFailed))
	tick(t, c)
	if keys := strings.Join(sentKeys(t, dev), " "); strings.Contains(keys, "tick:") || len(told(f, "chief-1")) != 2 ||
		!strings.Contains(told(f, "chief-1")[1], "- Recovered: the tick is no longer held back") {
		t.Fatalf("after the hold cleared: kept %s, told %q", keys, told(f, "chief-1")[1:])
	}
	f.reply("chief-1", "ok")
	tick(t, c)
	if len(told(f, "chief-1")) != 2 {
		t.Fatalf("recovered twice: %q", told(f, "chief-1")[2:])
	}

	// The lead leaves its question for Charles: that is new.
	dev.Do(ctx, "POST", "/api/asks/leave", []byte(`{"run_id":"withlead","wait_seq":3,"why":"only Charles knows which README"}`))
	tick(t, c)
	got = told(f, "chief-1")
	if len(got) != 3 || !strings.Contains(got[2], "factory-notice: 1 new") ||
		!strings.Contains(got[2], "- Its lead left a question at you for Charles (only Charles knows which README): task withlead (pick a README), project docs") {
		t.Fatalf("after the lead left it: %q\n%s", got, c.Out)
	}
	if keys := strings.Join(sentKeys(t, dev), " "); !strings.Contains(keys, "wait:withlead:3") || !strings.Contains(keys, "ready:shipped:https://github.com/o/r/pull/7") {
		t.Fatalf("kept = %s", keys)
	}
}

// A send the chief's session refuses is not recorded, and goes with the
// next tick's.
func TestChiefSendRetried(t *testing.T) {
	c, dev, f := chiefWorld(t)
	addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	tick(t, c) // seeds nothing
	addRun(t, dev, "a", "first", "", waitAt("you")...)
	f.add("chief-1", SessionEvent{Type: "user_message_chunk", Text: "Charles: what's up?"}) // busy
	tick(t, c)
	if got := told(f, "chief-1"); len(got) != 1 || len(sentKeys(t, dev)) != 0 {
		t.Fatalf("busy: told %q, sent %v\n%s", got, sentKeys(t, dev), c.Out)
	}
	if !strings.Contains(fmt.Sprint(c.Out), "busy or closed") {
		t.Fatalf("out:\n%s", c.Out)
	}
	f.reply("chief-1", "Nothing yet.")
	addRun(t, dev, "b", "second", "", waitAt("you")...)
	tick(t, c)
	got := told(f, "chief-1")
	if len(got) != 2 || !strings.Contains(got[1], "factory-notice: 2 new") || !strings.Contains(got[1], "task a (first)") || !strings.Contains(got[1], "task b (second)") {
		t.Fatalf("after the retry: %q", got)
	}
}

// With notify_chief off, or in an app with no notebook yet, nothing is
// sent and the tick still passes.
func TestChiefOffAndOldApp(t *testing.T) {
	c, dev, f := chiefWorld(t)
	addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	c.NotifyChief = false
	tick(t, c)
	addRun(t, dev, "a", "first", "", waitAt("you")...)
	tick(t, c)
	if st, _ := dev.load(); len(st.Notes) != 0 || len(told(f, "chief-1")) != 0 {
		t.Fatalf("off: notes %+v", st.Notes)
	}

	c.NotifyChief = true
	do := c.App.Do
	c.App.Do = func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		if strings.HasPrefix(path, "/api/notebook") {
			return nil, &StatusError{Status: 404, Body: "Not Found"}
		}
		return do(ctx, method, path, body)
	}
	tick(t, c)
	if len(told(f, "chief-1")) != 0 || !strings.Contains(fmt.Sprint(c.Out), "the app has no notebook yet") {
		t.Fatalf("old app:\n%s", c.Out)
	}
}

func TestNotifyChiefSetting(t *testing.T) {
	for _, tc := range []struct{ line, want, err string }{
		{"", "on", ""},
		{"notify_chief: on\n", "on", ""},
		{"notify_chief: off\n", "off", ""},
		{"notify_chief: loud\n", "", "want on or off"},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"+tc.line), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Errorf("%q: err = %v", tc.line, err)
			}
			continue
		}
		if err != nil || cfg.NotifyChief != tc.want {
			t.Errorf("%q: %q, %v", tc.line, cfg.NotifyChief, err)
		}
	}
	if cfg, err := LoadConfig("../template"); err != nil || cfg.NotifyChief != "on" {
		t.Fatalf("template: %q, %v", cfg.NotifyChief, err)
	}
}

// A ready item is told only once its PR is open, mergeable, green and has
// no unresolved review thread: merged and closed ones are settled without a
// word, one gh can't read waits, and gh is asked once a tick. The factory's
// own PRs are the chief's to merge; others are for Charles.
func TestChiefReadyPRs(t *testing.T) {
	c, dev, f := chiefWorld(t)
	addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	tick(t, c) // seeds nothing
	const green = `"mergeable":"MERGEABLE","statusCheckRollup":[{"status":"COMPLETED","conclusion":"SUCCESS"}]`
	states := map[string]string{
		"https://github.com/o/r/pull/1":                     `"state":"MERGED"`,
		"https://github.com/o/r/pull/2":                     `"state":"CLOSED"`,
		"https://github.com/o/r/pull/3":                     `"state":"OPEN",` + green,
		"https://github.com/column/factory-exp-base/pull/4": `"state":"OPEN",` + green,
		"https://github.com/o/r/pull/6":                     `"state":"OPEN","mergeable":"CONFLICTING"`,
		"https://github.com/o/r/pull/7":                     `"state":"OPEN","mergeable":"MERGEABLE","statusCheckRollup":[{"status":"COMPLETED","conclusion":"FAILURE"}]`,
		"https://github.com/o/r/pull/8":                     `"state":"OPEN",` + green,
		"https://github.com/o/r/pull/9":                     `"state":"OPEN",` + green,
	}
	asked := map[string]int{}
	c.GH = func(_ context.Context, _ []byte, name string, args ...string) ([]byte, []byte, error) {
		if name == "gh" && args[0] == "api" && args[1] == "graphql" {
			if args[7] == "p=8" {
				return []byte("1\n"), nil, nil // an unresolved thread
			}
			return []byte("0\n"), nil, nil
		}
		if name != "gh" || len(args) != 5 || args[1] != "view" || args[4] != "state,mergeable,statusCheckRollup" {
			return []byte("{}"), nil, nil // the tick's own PR check
		}
		asked[args[2]]++
		st, ok := states[args[2]]
		if !ok {
			return nil, []byte("HTTP 502"), errors.New("exit status 1")
		}
		return []byte("{" + st + "}"), nil, nil
	}
	ship := func(run, pr string) {
		addRun(t, dev, run, "ship "+run, "",
			runner.Event{Type: runner.TurnFinished, Turn: 1, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": pr}}},
			runner.Event{Type: runner.RunEnded, End: "succeeded"})
	}
	ship("merged", "https://github.com/o/r/pull/1")
	ship("closed", "https://github.com/o/r/pull/2")
	ship("open", "https://github.com/o/r/pull/3")
	ship("open2", "https://github.com/o/r/pull/3")
	ship("ours", "https://github.com/column/factory-exp-base/pull/4")
	ship("ghdown", "https://github.com/o/r/pull/5")
	ship("conflict", "https://github.com/o/r/pull/6")
	ship("red", "https://github.com/o/r/pull/7")
	ship("thread", "https://github.com/o/r/pull/8")
	addRun(t, dev, "approved", "ship approved", "",
		runner.Event{Type: runner.TurnFinished, Turn: 1, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": "https://github.com/o/r/pull/9"}}},
		runner.Event{Type: runner.StateEntered, State: "awaiting-merge"},
		runner.Event{Type: runner.RunEnded, End: "succeeded"})
	c.Tick(context.Background())
	got := told(f, "chief-1")
	if len(got) != 1 {
		t.Fatalf("told %q\n%s", got, c.Out)
	}
	msg := got[0]
	for _, want := range []string{
		"factory-notice: 4 new",
		"- Approved, with a PR for Charles to review: task open (ship open): https://github.com/o/r/pull/3",
		"- Reviewbot-approved, ready for Charles to merge: task approved (ship approved): https://github.com/o/r/pull/9",
		"- Approved, with a PR for the chief of staff to merge: task ours (ship ours): https://github.com/column/factory-exp-base/pull/4",
	} {
		if !strings.Contains(msg, want) {
			t.Errorf("message lacks %q:\n%s", want, msg)
		}
	}
	for _, not := range []string{"task merged", "task closed", "task ghdown", "task conflict", "task red", "task thread"} {
		if strings.Contains(msg, not) {
			t.Errorf("message names %s:\n%s", not, msg)
		}
	}
	if asked["https://github.com/o/r/pull/3"] != 1 {
		t.Errorf("gh asked about pull/3 %d times", asked["https://github.com/o/r/pull/3"])
	}
	keys := strings.Join(sentKeys(t, dev), " ")
	if !strings.Contains(keys, "ready:merged:") || !strings.Contains(keys, "ready:closed:") {
		t.Fatalf("not settled: %s", keys)
	}
	// Settled keys aren't asked about again.
	f.reply("chief-1", "ok")
	c.Tick(context.Background())
	if asked["https://github.com/o/r/pull/1"] != 1 || asked["https://github.com/o/r/pull/2"] != 1 || len(told(f, "chief-1")) != 1 {
		t.Fatalf("second tick: asked %v, told %q", asked, told(f, "chief-1"))
	}
	// Once the conflict is fixed, its PR is told.
	states["https://github.com/o/r/pull/6"] = `"state":"OPEN",` + green
	c.Tick(context.Background())
	if got := told(f, "chief-1"); len(got) != 2 || !strings.Contains(got[1], "task conflict") || strings.Contains(got[1], "task red") {
		t.Fatalf("third tick: told %q", got)
	}
}
