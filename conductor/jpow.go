package conductor

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"factory/loops/provider"
)

// Sessions is the JPow Sessions API, reached through internalappsproxy-client
// on the conductor's box, which acts as the person who owns the conductor.
// Every session it creates is theirs, and they see it in Home.
type Sessions struct{ Do Do }

// SessionsAPI calls the Sessions API through the proxy client.
func SessionsAPI(run Exec) Sessions {
	return Sessions{Do: Resource("remoteagentapi", run)}
}

// SessionEvent is one event of a session, as the API lists it.
type SessionEvent struct {
	ID           string `json:"event_id"`
	CreatedAtNS  int64  `json:"created_at_ns,omitempty"`
	Type         string `json:"type"`
	Text         string `json:"text,omitempty"`
	Title        string `json:"title,omitempty"`  // a tool call's
	Status       string `json:"status,omitempty"` // a tool call's
	StopReason   string `json:"stop_reason,omitempty"`
	CancelReason string `json:"cancel_reason,omitempty"`
}

// The session statuses this file reads. A session is active while a turn
// runs and idle between turns.
const sessionClosed = "closed"

// sessionTimeout bounds creating a session and sending it a message, which
// can take minutes while the session's box starts. It is the proxy client's
// own timeout.
const sessionTimeout = 5 * time.Minute

func (s Sessions) call(ctx context.Context, method, path string, in, out any) error {
	var body []byte
	if in != nil {
		var err error
		if body, err = json.Marshal(in); err != nil {
			return err
		}
	}
	resp, err := s.Do(ctx, method, "/api/sessions"+path, body)
	if se := (*StatusError)(nil); errors.As(err, &se) {
		// Not the factory app's: a request that fails on it can't be
		// retried by leaving it pending.
		return &SessionsError{Status: se.Status, Msg: fmt.Sprintf("%s %s: %s", method, path, se.Body)}
	}
	if err != nil {
		return fmt.Errorf("sessions API: %s %s: %w", method, path, err)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(resp, out); err != nil {
		return fmt.Errorf("sessions API: %s %s: %w", method, path, err)
	}
	return nil
}

// SessionsError is a response from the Sessions API outside 2xx.
type SessionsError struct {
	Status int
	Msg    string
}

func (e *SessionsError) Error() string {
	return fmt.Sprintf("sessions API: HTTP %d: %s", e.Status, e.Msg)
}

// sessionStatus is the HTTP status of a Sessions API error, or 0.
func sessionStatus(err error) int {
	var se *SessionsError
	if errors.As(err, &se) {
		return se.Status
	}
	return 0
}

// Create starts an empty session running the agent config's agent. The
// fields it leaves empty, or all of them, take the platform's defaults.
func (s Sessions) Create(ctx context.Context, config provider.AgentConfig) (string, error) {
	var in struct {
		AgentConfig *provider.AgentConfig `json:"agent_config,omitempty"`
	}
	if config != (provider.AgentConfig{}) {
		in.AgentConfig = &config
	}
	var out struct {
		Session struct {
			ID string `json:"session_id"`
		} `json:"session"`
	}
	if err := s.call(ctx, "POST", "", in, &out); err != nil {
		return "", err
	}
	if out.Session.ID == "" {
		return "", errors.New("sessions API: created a session with no id")
	}
	return out.Session.ID, nil
}

// Send starts a turn with a message. A session that is running a turn
// refuses it with a 409.
func (s Sessions) Send(ctx context.Context, id, message string) error {
	return s.call(ctx, "POST", "/"+url.PathEscape(id)+"/messages", map[string]string{"message": message}, nil)
}

// Status returns the session's status: initializing, idle, active or closed.
func (s Sessions) Status(ctx context.Context, id string) (string, error) {
	var out struct{ Status string }
	err := s.call(ctx, "GET", "/"+url.PathEscape(id), nil, &out)
	return out.Status, err
}

// Abort cancels the running turn, if any.
func (s Sessions) Abort(ctx context.Context, id string) error {
	return s.call(ctx, "POST", "/"+url.PathEscape(id)+"/abort", nil, nil)
}

const eventPage = 100

// Events returns a page of the session's events, oldest first, after the
// event with id after (from the start when empty), and whether there may be
// more.
func (s Sessions) Events(ctx context.Context, id, after string) ([]SessionEvent, bool, error) {
	q := url.Values{"order": {"asc"}, "limit": {fmt.Sprint(eventPage)}}
	if after != "" {
		q.Set("cursor", eventCursor(id, after))
	}
	var out struct {
		Events []SessionEvent `json:"events"`
		Next   string         `json:"next_cursor"`
	}
	err := s.call(ctx, "GET", "/"+url.PathEscape(id)+"/events?"+q.Encode(), nil, &out)
	return out.Events, out.Next != "", err
}

// Before returns a page of the session's events, newest first, before the
// event with id before (from the newest when empty), and whether there may
// be more. The API's desc page is the newest events but lists them oldest
// first, so its last event isn't the page's oldest: read from it as the
// cursor, a caller would step back one event a call.
func (s Sessions) Before(ctx context.Context, id, before string) ([]SessionEvent, bool, error) {
	q := url.Values{"order": {"desc"}, "limit": {fmt.Sprint(eventPage)}}
	if before != "" {
		q.Set("cursor", eventCursor(id, before))
	}
	var out struct {
		Events []SessionEvent `json:"events"`
		Next   string         `json:"next_cursor"`
	}
	err := s.call(ctx, "GET", "/"+url.PathEscape(id)+"/events?"+q.Encode(), nil, &out)
	if ev := out.Events; len(ev) > 1 && ev[0].CreatedAtNS < ev[len(ev)-1].CreatedAtNS {
		slices.Reverse(ev)
	}
	return out.Events, out.Next != "", err
}

// eventCursor makes the API's page cursor for "past this event", in the
// order asked for. The API hands these out as next_cursor; making one lets a
// later process read on from an event it saw.
func eventCursor(session, event string) string {
	b, _ := json.Marshal(struct {
		Session string `json:"session_id"`
		Event   string `json:"event_id"`
	}{session, event})
	return base64.RawURLEncoding.EncodeToString(b)
}

// HomeURL is where a person opens a session: Home is the one app that acts
// as them on JPow.
func HomeURL(session string) string {
	return "https://internalapps.column.com/home/jpow/sessions/" + url.PathEscape(session)
}

// markerPrefix starts the first line of every hand-off the factory sends,
// so the provider can tell its own messages from a person's.
const markerPrefix = "factory-turn: "

// JPow runs agent turns as JPow sessions owned by the person: Start creates
// a session with the role's agent config and sends it the hand-off, Resume sends the hand-off to the
// role's session from an earlier turn, and Wait reads the session's events
// until the hand-off's turn completes. The agent ends its reply with one
// JSON line holding its outcome.
//
// A turn counts only the turn the provider started. Any other message in
// the session since the factory's last turn there, such as the person
// talking to the agent in Home, is reported in the result's Interventions.
type JPow struct {
	API    Sessions
	Person string            // whose factory it is, as hand-offs name them
	Vars   map[string]string // more of a role's prompt to fill in: {revert_window} for the mandate, {vibe_repos} for builders
	// VibeRepos are the repos where a recipe may have the factory's bot
	// open the PR instead of the agent: factory.yaml's vibe_repos, or none
	// when pr_author is person (Config.BotPRRepos).
	VibeRepos []string
	// BranchRepos are the repos whose tasks open no PR (Config.BranchRepos).
	BranchRepos []string
	Poll        time.Duration // between reads of a session's events in Wait; default 2s

	mu    sync.Mutex
	scans map[string]*scan // by handle id: how far Wait has read, kept between passes
}

// SetConfig fills in the hand-offs' vibe repos and revert window from
// factory.yaml. Each pass calls it, while earlier passes' starts may still
// be sending.
func (j *JPow) SetConfig(cfg Config) {
	vibe := cmp.Or(strings.Join(cfg.VibeRepos, ", "), "no repo")
	botPR := cmp.Or(strings.Join(cfg.BotPRRepos(), ", "), "no repo")
	vars := map[string]string{"revert_window": RevertWindowText(cfg), "vibe_repos": vibe,
		"bot_pr_repos": botPR, "branch_repos": cmp.Or(strings.Join(cfg.BranchRepos(), ", "), "no repo"),
		"bot_repos": vibe} // the old name, in recipes from before vibe_repos
	j.mu.Lock()
	j.Vars, j.VibeRepos, j.BranchRepos = vars, cfg.BotPRRepos(), cfg.BranchRepos()
	j.mu.Unlock()
}

// jpowTurn is a jpow handle's data.
type jpowTurn struct {
	Session  string   `json:"session"`
	Marker   string   `json:"marker"`          // the hand-off's first line
	Since    string   `json:"since,omitempty"` // read the session's events after this one
	Outcomes []string `json:"outcomes"`
}

var _ provider.Provider = (*JPow)(nil)

func (j *JPow) Start(ctx context.Context, in provider.Handoff) (provider.Handle, error) {
	sctx, cancel := context.WithTimeout(ctx, sessionTimeout)
	defer cancel()
	id, err := j.API.Create(sctx, in.Agent)
	if err != nil {
		return provider.Handle{}, fmt.Errorf("create a session: %w", timedOut(sctx, err))
	}
	h, err := j.send(sctx, id, "", in)
	return h, timedOut(sctx, err)
}

// timedOut adds the deadline to an error a call met once ctx ran out, which
// the proxy client reports only as being killed, so Transient sees it.
func timedOut(ctx context.Context, err error) error {
	if err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) && !errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%w (%w)", err, ctx.Err())
	}
	return err
}

// Resume sends the hand-off to the role's earlier session, which keeps the
// agent config it was created with. It fails when
// the session has closed or is busy, and the runner then starts a fresh one.
func (j *JPow) Resume(ctx context.Context, session string, in provider.Handoff) (provider.Handle, error) {
	sctx, cancel := context.WithTimeout(ctx, sessionTimeout)
	defer cancel()
	status, err := j.API.Status(sctx, session)
	if err != nil {
		return provider.Handle{}, err
	}
	if status == sessionClosed {
		return provider.Handle{}, fmt.Errorf("session %s has closed", session)
	}
	since, err := j.lastFactoryTurn(sctx, session)
	if err != nil {
		return provider.Handle{}, err
	}
	return j.send(sctx, session, since, in)
}

func (j *JPow) send(ctx context.Context, session, since string, in provider.Handoff) (provider.Handle, error) {
	t := jpowTurn{Session: session, Since: since, Outcomes: in.Outcomes,
		Marker: fmt.Sprintf("%s%s/%d/%s", markerPrefix, in.Run, in.Turn, nonce())}
	j.mu.Lock()
	vars, vibe, branch := j.Vars, j.VibeRepos, j.BranchRepos
	j.mu.Unlock()
	if err := j.API.Send(ctx, session, Handoff(in, t.Marker, j.Person, vars, vibe, branch)); err != nil {
		return provider.Handle{}, fmt.Errorf("send the hand-off to %s: %w", session, err)
	}
	data, _ := json.Marshal(t)
	return provider.Handle{ID: strings.TrimPrefix(t.Marker, markerPrefix), Session: session, URL: HomeURL(session), Data: data}, nil
}

// lastFactoryTurn finds where the factory's last turn in a session ended:
// the turn_complete after its last hand-off. Messages after it are a
// person's. It reads back from the newest event.
func (j *JPow) lastFactoryTurn(ctx context.Context, session string) (string, error) {
	end, before := "", ""
	for {
		events, more, err := j.API.Before(ctx, session, before)
		if err != nil {
			return "", err
		}
		for _, ev := range events {
			switch {
			case ev.Type == "turn_complete":
				end = ev.ID
			case ev.Type == "user_message_chunk" && strings.HasPrefix(ev.Text, markerPrefix):
				return end, nil
			}
			before = ev.ID
		}
		if !more || len(events) < eventPage {
			return "", nil
		}
	}
}

// scan is what Wait has read of a turn's session so far.
type scan struct {
	after     string          // the last event read
	user      strings.Builder // the message being read, until the next event of another type
	inUser    bool            // the last event read was part of a message
	ours      bool            // the hand-off has shown up
	lastAgent bool            // the last event read was part of the agent's reply
	reply     strings.Builder
	people    []string
}

func (j *JPow) Wait(ctx context.Context, h provider.Handle) (provider.Result, error) {
	var t jpowTurn
	if err := json.Unmarshal(h.Data, &t); err != nil || t.Session == "" {
		return provider.Result{}, fmt.Errorf("bad jpow handle: %s", h.Data)
	}
	j.mu.Lock()
	if j.scans == nil {
		j.scans = map[string]*scan{}
	}
	s := j.scans[h.ID]
	if s == nil {
		s = &scan{after: t.Since}
		j.scans[h.ID] = s
	}
	j.mu.Unlock()
	poll := j.Poll
	if poll == 0 {
		poll = 2 * time.Second
	}
	for {
		res, done, err := j.read(ctx, t, s)
		if err != nil {
			if sessionStatus(err) == 404 {
				res, done, err = provider.Result{Status: provider.Lost, Detail: "session " + t.Session + " is gone"}, true, nil
			} else if ctx.Err() != nil {
				return provider.Result{}, ctx.Err()
			} else {
				return provider.Result{}, err
			}
		}
		if done {
			j.mu.Lock()
			delete(j.scans, h.ID)
			j.mu.Unlock()
			res.Session = t.Session
			res.Interventions = s.people
			return res, nil
		}
		select {
		case <-ctx.Done():
			return provider.Result{}, ctx.Err()
		case <-time.After(poll):
		}
	}
}

// read reads the session's new events, and returns the turn's result once
// the hand-off's turn is complete.
func (j *JPow) read(ctx context.Context, t jpowTurn, s *scan) (provider.Result, bool, error) {
	for {
		events, more, err := j.API.Events(ctx, t.Session, s.after)
		if err != nil {
			return provider.Result{}, false, err
		}
		for _, ev := range events {
			s.after = ev.ID
			user, agent := ev.Type == "user_message_chunk", ev.Type == "agent_message_chunk"
			if user {
				// A message may come in chunks: read it whole before
				// telling whose it is.
				s.user.WriteString(ev.Text)
				s.inUser = true
				continue
			}
			if s.inUser {
				text := s.user.String()
				s.user.Reset()
				switch {
				case strings.HasPrefix(text, t.Marker+"\n") || text == t.Marker:
					s.ours = true
				case strings.HasPrefix(text, markerPrefix):
					// another factory turn's hand-off
				default:
					s.people = append(s.people, "message: "+clip(text, 200))
				}
			}
			switch {
			case agent && s.ours:
				if !s.lastAgent && s.reply.Len() > 0 {
					s.reply.WriteString("\n")
				}
				s.reply.WriteString(ev.Text)
			case ev.Type == "turn_complete" && s.ours:
				if ev.StopReason == "cancelled" {
					s.people = append(s.people, "aborted the turn")
					return provider.Result{Status: provider.Completed, Outcome: "error", Note: s.reply.String(),
						Detail: "the turn was aborted in its session (" + ev.CancelReason + ")"}, true, nil
				}
				return outcome(s.reply.String(), t.Outcomes), true, nil
			case ev.Type == "session_closed":
				return provider.Result{Status: provider.Failed, Detail: "session " + t.Session + " closed before the turn ended"}, true, nil
			}
			s.inUser, s.lastAgent = false, agent
		}
		if !more || len(events) < eventPage {
			return provider.Result{}, false, nil
		}
	}
}

// outcome reads the agent's reply: its last line that isn't blank or a code
// fence must be a JSON object with an outcome the step allows. Anything else
// is an error the runner escalates.
func outcome(reply string, allowed []string) provider.Result {
	res := provider.Result{Status: provider.Completed, Outcome: "error"}
	lines := strings.Split(reply, "\n")
	last := ""
	for i := len(lines) - 1; i >= 0 && last == ""; i-- {
		if l := strings.TrimSpace(lines[i]); !strings.HasPrefix(l, "```") {
			last = l
		}
	}
	o, note, fields, err := provider.ParseOutcome([]byte(last))
	switch {
	case err != nil || last == "":
		res.Note, res.Detail = reply, "the reply did not end with a JSON outcome line"
	case !slices.Contains(allowed, o):
		res.Note, res.Fields = note, fields
		res.Detail = fmt.Sprintf("outcome %q is not one of %s", o, strings.Join(allowed, ", "))
	default:
		res.Outcome, res.Note, res.Fields = o, note, fields
	}
	return res
}

func (j *JPow) Cancel(ctx context.Context, h provider.Handle) error {
	var t jpowTurn
	if err := json.Unmarshal(h.Data, &t); err != nil || t.Session == "" {
		return fmt.Errorf("bad jpow handle: %s", h.Data)
	}
	err := j.API.Abort(ctx, t.Session)
	if sessionStatus(err) == 404 {
		return nil // nothing left to stop
	}
	return err
}

func nonce() string {
	b := make([]byte, 4)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func clip(s string, n int) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	if len(s) > n {
		s = s[:n] + "..."
	}
	return s
}
