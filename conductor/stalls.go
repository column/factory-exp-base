package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// A turn is stalled when it runs far longer than its step normally takes, or
// when its session has shown nothing new for a while though the turn still
// runs. The conductor tells the project's lead once per turn and kind, so the
// lead can look, nudge the worker, or stop the task and start it again.
//
// leadStalled is the event that records it, the way lead_told records an
// end: the conductor appends one with outcome telling before it sends, under
// the run's drive.lock, so the app's unique (run, seq) lets one pass claim a
// stall; then told, or not_told when the lead refused the message and a
// later pass tries again. Its reason holds the kinds it tells, "time" and
// "quiet". The runner and the app's runs skip it: it is a note on the run,
// not a step.
const leadStalled = "lead_stalled"

// The kinds of stall, and the outcomes of lead_stalled events.
const (
	stallTime  = "time"
	stallQuiet = "quiet"

	stallTelling = "telling"
	stallTold    = "told"
	stallNotTold = "not_told"
)

// leadStop is the reason a stop the project's lead asked for ends a run
// with. It isn't the person stepping in.
const leadStop = "stopped by the project's lead"

const (
	stallFloor   = 15 * time.Minute    // no turn is stalled by time before this
	stallFew     = 30 * time.Minute    // the limit for a step with fewer than stallSamples turns
	stallSamples = 5                   // the finished turns a step needs for its own limit
	stallWindow  = 30 * 24 * time.Hour // how far back finished turns count
	quietAfter   = 10 * time.Minute    // a running turn's session silent this long is stalled
	quietEvery   = time.Minute         // how often a running turn's session is read for quiet
	limitTTL     = 10 * time.Minute    // how long a step's limit is kept before it is worked out again
	stallLines   = 5                   // the session events a stall message shows
)

// p90 is the 90th percentile of durations by nearest rank: the shortest
// that at least 90% of them don't exceed. It is 0 for none.
func p90(ds []time.Duration) time.Duration {
	if len(ds) == 0 {
		return 0
	}
	s := slices.Sorted(slices.Values(ds))
	return s[(9*len(s)+9)/10-1]
}

// stepLimit is how long a step's turn may run before it is stalled by time.
type stepLimit struct {
	Max     time.Duration
	P90     time.Duration // 0 with fewer than stallSamples turns
	Samples int
}

// timeLimit is a step's limit from how long its finished turns took:
// max(15m, 2 × p90), or 30m with fewer than 5 of them.
func timeLimit(took []time.Duration) stepLimit {
	if len(took) < stallSamples {
		return stepLimit{Max: stallFew, Samples: len(took)}
	}
	p := p90(took)
	return stepLimit{Max: max(stallFloor, 2*p), P90: p, Samples: len(took)}
}

// quietFor is how long a running turn's session has shown nothing new, from
// its events newest first, and false when that can't be told: no events, no
// times, or a last event that ends the turn, which the next drive reads.
func quietFor(newest []SessionEvent, now time.Time) (time.Duration, bool) {
	if len(newest) == 0 || newest[0].CreatedAtNS == 0 {
		return 0, false
	}
	if t := newest[0].Type; t == "turn_complete" || t == "session_closed" {
		return 0, false
	}
	return now.Sub(time.Unix(0, newest[0].CreatedAtNS)), true
}

// isQuiet reports whether a session silent for d is stalled.
func isQuiet(d time.Duration, known bool) bool { return known && d >= quietAfter }

// stepSample is one finished turn of a step.
type stepSample struct {
	Recipe   string        `json:"recipe"`
	State    string        `json:"state"`
	Finished time.Time     `json:"finished"`
	Took     time.Duration `json:"took"`
}

// turnSamples are a run's completed turns, with how long each took.
func turnSamples(recipe string, events []runner.Event) []stepSample {
	started := map[int]runner.Event{}
	var out []stepSample
	for _, ev := range events {
		switch ev.Type {
		case runner.TurnStarted:
			started[ev.Turn] = ev
		case runner.TurnFinished:
			st, ok := started[ev.Turn]
			if ok && ev.Result != nil && ev.Result.Status == provider.Completed && !st.Time.IsZero() && ev.Time.After(st.Time) {
				out = append(out, stepSample{Recipe: recipe, State: st.State, Finished: ev.Time, Took: ev.Time.Sub(st.Time)})
			}
		}
	}
	return out
}

// stallCache is what checkStalls keeps between passes. The record of what
// was told is the app's; this only saves reading it again.
type stallCache struct {
	ended   map[string][]stepSample // ended runs' samples, which never change; kept in stall-samples.json
	loaded  bool
	limits  map[string]cachedLimit // by recipe/state
	told    map[string]bool        // run/turn/kind told or claimed
	checked map[string]time.Time   // run/turn: when its session was last read for quiet
}

type cachedLimit struct {
	at    time.Time
	limit stepLimit
}

// stall is a running turn found stalled.
type stall struct {
	run     Run
	turn    RunTurn
	kinds   []string
	ran     time.Duration
	limit   stepLimit
	quiet   time.Duration // 0 when unknown
	newest  []SessionEvent
	lineErr error // why the session's events couldn't be read
}

// clock is the time checkStalls reads: Now when set (see now in mandate.go).
func (c *Conductor) clock() time.Time { return c.now() }

// checkStalls tells each project's lead about its tasks stalled inside a
// turn, once per turn and kind. Runs with no project, or whose project has
// no lead, are left alone, and so are runs waiting on a person: only a
// running turn can stall. A lead that is busy is told on a later pass.
func (c *Conductor) checkStalls(ctx context.Context, runs []Run) error {
	if c.JPow == nil {
		return nil
	}
	sc := &c.stalls
	if sc.told == nil {
		sc.told, sc.checked, sc.limits = map[string]bool{}, map[string]time.Time{}, map[string]cachedLimit{}
	}
	now := c.clock()
	open := map[string]bool{}
	var found []*stall
	for _, r := range runs {
		t := r.Turn
		if r.Status != "running" || t == nil || t.Status != "running" {
			continue
		}
		started, err := time.Parse(time.RFC3339Nano, t.Started)
		if err != nil {
			continue
		}
		key := r.ID + "/" + strconv.Itoa(t.Turn)
		open[key] = true
		if c.project(r) == "" {
			continue
		}
		found = append(found, &stall{run: r, turn: *t, ran: now.Sub(started)})
	}
	// Keep only open turns, so a long-lived watcher's caches don't grow.
	maps.DeleteFunc(sc.told, func(k string, _ bool) bool { k, _, _ = strings.Cut(k, ":"); return !open[k] })
	maps.DeleteFunc(sc.checked, func(k string, _ time.Time) bool { return !open[k] })

	var errs []error
	var agents []Agent
	agentsRead := false
	for _, s := range found {
		key := s.run.ID + "/" + strconv.Itoa(s.turn.Turn)
		told := func(kind string) bool { return sc.told[key+":"+kind] }
		if s.ran >= stallFloor && !told(stallTime) {
			lim, err := c.stepLimit(ctx, runs, s.run.Recipe, s.turn.State, now)
			if err != nil {
				errs = append(errs, fmt.Errorf("run %s: the limit of %s: %w", s.run.ID, s.turn.State, err))
				continue
			}
			s.limit = lim
			if s.ran >= lim.Max {
				s.kinds = append(s.kinds, stallTime)
			}
		}
		// Script steps count only by time.
		if s.turn.Role != "" && s.turn.Session != "" && s.ran >= quietAfter && !told(stallQuiet) && now.Sub(sc.checked[key]) >= quietEvery {
			sc.checked[key] = now
			newest, _, err := c.JPow.API.Before(ctx, s.turn.Session, "")
			if err != nil {
				// A stall by time is still told, without the events.
				errs = append(errs, fmt.Errorf("run %s: read session %s: %w", s.run.ID, s.turn.Session, err))
				s.lineErr = err
			} else if d, ok := quietFor(newest, now); ok {
				s.quiet = d
				if isQuiet(d, ok) {
					s.kinds = append(s.kinds, stallQuiet)
				}
			}
			s.newest = newest
		}
		if len(s.kinds) == 0 {
			continue
		}
		if !agentsRead {
			var err error
			if agents, err = c.App.Agents(ctx); err != nil {
				return errors.Join(append(errs, fmt.Errorf("read agents: %w", err))...)
			}
			agentsRead = true
		}
		lead := c.leadOf(agents, c.project(s.run))
		if lead == nil {
			continue
		}
		if s.limit.Max == 0 {
			lim, err := c.stepLimit(ctx, runs, s.run.Recipe, s.turn.State, now)
			if err != nil {
				errs = append(errs, fmt.Errorf("run %s: the limit of %s: %w", s.run.ID, s.turn.State, err))
				continue
			}
			s.limit = lim
		}
		if s.newest == nil && s.lineErr == nil && s.turn.Session != "" {
			s.newest, _, s.lineErr = c.JPow.API.Before(ctx, s.turn.Session, "")
		}
		if err := c.tellStall(ctx, lead, s, now); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// tellStall claims a stall in the run's events, sends it to the lead, and
// gives the claim back when the lead refused it.
//
// ponytail: a pass that dies between the claim and the send leaves the
// stall claimed and untold, rather than risk telling it twice.
func (c *Conductor) tellStall(ctx context.Context, lead *Agent, s *stall, now time.Time) error {
	sc := &c.stalls
	key := s.run.ID + "/" + strconv.Itoa(s.turn.Turn)
	status, err := c.JPow.API.Status(ctx, lead.Session)
	switch {
	case err != nil:
		return fmt.Errorf("run %s: lead %s: %w", s.run.ID, lead.Session, err)
	case status == sessionClosed:
		if c.closed == nil {
			c.closed = map[string]bool{}
		}
		c.closed[lead.Session] = true
		fmt.Fprintf(c.Out, "run %s: lead %s has closed; its stall goes untold\n", s.run.ID, lead.Session)
		return nil
	case status == "active":
		return nil // busy: the next pass tries again
	}
	// No turn starts on the run while its drive.lock is held, so nothing
	// else takes the seqs this appends.
	release, err := c.claim(s.run.ID)
	if errors.Is(err, errStarting) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("run %s: %w", s.run.ID, err)
	}
	defer release()
	events, err := c.App.Events(ctx, s.run.ID)
	if err != nil {
		return fmt.Errorf("run %s: read events: %w", s.run.ID, err)
	}
	if !turnRunning(events, s.turn.Turn) {
		return nil // it moved on since the runs were read
	}
	done := stallState(events, s.turn.Turn)
	kinds := slices.DeleteFunc(slices.Clone(s.kinds), func(k string) bool {
		if done[k] == stallTold || done[k] == stallTelling {
			// Told, or claimed by a pass that died before it said how the
			// send went: it is never sent twice.
			sc.told[key+":"+k] = true
			return true
		}
		return false
	})
	if len(kinds) == 0 {
		return nil
	}
	s.kinds = kinds
	reason := strings.Join(kinds, " ")
	mark := func(seq int, outcome, note string) error {
		return c.App.Append(ctx, s.run.ID, runner.Event{Seq: seq, Time: time.Now().UTC(), Type: leadStalled, Turn: s.turn.Turn,
			State: s.turn.State, Session: lead.Session, Reason: reason, Outcome: outcome, Note: note})
	}
	// settle records how the send went after the claim. Nothing else should
	// write the run while its lock is held, but if something did, the
	// outcome goes after it rather than being lost.
	settle := func(outcome, note string) error {
		next := len(events) + 2
		for range 3 {
			err := mark(next, outcome, note)
			if !errors.Is(err, runner.ErrSeqTaken) {
				return err
			}
			evs, rerr := c.App.Events(ctx, s.run.ID)
			if rerr != nil {
				return rerr
			}
			next = len(evs) + 1
		}
		return fmt.Errorf("the run's events keep moving")
	}
	seq := len(events) + 1
	if err := mark(seq, stallTelling, ""); err != nil {
		if errors.Is(err, runner.ErrSeqTaken) {
			return nil // another writer came first: the next pass reads what it did
		}
		return fmt.Errorf("run %s: claim its stall: %w", s.run.ID, err)
	}
	err = c.JPow.API.Send(ctx, lead.Session, c.stalledMessage(s, now))
	if st := sessionStatus(err); st >= 400 && st < 500 {
		// The lead never got it: give the claim back for a later pass. A
		// busy lead is no error.
		if rerr := settle(stallNotTold, clip(err.Error(), 200)); rerr != nil {
			return fmt.Errorf("run %s: its stall stays untold: %w", s.run.ID, rerr)
		}
		if st != 409 {
			return fmt.Errorf("run %s: tell lead %s of its stall: %w", s.run.ID, lead.Session, err)
		}
		return nil
	}
	for _, k := range kinds {
		sc.told[key+":"+k] = true
	}
	if err != nil {
		// The lead may have it: keep the claim, so no pass sends it again.
		return fmt.Errorf("run %s: tell lead %s of its stall, maybe: %w", s.run.ID, lead.Session, err)
	}
	fmt.Fprintf(c.Out, "run %s: told its lead (agent %d) turn %d is stalled (%s)\n", s.run.ID, lead.ID, s.turn.Turn, reason)
	if err := settle(stallTold, ""); err != nil {
		return fmt.Errorf("run %s: record that its lead was told of its stall: %w", s.run.ID, err)
	}
	return nil
}

// turnRunning reports whether a run's events leave the turn running.
func turnRunning(events []runner.Event, turn int) bool {
	running := false
	for _, ev := range events {
		switch {
		case ev.Type == runner.TurnStarted && ev.Turn == turn:
			running = true
		case ev.Type == runner.TurnFinished && ev.Turn == turn, ev.Type == runner.RunEnded, ev.Type == runner.Waiting:
			running = false
		}
	}
	return running
}

// stallState is the outcome of the last lead_stalled event of a turn, by
// kind: telling, told or not_told.
func stallState(events []runner.Event, turn int) map[string]string {
	out := map[string]string{}
	for _, ev := range events {
		if ev.Type == leadStalled && ev.Turn == turn {
			for _, k := range strings.Fields(ev.Reason) {
				out[k] = ev.Outcome
			}
		}
	}
	return out
}

// stepLimit is the time limit of a recipe's step, from its turns that
// finished in the last 30 days, kept for limitTTL.
func (c *Conductor) stepLimit(ctx context.Context, runs []Run, recipe, state string, now time.Time) (stepLimit, error) {
	sc := &c.stalls
	key := recipe + "/" + state
	if l, ok := sc.limits[key]; ok && now.Sub(l.at) < limitTTL {
		return l.limit, nil
	}
	samples, err := c.recipeSamples(ctx, runs, recipe, now)
	if err != nil {
		return stepLimit{}, err
	}
	var took []time.Duration
	for _, s := range samples {
		if s.State == state && now.Sub(s.Finished) <= stallWindow {
			took = append(took, s.Took)
		}
	}
	lim := timeLimit(took)
	sc.limits[key] = cachedLimit{now, lim}
	return lim, nil
}

// recipeSamples reads the finished turns of a recipe's runs touched in the
// last 30 days. An ended run's are kept in stall-samples.json, so it is read
// once per box.
func (c *Conductor) recipeSamples(ctx context.Context, runs []Run, recipe string, now time.Time) ([]stepSample, error) {
	sc := &c.stalls
	path := filepath.Join(c.State, "stall-samples.json")
	if !sc.loaded {
		sc.ended = map[string][]stepSample{}
		if b, err := os.ReadFile(path); err == nil {
			json.Unmarshal(b, &sc.ended) // a bad file is read again from the app
		}
		sc.loaded = true
	}
	dirty := false
	var out []stepSample
	for _, r := range runs {
		if r.Recipe != recipe {
			continue
		}
		if t, err := time.Parse(time.RFC3339Nano, r.Updated); err == nil && now.Sub(t) > stallWindow {
			continue
		}
		ended := r.Status != "" && r.Status != "running" && r.Status != "waiting"
		samples, ok := sc.ended[r.ID]
		if !ok || !ended {
			events, err := c.App.Events(ctx, r.ID)
			if err != nil {
				return nil, fmt.Errorf("run %s: read events: %w", r.ID, err)
			}
			samples = turnSamples(r.Recipe, events)
			if ended {
				sc.ended[r.ID], dirty = samples, true
			}
		}
		out = append(out, samples...)
	}
	if dirty {
		// Forget what fell out of the window.
		maps.DeleteFunc(sc.ended, func(_ string, ss []stepSample) bool {
			return !slices.ContainsFunc(ss, func(s stepSample) bool { return now.Sub(s.Finished) <= stallWindow })
		})
		if b, err := json.Marshal(sc.ended); err == nil {
			os.MkdirAll(c.State, 0o755)
			os.WriteFile(path, b, 0o644) // only a cache
		}
	}
	return out, nil
}

// stalledMessage is what a lead is told about a stalled turn.
func (c *Conductor) stalledMessage(s *stall, now time.Time) string {
	r, t := s.run, s.turn
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }
	var why []string
	for _, k := range s.kinds {
		switch k {
		case stallTime:
			why = append(why, fmt.Sprintf("it has run %s, past its limit of %s", span(s.ran), span(s.limit.Max)))
		case stallQuiet:
			why = append(why, fmt.Sprintf("its session has shown nothing new for %s", span(s.quiet)))
		}
	}
	p("factory-stalled: %s/%d\n\n", r.ID, t.Turn)
	p("A task in your project %s looks stuck inside a turn: %s. Look at the worker's session, then nudge it, or stop the task and start it again with a better one. Don't sleep-wait on it.\n\n", c.project(r), strings.Join(why, ", and "))
	title := r.ID
	if r.Name != "" {
		title += " (" + r.Name + ")"
	}
	p("- Task %s: %s\n", title, clip(r.Task, 200))
	if t.Role != "" {
		p("- Step: %s, by the %s\n", t.State, t.Role)
	} else {
		p("- Step: %s, a script: %s\n", t.State, clip(t.Command, 200))
	}
	p("- Running: %s; normal: %s\n", span(s.ran), normal(s.limit))
	if s.quiet > 0 {
		p("- Last session event: %s ago\n", span(s.quiet))
	}
	session := t.URL
	if session == "" && t.Session != "" {
		session = HomeURL(t.Session)
	}
	if session != "" {
		p("- Session: %s\n", session)
	}
	if r.PR != "" {
		p("- PR: %s\n", r.PR)
	}
	if t.Session != "" {
		p("\n## Last session events\n\n")
		lines := eventLines(s.newest, now, stallLines)
		switch {
		case s.lineErr != nil:
			p("(couldn't read them: %s)\n", clip(s.lineErr.Error(), 200))
		case len(lines) == 0:
			p("(none)\n")
		}
		for _, l := range lines {
			p("- %s\n", l)
		}
	}
	app := c.appName()
	p("\n## What you can do\n\n")
	if t.Session != "" {
		p("- Nudge: message the worker's session with what it seems stuck on. A session refuses a message with a 409 while its turn runs; then stop the task instead.\n\n")
		p("```sh\ninternalappsproxy-client --method POST --data @- remoteagentapi /api/sessions/%s/messages <<'EOF'\n", t.Session)
		p("%s\nEOF\n```\n\n", jsonLine(map[string]any{"message": "<what it seems stuck on, and what to do>"}))
	}
	p("- Stop the task, then start it again with a better task:\n\n")
	p("```sh\ninternalappsproxy-client --app %s --data @- /api/requests <<'EOF'\n", app)
	p("%s\nEOF\n```\n\n", jsonLine(map[string]any{"kind": "stop", "run_id": r.ID, "note": "<why>", "by": "lead"}))
	p("- Tell the chief of staff only if it is still stuck after that.\n")
	return b.String()
}

// normal says what a step's turns normally take.
func normal(l stepLimit) string {
	if l.Samples < stallSamples {
		return fmt.Sprintf("unknown, with %d finished turns of this step in 30 days, so its limit is %s", l.Samples, span(l.Max))
	}
	return fmt.Sprintf("p90 %s over %d finished turns in 30 days, so its limit is %s", span(l.P90), l.Samples, span(l.Max))
}

// eventLines are a session's last n events, from its events newest first,
// oldest first and one line each. A message's chunks make one line.
func eventLines(newest []SessionEvent, now time.Time, n int) []string {
	type line struct {
		at        int64
		typ, text string
	}
	var lines []line
	for i := len(newest) - 1; i >= 0; i-- {
		ev := newest[i]
		text := ev.Text
		if ev.Title != "" {
			text = ev.Title
			if ev.Status != "" {
				text += " [" + ev.Status + "]"
			}
		}
		if ev.StopReason != "" {
			text = ev.StopReason
		}
		if l := len(lines) - 1; l >= 0 && strings.HasSuffix(ev.Type, "_chunk") && lines[l].typ == ev.Type {
			lines[l].text += text
			lines[l].at = ev.CreatedAtNS
			continue
		}
		lines = append(lines, line{ev.CreatedAtNS, ev.Type, text})
	}
	lines = lines[max(0, len(lines)-n):]
	out := make([]string, len(lines))
	for i, l := range lines {
		s := l.typ
		if l.at != 0 {
			s = span(now.Sub(time.Unix(0, l.at))) + " ago, " + s
		}
		if text := strings.Join(strings.Fields(l.text), " "); text != "" {
			if len(text) > 160 {
				text = text[:160] + "..."
			}
			s += ": " + text
		}
		out[i] = s
	}
	return out
}

// span is a duration to the minute, as people say it.
func span(d time.Duration) string {
	m := int(d.Round(time.Minute) / time.Minute)
	switch {
	case m < 1:
		return "under a minute"
	case m < 60:
		return fmt.Sprintf("%dm", m)
	default:
		return fmt.Sprintf("%dh%02dm", m/60, m%60)
	}
}
