package conductor

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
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
	Retired    []string                   `json:"retired,omitempty"` // the names of retired projects
	Notes      []Note                     `json:"notes,omitempty"`
	Desk       int                        `json:"desk,omitempty"` // GET /api/desk's count
	// Interventions and merges seeded without their runs' events, which
	// GET /api/interventions lists beside the ones it derives. Tests add
	// them with AddIntervention and AddMerged.
	Interventions []Intervention `json:"interventions,omitempty"`
	Merged        []time.Time    `json:"merged,omitempty"`
}

var (
	appliedPath      = regexp.MustCompile(`^/api/requests/(\d+)/applied$`)
	agentSessionPath = regexp.MustCompile(`^/api/agents/(\d+)/session$`)
	notePath         = regexp.MustCompile(`^/api/notebook/(\d+)$`)
	noteScopePattern = regexp.MustCompile(`^(factory|project:.+|agent:\d+)$`)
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
	case route == "GET /api/requests" && u.Query().Get("pending") == "1":
		pending := []Request{}
		for _, r := range st.Requests {
			if r.AppliedAt == nil {
				pending = append(pending, r.Request)
			}
		}
		out = map[string]any{"requests": pending}
	case route == "GET /api/requests":
		recent := []devRequest{}
		for i := len(st.Requests) - 1; i >= 0 && len(recent) < 100; i-- {
			recent = append(recent, st.Requests[i])
		}
		out = map[string]any{"requests": recent}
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
	case route == "POST /api/asks/leave":
		var in struct {
			RunID   string `json:"run_id"`
			WaitSeq int    `json:"wait_seq"`
			Why     string `json:"why"`
		}
		if err := json.Unmarshal(body, &in); err != nil || in.RunID == "" || in.WaitSeq < 1 || in.Why == "" {
			return nil, &StatusError{Status: 400, Body: "run_id, wait_seq and why are required"}
		}
		i := slices.IndexFunc(st.Asks, func(a Ask) bool { return a.RunID == in.RunID && a.WaitSeq == in.WaitSeq })
		if i < 0 {
			return nil, &StatusError{Status: 404, Body: "no such question"}
		}
		now := time.Now().UTC()
		st.Asks[i].LeftAt, st.Asks[i].Why = &now, in.Why
		out = map[string]bool{"ok": true}
	case route == "GET /api/notebook":
		scope := u.Query().Get("scope")
		if scope != "" && !noteScopePattern.MatchString(scope) {
			return nil, &StatusError{Status: 400, Body: "bad scope"}
		}
		notes := []Note{}
		for _, n := range st.Notes {
			if scope == "" || n.Scope == scope {
				n.Body = ""
				notes = append(notes, n)
			}
		}
		out = map[string]any{"notes": notes}
	case method == "GET" && notePath.MatchString(u.Path):
		id, _ := strconv.ParseInt(notePath.FindStringSubmatch(u.Path)[1], 10, 64)
		i := slices.IndexFunc(st.Notes, func(n Note) bool { return n.ID == id })
		if i < 0 {
			return nil, &StatusError{Status: 404, Body: "no such document"}
		}
		out = st.Notes[i]
	case route == "PUT /api/notebook":
		// Writes by scope and name only, the way the conductor does.
		var in struct {
			Scope, Name string
			Body        json.RawMessage
			Base        *int `json:"base_version"`
		}
		if err := json.Unmarshal(body, &in); err != nil || !noteScopePattern.MatchString(in.Scope) || in.Name == "" || in.Body == nil {
			return nil, &StatusError{Status: 400, Body: "scope, name and body are required"}
		}
		var text string
		if json.Unmarshal(in.Body, &text) != nil {
			text = string(in.Body)
		}
		i := slices.IndexFunc(st.Notes, func(n Note) bool { return n.Scope == in.Scope && n.Name == in.Name })
		switch {
		case in.Base != nil && i < 0 && *in.Base != 0, in.Base != nil && i >= 0 && st.Notes[i].Version != *in.Base:
			return nil, &StatusError{Status: 409, Body: "the document changed since that version: read it again"}
		case i < 0:
			st.Notes = append(st.Notes, Note{ID: int64(len(st.Notes) + 1), Scope: in.Scope, Name: in.Name})
			i = len(st.Notes) - 1
		}
		st.Notes[i].Body = text
		st.Notes[i].Version++
		st.Notes[i].Updated = time.Now().UTC()
		out = map[string]any{"ok": true, "id": st.Notes[i].ID, "version": st.Notes[i].Version}
	case route == "GET /api/agents":
		// A retired project's agents are gone from the list, so none of
		// them gets a session or a question.
		agents := []Agent{}
		for _, a := range st.Agents {
			if a.Project == nil || !slices.Contains(st.Retired, a.Project.Name) {
				agents = append(agents, a)
			}
		}
		out = map[string]any{"agents": agents}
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
		case st.Agents[i].Project != nil && slices.Contains(st.Retired, st.Agents[i].Project.Name):
			return nil, &StatusError{Status: 409, Body: "the agent's project is retired"}
		case st.Agents[i].Session != "" && st.Agents[i].Session != in.Session:
			return nil, &StatusError{Status: 409, Body: "the agent has another session"}
		}
		st.Agents[i].Session = in.Session
		out = map[string]bool{"ok": true}
	case route == "GET /api/runs":
		out = map[string]any{"runs": deriveRuns(st.Events)}
	case route == "GET /api/tree":
		out = devTree(st)
	case route == "GET /api/desk":
		out = map[string]any{"items": []any{}, "count": st.Desk}
	case route == "GET /api/interventions":
		now := time.Now().UTC()
		if raw := u.Query().Get("until"); raw != "" {
			if now, err = time.Parse(time.RFC3339, raw); err != nil {
				return nil, &StatusError{Status: 400, Body: "until must be an RFC3339 time"}
			}
		}
		since := now.Add(-24 * time.Hour)
		if raw := u.Query().Get("since"); raw != "" {
			if since, err = time.Parse(time.RFC3339, raw); err != nil {
				return nil, &StatusError{Status: 400, Body: "since must be an RFC3339 time"}
			}
		}
		list, merged := deriveInterventions(st.Events, since, now)
		list, merged = withSeeded(st, list, merged, since, now)
		out = map[string]any{"since": since.UTC().Format(time.RFC3339Nano), "interventions": list, "merged_prs": merged}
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

// RetireProject retires a project by name, as DELETE /api/projects/:id
// would once its tasks have finished.
func (d *DevApp) RetireProject(name string) error {
	return d.update(func(st *devState) {
		if !slices.Contains(st.Retired, name) {
			st.Retired = append(st.Retired, name)
		}
	})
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
// devTree is GET /api/tree as the now doc reads it: each unretired project
// with a lead, its lead, and its tasks, newest first.
func devTree(st devState) map[string]any {
	link := "https://internalapps.column.com/factory-exp/"
	runs := deriveRuns(st.Events)
	var projects []map[string]any
	seen := map[string]bool{}
	for i := len(st.Agents) - 1; i >= 0; i-- {
		a := st.Agents[i]
		if a.Role != "lead" || a.Project == nil || seen[a.Project.Name] || slices.Contains(st.Retired, a.Project.Name) {
			continue
		}
		name := a.Project.Name
		seen[name] = true
		tasks := []treeTask{}
		for j := len(runs) - 1; j >= 0; j-- {
			if r := runs[j]; r.Effort == name {
				tasks = append(tasks, treeTask{RunID: r.ID, Name: r.Name, Link: link + "?task=" + url.QueryEscape(r.Name) + "&project=" + url.QueryEscape(name),
					Status: r.Status, State: r.State, PR: r.PR, Updated: r.Updated})
			}
		}
		projects = append(projects, map[string]any{
			"effort":  name,
			"project": map[string]string{"name": name, "link": link + "?project=" + url.QueryEscape(name)},
			"lead":    map[string]string{"name": name + " lead", "link": link + "?agent=" + strconv.FormatInt(a.ID, 10)},
			"tasks":   tasks,
		})
	}
	slices.SortFunc(projects, func(x, y map[string]any) int { return strings.Compare(x["effort"].(string), y["effort"].(string)) })
	return map[string]any{"projects": projects}
}

func deriveRuns(events []devEvent) []Run {
	runs := []Run{}
	at := map[string]int{}
	for _, row := range events {
		var ev struct {
			runner.Event
			Kind   string `json:"kind"`
			PR     string `json:"pr"`
			SHA    string `json:"sha"`
			Branch string `json:"branch"`
		}
		if row.Type == leadTold || row.Type == leadStalled || json.Unmarshal(row.Data, &ev) != nil {
			continue // a note on the run, not a step of it
		}
		i, ok := at[row.RunID]
		if !ok {
			i = len(runs)
			at[row.RunID] = i
			runs = append(runs, Run{ID: row.RunID})
		}
		r := &runs[i]
		if prCheckEvent(ev.Type) {
			// A PR that merged or closed ends the check only while it is the run's.
			mine := ev.PR == "" || ev.PR == r.PR
			switch {
			case mine && ev.Type == evPRMerged:
				r.PRState = "merged"
			case mine && ev.Kind == "closed_pr":
				r.PRState = "closed"
			case ev.Type == evBranchMerged:
				r.PRState, r.MergeSHA = "merged", ev.SHA
			}
			continue // doesn't move the run
		}
		r.Status, r.WaitSeq = "running", 0
		if !ev.Time.IsZero() {
			r.Updated = ev.Time.UTC().Format(time.RFC3339Nano)
		}
		switch ev.Type {
		case runner.RunStarted:
			r.Recipe, r.Task, r.Name, r.Effort = ev.Recipe, ev.Task, ev.Name, ev.Effort
			if ev.Workspace != nil {
				r.Repo, r.Branch = ev.Workspace.Repo, ev.Workspace.Branch
			}
		case runner.StateEntered:
			r.State, r.Reason = ev.State, ev.Reason
		case runner.Waiting:
			r.Status, r.WaitSeq, r.Reason = "waiting", ev.Seq, ev.Reason
		case runner.TurnStarted:
			r.Turn = &RunTurn{Turn: ev.Turn, State: ev.State, Role: ev.Role, Provider: ev.Provider, Command: ev.Command,
				Started: ev.Time.UTC().Format(time.RFC3339Nano), Status: "starting"}
		case runner.TurnHandle:
			if t := r.Turn; t != nil && t.Turn == ev.Turn {
				t.Status, t.Session = "running", ev.Session
				if ev.Handle != nil {
					t.Session, t.URL = cmp.Or(t.Session, ev.Handle.Session), ev.Handle.URL
				}
			}
		case runner.TurnFinished:
			if r.Turn != nil && r.Turn.Turn == ev.Turn {
				r.Turn = nil
			}
			if ev.Result != nil && ev.Result.Fields["pr"] != "" && ev.Result.Fields["pr"] != r.PR {
				r.PR, r.PRState = ev.Result.Fields["pr"], "" // a new PR, checked afresh
			}
		case runner.RunEnded:
			r.Status, r.Reason, r.Turn = ev.End, ev.Reason, nil
		}
	}
	return runs
}

// devIntervention is one entry of GET /api/interventions, as the app
// writes it; Intervention (mandate.go) is how the conductor reads it.
type devIntervention struct {
	Kind    string  `json:"kind"` // answer, interrupt, hand_fix, closed_pr, failed or stalled
	RunID   string  `json:"run_id"`
	Project *string `json:"project"`
	At      string  `json:"at"`
	PR      *string `json:"pr"`
	Detail  string  `json:"detail"`
}

// Stalls, as app/lib/api.ts has them.
const (
	stalledRun = 24 * time.Hour
	stalledPR  = 3 * 24 * time.Hour
)

// deriveInterventions lists the interventions since `since` and counts the
// PRs merged since, as GET /api/interventions does: see interventions in
// app/lib/api.ts.
func deriveInterventions(events []devEvent, since, now time.Time) ([]devIntervention, int) {
	type item struct {
		devIntervention
		at time.Time
	}
	var items []item
	merged, branchSHAs := 0, map[string]bool{} // an integrate task's merge is on its task too: one merge
	byRun := map[string][]devEvent{}
	var order []string
	for _, row := range events {
		if _, ok := byRun[row.RunID]; !ok {
			order = append(order, row.RunID)
		}
		byRun[row.RunID] = append(byRun[row.RunID], row)
	}
	for _, id := range order {
		rows := byRun[id]
		run := deriveRuns(rows)[0]
		var project *string
		var updated time.Time
		ended := false
		state := ""
		add := func(kind string, at time.Time, detail, pr string) {
			if at.Before(since) || at.After(now) {
				return
			}
			items = append(items, item{devIntervention{kind, id, project, at.UTC().Format(time.RFC3339Nano), optional(pr), oneLine(detail)}, at})
		}
		for _, row := range rows {
			var ev struct {
				runner.Event
				Kind   string `json:"kind"`
				PR     string `json:"pr"`
				Detail string `json:"detail"`
				SHA    string `json:"sha"`
			}
			if json.Unmarshal(row.Data, &ev) != nil {
				continue
			}
			if !prCheckEvent(ev.Type) && row.Type != leadTold && row.Type != leadStalled && !ev.Time.IsZero() {
				updated = ev.Time
			}
			switch ev.Type {
			case runner.RunStarted:
				project = optional(ev.Effort)
			case runner.StateEntered:
				state = ev.State
			case runner.Answered:
				if ev.By != "lead" {
					detail := "answered " + cmp.Or(ev.State, state) + " with " + ev.Outcome
					if ev.Note != "" {
						detail += ": " + ev.Note
					}
					add("answer", ev.Time, detail, run.PR)
				}
			case runner.TurnFinished:
				if ev.Result != nil && len(ev.Result.Interventions) > 0 {
					people := ev.Result.Interventions
					detail := fmt.Sprintf("in turn %d (%s): %s", ev.Turn, cmp.Or(ev.State, state), people[0])
					if len(people) > 1 {
						detail += fmt.Sprintf(" (+%d more)", len(people)-1)
					}
					add("interrupt", ev.Time, detail, run.PR)
				}
			case runner.RunEnded:
				ended = true
				switch {
				case ev.End == "cancelled" && ev.Reason != "" && !strings.HasPrefix(ev.Reason, leadStop):
					add("interrupt", ev.Time, ev.Reason, run.PR)
				case ev.End == "failed" || ev.End == "exhausted":
					add("failed", ev.Time, strings.TrimSuffix(ev.End+": "+ev.Reason, ": "), run.PR)
				}
			case evIntervention:
				if ev.Kind == "hand_fix" || ev.Kind == "closed_pr" {
					add(ev.Kind, ev.Time, cmp.Or(ev.Detail, ev.Kind), cmp.Or(ev.PR, run.PR))
				}
			case evPRMerged, evBranchMerged:
				if !ev.Time.Before(since) && !ev.Time.After(now) && !branchSHAs[ev.SHA] {
					merged++
				}
				if ev.Type == evBranchMerged {
					branchSHAs[ev.SHA] = true
				}
			}
		}
		if updated.IsZero() {
			continue
		}
		var at time.Time
		var detail string
		last := updated.UTC().Format(time.RFC3339Nano)
		switch {
		case !ended && now.Sub(updated) >= stalledRun:
			status := "running"
			if run.Status == "waiting" {
				status = "waiting"
			}
			at, detail = updated.Add(stalledRun), status+" in "+run.State+" with no event since "+last
		case run.Status == "succeeded" && run.PR != "" && run.PRState == "" && now.Sub(updated) >= stalledPR:
			at, detail = updated.Add(stalledPR), "succeeded "+last+"; its PR is still open"
		default:
			continue
		}
		items = append(items, item{devIntervention{"stalled", id, project, at.UTC().Format(time.RFC3339Nano), optional(run.PR), oneLine(detail)}, at})
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].at.Before(items[j].at) })
	out := make([]devIntervention, len(items))
	for i, it := range items {
		out[i] = it.devIntervention
	}
	return out, merged
}

// withSeeded adds what AddIntervention and AddMerged seeded, within since
// and now, to the derived interventions and merge count, sorted by time.
func withSeeded(st devState, list []devIntervention, merged int, since, now time.Time) ([]devIntervention, int) {
	in := func(at time.Time) bool { return !at.Before(since) && !at.After(now) }
	for _, iv := range st.Interventions {
		if in(iv.At) {
			list = append(list, devIntervention{iv.Kind, iv.RunID, optional(iv.Project), iv.At.UTC().Format(time.RFC3339Nano), optional(iv.PR), oneLine(iv.Detail)})
		}
	}
	for _, at := range st.Merged {
		if in(at) {
			merged++
		}
	}
	at := func(iv devIntervention) time.Time { t, _ := time.Parse(time.RFC3339Nano, iv.At); return t }
	sort.SliceStable(list, func(i, j int) bool { return at(list[i]).Before(at(list[j])) })
	return list, merged
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// oneLine folds whitespace and cuts s to 200 characters.
func oneLine(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > 200 {
		s = string(r[:199]) + "…"
	}
	return s
}
