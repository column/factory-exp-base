// Package conductor advances a person's factory runs. Each tick applies the
// requests people made in the factory app, posts the person's recipes to the
// app, and drives every open run for a few seconds, keeping every run's event
// log in the app.
package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"factory/loops/runner"
)

// Do sends one request to the factory app and returns the response body. A
// response the app refused is a *StatusError.
type Do func(ctx context.Context, method, path string, body []byte) ([]byte, error)

// ErrApp marks a failure to reach the factory app or to read its answer. A
// request that fails with it, or with a *StatusError, stays pending.
var ErrApp = errors.New("factory app")

// StatusError is a response outside 2xx.
type StatusError struct {
	Status int
	Body   string
}

func (e *StatusError) Error() string {
	return fmt.Sprintf("HTTP %d: %s", e.Status, e.Body)
}

// App is the factory app's API as the conductor uses it.
type App struct{ Do Do }

// Request is a start, answer, stop, create_agent or decide that a person
// asked for in the app. A decide has no run.
type Request struct {
	ID        int64           `json:"id"`
	RunID     string          `json:"run_id"`
	Kind      string          `json:"kind"` // start, answer, stop, create_agent or decide
	Data      json.RawMessage `json:"data"`
	CreatedAt time.Time       `json:"created_at"`
}

// RecipeInfo is a recipe as the app draws it and offers it.
type RecipeInfo struct {
	Name        string      `json:"name"`
	Description string      `json:"description,omitempty"`
	Start       string      `json:"start"`
	Escalate    string      `json:"escalate,omitempty"`
	States      []StateInfo `json:"states"`
	Roles       []RoleInfo  `json:"roles,omitempty"`
}

// RoleInfo is one of a recipe's roles, as the app shows it.
type RoleInfo struct {
	Name     string `json:"name"`
	Provider string `json:"provider,omitempty"`
	Access   string `json:"access,omitempty"`
	// The session's agent config, when the role sets it (jpow roles only).
	Agent         string `json:"agent,omitempty"`
	Model         string `json:"model,omitempty"`
	Effort        string `json:"effort,omitempty"`
	ModelProvider string `json:"model_provider,omitempty"`
	Fast          *bool  `json:"fast,omitempty"`
}

// StateInfo is one state of a recipe's graph.
type StateInfo struct {
	Name  string            `json:"name"`
	Kind  string            `json:"kind"` // agent, script, human or final
	Max   int               `json:"max,omitempty"`
	Final string            `json:"final,omitempty"` // how a final state ends the run
	On    map[string]string `json:"on,omitempty"`    // outcome to the next state
	Actor string            `json:"actor,omitempty"` // the role that takes an agent state's turns
}

// Heartbeat is a tick's or a watcher's report that the conductor is alive.
type Heartbeat struct {
	Source     string `json:"source"` // tick or watch
	DurationMS int64  `json:"duration_ms"`
	IntervalS  int    `json:"interval_s"` // the next one is due within this
	Error      string `json:"error,omitempty"`
}

// Run is a run as the app derives it from its events.
type Run struct {
	ID      string `json:"run_id"`
	Recipe  string `json:"recipe"`
	Task    string `json:"task"`
	Name    string `json:"name,omitempty"`   // the task's short name, unique in its project
	Effort  string `json:"effort,omitempty"` // its project's name
	Status  string `json:"status"`           // running, waiting, or how it ended
	State   string `json:"state"`
	Reason  string `json:"reason,omitempty"`
	PR      string `json:"pr,omitempty"`
	PRState string `json:"pr_state,omitempty"` // merged or closed, once the PR check saw it
	// Repo and Branch are the task's workspace, and MergeSHA the merge
	// commit auto-merge made of the branch, with no PR (branchmerge.go).
	Repo     string `json:"repo,omitempty"`
	Branch   string `json:"branch,omitempty"`
	MergeSHA string `json:"merge_sha,omitempty"`
	WaitSeq  int    `json:"wait_seq,omitempty"`   // the waiting event's seq, when waiting
	Updated  string `json:"updated_at,omitempty"` // its last event's time, RFC 3339
	// Turn is the turn running now, if any.
	Turn *RunTurn `json:"turn,omitempty"`
}

// RunTurn is a run's turn as the app folds it.
type RunTurn struct {
	Turn     int    `json:"turn"`
	State    string `json:"state"`
	Role     string `json:"role,omitempty"` // none for a script
	Provider string `json:"provider"`
	Command  string `json:"command,omitempty"` // a script's
	Session  string `json:"session,omitempty"`
	URL      string `json:"url,omitempty"`
	Started  string `json:"started_at"` // RFC 3339
	Status   string `json:"status"`     // starting, then running once its handle is logged
}

// eventRow is an event as the app stores it: data is the whole runner.Event.
type eventRow struct {
	RunID string          `json:"run_id"`
	Seq   int             `json:"seq"`
	Type  string          `json:"type"`
	Data  json.RawMessage `json:"data"`
}

func (a App) call(ctx context.Context, method, path string, in, out any) error {
	var body []byte
	if in != nil {
		var err error
		if body, err = json.Marshal(in); err != nil {
			return err
		}
	}
	resp, err := a.Do(ctx, method, path, body)
	if err != nil {
		return fmt.Errorf("%w: %s %s: %w", ErrApp, method, path, err)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(resp, out); err != nil {
		return fmt.Errorf("%w: %s %s: %w", ErrApp, method, path, err)
	}
	return nil
}

// Requests returns the person's requests not yet applied, oldest first.
func (a App) Requests(ctx context.Context) ([]Request, error) {
	var out struct{ Requests []Request }
	err := a.call(ctx, "GET", "/api/requests?pending=1", nil, &out)
	return out.Requests, err
}

// AppliedRequest is a request as the app lists its recent ones: with when
// it was applied, and why it couldn't apply, if it couldn't.
type AppliedRequest struct {
	Request
	AppliedAt *time.Time `json:"applied_at,omitempty"`
	Error     string     `json:"error,omitempty"`
}

// RecentRequests returns the person's latest requests, applied or not,
// newest first.
func (a App) RecentRequests(ctx context.Context) ([]AppliedRequest, error) {
	var out struct{ Requests []AppliedRequest }
	err := a.call(ctx, "GET", "/api/requests", nil, &out)
	return out.Requests, err
}

// Applied marks a request applied. A non-empty failure says why it could
// never apply.
func (a App) Applied(ctx context.Context, id int64, failure string) error {
	return a.call(ctx, "POST", "/api/requests/"+strconv.FormatInt(id, 10)+"/applied", map[string]string{"error": failure}, nil)
}

// PutRecipes replaces the person's recipe list in the app, and the agent
// roles in their repo.
func (a App) PutRecipes(ctx context.Context, recipes []RecipeInfo, roles []string) error {
	return a.call(ctx, "PUT", "/api/recipes", map[string]any{"recipes": recipes, "roles": roles}, nil)
}

// Agent is a long-lived JPow session the person started from the app.
type Agent struct {
	ID      int64  `json:"id"`
	Role    string `json:"role"`
	Session string `json:"session_id"`
	Project *struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	} `json:"project"`
}

// Agents returns the person's agents.
func (a App) Agents(ctx context.Context) ([]Agent, error) {
	var out struct{ Agents []Agent }
	err := a.call(ctx, "GET", "/api/agents", nil, &out)
	return out.Agents, err
}

// Ask is a question the conductor put to a project's lead: a run's wait.
// LeftAt and Why are set when the lead left it for the person.
type Ask struct {
	RunID   string     `json:"run_id"`
	WaitSeq int        `json:"wait_seq"`
	AgentID int64      `json:"agent_id"`
	LeftAt  *time.Time `json:"left_at,omitempty"`
	Why     string     `json:"why,omitempty"`
}

// Asks returns the questions put to leads.
func (a App) Asks(ctx context.Context) ([]Ask, error) {
	var out struct{ Asks []Ask }
	err := a.call(ctx, "GET", "/api/asks", nil, &out)
	return out.Asks, err
}

// AddAsk records that a lead was asked about a wait.
func (a App) AddAsk(ctx context.Context, ask Ask) error {
	return a.call(ctx, "PUT", "/api/asks", ask, nil)
}

// Note is a notebook document. Notes lists them without their bodies.
type Note struct {
	ID      int64     `json:"id"`
	Scope   string    `json:"scope"`
	Name    string    `json:"name"`
	Version int       `json:"version"`
	Body    string    `json:"body,omitempty"`
	Updated time.Time `json:"updated_at,omitzero"`
}

// Notes lists the documents in a notebook scope.
func (a App) Notes(ctx context.Context, scope string) ([]Note, error) {
	var out struct{ Notes []Note }
	err := a.call(ctx, "GET", "/api/notebook?scope="+url.QueryEscape(scope), nil, &out)
	return out.Notes, err
}

// Note reads a document with its body.
func (a App) Note(ctx context.Context, id int64) (Note, error) {
	var n Note
	err := a.call(ctx, "GET", "/api/notebook/"+strconv.FormatInt(id, 10), nil, &n)
	return n, err
}

// PutJSONNote writes a JSON document by scope and name, on top of version
// base: 0 only makes one, and a write on top of a version the caller hasn't
// read fails with a 409.
func (a App) PutJSONNote(ctx context.Context, scope, name, body string, base int) error {
	return a.call(ctx, "PUT", "/api/notebook", map[string]any{"scope": scope, "name": name, "format": "json", "body": body, "base_version": base}, nil)
}

// SetAgentSession records the session created for an agent.
func (a App) SetAgentSession(ctx context.Context, id int64, session string) error {
	return a.call(ctx, "POST", "/api/agents/"+strconv.FormatInt(id, 10)+"/session", map[string]string{"session_id": session}, nil)
}

// Beat records a heartbeat.
func (a App) Beat(ctx context.Context, hb Heartbeat) error {
	return a.call(ctx, "PUT", "/api/heartbeat", hb, nil)
}

// Runs returns the person's runs.
func (a App) Runs(ctx context.Context) ([]Run, error) {
	var out struct{ Runs []Run }
	err := a.call(ctx, "GET", "/api/runs", nil, &out)
	return out.Runs, err
}

// Events returns a run's events in seq order.
func (a App) Events(ctx context.Context, run string) ([]runner.Event, error) {
	rows, err := a.eventRows(ctx, run)
	if err != nil {
		return nil, err
	}
	events := make([]runner.Event, len(rows))
	for i, row := range rows {
		if err := json.Unmarshal(row.Data, &events[i]); err != nil {
			return nil, fmt.Errorf("run %s event %d: %w", run, row.Seq, err)
		}
	}
	return events, nil
}

// eventRows returns a run's events as the app stores them.
func (a App) eventRows(ctx context.Context, run string) ([]eventRow, error) {
	var out struct{ Events []eventRow }
	err := a.call(ctx, "GET", "/api/events?run="+url.QueryEscape(run), nil, &out)
	return out.Events, err
}

// Append adds one event. The app keeps each owner's (run, seq) unique, so a
// seq another writer already took fails with runner.ErrSeqTaken.
func (a App) Append(ctx context.Context, run string, ev runner.Event) error {
	data, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	return a.appendRow(ctx, eventRow{RunID: run, Seq: ev.Seq, Type: ev.Type, Data: data})
}

// appendRow adds one event as the app stores it, as Append does.
func (a App) appendRow(ctx context.Context, row eventRow) error {
	err := a.call(ctx, "POST", "/api/events", row, nil)
	if se := (*StatusError)(nil); errors.As(err, &se) && se.Status == 409 {
		return fmt.Errorf("run %s event %d: %w", row.RunID, row.Seq, runner.ErrSeqTaken)
	}
	return err
}

// appendTimeout bounds one append. Appends do not take the drive's context:
// a turn logged as started must also get its handle logged.
const appendTimeout = 30 * time.Second

// AppStore is one run's runner.Store: its events in the app, and its turn
// artifacts in the run's local directory, next to the turn files the
// providers write. It takes no lock: the app's unique (owner, run, seq)
// stops a second writer.
type AppStore struct {
	App App
	Run string
	Dir string // the run's local directory
}

func (s AppStore) Open(ctx context.Context) (runner.Log, []runner.Event, error) {
	events, err := s.Events(ctx)
	if err != nil {
		return nil, nil, err
	}
	return appLog{s}, events, nil
}

func (s AppStore) Events(ctx context.Context) ([]runner.Event, error) {
	return s.App.Events(ctx, s.Run)
}

type appLog struct{ AppStore }

func (l appLog) Append(ev runner.Event) error {
	ctx, cancel := context.WithTimeout(context.Background(), appendTimeout)
	defer cancel()
	return l.App.Append(ctx, l.Run, ev)
}

func (l appLog) SaveTurn(turn int, name string, data []byte) error {
	dir := filepath.Join(l.Dir, "turns", strconv.Itoa(turn))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, name), data, 0o644)
}

func (appLog) Close() error { return nil }
