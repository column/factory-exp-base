package conductor

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// fakeSessions is the Sessions API in memory, behind the same Do the proxy
// client gives the provider.
type fakeSessions struct {
	mu       sync.Mutex
	sessions map[string]*fakeSession
	n        int
	calls    []string
	creates  []string // the body of each create, in order
}

type fakeSession struct {
	status string
	events []SessionEvent
	refuse int // sends to refuse with a 409 though idle, as when a turn starts first
	lose   int // sends that fail with a 502, delivered or not
}

func newFakeSessions() *fakeSessions { return &fakeSessions{sessions: map[string]*fakeSession{}} }

func (f *fakeSessions) api() Sessions { return Sessions{Do: f.Do} }

// add appends events to a session, numbering them.
func (f *fakeSessions) add(id string, evs ...SessionEvent) {
	f.mu.Lock()
	defer f.mu.Unlock()
	s := f.sessions[id]
	for _, ev := range evs {
		ev.ID = fmt.Sprintf("e%05d", len(s.events)+1)
		s.events = append(s.events, ev)
		switch ev.Type {
		case "user_message_chunk":
			s.status = "active"
		case "turn_complete":
			s.status = "idle"
		case "session_closed":
			s.status = "closed"
		}
	}
}

// reply ends the session's running turn with the agent's reply.
func (f *fakeSessions) reply(id string, text ...string) {
	for _, t := range text {
		f.add(id, SessionEvent{Type: "tool_call"}, SessionEvent{Type: "agent_message_chunk", Text: t})
	}
	f.add(id, SessionEvent{Type: "usage_update"}, SessionEvent{Type: "turn_complete", StopReason: "end_turn"})
}

func (f *fakeSessions) Do(_ context.Context, method, path string, body []byte) ([]byte, error) {
	f.mu.Lock()
	f.calls = append(f.calls, method+" "+path)
	f.mu.Unlock()
	u, _ := url.Parse(path)
	parts := strings.Split(strings.TrimPrefix(u.Path, "/api/sessions"), "/")
	if method == "POST" && len(parts) == 1 {
		f.mu.Lock()
		f.n++
		f.creates = append(f.creates, string(body))
		id := fmt.Sprintf("api-%d", f.n)
		f.sessions[id] = &fakeSession{status: "idle"}
		f.mu.Unlock()
		return json.Marshal(map[string]any{"session": map[string]string{"session_id": id, "status": "idle"}})
	}
	f.mu.Lock()
	s := f.sessions[parts[1]]
	f.mu.Unlock()
	if s == nil {
		return nil, &StatusError{Status: 404, Body: "error: internal-apps proxy returned HTTP 404: Not Found"}
	}
	switch {
	case method == "GET" && len(parts) == 2:
		f.mu.Lock()
		defer f.mu.Unlock()
		return json.Marshal(map[string]string{"session_id": parts[1], "status": s.status})
	case method == "POST" && parts[2] == "messages":
		var m struct{ Message string }
		json.Unmarshal(body, &m)
		f.mu.Lock()
		if s.lose > 0 {
			s.lose--
			f.mu.Unlock()
			return nil, &StatusError{Status: 502, Body: "error: internal-apps proxy returned HTTP 502: Bad Gateway"}
		}
		busy := s.status != "idle" || s.refuse > 0
		if s.refuse > 0 {
			s.refuse--
		}
		f.mu.Unlock()
		if busy {
			return nil, &StatusError{Status: 409, Body: "error: internal-apps proxy returned HTTP 409: Conflict"}
		}
		f.add(parts[1], SessionEvent{Type: "user_message_chunk", Text: m.Message})
		return nil, nil
	case method == "POST" && parts[2] == "abort":
		f.mu.Lock()
		active := s.status == "active"
		f.mu.Unlock()
		if active {
			f.add(parts[1], SessionEvent{Type: "turn_complete", StopReason: "cancelled", CancelReason: "user_abort"})
		}
		return nil, nil
	case method == "GET" && parts[2] == "events":
		q := u.Query()
		f.mu.Lock()
		evs := append([]SessionEvent(nil), s.events...)
		f.mu.Unlock()
		if q.Get("order") == "desc" {
			for i, j := 0, len(evs)-1; i < j; i, j = i+1, j-1 {
				evs[i], evs[j] = evs[j], evs[i]
			}
		}
		if c := q.Get("cursor"); c != "" {
			raw, err := base64.RawURLEncoding.DecodeString(c)
			var cur struct {
				SessionID string `json:"session_id"`
				EventID   string `json:"event_id"`
			}
			if err != nil || json.Unmarshal(raw, &cur) != nil || cur.SessionID != parts[1] {
				return nil, &StatusError{Status: 400, Body: "bad cursor"}
			}
			for len(evs) > 0 && (q.Get("order") != "desc" && evs[0].ID <= cur.EventID || q.Get("order") == "desc" && evs[0].ID >= cur.EventID) {
				evs = evs[1:]
			}
		}
		limit := 100
		fmt.Sscan(q.Get("limit"), &limit)
		next := ""
		if len(evs) >= limit {
			evs, next = evs[:limit], "more"
		}
		return json.Marshal(map[string]any{"events": evs, "next_cursor": next})
	}
	return nil, &StatusError{Status: 404, Body: "no route " + path}
}

func jpowHandoff(turn int) provider.Handoff {
	return provider.Handoff{
		Run: "r1", Turn: turn, State: "build", Task: "tighten the README",
		Workspace: provider.Workspace{Repo: "column/factory-exp-cyu", Branch: "factory/r1", Base: "main"},
		Role:      "builder", Prompt: "You are the builder.", Access: "write",
		Outcomes: []string{"done", "stuck"},
	}
}

// waitNow waits for a turn without letting it block: done is false when the
// turn is still running.
func waitNow(t *testing.T, j *JPow, h provider.Handle) (provider.Result, bool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	res, err := j.Wait(ctx, h)
	if err == context.DeadlineExceeded {
		return res, false
	}
	if err != nil {
		t.Fatalf("wait: %v", err)
	}
	return res, true
}

func TestJPowTurn(t *testing.T) {
	f := newFakeSessions()
	j := &JPow{API: f.api(), Person: "Charles", Poll: 10 * time.Millisecond}
	h, err := j.Start(context.Background(), jpowHandoff(1))
	if err != nil {
		t.Fatal(err)
	}
	if h.Session != "api-1" || h.URL != "https://internalapps.column.com/home/jpow/sessions/api-1" || !strings.HasPrefix(h.ID, "r1/1/") {
		t.Fatalf("handle = %+v", h)
	}
	sent := f.sessions["api-1"].events[0].Text
	for _, want := range []string{"factory-turn: r1/1/", "tighten the README", "You are the builder.", "column/factory-exp-cyu",
		"factory/r1", "create it from main", "Factory-Run: r1", "draft pull requests only", "never merge", "done, stuck"} {
		if !strings.Contains(sent, want) {
			t.Errorf("hand-off lacks %q:\n%s", want, sent)
		}
	}
	if _, done := waitNow(t, j, h); done {
		t.Fatal("done before the agent replied")
	}
	f.reply("api-1", "Opened the PR.", "All set.\n```json\n"+`{"outcome": "done", "note": "opened it", "pr": "https://github.com/column/factory-exp-cyu/pull/1"}`+"\n```\n")
	// A later process, with no scan kept, reads the same result.
	res, done := waitNow(t, &JPow{API: f.api(), Poll: 10 * time.Millisecond}, h)
	if !done || res.Status != provider.Completed || res.Outcome != "done" || res.Note != "opened it" ||
		res.Fields["pr"] != "https://github.com/column/factory-exp-cyu/pull/1" || res.Session != "api-1" || len(res.Interventions) != 0 {
		t.Fatalf("result = %+v", res)
	}
}

func TestJPowOutcomeLine(t *testing.T) {
	for _, tc := range []struct{ reply, outcome, detail string }{
		{`{"outcome": "done", "note": "ok"}`, "done", ""},
		{"I could not finish.", "error", "did not end with a JSON outcome line"},
		{`{"outcome": "approve", "note": "lgtm"}`, "error", `outcome "approve" is not one of done, stuck`},
		{`{"outcome": "stuck", "note": "need a token"}`, "stuck", ""},
		{"", "error", "did not end"},
	} {
		res := outcome(tc.reply, []string{"done", "stuck"})
		if res.Status != provider.Completed || res.Outcome != tc.outcome || !strings.Contains(res.Detail, tc.detail) {
			t.Errorf("%q: %+v", tc.reply, res)
		}
	}
}

func TestJPowInterventions(t *testing.T) {
	f := newFakeSessions()
	j := &JPow{API: f.api(), Poll: 10 * time.Millisecond}
	h1, err := j.Start(context.Background(), jpowHandoff(1))
	if err != nil {
		t.Fatal(err)
	}
	f.reply("api-1", `{"outcome": "done", "note": "first"}`)
	if res, _ := waitNow(t, j, h1); res.Outcome != "done" {
		t.Fatalf("turn 1 = %+v", res)
	}
	// Between turns the person talks to the builder in Home, in a message
	// that comes in two chunks.
	f.add("api-1", SessionEvent{Type: "user_message_chunk", Text: "also fix the typo"}, SessionEvent{Type: "user_message_chunk", Text: " in line 3"})
	f.reply("api-1", "Fixed it.")

	h2, err := j.Resume(context.Background(), "api-1", jpowHandoff(3))
	if err != nil {
		t.Fatal(err)
	}
	// The hand-off came in two chunks, split inside its marker.
	evs := f.sessions["api-1"].events
	hand := evs[len(evs)-1]
	evs[len(evs)-1].Text = hand.Text[:5]
	f.add("api-1", SessionEvent{Type: "user_message_chunk", Text: hand.Text[5:]})
	// And once during the turn, which aborts it.
	f.add("api-1", SessionEvent{Type: "agent_message_chunk", Text: "working"})
	f.Do(context.Background(), "POST", "/api/sessions/api-1/abort", nil)
	res, done := waitNow(t, j, h2)
	if !done || res.Outcome != "error" || !strings.Contains(res.Detail, "aborted") {
		t.Fatalf("turn 3 = %+v", res)
	}
	want := []string{"message: also fix the typo in line 3", "aborted the turn"}
	if strings.Join(res.Interventions, "|") != strings.Join(want, "|") {
		t.Fatalf("interventions = %q", res.Interventions)
	}
}

func TestJPowResume(t *testing.T) {
	f := newFakeSessions()
	j := &JPow{API: f.api(), Poll: 10 * time.Millisecond}
	if _, err := j.Resume(context.Background(), "api-9", jpowHandoff(1)); err == nil {
		t.Fatal("resumed a session that doesn't exist")
	}
	h, _ := j.Start(context.Background(), jpowHandoff(1))
	// Busy: the person is mid-conversation with it.
	if _, err := j.Resume(context.Background(), h.Session, jpowHandoff(2)); err == nil || !strings.Contains(err.Error(), "409") {
		t.Fatalf("resume a busy session: %v", err)
	}
	f.reply(h.Session, `{"outcome": "done", "note": ""}`)
	f.add(h.Session, SessionEvent{Type: "session_closed"})
	if _, err := j.Resume(context.Background(), h.Session, jpowHandoff(2)); err == nil || !strings.Contains(err.Error(), "closed") {
		t.Fatalf("resume a closed session: %v", err)
	}
}

// Resume finds the factory's last turn however far back it is, so older
// messages aren't counted again.
func TestJPowResumeAfterALongChat(t *testing.T) {
	f := newFakeSessions()
	j := &JPow{API: f.api(), Poll: 10 * time.Millisecond}
	h, _ := j.Start(context.Background(), jpowHandoff(1))
	f.reply(h.Session, `{"outcome": "done", "note": ""}`)
	waitNow(t, j, h)
	for i := 0; i < 60; i++ {
		f.add(h.Session, SessionEvent{Type: "user_message_chunk", Text: fmt.Sprint("question ", i)})
		f.reply(h.Session, "answer")
	}
	h2, err := j.Resume(context.Background(), h.Session, jpowHandoff(2))
	if err != nil {
		t.Fatal(err)
	}
	f.reply(h.Session, `{"outcome": "done", "note": ""}`)
	res, _ := waitNow(t, j, h2)
	if len(res.Interventions) != 60 || res.Interventions[0] != "message: question 0" {
		t.Fatalf("%d interventions: %q", len(res.Interventions), res.Interventions[:min(3, len(res.Interventions))])
	}
}

func TestJPowLongTurnAndClose(t *testing.T) {
	f := newFakeSessions()
	j := &JPow{API: f.api(), Poll: 10 * time.Millisecond}
	h, _ := j.Start(context.Background(), jpowHandoff(1))
	for i := 0; i < 250; i++ {
		f.add(h.Session, SessionEvent{Type: "tool_call_update"})
	}
	if _, done := waitNow(t, j, h); done {
		t.Fatal("done mid-turn")
	}
	f.add(h.Session, SessionEvent{Type: "session_closed"})
	res, done := waitNow(t, j, h)
	if !done || res.Status != provider.Failed || !strings.Contains(res.Detail, "closed") {
		t.Fatalf("result = %+v", res)
	}
	// A session that is gone is a lost turn.
	delete(f.sessions, h.Session)
	if res, _ := waitNow(t, &JPow{API: f.api()}, h); res.Status != provider.Lost {
		t.Fatalf("gone session = %+v", res)
	}
}

func TestJPowCancel(t *testing.T) {
	f := newFakeSessions()
	j := &JPow{API: f.api()}
	h, _ := j.Start(context.Background(), jpowHandoff(1))
	if err := j.Cancel(context.Background(), h); err != nil {
		t.Fatal(err)
	}
	if got := f.calls[len(f.calls)-1]; got != "POST /api/sessions/api-1/abort" {
		t.Fatalf("last call = %s", got)
	}
}

// The provider reaches the Sessions API through internalappsproxy-client
// as a resource call.
func TestSessionsThroughTheClient(t *testing.T) {
	var got []string
	run := func(_ context.Context, stdin []byte, name string, args ...string) ([]byte, []byte, error) {
		got = append(got, name+" "+strings.Join(args, " ")+" <"+string(stdin)+">")
		if strings.HasSuffix(args[len(args)-1], "/messages") {
			return []byte(`{"error":"session api-1 is active"}`), []byte("error: internal-apps proxy returned HTTP 409: Conflict"), fmt.Errorf("exit status 1")
		}
		return []byte(`{"session":{"session_id":"api-1"}}`), nil, nil
	}
	api := SessionsAPI(run)
	if id, err := api.Create(context.Background(), provider.AgentConfig{}); err != nil || id != "api-1" {
		t.Fatalf("create = %q, %v", id, err)
	}
	err := api.Send(context.Background(), "api-1", "hi")
	if sessionStatus(err) != 409 || appError(err) {
		t.Fatalf("send = %v", err)
	}
	want := []string{
		"internalappsproxy-client --method POST --data @- remoteagentapi /api/sessions <{}>",
		`internalappsproxy-client --method POST --data @- remoteagentapi /api/sessions/api-1/messages <{"message":"hi"}>`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("calls:\n%s", strings.Join(got, "\n"))
	}
}

// Create sends only the agent config fields that are set, and no config at
// all when none is.
func TestSessionsCreateAgentConfig(t *testing.T) {
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		bodies = append(bodies, r.Method+" "+r.URL.Path+" "+string(b))
		fmt.Fprint(w, `{"session":{"session_id":"api-1","status":"initializing"}}`)
	}))
	defer srv.Close()
	api := Sessions{Do: func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		req, _ := http.NewRequestWithContext(ctx, method, srv.URL+path, bytes.NewReader(body))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		return io.ReadAll(resp.Body)
	}}
	no := false
	for _, config := range []provider.AgentConfig{
		{},
		{Agent: "claude-code", Model: "claude-fable-5-1"},
		{Agent: "codex", Provider: "openai", Model: "gpt-5.5", EffortLevel: "high", FastMode: &no},
	} {
		if id, err := api.Create(context.Background(), config); err != nil || id != "api-1" {
			t.Fatalf("create = %q, %v", id, err)
		}
	}
	want := []string{
		`POST /api/sessions {}`,
		`POST /api/sessions {"agent_config":{"agent":"claude-code","model":"claude-fable-5-1"}}`,
		`POST /api/sessions {"agent_config":{"agent":"codex","provider":"openai","model":"gpt-5.5","effort_level":"high","fast_mode":false}}`,
	}
	if strings.Join(bodies, "\n") != strings.Join(want, "\n") {
		t.Fatalf("requests:\n%s", strings.Join(bodies, "\n"))
	}
}

// buildReviewRepo is a person's repo with build-review, gated by a check
// that only needs the builder's PR.
func buildReviewRepo(t *testing.T) string {
	repo := t.TempDir()
	dir := filepath.Join(repo, "recipes", "build-review")
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, "recipe.yaml"), []byte(`name: build-review
roles:
  builder:  {prompt: builder.md, provider: jpow, access: write, resume: true}
  reviewer: {prompt: reviewer.md, provider: jpow, agent: claude-code, model: claude-fable-5-1}
start: build
escalate: you
max_turns: 20
states:
  build:     {actor: builder, next: checks}
  checks:    {run: 'test -n "$PR"', on: {ok: review, fail: fix}, max: 5}
  review:    {actor: reviewer, on: {approve: done, changes: fix}, max: 3}
  fix:       {actor: builder, next: checks}
  you:       {actor: human, on: {go: build, drop: cancelled}}
  done:      {final: succeeded}
  cancelled: {final: cancelled}
`), 0o644)
	os.WriteFile(filepath.Join(dir, "builder.md"), []byte("You are the builder."), 0o644)
	os.WriteFile(filepath.Join(dir, "reviewer.md"), []byte("You are the reviewer."), 0o644)
	return repo
}

// The builder opens a PR, the check reads it, the reviewer sends it back,
// the builder's own session fixes it, and the reviewer approves. Each agent
// turn records its session and its link in Home.
func TestBuildReviewWithJPow(t *testing.T) {
	c, dev, out := newConductor(t, buildReviewRepo(t))
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles", Poll: 10 * time.Millisecond}
	c.Drive = 200 * time.Millisecond
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "tighten the README", "repo": "column/factory-exp-cyu"})
	tick(t, c)
	builder := "api-1"
	if !strings.Contains(f.sessions[builder].events[0].Text, "Branch: factory/"+start.RunID) {
		t.Fatalf("hand-off:\n%s", f.sessions[builder].events[0].Text)
	}
	f.reply(builder, `{"outcome": "done", "note": "opened it", "pr": "https://github.com/column/factory-exp-cyu/pull/7"}`)
	tick(t, c) // build ends, the check passes, the reviewer starts
	tick(t, c)
	reviewer := "api-2"
	if f.sessions[reviewer] == nil {
		t.Fatalf("no reviewer session\n%s", out)
	}
	if sent := f.sessions[reviewer].events[0].Text; !strings.Contains(sent, "pull/7") || !strings.Contains(sent, "read-only") {
		t.Fatalf("reviewer hand-off:\n%s", sent)
	}
	f.reply(reviewer, `{"outcome": "changes", "note": "README line 3 is still long"}`)
	tick(t, c)
	tick(t, c)
	// The fix goes to the builder's own session.
	if n := len(f.sessions); n != 2 {
		t.Fatalf("%d sessions; the fix should resume the builder's\n%s", n, out)
	}
	last := f.sessions[builder].events[len(f.sessions[builder].events)-1].Text
	if !strings.Contains(last, "README line 3 is still long") {
		t.Fatalf("fix hand-off:\n%s", last)
	}
	f.reply(builder, `{"outcome": "done", "note": "shortened it", "pr": "https://github.com/column/factory-exp-cyu/pull/7"}`)
	tick(t, c)
	tick(t, c)
	reviewer2 := "api-3"
	f.reply(reviewer2, `{"outcome": "approve", "note": "good"}`)
	tick(t, c)
	run := runOf(t, c, start.RunID)
	if run.Status != "succeeded" || run.PR != "https://github.com/column/factory-exp-cyu/pull/7" {
		t.Fatalf("run = %+v\n%s", run, out)
	}
	// The builder's session takes the defaults, and its resumed fix creates
	// none; each reviewer turn creates its session with the role's config.
	reviewerConfig := `{"agent_config":{"agent":"claude-code","model":"claude-fable-5-1"}}`
	if want := []string{`{}`, reviewerConfig, reviewerConfig}; strings.Join(f.creates, "\n") != strings.Join(want, "\n") {
		t.Fatalf("creates:\n%s", strings.Join(f.creates, "\n"))
	}
	events, _ := c.App.Events(context.Background(), start.RunID)
	for _, ev := range events {
		if ev.Type == "turn_handle" && ev.Handle.Session != "" && ev.Handle.URL != HomeURL(ev.Handle.Session) {
			t.Fatalf("handle = %+v", ev.Handle)
		}
	}
}

// New agent: the conductor creates the session as the person, records it,
// and sends the role's prompt, the project's brief and the first message,
// once however often the request is applied.
func TestCreateAgent(t *testing.T) {
	repo := buildReviewRepo(t)
	os.MkdirAll(filepath.Join(repo, "agents"), 0o755)
	os.WriteFile(filepath.Join(repo, "agents", "lead.md"), []byte("You are {person}'s project lead.\n\n{workflows}"), 0o644)
	os.WriteFile(filepath.Join(repo, "agents", "Not A Role.md"), []byte("x"), 0o644)
	c, dev, out := newConductor(t, repo)
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles"}
	lead := Agent{Role: "lead"}
	lead.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"docs", "Keep the READMEs short.", "column/factory-exp-cyu"}
	a, req, _ := dev.AddAgent(lead, "Say hi.")
	stray, strayReq, _ := dev.AddAgent(Agent{Role: "chief"}, "")
	tick(t, c)

	st, _ := dev.load()
	if st.Agents[0].Session != "api-1" || len(f.sessions) != 1 {
		t.Fatalf("agents = %+v\n%s", st.Agents, out)
	}
	if e := requestError(t, dev, req.ID); e != "" {
		t.Fatalf("create_agent: %s", e)
	}
	intro := f.sessions["api-1"].events[0].Text
	for _, want := range []string{"You are Charles's project lead.", "- `build-review`: (no description)", "## Your project: docs", "Keep the READMEs short.", "github.com/column/factory-exp-cyu",
		fmt.Sprintf("You are agent %d", a.ID), "## From Charles\n\nSay hi."} {
		if !strings.Contains(intro, want) {
			t.Errorf("intro lacks %q:\n%s", want, intro)
		}
	}
	if e := requestError(t, dev, strayReq.ID); !strings.Contains(e, `no role "chief"`) || st.Agents[stray.ID-1].Session != "" {
		t.Fatalf("stray: %q", e)
	}
	if strings.Join(st.Roles, ",") != "lead" {
		t.Fatalf("roles = %q", st.Roles)
	}

	// Applied again, as after a crash before it was marked applied.
	if err := c.createAgent(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	if n := len(f.sessions["api-1"].events); len(f.sessions) != 1 || n != 1 {
		t.Fatalf("%d sessions, %d events", len(f.sessions), n)
	}

	// Dev mode has no JPow.
	c.JPow = nil
	if err := c.createAgent(context.Background(), req); err == nil || !strings.Contains(err.Error(), "dev mode") {
		t.Fatalf("dev: %v", err)
	}
}

// A retired project's agents get no session: the request to create one is
// refused, as for an agent the app doesn't have.
func TestRetiredProjectsAgentGetsNoSession(t *testing.T) {
	repo := buildReviewRepo(t)
	os.MkdirAll(filepath.Join(repo, "agents"), 0o755)
	os.WriteFile(filepath.Join(repo, "agents", "lead.md"), []byte("You lead."), 0o644)
	c, dev, out := newConductor(t, repo)
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles"}
	lead := Agent{Role: "lead"}
	lead.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"docs", "", ""}
	_, req, _ := dev.AddAgent(lead, "")
	if err := dev.RetireProject("docs"); err != nil {
		t.Fatal(err)
	}
	tick(t, c)
	if e := requestError(t, dev, req.ID); !strings.Contains(e, "no agent 1") || len(f.sessions) != 0 {
		t.Fatalf("request error %q, %d sessions\n%s", e, len(f.sessions), out)
	}
	if agents, err := c.App.Agents(context.Background()); err != nil || len(agents) != 0 {
		t.Fatalf("agents = %+v, %v", agents, err)
	}
}

// A task that needs a person goes to its project's lead first, once per
// wait; a busy lead is asked on a later pass; the lead's answer moves the
// task on and the next agent hears who answered.
func TestLeadIsAsked(t *testing.T) {
	c, dev, out := newConductor(t, buildReviewRepo(t))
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

	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "tighten the README", "effort": "docs"})
	tick(t, c)
	// The lead is busy talking to Charles when the builder gets stuck.
	f.add("lead-1", SessionEvent{Type: "user_message_chunk", Text: "what's next?"})
	f.reply("api-1", `{"outcome": "stuck", "note": "which README?"}`)
	tick(t, c)
	tick(t, c)
	run := runOf(t, c, start.RunID)
	if run.Status != "waiting" || len(f.sessions["lead-1"].events) != 1 {
		t.Fatalf("run = %+v, lead events %d\n%s", run, len(f.sessions["lead-1"].events), out)
	}
	f.reply("lead-1", "Next is the README.")
	tick(t, c)
	tick(t, c) // asked once
	evs := f.sessions["lead-1"].events
	q := evs[len(evs)-1].Text
	for _, want := range []string{fmt.Sprintf("factory-question: %s/%d", run.ID, run.WaitSeq), "project docs", "tighten the README",
		"Waiting at: you", "go: goes to build", "drop: goes to cancelled", "the builder at build, outcome stuck", "which README?",
		"--app factory-exp --data @- /api/requests", `"wait_seq":` + fmt.Sprint(run.WaitSeq), `"outcome":"<drop|go>"`, `"by":"lead"`, "/api/asks/leave"} {
		if !strings.Contains(q, want) {
			t.Errorf("question lacks %q:\n%s", want, q)
		}
	}
	if n := strings.Count(fmt.Sprint(evs), "factory-question"); n != 1 {
		t.Fatalf("asked %d times", n)
	}
	st, _ := dev.load()
	if len(st.Asks) != 1 || st.Asks[0].AgentID != 1 {
		t.Fatalf("asks = %+v", st.Asks)
	}

	// The lead answers.
	dev.AddRequest("answer", run.ID, map[string]any{"outcome": "go", "note": "the top-level one", "wait_seq": run.WaitSeq, "by": "lead"})
	tick(t, c)
	events, _ := c.App.Events(context.Background(), run.ID)
	if a := events[run.WaitSeq]; a.Type != runner.Answered || a.By != "lead" {
		t.Fatalf("answer = %+v", a)
	}
	// The builder resumes its session, and hears who answered.
	b := f.sessions["api-1"].events
	if last := b[len(b)-1].Text; !strings.Contains(last, "## Note from lead, answering for Charles\n\nthe top-level one") {
		t.Fatalf("builder's hand-off:\n%s", last)
	}
}

// check lists what a tick would read, and fails on a recipe that doesn't
// load: a cycle with no max.
func TestCheck(t *testing.T) {
	repo := buildReviewRepo(t)
	var out strings.Builder
	if err := (&Conductor{Repo: repo}).Check(&out); err != nil || !strings.Contains(out.String(), "workflow build-review: 7 steps, roles builder (jpow, write), reviewer (jpow, read, claude-code, claude-fable-5-1)") {
		t.Fatalf("check: %v\n%s", err, out.String())
	}
	bad := filepath.Join(repo, "recipes", "loop")
	os.MkdirAll(bad, 0o755)
	os.WriteFile(filepath.Join(bad, "recipe.yaml"), []byte("name: loop\nstart: a\nmax_turns: 5\nstates:\n  a: {run: 'true', next: b}\n  b: {run: 'true', next: a}\n"), 0o644)
	out.Reset()
	if err := (&Conductor{Repo: repo}).Check(&out); err == nil || !strings.Contains(out.String(), "cycle with no max") {
		t.Fatalf("check a cycle: %v\n%s", err, out.String())
	}
}
