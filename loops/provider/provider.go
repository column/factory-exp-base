// Package provider defines how the runner talks to whatever carries out a
// turn, and holds the local providers: shell, claude and codex.
//
// The runner sees only the Provider interface and the data types here. A
// hand-off and a result are plain data plus artifact references, the
// workspace is named by repository, branch and commit, and a turn handle is
// opaque data the runner stores in the event log. So a provider can run its
// turns on this machine or on a remote worker.
package provider

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

// Workspace names the code a turn works on. A local provider maps it to a
// worktree; a remote one would check it out.
type Workspace struct {
	Repo   string `json:"repo"`
	Branch string `json:"branch"`
	Base   string `json:"base"`           // commit the run started from
	Head   string `json:"head,omitempty"` // branch head when the turn starts
}

// Handoff is everything a turn gets.
type Handoff struct {
	Run       string        `json:"run"`
	Turn      int           `json:"turn"`
	State     string        `json:"state"`
	Task      string        `json:"task"`
	Workspace Workspace     `json:"workspace"`
	Timeout   time.Duration `json:"timeout"`

	// Agent turns.
	Role     string      `json:"role,omitempty"`
	Prompt   string      `json:"prompt,omitempty"`   // the role's prompt
	Access   string      `json:"access,omitempty"`   // read or write
	Outcomes []string    `json:"outcomes,omitempty"` // allowed outcomes, stuck included
	Previous *Output     `json:"previous,omitempty"` // the previous actor's output
	Own      *Output     `json:"own,omitempty"`      // this role's last output
	Scripts  []ScriptRun `json:"scripts,omitempty"`  // scripts since this role last acted
	Note     string      `json:"note,omitempty"`     // the person's note after an answer
	NoteBy   string      `json:"note_by,omitempty"`  // who answered, when not the person
	Agent    AgentConfig `json:"agent,omitzero"`     // the role's session config; providers with sessions use it

	// Script turns. Previous is set for them too: the last actor's output.
	Command string `json:"command,omitempty"`
}

// AgentConfig is the agent a role's new session runs, as the JPow Sessions
// API takes it. A field left empty takes the platform's default.
type AgentConfig struct {
	Agent       string `json:"agent,omitempty"`    // claude-code or codex
	Provider    string `json:"provider,omitempty"` // the model's provider: openai, openrouter, fireworks or baseten
	Model       string `json:"model,omitempty"`
	EffortLevel string `json:"effort_level,omitempty"`
	FastMode    *bool  `json:"fast_mode,omitempty"`
}

// Output is what an actor reported at the end of a turn.
type Output struct {
	Turn    int               `json:"turn"`
	State   string            `json:"state"`
	Role    string            `json:"role"`
	Outcome string            `json:"outcome"`
	Note    string            `json:"note"`
	Fields  map[string]string `json:"fields,omitempty"` // extra string fields of the outcome, such as "pr"
}

// ScriptRun is a finished script turn as later actors see it.
type ScriptRun struct {
	Turn    int    `json:"turn"`
	State   string `json:"state"`
	Command string `json:"command"`
	Outcome string `json:"outcome"`
	Tail    string `json:"tail"` // last lines of output
	Log     string `json:"log"`  // artifact reference to the full log
}

// Handle identifies a started turn. The runner stores it in the event log and
// passes it back to Wait or Cancel, possibly from a later process.
type Handle struct {
	ID      string          `json:"id"`
	Session string          `json:"session,omitempty"` // when known at start
	URL     string          `json:"url,omitempty"`     // where a person can open the session, if anywhere
	Data    json.RawMessage `json:"data,omitempty"`    // provider-specific
}

type Status string

const (
	Completed Status = "completed" // the turn ran to its end; its outcome counts
	Failed    Status = "failed"    // infrastructure failure; may be retried
	Lost      Status = "lost"      // the provider can no longer see the turn
	TimedOut  Status = "timeout"   // set by the runner when it cancels a late turn
	Stopped   Status = "stopped"   // set by the runner when a person stops the run
)

// Result is how a turn ended.
type Result struct {
	Status  Status            `json:"status"`
	Outcome string            `json:"outcome,omitempty"`
	Note    string            `json:"note,omitempty"`
	Fields  map[string]string `json:"fields,omitempty"`  // extra string fields of the outcome
	Session string            `json:"session,omitempty"` // to resume this role later
	Head    string            `json:"head,omitempty"`    // branch head after the turn
	Tail    string            `json:"tail,omitempty"`    // last lines of a script's output
	Log     string            `json:"log,omitempty"`     // artifact reference to the full log
	Detail  string            `json:"detail,omitempty"`  // why a turn failed
	// Interventions are what people did in the turn's session besides the
	// hand-off, such as messages they sent it, one line each.
	Interventions []string `json:"interventions,omitempty"`
}

// ErrNoResume is returned by Resume when a provider has no sessions.
var ErrNoResume = errors.New("provider cannot resume sessions")

// Provider carries out turns.
type Provider interface {
	// Start begins a turn and returns without waiting for it.
	Start(ctx context.Context, in Handoff) (Handle, error)
	// Resume begins a turn that continues an earlier session of the role.
	Resume(ctx context.Context, session string, in Handoff) (Handle, error)
	// Wait blocks until the turn ends or ctx is done. It must work on a
	// handle from an earlier process, and return Lost for a turn it cannot
	// see. When ctx is done it returns ctx.Err() and the turn keeps running.
	Wait(ctx context.Context, h Handle) (Result, error)
	// Cancel stops the turn.
	Cancel(ctx context.Context, h Handle) error
}
