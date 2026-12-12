package conductor

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// askLeads puts each task that waits on the person to its project's lead
// first, once per wait: the question, the answers it takes, the last agent
// output, and the exact calls to answer it or leave it for the person. A
// lead that is busy is asked on a later pass. The person can answer at any
// time, and the first answer wins.
func (c *Conductor) askLeads(ctx context.Context, runs []Run) error {
	if c.asked == nil {
		c.asked = map[string]bool{}
	}
	key := func(run string, wait int) string { return fmt.Sprintf("%s/%d", run, wait) }
	// Keep only the waits still open, so a long-lived watcher's cache
	// doesn't grow with every task.
	open := map[string]bool{}
	for _, r := range runs {
		if r.Status == "waiting" {
			open[key(r.ID, r.WaitSeq)] = true
		}
	}
	maps.DeleteFunc(c.asked, func(k string, _ bool) bool { return !open[k] })
	waiting := slices.DeleteFunc(slices.Clone(runs), func(r Run) bool {
		return r.Status != "waiting" || c.project(r) == "" || c.asked[key(r.ID, r.WaitSeq)] || c.infraPending(r)
	})
	if len(waiting) == 0 || c.JPow == nil {
		return nil
	}
	asks, err := c.App.Asks(ctx)
	if err != nil {
		return fmt.Errorf("read asks: %w", err)
	}
	for _, a := range asks {
		if k := key(a.RunID, a.WaitSeq); open[k] {
			c.asked[k] = true
		}
	}
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return fmt.Errorf("read agents: %w", err)
	}
	var errs []error
	for _, run := range waiting {
		if c.asked[key(run.ID, run.WaitSeq)] {
			continue
		}
		lead := c.leadOf(agents, c.project(run))
		if lead == nil {
			continue
		}
		msg, err := c.question(ctx, run)
		if err == nil {
			err = c.JPow.API.Send(ctx, lead.Session, msg)
		}
		if s := sessionStatus(err); s == 409 || s == 404 {
			// Busy, closed or gone: a closed or gone lead is never asked
			// again, and the next pass asks the project's next newest lead,
			// or leaves the task with the person when there is none.
			if s == 404 {
				err = nil
			} else if status, serr := c.JPow.API.Status(ctx, lead.Session); sessionStatus(serr) == 404 || serr == nil && status == sessionClosed {
				err = nil
			}
			if err == nil {
				if c.closed == nil {
					c.closed = map[string]bool{}
				}
				c.closed[lead.Session] = true
				fmt.Fprintf(c.Out, "run %s: lead %s has closed\n", run.ID, lead.Session)
			}
			continue
		}
		if err == nil {
			err = c.App.AddAsk(ctx, Ask{RunID: run.ID, WaitSeq: run.WaitSeq, AgentID: lead.ID})
		}
		if err != nil {
			errs = append(errs, fmt.Errorf("run %s: ask the lead: %w", run.ID, err))
			continue
		}
		c.asked[key(run.ID, run.WaitSeq)] = true
		fmt.Fprintf(c.Out, "run %s: asked its lead (agent %d) at %s\n", run.ID, lead.ID, run.State)
	}
	return errors.Join(errs...)
}

// leadOf is a project's lead to ask: its newest lead agent with a session
// that hasn't closed.
func (c *Conductor) leadOf(agents []Agent, project string) *Agent {
	for i := len(agents) - 1; i >= 0; i-- {
		a := agents[i]
		if a.Role == "lead" && a.Project != nil && a.Project.Name == project && a.Session != "" && !c.closed[a.Session] {
			return &a
		}
	}
	return nil
}

// question is what a lead is asked about a waiting task.
func (c *Conductor) question(ctx context.Context, run Run) (string, error) {
	r, err := c.runner(run.ID)
	if err != nil {
		return "", err
	}
	events, err := c.App.Events(ctx, run.ID)
	if err != nil {
		return "", err
	}
	st := r.Recipe.States[run.State]
	person := c.person()
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }

	infra := infraFailure(events, run.WaitSeq)
	if infra != nil {
		p("factory-infra: %s/%d\n\n", run.ID, run.WaitSeq)
		p("A task in your project %s is waiting because of an infra failure, not a question about its work: its %s turn at %s could not start, and the conductor's retries (%d) didn't fix it.", c.project(run), infra.Role, infra.State, infraRetries(events))
		if slices.Contains(st.Outcomes(), "go") {
			p(" Answer go to try it again,")
		} else {
			p(" Answer with the outcome that runs the step again to retry it,")
		}
		p(" unless the failure looks like it will keep happening; then leave it for %s with a one-line why. %s may answer at any time, and the first answer wins.\n\n", person, person)
	} else {
		p("factory-question: %s/%d\n\n", run.ID, run.WaitSeq)
		p("A task in your project %s is waiting for an answer. Answer it if your brief settles it; otherwise leave it for %s with a one-line why. %s may answer at any time, and the first answer wins.\n\n", c.project(run), person, person)
	}
	p("- Task %s: %s\n", run.ID, strings.TrimSpace(run.Task))
	p("- Waiting at: %s\n", run.State)
	if run.Reason != "" {
		p("- Why it stopped: %s\n", run.Reason)
	}
	if run.PR != "" {
		p("- PR: %s\n", run.PR)
	}
	p("- Answers it takes:\n")
	for _, o := range st.Outcomes() {
		next, _ := st.Target(o)
		p("  - %s: goes to %s\n", o, next)
	}
	if infra != nil {
		p("\n## Infra failure\n\n- Error: %s\n", infra.Result.Detail)
		if len(infra.Retries) == 0 {
			p("- Tried: one start; its error is not one a retry fixes, so it was not retried\n")
		} else {
			p("- Tried: %d starts\n", len(infra.Retries)+1)
			for _, r := range infra.Retries {
				p("  - attempt %d failed at %s: %s\n", r.Attempt, r.Time.UTC().Format(time.RFC3339), clip(r.Error, 300))
			}
		}
	}
	if o := lastOutput(events); o != nil {
		p("\n## Last agent output: the %s at %s, outcome %s\n\n%s\n", o.Role, o.State, o.Outcome, strings.TrimSpace(o.Note))
		for _, k := range sortedKeys(o.Fields) {
			p("- %s: %s\n", k, o.Fields[k])
		}
	}
	app := c.appName()
	p("\n## To answer\n\nYour note goes to the next agent, so say what to do and why.\n\n")
	p("```sh\ninternalappsproxy-client --app %s --data @- /api/requests <<'EOF'\n", app)
	p("%s\n", jsonLine(map[string]any{"kind": "answer", "run_id": run.ID, "wait_seq": run.WaitSeq,
		"outcome": "<" + strings.Join(st.Outcomes(), "|") + ">", "note": "<what to do and why>", "by": "lead"}))
	p("EOF\n```\n\nA 409 means it was already answered or moved on: leave it.\n\n")
	p("## To leave it for %s\n\n", person)
	p("```sh\ninternalappsproxy-client --app %s --data @- /api/asks/leave <<'EOF'\n", app)
	p("%s\n", jsonLine(map[string]any{"run_id": run.ID, "wait_seq": run.WaitSeq, "why": "<one line for " + person + ">"}))
	p("EOF\n```\n")
	return b.String(), nil
}

// infraTurn is a turn that never started, for infrastructure reasons, with
// the retries of its start.
type infraTurn struct {
	runner.Event
	Retries []runner.Event
}

// infraFailure is the turn whose failed start escalated the run to the wait
// at seq wait, or nil when something else did.
func infraFailure(events []runner.Event, wait int) *infraTurn {
	var fin *runner.Event
	for i := len(events) - 1; i >= 0; i-- {
		ev := events[i]
		if ev.Seq >= wait {
			continue
		}
		if ev.Type == runner.TurnFinished || ev.Type == runner.Answered {
			fin = &events[i]
			break
		}
	}
	if fin == nil || fin.Type != runner.TurnFinished || !fin.Infra || fin.Result == nil {
		return nil
	}
	t := &infraTurn{Event: *fin}
	for _, ev := range events {
		if ev.Type == runner.TurnRetry && ev.Turn == fin.Turn && ev.Seq < fin.Seq {
			t.Retries = append(t.Retries, ev)
		}
	}
	return t
}

// jsonLine is a request body as one line of JSON, keys sorted.
func jsonLine(v map[string]any) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
	return strings.TrimSpace(b.String())
}

// lastOutput is the last completed agent turn's output in a run's events.
func lastOutput(events []runner.Event) *provider.Output {
	for i := len(events) - 1; i >= 0; i-- {
		ev := events[i]
		if ev.Type == runner.TurnFinished && ev.Role != "" && ev.Result != nil && ev.Result.Status == provider.Completed {
			r := ev.Result
			return &provider.Output{Turn: ev.Turn, State: ev.State, Role: ev.Role, Outcome: r.Outcome, Note: r.Note, Fields: r.Fields}
		}
	}
	return nil
}

// leadTold is the event that records telling a run's end to its project's
// lead. The conductor appends one with outcome telling before it sends the
// message, so the app's unique (run, seq) lets one pass tell an end: a tick
// and a watcher, or two boxes, can't both claim it. Once the lead took the
// message it appends told; when the lead refused it, not_told, and a later
// pass tries again. The runner and the app's runs skip it: it is a note on
// the run, not a step.
const leadTold = "lead_told"

// The outcomes of lead_told events.
const (
	telling  = "telling"
	toldLead = "told"
	notTold  = "not_told"
)

// recentEnds is how far back a conductor that just started telling leads
// looks for ends, so that its first pass doesn't send every run that ever
// ended.
const recentEnds = time.Hour

// noteLines is how many lines of the last agent's note an end message keeps.
const noteLines = 6

// ending is a run's end on its way to its lead.
type ending struct {
	run    Run
	events []runner.Event
}

// tellLeads sends each project's lead one message about the tasks of its
// project that ended since the last pass, once per end: their outcome, PR,
// last note, and how to read the whole history. A lead that is busy is told
// on a later pass. Ends from before this box first told leads, other than
// in the last hour, are left alone.
//
// ponytail: a pass that crashes between claiming an end and recording how
// the send went, or whose send fails without a clear refusal, leaves that
// end claimed and untold, rather than risk telling it twice. Each pass
// reads such a run's events again.
func (c *Conductor) tellLeads(ctx context.Context, runs []Run) error {
	if c.JPow == nil {
		return nil
	}
	if c.told == nil {
		c.told = map[string]bool{}
	}
	present := map[string]bool{}
	var ended []Run
	for _, r := range runs {
		present[r.ID] = true
		if hasEnded(r) && c.project(r) != "" && !c.told[r.ID] {
			ended = append(ended, r)
		}
	}
	maps.DeleteFunc(c.told, func(id string, _ bool) bool { return !present[id] })
	if len(ended) == 0 {
		return nil
	}
	since, err := c.tellSince()
	if err != nil {
		return err
	}
	cutoff := time.Now().Add(-recentEnds)
	if since.Before(cutoff) {
		cutoff = since
	}
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return fmt.Errorf("read agents: %w", err)
	}
	var errs []error
	var order []*Agent
	batches := map[string][]ending{} // by lead session
	for _, run := range ended {
		if t, err := time.Parse(time.RFC3339Nano, run.Updated); err == nil && t.Before(cutoff) {
			c.told[run.ID] = true // ended before the cutoff, and nothing since
			continue
		}
		lead := c.leadOf(agents, c.project(run))
		if lead == nil {
			continue
		}
		events, err := c.App.Events(ctx, run.ID)
		if err != nil {
			errs = append(errs, fmt.Errorf("run %s: read events: %w", run.ID, err))
			continue
		}
		switch tellState(events) {
		case toldLead:
			c.told[run.ID] = true
			continue
		case telling:
			continue // another pass is telling it, or died doing so: read it again later
		}
		if endedAt(events).Before(cutoff) {
			c.told[run.ID] = true
			continue
		}
		if batches[lead.Session] == nil {
			order = append(order, lead)
		}
		batches[lead.Session] = append(batches[lead.Session], ending{run, events})
	}
	for _, lead := range order {
		if err := c.tell(ctx, lead, batches[lead.Session]); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// tell claims a lead's batch of ends, sends it, and gives back the claims
// when the send fails.
func (c *Conductor) tell(ctx context.Context, lead *Agent, batch []ending) error {
	status, err := c.JPow.API.Status(ctx, lead.Session)
	switch {
	case err != nil:
		return fmt.Errorf("lead %s: %w", lead.Session, err)
	case status == sessionClosed:
		if c.closed == nil {
			c.closed = map[string]bool{}
		}
		c.closed[lead.Session] = true
		fmt.Fprintf(c.Out, "lead %s has closed; its project's ends go untold\n", lead.Session)
		return nil
	case status == "active":
		return nil // busy: the next pass tries again
	}
	var errs []error
	mark := func(e ending, seq int, outcome, note string) error {
		return c.App.Append(ctx, e.run.ID, runner.Event{Seq: seq, Time: time.Now().UTC(), Type: leadTold,
			Session: lead.Session, Outcome: outcome, Note: note})
	}
	var claimed []ending
	for _, e := range batch {
		err := mark(e, len(e.events)+1, telling, "")
		switch {
		case err == nil:
			claimed = append(claimed, e)
		case errors.Is(err, runner.ErrSeqTaken):
			// Another pass claimed it first; the next pass reads what it did.
		default:
			errs = append(errs, fmt.Errorf("run %s: claim its end: %w", e.run.ID, err))
		}
	}
	if len(claimed) == 0 {
		return errors.Join(errs...)
	}
	// Each claim took the seq after the run's events; the claim's outcome
	// goes in the next.
	err = c.JPow.API.Send(ctx, lead.Session, c.ends(claimed))
	if status := sessionStatus(err); status >= 400 && status < 500 {
		// The Sessions API refused the message, so the lead never got it:
		// give the claims back for a later pass. A busy lead is no error.
		for _, e := range claimed {
			if rerr := mark(e, len(e.events)+2, notTold, clip(err.Error(), 200)); rerr != nil {
				errs = append(errs, fmt.Errorf("run %s: its end stays untold: %w", e.run.ID, rerr))
			}
		}
		if status != 409 {
			errs = append(errs, fmt.Errorf("lead %s: tell ends: %w", lead.Session, err))
		}
		return errors.Join(errs...)
	}
	if err != nil {
		// The lead may have the message: keep the claims, so no pass sends
		// it again.
		return errors.Join(append(errs, fmt.Errorf("lead %s: tell ends, maybe: %w", lead.Session, err))...)
	}
	for _, e := range claimed {
		c.told[e.run.ID] = true
		if err := mark(e, len(e.events)+2, toldLead, ""); err != nil {
			errs = append(errs, fmt.Errorf("run %s: record that its lead was told: %w", e.run.ID, err))
		}
		fmt.Fprintf(c.Out, "run %s: told its lead (agent %d) it %s\n", e.run.ID, lead.ID, e.run.Status)
	}
	return errors.Join(errs...)
}

// hasEnded reports whether a run has reached a final state.
func hasEnded(r Run) bool {
	return r.Status != "" && r.Status != "running" && r.Status != "waiting"
}

// tellState is the outcome of a run's last lead_told: telling, told,
// not_told, or empty when no pass has tried.
func tellState(events []runner.Event) string {
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Type == leadTold {
			return events[i].Outcome
		}
	}
	return ""
}

// endedAt is when a run ended, or the zero time when it hasn't.
func endedAt(events []runner.Event) time.Time {
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Type == runner.RunEnded {
			return events[i].Time
		}
	}
	return time.Time{}
}

// tellSince is when this box's conductor first told leads of ends, kept in
// its state directory.
func (c *Conductor) tellSince() (time.Time, error) {
	if !c.since.IsZero() {
		return c.since, nil
	}
	path := filepath.Join(c.State, "tell-leads-since")
	b, err := os.ReadFile(path)
	if err == nil {
		if t, perr := time.Parse(time.RFC3339Nano, strings.TrimSpace(string(b))); perr == nil {
			c.since = t
			return t, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return time.Time{}, err
	}
	now := time.Now().UTC()
	if err := os.MkdirAll(c.State, 0o755); err != nil {
		return time.Time{}, err
	}
	if err := os.WriteFile(path, []byte(now.Format(time.RFC3339Nano)+"\n"), 0o644); err != nil {
		return time.Time{}, err
	}
	c.since = now
	return now, nil
}

// endOutcomes says how a run ended, in a lead's words.
var endOutcomes = map[string]string{
	"succeeded": "succeeded",
	"failed":    "failed",
	"cancelled": "was cancelled",
	"exhausted": "ran out of turns",
}

// ends is the message that tells a lead about its tasks that ended.
func (c *Conductor) ends(batch []ending) string {
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }
	ids := make([]string, len(batch))
	for i, e := range batch {
		ids[i] = e.run.ID
	}
	p("factory-ended: %s\n\n", strings.Join(ids, " "))
	if len(batch) == 1 {
		p("A task in your project ended. No reply is needed: read on if it changes your plan, then end your turn.\n")
	} else {
		p("%d tasks in your project ended. No reply is needed: read on if it changes your plans, then end your turn.\n", len(batch))
	}
	app := c.appName()
	for _, e := range batch {
		r := e.run
		title := r.ID
		if r.Name != "" {
			title += " (" + r.Name + ")"
		}
		outcome := endOutcomes[r.Status]
		if outcome == "" {
			outcome = "ended " + r.Status
		}
		p("\n## Task %s %s\n\n", title, outcome)
		p("- Project: %s\n", cmp.Or(r.Effort, "none (the daily mandate)"))
		p("- Task: %s\n", clip(r.Task, 200))
		if r.Reason != "" {
			p("- Why: %s\n", clip(r.Reason, 300))
		}
		if r.PR != "" {
			p("- PR: %s\n", r.PR)
		} else if c.branchRun(r) {
			p("- Branch, with no PR: %s\n", branchLink(r))
		}
		if o := lastOutput(e.events); o != nil {
			p("- Last note, from the %s at %s (outcome %s):\n", o.Role, o.State, o.Outcome)
			for _, l := range noteHead(o.Note) {
				p("  > %s\n", l)
			}
		}
		p("- Whole history: `internalappsproxy-client --app %s '/api/events?run=%s'`\n", app, r.ID)
	}
	return b.String()
}

// noteHead is a note's first few non-blank lines, each kept short, with an
// ellipsis when there was more.
func noteHead(note string) []string {
	var out []string
	more := false
	for _, l := range strings.Split(strings.TrimSpace(note), "\n") {
		l = strings.TrimSpace(l)
		if l == "" {
			continue
		}
		if len(out) == noteLines {
			more = true
			break
		}
		out = append(out, clip(l, 200))
	}
	if more {
		out = append(out, "...")
	}
	return out
}
