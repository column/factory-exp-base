// Package runner walks a recipe for one run. The event log is the only record
// of the run's state: every step appends an event and applies it to the
// in-memory state, and a later runner rebuilds the same state by replaying
// the log.
package runner

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"factory/loops/provider"
	"factory/loops/recipe"
)

const (
	maxAttempts    = 3 // tries of an agent turn that fails for infrastructure reasons
	scriptTimeout  = 10 * time.Minute
	agentTimeout   = 30 * time.Minute
	cancelDeadline = 30 * time.Second
)

type Runner struct {
	ID        string
	Dir       string // the run's directory, and its file store when Store is nil
	Store     Store
	Recipe    *recipe.Recipe
	Providers map[string]provider.Provider // by name; "shell" runs run: states
	Out       io.Writer                    // progress lines
	Effort    string                       // Begin records it in run_started
	Name      string                       // the task's short name; Begin records it in run_started
	// RetryDelay is the backoff unit between attempts of a failed agent turn.
	RetryDelay time.Duration
	// Go, when set, may take a turn's start off the drive. It is called once
	// the turn is logged, with the turn's provider; when it returns true it
	// has taken start and runs it in the background, and the drive returns
	// "starting". start keeps the run's log open until it has recorded the
	// turn's handle or its failure, writes its progress lines to out, and
	// returns an error only when it couldn't record either. The caller must
	// keep other drives off the run until then: one that read the run
	// meanwhile would call the turn lost.
	Go func(provider string, start func(out io.Writer) error) bool
	// RetryStart, when set, decides what follows an agent turn's failed
	// start, the attempt-th: try the same turn again after a wait, or give
	// up, and the run escalates at once as an infrastructure failure. Each
	// retry is logged as turn_retry, and a later drive makes it once its
	// time comes, so the wait never blocks a drive. Without RetryStart, a
	// failed start is a failed turn, which decide retries.
	RetryStart func(err error, attempt int) (after time.Duration, retry bool)
}

// errStarting ends a drive whose turn is starting in the background.
var errStarting = errors.New("the turn is starting")

// errRetryLater ends a drive whose turn's start is retried later.
var errRetryLater = errors.New("the turn's start is retried later")

// Begin records a new run and drives it.
func (r *Runner) Begin(ctx context.Context, task string, ws provider.Workspace) (string, error) {
	if err := r.CheckBindings(); err != nil {
		return "", err
	}
	return r.locked(ctx, func(d *drive) error {
		if len(d.events) > 0 {
			return fmt.Errorf("run %s: %w", r.ID, ErrStarted)
		}
		return d.emit(&Event{Type: RunStarted, Task: task, Name: r.Name, Recipe: r.Recipe.Name, Effort: r.Effort, Workspace: &ws})
	})
}

// Drive continues a run from its event log, reattaching to a turn that is
// still running.
func (r *Runner) Drive(ctx context.Context) (string, error) {
	return r.locked(ctx, nil)
}

// Answer records a person's answer to a waiting run and drives it on.
func (r *Runner) Answer(ctx context.Context, outcome, note string) (string, error) {
	return r.AnswerAs(ctx, "", outcome, note)
}

// AnswerAs records an answer given on the person's behalf by someone they
// named, such as an agent they trust with the question, and drives on.
func (r *Runner) AnswerAs(ctx context.Context, by, outcome, note string) (string, error) {
	return r.locked(ctx, func(d *drive) error {
		if d.s.phase != phWaiting {
			return fmt.Errorf("run is not waiting on a person")
		}
		st := r.Recipe.States[d.s.cur]
		if _, ok := st.Target(outcome); !ok {
			return fmt.Errorf("state %s takes one of %v", d.s.cur, st.Outcomes())
		}
		return d.emit(&Event{Type: Answered, State: d.s.cur, Outcome: outcome, Note: note, By: by})
	})
}

// Stop ends a run as cancelled, cancelling its running turn first. Stopping a
// run that has ended changes nothing.
func (r *Runner) Stop(ctx context.Context, reason string) (string, error) {
	return r.locked(ctx, func(d *drive) error {
		switch d.s.phase {
		case phEnded:
			return nil
		case phTurn:
			t := d.s.pending
			if p := d.Providers[t.Provider]; t.Handle != nil && p != nil {
				cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), cancelDeadline)
				defer cancel()
				if err := p.Cancel(cctx, *t.Handle); err != nil {
					return fmt.Errorf("cancel turn %d: %w", t.Turn, err)
				}
			}
			// decide ends the run, so a runner that dies here still does.
			return d.finish(provider.Result{Status: provider.Stopped, Detail: reason})
		}
		return d.emit(&Event{Type: RunEnded, End: "cancelled", Reason: reason})
	})
}

// Summary is a run's state as its event log shows it.
type Summary struct {
	Task    string
	Status  string // running, waiting, or how the run ended
	State   string
	Reason  string // why the run is in State, or why it ended
	Turns   int
	Pending *Event // the running turn, if any
	Head    string
}

// Summary replays the event log without claiming the run.
func (r *Runner) Summary(ctx context.Context) (Summary, error) {
	events, err := r.store().Events(ctx)
	if err != nil {
		return Summary{}, err
	}
	s := newState()
	for _, ev := range events {
		s.apply(ev)
	}
	out := Summary{Task: s.task, Status: "running", State: s.cur, Reason: s.reason, Turns: s.lastTurn, Pending: s.pending, Head: s.ws.Head}
	switch s.phase {
	case phEnded:
		out.Status = s.end
		out.Reason = events[len(events)-1].Reason
	case phWaiting:
		out.Status = "waiting"
	}
	return out, nil
}

// CheckBindings makes sure every role's provider exists.
func (r *Runner) CheckBindings() error {
	for name, role := range r.Recipe.Roles {
		if r.Providers[role.Provider] == nil {
			return fmt.Errorf("role %s: no provider %q", name, role.Provider)
		}
	}
	for name, st := range r.Recipe.States {
		if st.Run != "" && r.Providers["shell"] == nil {
			return fmt.Errorf("state %s: no shell provider", name)
		}
	}
	return nil
}

func (r *Runner) store() Store {
	if r.Store != nil {
		return r.Store
	}
	return FileStore{Dir: r.Dir}
}

func (r *Runner) locked(ctx context.Context, first func(*drive) error) (string, error) {
	log, events, err := r.store().Open(ctx)
	if err != nil {
		return "", err
	}
	d := &drive{Runner: r, log: log, events: events, s: newState(), out: r.Out}
	defer func() {
		if !d.detached {
			log.Close()
		}
	}()
	for _, ev := range events {
		d.s.apply(ev)
	}
	if first != nil {
		if err := first(d); err != nil {
			return "", err
		}
	}
	if len(d.events) == 0 {
		return "", fmt.Errorf("run %s has no events", r.ID)
	}
	return d.run(ctx)
}

type drive struct {
	*Runner
	log    Log
	events []Event
	s      *state
	out    io.Writer // progress lines
	// detached is set once a background start owns the drive and its log.
	detached bool
}

func (d *drive) emit(ev *Event) error {
	ev.Seq, ev.Time = len(d.events)+1, time.Now().UTC()
	if err := d.log.Append(*ev); err != nil {
		if errors.Is(err, ErrSeqTaken) {
			return fmt.Errorf("run is owned by another runner: %w", err)
		}
		return err
	}
	d.events = append(d.events, *ev)
	d.s.apply(*ev)
	d.report(ev)
	return nil
}

// run steps the run until it ends, waits on a person, or ctx is done.
func (d *drive) run(ctx context.Context) (string, error) {
	for {
		var err error
		switch d.s.phase {
		case phEnded:
			return d.s.end, nil
		case phWaiting:
			return "waiting", nil
		case phEnter:
			err = d.enter(d.Recipe.Start, "")
		case phReady:
			err = d.ready(ctx)
		case phTurn:
			err = d.wait(ctx)
		case phDone:
			err = d.decide(ctx)
		}
		if errors.Is(err, errStarting) {
			return "starting", nil
		}
		if errors.Is(err, errRetryLater) {
			return "retrying", nil
		}
		if err != nil {
			if ctx.Err() != nil {
				return "running", ctx.Err()
			}
			return "running", err
		}
	}
}

// enter moves the run into a state, unless the state's max is spent.
func (d *drive) enter(name, reason string) error {
	st := d.Recipe.States[name]
	if st.Max > 0 && d.s.entries[name] >= st.Max {
		if err := d.emit(&Event{Type: LimitSpent, State: name, Reason: "max"}); err != nil {
			return err
		}
		return d.escalate(fmt.Sprintf("%s: its max of %d is spent", name, st.Max), "exhausted")
	}
	return d.emit(&Event{Type: StateEntered, State: name, Reason: reason})
}

// escalate goes to the recipe's escalate state (a person or a final state),
// or ends the run when there is none.
func (d *drive) escalate(reason, end string) error {
	esc := d.Recipe.Escalate
	if esc == "" {
		return d.emit(&Event{Type: RunEnded, End: end, Reason: reason})
	}
	return d.emit(&Event{Type: StateEntered, State: esc, Reason: reason})
}

// ready acts on the state the run is in.
func (d *drive) ready(ctx context.Context) error {
	st := d.Recipe.States[d.s.cur]
	switch {
	case st.Final != "":
		return d.emit(&Event{Type: RunEnded, End: st.Final})
	case st.IsHuman():
		return d.emit(&Event{Type: Waiting, State: d.s.cur, Reason: d.s.reason})
	case d.s.turns >= d.Recipe.MaxTurns:
		if err := d.emit(&Event{Type: LimitSpent, State: d.s.cur, Reason: "max_turns"}); err != nil {
			return err
		}
		return d.escalate(fmt.Sprintf("the run's max_turns of %d is spent", d.Recipe.MaxTurns), "exhausted")
	}
	return d.start(ctx, st)
}

func (d *drive) start(ctx context.Context, st recipe.State) error {
	turn := d.s.lastTurn + 1
	ev := &Event{Type: TurnStarted, Turn: turn, State: d.s.cur, Provider: "shell", Command: st.Run}
	if st.Actor != "" {
		ev.Role, ev.Provider = st.Actor, d.Recipe.Roles[st.Actor].Provider
	}
	timeout := turnTimeout(st)
	in := d.handoff(turn, st, timeout)
	if err := d.saveTurnFile(turn, "handoff.json", in); err != nil {
		return err
	}
	// Record the turn before anything starts, so a runner that dies in
	// between leaves a turn with no handle, which recovery treats as lost,
	// and the turn number is never used twice.
	ev.Deadline = time.Now().Add(timeout).UTC()
	if err := d.emit(ev); err != nil {
		return err
	}
	return d.spawn(ctx, d.s.pending, in, 1)
}

// turnTimeout is how long a turn in st may run.
func turnTimeout(st recipe.State) time.Duration {
	switch {
	case st.Timeout > 0:
		return st.Timeout
	case st.Actor != "":
		return agentTimeout
	}
	return scriptTimeout
}

// spawn makes the attempt-th start of the logged turn t, in the background
// when Go takes it.
func (d *drive) spawn(ctx context.Context, t *Event, in provider.Handoff, attempt int) error {
	// Once logged, the turn must start and get its handle logged even if
	// the drive's deadline passes meanwhile.
	sctx := context.WithoutCancel(ctx)
	sess, ok := d.s.sessions[t.Role]
	resume := ok && t.Role != "" && d.Recipe.Roles[t.Role].Resume && sess.provider == t.Provider
	turn, prov := t.Turn, t.Provider
	if d.Go != nil && d.Go(prov, func(out io.Writer) error {
		defer d.log.Close()
		d.out = out
		return d.launch(sctx, turn, prov, resume, sess.id, in, attempt)
	}) {
		// The start now owns d: this drive must not touch the run again.
		d.detached = true
		return errStarting
	}
	return d.launch(sctx, turn, prov, resume, sess.id, in, attempt)
}

// launch starts a logged turn, resuming the role's session when it can, and
// records the turn's handle, a retry of its start, or its failure the way a
// finished turn is.
func (d *drive) launch(ctx context.Context, turn int, prov string, resume bool, session string, in provider.Handoff, attempt int) error {
	p := d.Providers[prov]
	var h provider.Handle
	resumed := false
	err := errors.New("not started")
	if resume {
		h, err = p.Resume(ctx, session, in)
		resumed = err == nil
	}
	if err != nil {
		h, err = p.Start(ctx, in)
	}
	if err != nil && d.RetryStart != nil && d.s.pending.Role != "" {
		if after, retry := d.RetryStart(err, attempt); retry {
			return d.emit(&Event{Type: TurnRetry, Turn: turn, Attempt: attempt, Error: err.Error(), RetryAt: time.Now().Add(after).UTC()})
		}
		tried := "not retried"
		if attempt > 1 {
			tried = fmt.Sprintf("gave up after %d attempts", attempt)
		}
		return d.record(provider.Result{Status: provider.Failed, Detail: fmt.Sprintf("start: %v (%s)", err, tried)}, true)
	}
	if err != nil {
		return d.finish(provider.Result{Status: provider.Failed, Detail: "start: " + err.Error()})
	}
	if err := d.emit(&Event{Type: TurnHandle, Turn: turn, Handle: &h, Session: h.Session, Resumed: resumed}); err != nil {
		// A turn this runner can't record must not keep running: the next
		// runner finds it without a handle, calls it lost, and starts it
		// again. That includes losing the seq to another runner.
		cctx, cancel := context.WithTimeout(ctx, cancelDeadline)
		defer cancel()
		p.Cancel(cctx, h)
		return err
	}
	return nil
}

// wait waits for the pending turn, from this runner or an earlier one.
func (d *drive) wait(ctx context.Context) error {
	t := d.s.pending
	if t.Handle == nil && t.Attempt > 0 {
		// Its start failed and is tried again; nothing else is starting it,
		// as the caller keeps drives off a run while a start runs.
		if time.Now().Before(t.RetryAt) {
			return errRetryLater
		}
		if time.Now().After(t.Deadline) {
			return d.record(provider.Result{Status: provider.Failed, Detail: fmt.Sprintf("start: %s (gave up after %d attempts: the turn's deadline passed before the next)", t.Error, t.Attempt)}, true)
		}
		st := d.Recipe.States[t.State]
		return d.spawn(ctx, t, d.handoff(t.Turn, st, turnTimeout(st)), t.Attempt+1)
	}
	if t.Handle == nil {
		return d.finish(provider.Result{Status: provider.Lost, Detail: "the runner stopped while the turn was starting"})
	}
	p := d.Providers[t.Provider]
	wctx, cancel := context.WithDeadline(ctx, t.Deadline)
	defer cancel()
	res, err := p.Wait(wctx, *t.Handle)
	if err == nil && res.Status == provider.Lost && time.Now().After(t.Deadline) {
		// An earlier runner may have cancelled it for its timeout and died
		// before saying so; either way it ran out of time.
		res = provider.Result{Status: provider.TimedOut, Detail: "lost after its deadline " + t.Deadline.Format(time.RFC3339)}
	}
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err() // the runner is stopping; the turn keeps running
		}
		if errors.Is(err, context.DeadlineExceeded) {
			cctx, ccancel := context.WithTimeout(context.Background(), cancelDeadline)
			defer ccancel()
			detail := "timed out at " + t.Deadline.Format(time.RFC3339)
			if cerr := p.Cancel(cctx, *t.Handle); cerr != nil {
				detail += "; cancel: " + cerr.Error()
			}
			res = provider.Result{Status: provider.TimedOut, Detail: detail}
		} else {
			res = provider.Result{Status: provider.Failed, Detail: "wait: " + err.Error()}
		}
	}
	return d.finish(res)
}

func (d *drive) finish(res provider.Result) error { return d.record(res, false) }

// record finishes the pending turn; infra marks a turn that never started.
func (d *drive) record(res provider.Result, infra bool) error {
	t := d.s.pending
	if err := d.saveTurnFile(t.Turn, "result.json", res); err != nil {
		return err
	}
	return d.emit(&Event{Type: TurnFinished, Turn: t.Turn, State: t.State, Role: t.Role, Provider: t.Provider, Result: &res, Infra: infra})
}

// decide picks what follows the last finished turn or answer.
func (d *drive) decide(ctx context.Context) error {
	last := d.s.history[len(d.s.history)-1]
	st := d.Recipe.States[last.State]
	res := last.Result
	fail := func(what string) error {
		return d.escalate(fmt.Sprintf("%s: %s", last.State, what), "failed")
	}
	switch res.Status {
	case provider.Lost, provider.Failed:
		if last.Infra {
			// RetryStart already retried what was worth retrying.
			return d.escalate(fmt.Sprintf("%s: infra failure: %s", last.State, res.Detail), "failed")
		}
		if st.Once {
			return fail(fmt.Sprintf("turn %d %s in a once state; check whether its side effect happened: %s", last.Turn, res.Status, res.Detail))
		}
		if res.Status == provider.Lost {
			return d.ready(ctx) // the turn never finished; run it again
		}
		if last.Resumed {
			return d.ready(ctx) // the session could not resume; start fresh
		}
		if n := d.s.failures(last.State); last.Kind == kindActor && n < maxAttempts {
			select {
			case <-time.After(d.RetryDelay * time.Duration(n)):
			case <-ctx.Done():
				return ctx.Err()
			}
			return d.ready(ctx)
		}
		return fail("error: " + res.Detail)
	case provider.TimedOut:
		return fail("error: " + res.Detail)
	case provider.Stopped:
		return d.emit(&Event{Type: RunEnded, End: "cancelled", Reason: res.Detail})
	}
	if res.Outcome == recipe.Stuck {
		return fail("stuck: " + res.Note)
	}
	target, ok := st.Target(res.Outcome)
	if !ok {
		why := fmt.Sprintf("outcome %q is not one of %v", res.Outcome, st.Outcomes())
		if res.Detail != "" {
			why += ": " + res.Detail
		}
		return fail("error: " + why)
	}
	return d.enter(target, "")
}

// handoff builds a turn's input from the run's history.
func (d *drive) handoff(turn int, st recipe.State, timeout time.Duration) provider.Handoff {
	in := provider.Handoff{
		Run: d.ID, Turn: turn, State: d.s.cur, Task: d.s.task,
		Workspace: d.s.ws, Timeout: timeout,
	}
	// A script's st.Actor is empty, so it gets the last actor's output as
	// Previous and no Own.
	h := d.s.history
	since := 0
	for i := len(h) - 1; i >= 0; i-- {
		e := h[i]
		if e.Kind != kindActor || e.Result.Status != provider.Completed {
			continue
		}
		out := &provider.Output{Turn: e.Turn, State: e.State, Role: e.Role, Outcome: e.Result.Outcome, Note: e.Result.Note, Fields: e.Result.Fields}
		if e.Role == st.Actor && in.Own == nil {
			in.Own, since = out, i+1
		} else if e.Role != st.Actor && in.Previous == nil {
			in.Previous = out
		}
	}
	if st.Run != "" {
		in.Command = st.Run
		return in
	}
	role := d.Recipe.Roles[st.Actor]
	in.Role, in.Prompt, in.Access = st.Actor, role.PromptText, role.Access
	in.Agent = provider.AgentConfig{Agent: role.Agent, Provider: role.ModelProvider, EffortLevel: role.Effort, FastMode: role.Fast}
	if role.Model != nil {
		in.Agent.Model = strings.TrimSpace(*role.Model)
	}
	in.Outcomes = append(st.Outcomes(), recipe.Stuck)
	for i, e := range h[since:] {
		switch {
		case e.Kind == kindScript && e.Result.Status == provider.Completed:
			in.Scripts = append(in.Scripts, provider.ScriptRun{
				Turn: e.Turn, State: e.State, Command: d.Recipe.States[e.State].Run,
				Outcome: e.Result.Outcome, Tail: e.Result.Tail, Log: e.Result.Log,
			})
		case e.Kind == kindHuman && !slices.ContainsFunc(h[since+i:], func(x entry) bool {
			return x.Kind == kindActor && x.Result.Status == provider.Completed
		}):
			in.Note, in.NoteBy = e.Result.Note, e.By
		}
	}
	return in
}

func (d *drive) saveTurnFile(turn int, name string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return d.log.SaveTurn(turn, name, append(b, '\n'))
}

func (d *drive) report(ev *Event) {
	if d.out == nil {
		return
	}
	switch ev.Type {
	case StateEntered:
		fmt.Fprintf(d.out, "-> %s%s\n", ev.State, suffix(ev.Reason))
	case TurnStarted:
		who := ev.Provider
		if ev.Role != "" {
			who = ev.Role + " via " + ev.Provider
		}
		fmt.Fprintf(d.out, "   turn %d: %s (%s)\n", ev.Turn, ev.State, who)
	case TurnFinished:
		r := ev.Result
		what := string(r.Status)
		if r.Status == provider.Completed {
			what = "outcome " + r.Outcome
		}
		fmt.Fprintf(d.out, "   turn %d: %s%s\n", ev.Turn, what, suffix(firstLine(r.Note+r.Detail)))
	case TurnRetry:
		fmt.Fprintf(d.out, "   turn %d: start failed (attempt %d), retrying at %s (%s)\n", ev.Turn, ev.Attempt, ev.RetryAt.Format(time.RFC3339), firstLine(ev.Error))
	case LimitSpent:
		fmt.Fprintf(d.out, "   limit spent: %s %s\n", ev.State, ev.Reason)
	case Waiting:
		st := d.Recipe.States[ev.State]
		fmt.Fprintf(d.out, "waiting on a person in %s%s\n  answer with: loop answer %s <%s> \"<note>\"\n",
			ev.State, suffix(ev.Reason), d.ID, strings.Join(st.Outcomes(), "|"))
	case Answered:
		by := ""
		if ev.By != "" {
			by = " by " + ev.By
		}
		fmt.Fprintf(d.out, "   answer%s: %s%s\n", by, ev.Outcome, suffix(ev.Note))
	case RunEnded:
		fmt.Fprintf(d.out, "run ended: %s%s\n", ev.End, suffix(ev.Reason))
	}
}

func suffix(s string) string {
	if s == "" {
		return ""
	}
	return " (" + s + ")"
}

func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	if len(s) > 120 {
		s = s[:120] + "..."
	}
	return s
}
