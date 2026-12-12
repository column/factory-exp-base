package conductor

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"
)

// A session's events, oldest first, as SessionEvents dated at times.
func sessionLog(f *fakeSessions, id string, evs ...SessionEvent) {
	f.mu.Lock()
	f.sessions[id] = &fakeSession{status: "idle"}
	f.mu.Unlock()
	f.add(id, evs...)
}

func userMsg(at time.Time, chunks ...string) []SessionEvent {
	var out []SessionEvent
	for _, c := range chunks {
		out = append(out, SessionEvent{Type: "user_message_chunk", Text: c, CreatedAtNS: at.UnixNano()})
	}
	return append(out, SessionEvent{Type: "turn_complete", CreatedAtNS: at.UnixNano()})
}

// The person's messages: their own, in the window, in any number of chunks;
// not the conductor's introduction, hand-offs or notices, relayed Slack DMs
// or other agents' relays.
func TestPersonMessages(t *testing.T) {
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	ago := func(h float64) time.Time { return now.Add(-time.Duration(h * float64(time.Hour))) }
	f := newFakeSessions()
	var evs []SessionEvent
	for _, m := range [][]SessionEvent{
		userMsg(ago(40), "You are the chief of staff. ", "## Your project"), // the introduction
		userMsg(ago(30), "before the window"),
		userMsg(ago(20), "whats ", "the latest?"),
		userMsg(ago(19), "factory-notice: 2 new\n\nFrom the conductor: ..."),
		userMsg(ago(18), "factory-turn: r1/1/abc\n\nthe hand-off"),
		userMsg(ago(17), "[Slack DM from Charles] ok"),
		userMsg(ago(16), "From the research lead (agent 8): X added"),
	} {
		evs = append(evs, m...)
	}
	// A long turn, so the count reads back over pages.
	for range 150 {
		evs = append(evs, SessionEvent{Type: "tool_call", CreatedAtNS: ago(15).UnixNano()})
	}
	evs = append(evs, userMsg(ago(2), "  can you start some cycles")...)
	evs = append(evs, userMsg(now.Add(time.Hour), "after the window")...)
	sessionLog(f, "api-1", evs...)
	n, err := personMessages(context.Background(), f.api(), "api-1", ago(24), now)
	if err != nil || n != 2 {
		t.Fatalf("got %d, %v; want 2", n, err)
	}
	// Read only back to the window: the introduction is never reached, and
	// isn't in it.
	if n, _ := personMessages(context.Background(), f.api(), "api-1", ago(3), now); n != 1 {
		t.Fatalf("last 3h: %d, want 1", n)
	}
	if n, _ := personMessages(context.Background(), f.api(), "api-1", ago(48), now); n != 3 {
		t.Fatalf("last 48h: %d, want 3", n)
	}
}

// The brief leads with attention per merge and merge lag, today's and
// yesterday's.
func TestBriefAttention(t *testing.T) {
	app, dev := testApp(t, nil)
	now := time.Now().UTC().Truncate(time.Second)
	f := newFakeSessions()
	sessionLog(f, "api-1", append(userMsg(now.Add(-30*time.Hour), "intro"),
		append(userMsg(now.Add(-26*time.Hour), "yesterday's"), userMsg(now.Add(-time.Hour), "today's")...)...)...)
	if _, _, err := dev.AddAgent(Agent{Role: "chief_of_staff", Session: "api-1"}, "hi"); err != nil {
		t.Fatal(err)
	}
	dev.AddIntervention(Intervention{Kind: "answer", RunID: "20261211-010101-aaaaaa", At: now.Add(-2 * time.Hour)})
	dev.AddMerged(now.Add(-time.Hour))
	dev.AddMerged(now.Add(-2 * time.Hour))
	var out bytes.Buffer
	api := f.api()
	b := Brief{App: app, Exec: fakeMandateGH(nil, nil, ""), Config: Config{}, Repo: fixRepo, Now: now, Sessions: &api}
	if err := b.Write(context.Background(), &out); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	for _, want := range []string{
		"Today: attention 1.00 per merge (1 messages + 0 desk items + 1 answers = 2, over 2 merged).",
		"Yesterday: attention no merges (1 messages + 0 desk items + 0 answers = 1).",
		"Merge lag (task end to merge): no merges; 0 tasks ended unmerged.",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("brief lacks %q:\n%s", want, got)
		}
	}
	if !strings.HasPrefix(got, "Today: ") {
		t.Errorf("the headline isn't first:\n%s", got)
	}

	// Without the sessions API, the messages are unknown, not zero.
	b.Sessions = nil
	out.Reset()
	b.Write(context.Background(), &out)
	if !strings.Contains(out.String(), "? (no sessions API) messages") {
		t.Errorf("brief:\n%s", out.String())
	}
}

func TestMergeLagLine(t *testing.T) {
	p50, p90 := 204.4, 3480.0
	a := Attention{Lag: MergeLag{P50: &p50, P90: &p90, Merged: 9, Unmerged: 2}}
	if got := a.LagString(); got != "p50 3m24s, p90 58m0s over 9 merges; 2 tasks ended unmerged" {
		t.Fatal(got)
	}
}
