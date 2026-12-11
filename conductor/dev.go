package conductor

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"factory/loops/runner"
)

// DevApp stands in for the factory app in dev mode and in tests: the same
// API, kept in one JSON file, for one person. It mirrors app/lib/api.ts.
//
// ponytail: whole-file read and write per call, under a lock file shared by
// every process (the watcher, a tick, `conductor request`). Fine for one
// person on a laptop; the real app is the multi-writer store.
type DevApp struct {
	Path string
	mu   sync.Mutex
}

type devRequest struct {
	Request
	AppliedAt *time.Time `json:"applied_at,omitempty"`
	Error     string     `json:"error,omitempty"`
}

type devEvent struct {
	eventRow
	CreatedAt time.Time `json:"created_at"`
}

type devState struct {
	NextID     int64                      `json:"next_id"`
	Requests   []devRequest               `json:"requests"`
	Events     []devEvent                 `json:"events"`
	Recipes    json.RawMessage            `json:"recipes,omitempty"`
	Roles      []string                   `json:"roles,omitempty"`
	Heartbeats map[string]json.RawMessage `json:"heartbeats,omitempty"` // by source
	Agents     []Agent                    `json:"agents,omitempty"`
	Asks       []Ask                      `json:"asks,omitempty"`
	// What dev mode can't see from events: hand fixes and closed PRs, and
	// when PRs merged. Tests and people add them with AddIntervention and
	// AddMerged.
	Interventions []Intervention `json:"interventions,omitempty"`
	Merged        []time.Time    `json:"merged,omitempty"`
}

var (
	appliedPath      = regexp.MustCompile(`^/api/requests/(\d+)/applied$`)
	agentSessionPath = regexp.MustCompile(`^/api/agents/(\d+)/session$`)
)

// Do serves one API call.
func (d *DevApp) Do(_ context.Context, method, path string, body []byte) ([]byte, error) {
	unlock, err := d.lock()
	if err != nil {
		return nil, err
	}
	defer unlock()
	st, err := d.load()
	if err != nil {
		return nil, err
	}
	u, err := url.Parse(path)
	if err != nil {
		return nil, &StatusError{Status: 400, Body: err.Error()}
	}
	var out any
	switch route := method + " " + u.Path; {
	case route == "GET /api/requests":
		pending := []Request{}
		for _, r := range st.Requests {
			if r.AppliedAt == nil {
				pending = append(pending, r.Request)
			}
		}
		out = map[string]any{"requests": pending}
	case method == "POST" && appliedPath.MatchString(u.Path):
		id, _ := strconv.ParseInt(appliedPath.FindStringSubmatch(u.Path)[1], 10, 64)
		var in struct{ Error string }
		json.Unmarshal(body, &in)
		i := slices.IndexFunc(st.Requests, func(r devRequest) bool { return r.ID == id })
		if i < 0 {
			return nil, &StatusError{Status: 404, Body: "no such request"}
		}
		now := time.Now().UTC()
		st.Requests[i].AppliedAt, st.Requests[i].Error = &now, in.Error
		out = map[string]bool{"ok": true}
	case route == "PUT /api/recipes":
		var in struct {
			Recipes json.RawMessage
			Roles   []string
		}
		if err := json.Unmarshal(body, &in); err != nil || in.Recipes == nil {
			return nil, &StatusError{Status: 400, Body: "recipes must be a list"}
		}
		st.Recipes, st.Roles = in.Recipes, in.Roles
		out = map[string]bool{"ok": true}
	case route == "GET /api/recipes":
		out = map[string]any{"recipes": st.Recipes}
	case route == "GET /api/schema":
		out = map[string]any{"latest": nil} // a file has no migrations
	case route == "PUT /api/heartbeat":
		var in struct{ Source string }
		if err := json.Unmarshal(body, &in); err != nil || (in.Source != "tick" && in.Source != "watch") {
			return nil, &StatusError{Status: 400, Body: "source must be tick or watch"}
		}
		if st.Heartbeats == nil {
			st.Heartbeats = map[string]json.RawMessage{}
		}
		st.Heartbeats[in.Source] = body
		out = map[string]bool{"ok": true}
	case route == "GET /api/events":
		run := u.Query().Get("run")
		rows := []eventRow{}
		for _, e := range st.Events {
			if e.RunID == run {
				rows = append(rows, e.eventRow)
			}
		}
		out = map[string]any{"events": rows}
	case route == "POST /api/events":
		var in eventRow
		if err := json.Unmarshal(body, &in); err != nil || in.RunID == "" || in.Seq < 1 || in.Type == "" {
			return nil, &StatusError{Status: 400, Body: "run_id, seq, type and data are required"}
		}
		if slices.IndexFunc(st.Events, func(e devEvent) bool { return e.RunID == in.RunID && e.Seq == in.Seq }) >= 0 {
			return nil, &StatusError{Status: 409, Body: `{"error":"seq_taken"}`}
		}
		st.Events = append(st.Events, devEvent{in, time.Now().UTC()})
		out = map[string]bool{"ok": true}
	case route == "GET /api/asks":
		out = map[string]any{"asks": append([]Ask{}, st.Asks...)}
	case route == "PUT /api/asks":
		var in Ask
		if err := json.Unmarshal(body, &in); err != nil || in.RunID == "" || in.WaitSeq < 1 || in.AgentID < 1 {
			return nil, &StatusError{Status: 400, Body: "run_id, wait_seq and agent_id are required"}
		}
		if !slices.ContainsFunc(st.Asks, func(a Ask) bool { return a.RunID == in.RunID && a.WaitSeq == in.WaitSeq }) {
			st.Asks = append(st.Asks, in)
		}
		out = map[string]bool{"ok": true}
	case route == "GET /api/agents":
		out = map[string]any{"agents": append([]Agent{}, st.Agents...)}
	case method == "POST" && agentSessionPath.MatchString(u.Path):
		id, _ := strconv.ParseInt(agentSessionPath.FindStringSubmatch(u.Path)[1], 10, 64)
		var in struct {
			Session string `json:"session_id"`
		}
		json.Unmarshal(body, &in)
		i := slices.IndexFunc(st.Agents, func(a Agent) bool { return a.ID == id })
		switch {
		case i < 0:
			return nil, &StatusError{Status: 404, Body: "no such agent"}
		case in.Session == "":
			return nil, &StatusError{Status: 400, Body: "session_id is required"}
		case st.Agents[i].Session != "" && st.Agents[i].Session != in.Session:
			return nil, &StatusError{Status: 409, Body: "the agent has another session"}
		}
		st.Agents[i].Session = in.Session
		out = map[string]bool{"ok": true}
	case route == "GET /api/runs":
		out = map[string]any{"runs": deriveRuns(st.Events)}
	case route == "GET /api/interventions":
		since, err := time.Parse(time.RFC3339, u.Query().Get("since"))
		if err != nil {
			return nil, &StatusError{Status: 400, Body: "since must be an RFC3339 time"}
		}
		out = deriveInterventions(st, since, time.Now())
	default:
		return nil, &StatusError{Status: 404, Body: "no route " + route}
	}
	if err := d.save(st); err != nil {
		return nil, err
	}
	return json.Marshal(out)
}

// AddRequest records a request as the board or the inbox would. A start
// gets a new run id.
func (d *DevApp) AddRequest(kind, runID string, data any) (Request, error) {
	unlock, err := d.lock()
	if err != nil {
		return Request{}, err
	}
	defer unlock()
	st, err := d.load()
	if err != nil {
		return Request{}, err
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return Request{}, err
	}
	if kind == "start" {
		runID = NewRunID()
	}
	st.NextID++
	r := Request{ID: st.NextID, RunID: runID, Kind: kind, Data: raw, CreatedAt: time.Now().UTC()}
	st.Requests = append(st.Requests, devRequest{Request: r})
	return r, d.save(st)
}

// AddAgent records an agent and the request to create its session, as the
// New agent form would.
func (d *DevApp) AddAgent(a Agent, message string) (Agent, Request, error) {
	unlock, err := d.lock()
	if err != nil {
		return a, Request{}, err
	}
	st, err := d.load()
	if err == nil {
		a.ID = int64(len(st.Agents) + 1)
		st.Agents = append(st.Agents, a)
		err = d.save(st)
	}
	unlock()
	if err != nil {
		return a, Request{}, err
	}
	r, err := d.AddRequest("create_agent", "", map[string]any{"agent_id": a.ID, "message": message})
	return a, r, err
}

// AddIntervention records an intervention dev mode can't derive from
// events, such as a hand fix or a closed PR.
func (d *DevApp) AddIntervention(iv Intervention) error {
	return d.update(func(st *devState) { st.Interventions = append(st.Interventions, iv) })
}

// AddMerged records that a PR merged at a time.
func (d *DevApp) AddMerged(at time.Time) error {
	return d.update(func(st *devState) { st.Merged = append(st.Merged, at) })
}

func (d *DevApp) update(f func(*devState)) error {
	unlock, err := d.lock()
	if err != nil {
		return err
	}
	defer unlock()
	st, err := d.load()
	if err != nil {
		return err
	}
	f(&st)
	return d.save(st)
}

// NewRunID makes a run id: the time, then random hex. app/lib/api.ts makes
// them the same way.
func NewRunID() string {
	b := make([]byte, 3)
	rand.Read(b)
	return time.Now().UTC().Format("20060102-150405") + "-" + hex.EncodeToString(b)
}

// lock holds the file for one read-change-write: d.mu within this process,
// and a flock on Path.lock across processes.
func (d *DevApp) lock() (unlock func(), err error) {
	d.mu.Lock()
	if err := os.MkdirAll(filepath.Dir(d.Path), 0o755); err != nil {
		d.mu.Unlock()
		return nil, err
	}
	f, err := os.OpenFile(d.Path+".lock", os.O_CREATE|os.O_RDWR, 0o644)
	if err == nil {
		if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
			f.Close()
		}
	}
	if err != nil {
		d.mu.Unlock()
		return nil, err
	}
	return func() { f.Close(); d.mu.Unlock() }, nil
}

func (d *DevApp) load() (devState, error) {
	var st devState
	b, err := os.ReadFile(d.Path)
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	return st, json.Unmarshal(b, &st)
}

func (d *DevApp) save(st devState) error {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(d.Path), 0o755); err != nil {
		return err
	}
	tmp := d.Path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, d.Path)
}

// deriveRuns folds events, in the order they were stored, into one line per
// run, as GET /api/runs does.
func deriveRuns(events []devEvent) []Run {
	runs := []Run{}
	at := map[string]int{}
	for _, row := range events {
		var ev runner.Event
		if json.Unmarshal(row.Data, &ev) != nil {
			continue
		}
		i, ok := at[row.RunID]
		if !ok {
			i = len(runs)
			at[row.RunID] = i
			runs = append(runs, Run{ID: row.RunID})
		}
		r := &runs[i]
		r.Status, r.WaitSeq = "running", 0
		switch ev.Type {
		case runner.RunStarted:
			r.Recipe, r.Task, r.Effort = ev.Recipe, ev.Task, ev.Effort
		case runner.StateEntered:
			r.State, r.Reason = ev.State, ev.Reason
		case runner.Waiting:
			r.Status, r.WaitSeq, r.Reason = "waiting", ev.Seq, ev.Reason
		case runner.TurnFinished:
			if ev.Result != nil && ev.Result.Fields["pr"] != "" {
				r.PR = ev.Result.Fields["pr"]
			}
		case runner.RunEnded:
			r.Status, r.Reason = ev.End, ev.Reason
		}
	}
	return runs
}

// stalledAfter is how long a run may go without an event before it counts as
// stalled.
const stalledAfter = 24 * time.Hour

// deriveInterventions stands in for GET /api/interventions: answers that
// weren't a lead's, stops and messages a person sent a turn's session,
// failed runs and runs stalled for a day, read from events, plus what was
// added with AddIntervention. Dev mode has no GitHub, so a succeeded run
// whose PR sat open for days never shows here.
func deriveInterventions(st devState, since, now time.Time) Interventions {
	ivs := []Intervention{}
	add := func(iv Intervention) {
		if !iv.At.Before(since) {
			ivs = append(ivs, iv)
		}
	}
	type last struct {
		at      time.Time
		ended   bool
		project string
		pr      string
	}
	runs := map[string]*last{}
	var order []string
	for _, row := range st.Events {
		var ev runner.Event
		if json.Unmarshal(row.Data, &ev) != nil {
			continue
		}
		r := runs[row.RunID]
		if r == nil {
			r = &last{}
			runs[row.RunID] = r
			order = append(order, row.RunID)
		}
		r.at = ev.Time
		if ev.Type == runner.RunStarted {
			r.project = ev.Effort
		}
		if ev.Result != nil && ev.Result.Fields["pr"] != "" {
			r.pr = ev.Result.Fields["pr"]
		}
		iv := Intervention{RunID: row.RunID, Project: r.project, At: ev.Time, PR: r.pr}
		switch ev.Type {
		case runner.TurnFinished:
			if ev.Result != nil && len(ev.Result.Interventions) > 0 {
				iv.Kind, iv.Detail = "interrupt", strings.Join(ev.Result.Interventions, "; ")
				add(iv)
			}
		case runner.Answered:
			if ev.By == "" {
				iv.Kind, iv.Detail = "answer", strings.TrimSpace(ev.Outcome+": "+ev.Note)
				add(iv)
			}
		case runner.RunEnded:
			r.ended = true
			switch {
			case ev.End == "cancelled" && strings.HasPrefix(ev.Reason, "stopped"):
				iv.Kind, iv.Detail = "interrupt", ev.Reason
				add(iv)
			case ev.End == "failed" || ev.End == "exhausted":
				iv.Kind, iv.Detail = "failed", ev.Reason
				add(iv)
			}
		}
	}
	for _, id := range order {
		r := runs[id]
		if !r.ended && now.Sub(r.at) >= stalledAfter {
			add(Intervention{Kind: "stalled", RunID: id, Project: r.project, At: r.at.Add(stalledAfter), PR: r.pr,
				Detail: "no progress for " + stalledAfter.String()})
		}
	}
	for _, iv := range st.Interventions {
		add(iv)
	}
	merged := 0
	for _, at := range st.Merged {
		if !at.Before(since) {
			merged++
		}
	}
	return Interventions{Since: since, Interventions: ivs, MergedPRs: merged}
}
