package runner

import "factory/loops/provider"

type phase int

const (
	phEnter   phase = iota // the run started; enter the start state
	phReady                // in a state with no turn running
	phTurn                 // a turn is running
	phDone                 // a turn finished or a person answered; pick what follows
	phWaiting              // waiting on a person
	phEnded
)

const (
	kindActor  = "actor"
	kindScript = "script"
	kindHuman  = "human"
)

// entry is a finished turn or a person's answer.
type entry struct {
	Turn    int
	State   string
	Role    string
	Kind    string
	Resumed bool
	Infra   bool   // the turn never started, for infrastructure reasons
	By      string // who answered, for an answer given on the person's behalf
	Result  provider.Result
}

type session struct{ provider, id string }

// state is what replaying the event log yields.
type state struct {
	task     string
	ws       provider.Workspace
	cur      string
	phase    phase
	reason   string         // why the current state was entered
	entries  map[string]int // entries per state since the start or the last answer
	turns    int            // turns since the start or the last answer
	lastTurn int
	pending  *Event // a started turn with no result yet
	history  []entry
	sessions map[string]session // by role
	end      string
}

func newState() *state {
	return &state{entries: map[string]int{}, sessions: map[string]session{}}
}

func (s *state) apply(ev Event) {
	switch ev.Type {
	case RunStarted:
		s.task, s.ws, s.phase = ev.Task, *ev.Workspace, phEnter
		s.ws.Head = s.ws.Base
	case StateEntered:
		s.cur, s.reason, s.phase = ev.State, ev.Reason, phReady
		s.entries[ev.State]++
	case TurnStarted:
		e := ev
		s.pending, s.lastTurn, s.phase = &e, ev.Turn, phTurn
		s.turns++
	case TurnHandle:
		if t := s.pending; t != nil && t.Turn == ev.Turn {
			t.Handle, t.Session, t.Resumed = ev.Handle, ev.Session, ev.Resumed
		}
	case TurnRetry:
		if t := s.pending; t != nil && t.Turn == ev.Turn {
			t.Attempt, t.Error, t.RetryAt = ev.Attempt, ev.Error, ev.RetryAt
		}
	case TurnFinished:
		t := s.pending
		s.pending, s.phase = nil, phDone
		kind := kindScript
		if t.Role != "" {
			kind = kindActor
		}
		s.history = append(s.history, entry{Turn: t.Turn, State: t.State, Role: t.Role, Kind: kind, Resumed: t.Resumed, Infra: ev.Infra, Result: *ev.Result})
		if r := ev.Result; t.Role != "" {
			if r.Session != "" && r.Status == provider.Completed {
				s.sessions[t.Role] = session{t.Provider, r.Session}
			} else if t.Resumed && r.Status == provider.Failed {
				delete(s.sessions, t.Role)
			}
		}
		if ev.Result.Head != "" {
			s.ws.Head = ev.Result.Head
		}
	case Waiting:
		s.phase = phWaiting
	case Answered:
		s.history = append(s.history, entry{State: ev.State, Kind: kindHuman, By: ev.By,
			Result: provider.Result{Status: provider.Completed, Outcome: ev.Outcome, Note: ev.Note}})
		clear(s.entries)
		s.turns, s.phase = 0, phDone
	case RunEnded:
		s.end, s.phase = ev.End, phEnded
	}
}

// failures counts the failed attempts at the end of the history in a state,
// not counting failed resumes, which start fresh at once.
func (s *state) failures(state string) int {
	n := 0
	for i := len(s.history) - 1; i >= 0; i-- {
		e := s.history[i]
		if e.State != state || e.Result.Status != provider.Failed {
			break
		}
		if !e.Resumed {
			n++
		}
	}
	return n
}
