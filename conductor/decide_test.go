package conductor

import (
	"context"
	"strings"
	"testing"
)

// isPending reports whether a request is still waiting to be applied.
func isPending(t *testing.T, dev *DevApp, id int64) bool {
	t.Helper()
	st, err := dev.load()
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range st.Requests {
		if r.ID == id {
			return r.AppliedAt == nil
		}
	}
	t.Fatalf("no request %d", id)
	return false
}

// A decision the person made in the app goes to its project's lead as a
// message: once, after the lead's turn when it is busy, and never for a
// project without a lead.
func TestDecideTellsTheLead(t *testing.T) {
	c, dev, out := newConductor(t, buildReviewRepo(t))
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles"}
	lead := Agent{Role: "lead", Session: "lead-1"}
	lead.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"docs", "", ""}
	dev.AddAgent(lead, "")
	f.sessions["lead-1"] = &fakeSession{status: "idle"}
	dev.Do(context.Background(), "POST", "/api/requests/1/applied", []byte(`{}`)) // the lead exists already

	// The lead is in a turn: the decision waits for it.
	f.add("lead-1", SessionEvent{Type: "user_message_chunk", Text: "what's next?"})
	req, _ := dev.AddRequest("decide", "", map[string]any{"project": "docs", "note_id": 7, "note_version": 2, "choice": "b", "note": "keep it cheap"})
	tick(t, c)
	if !isPending(t, dev, req.ID) || len(f.sessions["lead-1"].events) != 1 {
		t.Fatalf("decided while the lead was busy\n%s", out)
	}
	f.reply("lead-1", "Working on it.")
	tick(t, c)
	if e := requestError(t, dev, req.ID); e != "" {
		t.Fatalf("decide: %s", e)
	}
	evs := f.sessions["lead-1"].events
	msg := evs[len(evs)-1].Text
	for _, want := range []string{"factory-decision: 7/2", "Charles decided your decision doc 7 in project docs", "This is the answer", "- Choice: b", "keep it cheap", "--app factory-exp /api/notebook/7"} {
		if !strings.Contains(msg, want) {
			t.Errorf("message lacks %q:\n%s", want, msg)
		}
	}

	// Applied again, as after a crash before it was marked applied.
	f.reply("lead-1", "On it.")
	n := len(f.sessions["lead-1"].events)
	if err := c.decide(context.Background(), req); err != nil || len(f.sessions["lead-1"].events) != n {
		t.Fatalf("again: %v, %d events, want %d", err, len(f.sessions["lead-1"].events), n)
	}

	// A lead still starting hears it once it has a session.
	starting := Agent{Role: "lead"}
	starting.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"ops", "", ""}
	dev.AddAgent(starting, "")
	dev.Do(context.Background(), "POST", "/api/requests/3/applied", []byte(`{}`))
	early, _ := dev.AddRequest("decide", "", map[string]any{"project": "ops", "note_id": 9, "note_version": 1, "choice": "approve"})
	tick(t, c)
	if !isPending(t, dev, early.ID) {
		t.Fatalf("told a lead with no session\n%s", out)
	}

	// No lead to tell, or no sessions at all.
	none, _ := dev.AddRequest("decide", "", map[string]any{"project": "nope", "note_id": 8, "note_version": 1, "choice": "approve"})
	tick(t, c)
	if e := requestError(t, dev, none.ID); !strings.Contains(e, `project "nope" has no lead`) {
		t.Fatalf("no lead: %q", e)
	}
	c.JPow = nil
	if err := c.decide(context.Background(), req); err == nil || !strings.Contains(err.Error(), "dev mode") {
		t.Fatalf("dev: %v", err)
	}
}
