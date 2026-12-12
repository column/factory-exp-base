package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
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
		return r.Status != "waiting" || r.Effort == "" || c.asked[key(r.ID, r.WaitSeq)]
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
		lead := c.leadOf(agents, run.Effort)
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

	p("factory-question: %s/%d\n\n", run.ID, run.WaitSeq)
	infra := infraFailure(events, run.WaitSeq)
	if infra != nil {
		p("A task in your project %s is waiting because of an infra failure, not a question about its work: its %s turn at %s could not start.", run.Effort, infra.Role, infra.State)
		if slices.Contains(st.Outcomes(), "go") {
			p(" Answer go to try it again,")
		} else {
			p(" Answer with the outcome that runs the step again to retry it,")
		}
		p(" unless the failure looks like it will keep happening; then leave it for %s with a one-line why. %s may answer at any time, and the first answer wins.\n\n", person, person)
	} else {
		p("A task in your project %s is waiting for an answer. Answer it if your brief settles it; otherwise leave it for %s with a one-line why. %s may answer at any time, and the first answer wins.\n\n", run.Effort, person, person)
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
