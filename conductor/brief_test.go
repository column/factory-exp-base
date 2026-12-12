package conductor

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"strings"
	"testing"
	"time"
)

// A gather whose source runs past its timeout, GitHub or the agents'
// sessions, is skipped with a line saying so, and the rest of the brief
// still prints, in order.
func TestBriefGatherTimeout(t *testing.T) {
	stuck := func(ctx context.Context) { <-ctx.Done() } // the source never answers
	slowGH := func(ctx context.Context, _ []byte, _ string, _ ...string) ([]byte, []byte, error) {
		stuck(ctx)
		return nil, nil, ctx.Err()
	}
	slowSessions := Sessions{Do: func(ctx context.Context, _, _ string, _ []byte) ([]byte, error) {
		stuck(ctx)
		return nil, ctx.Err()
	}}
	for name, tc := range map[string]struct {
		gh       Exec
		sessions Sessions
		want     []string
	}{
		"github": {slowGH, newFakeSessions().api(), []string{"Today: attention", "Yesterday: attention", "Interventions since",
			"Your PRs: skipped, not read within 100ms.", "Notebook docs untouched", "Open PRs from tasks:"}},
		"sessions": {fakeMandateGH(nil, nil, ""), slowSessions, []string{"Today's attention: skipped, not read within 100ms.",
			"Yesterday's attention: skipped, not read within 100ms.", "Interventions since", "Your PRs from the last", "Notebook docs untouched", "Open PRs from tasks:"}},
	} {
		t.Run(name, func(t *testing.T) {
			app, dev := testApp(t, nil)
			now := time.Now().UTC().Truncate(time.Second)
			dev.AddIntervention(Intervention{Kind: "answer", RunID: "20261211-010101-aaaaaa", At: now.Add(-time.Hour)})
			if _, _, err := dev.AddAgent(Agent{Role: "chief_of_staff", Session: "api-1"}, "hi"); err != nil {
				t.Fatal(err)
			}
			b := Brief{App: app, Exec: tc.gh, Repo: fixRepo, Now: now, Sessions: &tc.sessions, GatherTimeout: 100 * time.Millisecond}
			var out bytes.Buffer
			start := time.Now()
			if err := b.Write(context.Background(), &out); err != nil {
				t.Fatal(err)
			}
			if took := time.Since(start); took > 5*time.Second {
				t.Fatalf("took %s", took)
			}
			got, at := out.String(), 0
			for _, want := range tc.want {
				i := strings.Index(got[at:], want)
				if i < 0 {
					t.Fatalf("brief lacks %q after byte %d:\n%s", want, at, got)
				}
				at += i
			}
		})
	}
}

// Gathers print in the order given, however they finish.
func TestGatherOrder(t *testing.T) {
	var gs []gather
	for i := range 5 {
		gs = append(gs, gather{fmt.Sprint(i), func(ctx context.Context, out io.Writer) {
			time.Sleep(time.Duration(5-i) * 10 * time.Millisecond)
			fmt.Fprintf(out, "part %d\n", i)
		}})
	}
	for range 3 {
		var out bytes.Buffer
		Brief{}.gatherAll(context.Background(), &out, gs)
		if got := out.String(); got != "part 0\npart 1\npart 2\npart 3\npart 4\n" {
			t.Fatalf("got:\n%s", got)
		}
	}
}

// The Sessions API's desc page holds the newest events but lists them
// oldest first. Before turns it newest first, so reading back pages from
// its last event reaches the window's start in a few calls instead of one
// event a call.
func TestBeforeRealPageOrder(t *testing.T) {
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	var evs []SessionEvent // oldest first
	for i := range 1000 {
		ev := SessionEvent{ID: fmt.Sprintf("%05d", i), Type: "tool_call", CreatedAtNS: now.Add(time.Duration(i-1000) * time.Minute).UnixNano()}
		if i%100 == 50 {
			ev.Type, ev.Text = "user_message_chunk", "hi"
		}
		evs = append(evs, ev)
	}
	calls := 0
	api := Sessions{Do: func(_ context.Context, _, path string, _ []byte) ([]byte, error) {
		calls++
		u, _ := url.Parse(path)
		end := len(evs)
		if c := u.Query().Get("cursor"); c != "" {
			var cur struct {
				Event string `json:"event_id"`
			}
			raw, _ := base64.RawURLEncoding.DecodeString(c)
			json.Unmarshal(raw, &cur)
			for end > 0 && evs[end-1].ID >= cur.Event {
				end--
			}
		}
		page := evs[max(0, end-eventPage):end] // the newest 100, oldest first
		next := ""
		if end > eventPage {
			next = "more"
		}
		return json.Marshal(map[string]any{"events": page, "next_cursor": next})
	}}
	n, err := personMessages(context.Background(), api, "s", now.Add(-5*time.Hour), now)
	if err != nil || n != 3 {
		t.Fatalf("got %d, %v; want 3", n, err)
	}
	if calls > 5 {
		t.Fatalf("%d calls for 300 events back", calls)
	}
}
