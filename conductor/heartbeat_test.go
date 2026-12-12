package conductor

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// heartbeatWorld is the chief's world with a chief (agent 1), the docs
// project's lead (agent 2), and a clock the test moves, starting at noon
// Pacific. The first notify has seeded.
func heartbeatWorld(t *testing.T) (*Conductor, *DevApp, *fakeSessions, *time.Time) {
	t.Helper()
	c, dev, f := chiefWorld(t)
	addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	addAgent(t, dev, f, "lead", "docs", "lead-1")
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, pacific)
	c.Now = func() time.Time { return now }
	notifyNow(t, c)
	return c, dev, f, &now
}

func notifyNow(t *testing.T, c *Conductor) {
	t.Helper()
	if err := c.notify(context.Background(), nil); err != nil {
		t.Fatalf("notify: %v\n%s", err, c.Out)
	}
}

// putNote writes a notebook document as an agent would.
func putNote(t *testing.T, dev *DevApp, scope, name, body string) {
	t.Helper()
	b, _ := json.Marshal(map[string]string{"scope": scope, "name": name, "body": body})
	if _, err := dev.Do(context.Background(), "PUT", "/api/notebook", b); err != nil {
		t.Fatal(err)
	}
}

// noticesNow is the chief's notices document.
func noticesNow(t *testing.T, dev *DevApp) notices {
	t.Helper()
	st, _ := dev.load()
	for _, n := range st.Notes {
		if n.Name == noticesDoc {
			var doc notices
			if err := json.Unmarshal([]byte(n.Body), &doc); err != nil {
				t.Fatal(err)
			}
			return doc
		}
	}
	t.Fatal("no notices document")
	return notices{}
}

func wantIn(t *testing.T, msg string, wants ...string) {
	t.Helper()
	for _, w := range wants {
		if !strings.Contains(msg, w) {
			t.Errorf("message lacks %q:\n%s", w, msg)
		}
	}
}

// stalledTold records that the lead was told at `at` that a seeded run's
// turn stalled.
func stalledTold(t *testing.T, c *Conductor, run string, at time.Time) {
	t.Helper()
	if err := c.App.Append(context.Background(), run, runner.Event{Seq: 5, Time: at, Type: leadStalled, Turn: 1, Reason: stallTime, Outcome: stallTold}); err != nil {
		t.Fatal(err)
	}
}

// A stall its lead didn't clear in 15m, an open decision or plan that
// needs the chief, and an idle lead with messages queued for it each wake
// the chief once. A stall its lead may still clear, and a project's plan
// the chief needn't OK, don't.
func TestChiefWakeItems(t *testing.T) {
	c, dev, f, now := heartbeatWorld(t)
	seedRunning(t, c, "slow", "docs", runner.Event{State: "checks", Provider: "shell", Command: "npm test"}, now.Add(-50*time.Minute))
	stalledTold(t, c, "slow", now.Add(-16*time.Minute))
	seedRunning(t, c, "fresh", "docs", runner.Event{State: "checks", Provider: "shell", Command: "npm test"}, now.Add(-40*time.Minute))
	stalledTold(t, c, "fresh", now.Add(-5*time.Minute))
	addRun(t, dev, "flaky", "start it", "docs", runner.Event{Type: runner.TurnRetry, Turn: 1, Time: *now})
	putNote(t, dev, "project:1", "plans/heartbeat", "---\nstatus: open\noptions: [a, b]\n---\n# Plan")
	putNote(t, dev, "project:1", "plans/grant", "---\nstatus: open\nrepo: column/column\n---\n# Plan")
	putNote(t, dev, "factory", "decisions/x", "---\nstatus: open\n---\n# Decide")
	putNote(t, dev, "project:1", "decisions/done", "---\nstatus: decided\nrepo: column/column\n---\n# Done")
	putNote(t, dev, "project:1", "notes/open", "---\nstatus: open\n---\n")
	putNote(t, dev, "agent:2", "plans/mine", "---\nstatus: open\n---\n")
	addAgent(t, dev, f, "lead", "pay", "lead-2")
	f.sessions["lead-2"].status = "active"
	putNote(t, dev, "agent:1", chiefQueueDoc, `[{"to": 2, "message": "From Charles: do X"}, {"to": 3, "message": "for the busy lead"}, {"to": "agent:9", "message": "gone"}]`)

	notifyNow(t, c)
	got := told(f, "chief-1")
	if len(got) != 1 {
		t.Fatalf("told %d: %q\n%s", len(got), got, c.Out)
	}
	wantIn(t, got[0], "factory-notice: 4 new",
		"- Stalled at checks, and its lead hasn't cleared it 16m after it was told: task slow (seeded), project docs: https://internalapps.column.com/factory-exp/?run=slow",
		"- Open: plans/grant (version 1) in project:1: https://internalapps.column.com/factory-exp/?proj=1&tab=notebook",
		"- Open: decisions/x (version 1) in factory: https://internalapps.column.com/factory-exp/?tab=notebook",
		"- The lead of project docs (agent 2) is idle, with 1 messages queued for it in your queue doc: send them",
		"Handled since your last wake: 0 merged, 1 retried, 0 sent to leads; 0 refused (409); 1/60 wakes today.")
	for _, not := range []string{"fresh", "plans/heartbeat", "decisions/done", "notes/open", "plans/mine", "pay"} {
		if strings.Contains(got[0], not) {
			t.Errorf("message names %s:\n%s", not, got[0])
		}
	}
	f.reply("chief-1", "ok")

	// Deduped: nothing new, nothing sent.
	*now = now.Add(time.Minute)
	notifyNow(t, c)
	if n := len(told(f, "chief-1")); n != 1 {
		t.Fatalf("told again: %q", told(f, "chief-1")[1:])
	}

	// Past 15m, the other stall wakes the chief too; a new version of the
	// plan, and a changed queue, are new.
	*now = now.Add(10 * time.Minute)
	putNote(t, dev, "project:1", "plans/grant", "---\nstatus: open\nrepo: column/column\n---\n# Plan, rev 2")
	putNote(t, dev, "agent:1", chiefQueueDoc, `[{"to": 2, "message": "From Charles: do X"}, {"to": "2", "message": "and Y"}, {"to": 3, "message": "for the busy lead"}]`)
	f.sessions["lead-2"].status = "idle"
	notifyNow(t, c)
	got = told(f, "chief-1")
	if len(got) != 2 {
		t.Fatalf("told %d", len(got))
	}
	wantIn(t, got[1], "factory-notice: 4 new", "task fresh", "plans/grant (version 2)", "(agent 2) is idle, with 2 messages queued",
		"The lead of project pay (agent 3) is idle, with 1 messages queued", "2/60 wakes today.")
	if keys := strings.Join(sentKeys(t, dev), " "); !strings.Contains(keys, "stalled:slow:1") || strings.Contains(keys, "doc:2:1") {
		t.Fatalf("kept = %s", keys)
	}
}

// unseededWorld is heartbeatWorld before its first notify, at `at`.
func unseededWorld(t *testing.T, at time.Time) (*Conductor, *DevApp, *fakeSessions, *time.Time) {
	t.Helper()
	c, dev, f := chiefWorld(t)
	addAgent(t, dev, f, "chief_of_staff", "", "chief-1")
	addAgent(t, dev, f, "lead", "docs", "lead-1")
	now := at
	c.Now = func() time.Time { return now }
	return c, dev, f, &now
}

// After chief_heartbeat with nothing sent, the chief gets a digest while a
// judgment item it wasn't told of waits on it: here, what the first notify
// seeded. Once told, by the digest or a notice, an unchanged item never
// brings another.
func TestChiefDigest(t *testing.T) {
	c, dev, f, now := unseededWorld(t, time.Date(2026, 12, 11, 12, 0, 0, 0, pacific))
	addRun(t, dev, "r1", "tighten the README", "docs", runner.Event{Type: runner.StateEntered, State: "build"})
	addRun(t, dev, "r2", "loose", "", waitAt("you")...)
	addRun(t, dev, "shipped", "ship it", "docs",
		runner.Event{Type: runner.TurnFinished, Turn: 1, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": "https://github.com/o/r/pull/7"}}})
	putNote(t, dev, "factory", "decisions/x", "---\nstatus: open\n---\n")
	notifyNow(t, c) // seeded, not told

	*now = now.Add(29 * time.Minute)
	notifyNow(t, c)
	if n := len(told(f, "chief-1")); n != 0 {
		t.Fatalf("a digest before 30m")
	}
	// A busy chief refuses the digest (409): its items stay untold.
	*now = now.Add(time.Minute)
	f.add("chief-1", SessionEvent{Type: "user_message_chunk", Text: "Charles: hi"})
	if err := c.notify(context.Background(), nil); err == nil || !strings.Contains(err.Error(), "busy or closed") {
		t.Fatalf("busy: %v", err)
	}
	f.reply("chief-1", "hey")
	notifyNow(t, c)
	got := told(f, "chief-1")[1:] // past the person's hi
	if len(got) != 1 {
		t.Fatalf("no digest at 30m after the 409:\n%s", c.Out)
	}
	wantIn(t, got[0], "factory-digest: 3 tasks open, 1 open docs",
		"nothing has gone to you for 30m", "Run your wake routine",
		"## Tasks by project\n\n- docs: r1 (running at build), shipped (running at )\n- (no project): r2 (waiting at you)",
		"## Idle leads\n\n- docs (agent 2)",
		"## Open PRs from tasks\n\n- shipped: https://github.com/o/r/pull/7",
		"## Open decisions and plans\n\n- Open: decisions/x (version 1) in factory",
		"1 refused (409); 1/60 wakes today.")
	if strings.Contains(got[0], "runs") {
		t.Errorf("says runs:\n%s", got[0])
	}
	f.reply("chief-1", "ok")

	// Told, and unchanged: the decision and the desk item bring no digest.
	for range 3 {
		*now = now.Add(time.Hour)
		notifyNow(t, c)
	}
	if got := told(f, "chief-1")[1:]; len(got) != 1 {
		t.Fatalf("a digest with nothing new to judge: %q", got[len(got)-1])
	}

	// A new desk item wakes the chief; once told, it brings no digest either.
	addRun(t, dev, "r3", "another", "", waitAt("you")...)
	notifyNow(t, c)
	if got := told(f, "chief-1")[1:]; len(got) != 2 || !strings.Contains(got[1], "task r3 (another)") {
		t.Fatalf("a new desk item: %q", got)
	}
	f.reply("chief-1", "ok")
	*now = now.Add(time.Hour)
	notifyNow(t, c)
	if got := told(f, "chief-1")[1:]; len(got) != 2 {
		t.Fatalf("a digest for a desk item already told: %q", got[len(got)-1])
	}
}

// Only idle leads, running tasks and PRs: no digest, however long.
func TestChiefDigestIdleLeads(t *testing.T) {
	c, dev, f, now := heartbeatWorld(t)
	addAgent(t, dev, f, "lead", "pay", "lead-2")
	addRun(t, dev, "r1", "tighten the README", "docs", runner.Event{Type: runner.StateEntered, State: "build"})
	addRun(t, dev, "shipped", "ship it", "docs",
		runner.Event{Type: runner.TurnFinished, Turn: 1, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": "https://github.com/o/r/pull/7"}}})
	for range 4 {
		*now = now.Add(time.Hour)
		notifyNow(t, c)
	}
	if got := told(f, "chief-1"); len(got) != 0 {
		t.Fatalf("a digest for idle leads: %q", got)
	}
}

// At night the wait is chief_heartbeat_night, and an idle factory gets no
// digest until the day.
func TestChiefDigestNight(t *testing.T) {
	c, dev, f, now := unseededWorld(t, time.Date(2026, 12, 11, 22, 30, 0, 0, pacific))
	addRun(t, dev, "r1", "tighten the README", "docs", runner.Event{Type: runner.StateEntered, State: "build"})
	putNote(t, dev, "factory", "plans/x", "---\nstatus: open\n---\n")
	notifyNow(t, c)
	*now = now.Add(time.Hour)
	notifyNow(t, c)
	if n := len(told(f, "chief-1")); n != 0 {
		t.Fatal("a night digest after 1h")
	}
	*now = now.Add(time.Hour)
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 1 || !strings.Contains(got[0], "plans/x") {
		t.Fatalf("no night digest for the pending plan after 2h: %q", got)
	}

	// Nothing running or waiting overnight: none until the day.
	c, dev, f, now = unseededWorld(t, time.Date(2026, 12, 12, 1, 0, 0, 0, pacific))
	putNote(t, dev, "factory", "plans/x", "---\nstatus: open\n---\n")
	notifyNow(t, c)
	*now = now.Add(3*time.Hour + 30*time.Minute) // 04:30
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 0 {
		t.Fatalf("an idle night digest: %q", got)
	}
	*now = now.Add(3 * time.Hour) // 07:30
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 1 || !strings.HasPrefix(got[0], "factory-digest: 0 tasks open") {
		t.Fatalf("no day digest: %q", got)
	}
}

// addRunEnd ends a run that addRun wrote, as failed by the person stopping it.
func addRunEnd(t *testing.T, dev *DevApp, run string) {
	t.Helper()
	events, err := App{Do: dev.Do}.Events(context.Background(), run)
	if err != nil {
		t.Fatal(err)
	}
	if err := (App{Do: dev.Do}).Append(context.Background(), run, runner.Event{Seq: len(events) + 1, Type: runner.RunEnded, End: "stopped"}); err != nil {
		t.Fatal(err)
	}
}

// A busy chief is never interrupted: the items wait, the refusal is
// counted, and the next tick sends everything as one message, with no
// digest beside it.
func TestChiefFoldsAfter409(t *testing.T) {
	c, dev, f, now := heartbeatWorld(t)
	addRun(t, dev, "a", "first", "", waitAt("you")...)
	f.add("chief-1", SessionEvent{Type: "user_message_chunk", Text: "Charles: hi"}) // busy
	if err := c.notify(context.Background(), nil); err == nil || !strings.Contains(err.Error(), "busy or closed") {
		t.Fatalf("busy: %v", err)
	}
	if doc := noticesNow(t, dev); doc.Busy != 1 || len(doc.Sent) != 0 || doc.Wakes != 0 {
		t.Fatalf("after the 409: %+v", doc)
	}
	f.reply("chief-1", "hey")
	addRun(t, dev, "b", "second", "", waitAt("you")...)
	*now = now.Add(time.Hour) // a digest is due too
	notifyNow(t, c)
	got := told(f, "chief-1")
	if len(got) != 2 {
		t.Fatalf("told %q", got)
	}
	wantIn(t, got[1], "factory-notice: 2 new", "task a (first)", "task b (second)", "1 refused (409)", "1/60 wakes today.")
	if strings.Contains(got[1], "factory-digest") {
		t.Errorf("a digest beside events:\n%s", got[1])
	}
	if doc := noticesNow(t, dev); doc.Busy != 0 || doc.Wakes != 1 || !doc.Wake.Equal(*now) {
		t.Fatalf("after the send: %+v", doc)
	}
}

// Past chief_wake_cap a Pacific day, only waits and tick holds go; the
// rest go the next day.
func TestChiefWakeCap(t *testing.T) {
	c, dev, f, now := heartbeatWorld(t)
	two := 2
	c.Config.ChiefWakeCap = &two
	send := func(run string, evs ...runner.Event) {
		addRun(t, dev, run, run, "", evs...)
		notifyNow(t, c)
		f.reply("chief-1", "ok")
	}
	send("w1", waitAt("you")...)
	send("w2", waitAt("you")...)
	putNote(t, dev, "factory", "plans/broke", "---\nstatus: open\n---\n")
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 2 {
		t.Fatalf("past the cap: %q", got[2:])
	}
	*now = now.Add(time.Hour)
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 2 {
		t.Fatalf("a digest past the cap: %q", got[2:])
	}
	send("w3", waitAt("you")...)
	os.WriteFile(filepath.Join(c.State, engineFailed), []byte("abc\ndef\ntests failed\n"), 0o644)
	held := c.updates(context.Background())
	if err := c.notify(context.Background(), held); err != nil {
		t.Fatal(err)
	}
	got := told(f, "chief-1")
	if len(got) != 4 || !strings.Contains(got[2], "task w3") || strings.Contains(got[2], "plans/broke") || !strings.Contains(got[3], "The tick is held back") {
		t.Fatalf("at the cap: %q", got[2:])
	}
	f.reply("chief-1", "ok")

	*now = time.Date(2026, 12, 12, 8, 0, 0, 0, pacific)
	if err := c.notify(context.Background(), held); err != nil {
		t.Fatal(err)
	}
	got = told(f, "chief-1")
	if len(got) != 5 || !strings.Contains(got[4], "factory-notice: 1 new") || !strings.Contains(got[4], "plans/broke") || !strings.Contains(got[4], "1/2 wakes today") {
		t.Fatalf("the next day: %q", got[4:])
	}
}

func TestChiefHeartbeatSettings(t *testing.T) {
	noon := time.Date(2026, 12, 11, 12, 0, 0, 0, pacific)
	midnight := time.Date(2026, 12, 11, 23, 59, 0, 0, pacific)
	for _, tc := range []struct {
		lines      string
		day, night time.Duration
		cap        int
		err        string
	}{
		{"", 30 * time.Minute, 2 * time.Hour, 60, ""},
		{"chief_heartbeat: 45m\nchief_heartbeat_night: 3h\nchief_wake_cap: 10\n", 45 * time.Minute, 3 * time.Hour, 10, ""},
		{"chief_heartbeat: off\nchief_heartbeat_night: off\n", 0, 0, 60, ""},
		{"chief_heartbeat: 30\n", 0, 0, 0, "chief_heartbeat is \"30\""},
		{"chief_heartbeat: 10s\n", 0, 0, 0, "a minute or more"},
		{"chief_heartbeat_night: never\n", 0, 0, 0, "chief_heartbeat_night is \"never\""},
		{"chief_wake_cap: 0\n", 0, 0, 0, "chief_wake_cap is 0"},
		{"chief_wake_cap: lots\n", 0, 0, 0, "cannot unmarshal"},
		{"chief_wake: 5\n", 0, 0, 0, "field chief_wake not found"},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"+tc.lines), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Errorf("%q: err = %v", tc.lines, err)
			}
			continue
		}
		if err != nil || cfg.heartbeat(noon) != tc.day || cfg.heartbeat(midnight) != tc.night || cfg.wakeCap() != tc.cap {
			t.Errorf("%q: %v %v %d, %v", tc.lines, cfg.heartbeat(noon), cfg.heartbeat(midnight), cfg.wakeCap(), err)
		}
	}
	cfg, err := LoadConfig("../template")
	if err != nil || cfg.heartbeat(noon) != 30*time.Minute || cfg.heartbeat(midnight) != 2*time.Hour || cfg.wakeCap() != 60 {
		t.Fatalf("template: %+v, %v", cfg, err)
	}
	for at, want := range map[time.Time]bool{
		time.Date(2026, 12, 11, 21, 59, 0, 0, pacific): false, time.Date(2026, 12, 11, 22, 0, 0, 0, pacific): true,
		time.Date(2026, 12, 12, 6, 59, 0, 0, pacific): true, time.Date(2026, 12, 12, 7, 0, 0, 0, pacific): false,
		time.Date(2026, 12, 12, 6, 30, 0, 0, time.UTC): true, // 22:30 PST
	} {
		if night(at) != want {
			t.Errorf("night(%v) = %v", at, !want)
		}
	}
}

func TestDocStatus(t *testing.T) {
	for body, want := range map[string]string{
		"---\nstatus: open\n---\n# x":              "open",
		"---\r\nstatus: open # for now\r\n---\r\n": "open",
		"---\nstatus: \"decided\"\n---\n":          "decided",
		"---\nnested:\n  status: open\n---\n":      "",
		"# x\nstatus: open\n":                      "",
		"---\nstatus: open\n":                      "",
	} {
		if _, got := docStatus(body); got != want {
			t.Errorf("docStatus(%q) = %q, want %q", body, got, want)
		}
	}
}

// A queue doc that doesn't parse is logged, and the rest still goes.
func TestChiefBadQueue(t *testing.T) {
	c, dev, f, _ := heartbeatWorld(t)
	putNote(t, dev, "agent:1", chiefQueueDoc, `{"not": "a list"}`)
	addRun(t, dev, "a", "first", "", waitAt("you")...)
	notifyNow(t, c)
	if got := told(f, "chief-1"); len(got) != 1 || !strings.Contains(got[0], "task a (first)") || !strings.Contains(fmt.Sprint(c.Out), "queue in agent:1") {
		t.Fatalf("told %q\n%s", got, c.Out)
	}
}
