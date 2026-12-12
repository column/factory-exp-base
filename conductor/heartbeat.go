package conductor

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"factory/loops/runner"
)

// Beyond the notices, the chief of staff is woken for a stall its lead
// didn't clear, an open decision or plan that needs its OK, and an idle lead
// with messages queued for it; and when nothing went to it for
// chief_heartbeat while a judgment item it wasn't told of waits on it, it
// gets a factory-digest so it can run its wake routine. Wakes are capped per
// Pacific day.

const (
	chiefHeartbeat      = 30 * time.Minute // chief_heartbeat's default
	chiefHeartbeatNight = 2 * time.Hour    // chief_heartbeat_night's default
	chiefWakeCap        = 60               // chief_wake_cap's default
	chiefQueueDoc       = "queue"          // the chief's queued messages for leads
)

// pacific is the zone of the wake cap's day and the night.
var pacific = func() *time.Location {
	loc, err := time.LoadLocation("America/Los_Angeles")
	if err != nil {
		return time.FixedZone("PST", -8*3600)
	}
	return loc
}()

// night reports whether t is overnight in Pacific time: 22:00 to 07:00.
func night(t time.Time) bool {
	h := t.In(pacific).Hour()
	return h >= 22 || h < 7
}

// parseEvery parses chief_heartbeat or chief_heartbeat_night: a duration,
// or off (0). Empty is def.
func parseEvery(key, s string, def time.Duration) (time.Duration, error) {
	switch s {
	case "":
		return def, nil
	case "off":
		return 0, nil
	}
	d, err := time.ParseDuration(s)
	if err != nil || d < time.Minute {
		return 0, fmt.Errorf("factory.yaml: %s is %q; want a duration of a minute or more, such as %s, or off", key, s, def)
	}
	return d, nil
}

// heartbeat is how long the chief may go without a message before it gets
// a digest at t; 0 is never.
func (c Config) heartbeat(t time.Time) time.Duration {
	if night(t) {
		d, _ := parseEvery("chief_heartbeat_night", c.ChiefHeartbeatNight, chiefHeartbeatNight)
		return d
	}
	d, _ := parseEvery("chief_heartbeat", c.ChiefHeartbeat, chiefHeartbeat)
	return d
}

// wakeCap is how many times a Pacific day the chief may be woken.
func (c Config) wakeCap() int {
	if c.ChiefWakeCap != nil {
		return *c.ChiefWakeCap
	}
	return chiefWakeCap
}

// capExempt reports whether an item still goes at the wake cap: a wait on
// the person, or what holds the tick back.
func capExempt(n notice) bool {
	return strings.HasPrefix(n.key, "wait:") || strings.HasPrefix(n.key, "tick:")
}

// judgment reports whether an item is the chief's to judge, so that it
// may bring a digest: an open plan or decision, a stall its lead didn't
// clear, a task waiting on the person (their desk), or a refused
// auto-merge. Idle leads, PRs and holds of the tick never do.
func judgment(n notice) bool {
	for _, p := range []string{"doc:", "stalled:", "wait:", "automerge:"} {
		if strings.HasPrefix(n.key, p) {
			return true
		}
	}
	return false
}

// taskLine is an item's line about a task.
func taskLine(what string, run Run, link string) string {
	line := fmt.Sprintf("%s: task %s (%s)", what, run.ID, summary(run.Task))
	if run.Effort != "" {
		line += ", project " + run.Effort
	}
	return line + ": " + link
}

// stallClear is how long a project's lead has to clear a stall it was told
// of before the chief hears of it.
const stallClear = 15 * time.Minute

// stallItems are the turns still running stallClear after their lead was
// told they stalled (stalls.go).
func (c *Conductor) stallItems(ctx context.Context, runs []Run) []notice {
	now := c.clock()
	var items []notice
	for _, r := range runs {
		t := r.Turn
		if r.Status != "running" || t == nil || t.Status != "running" || c.project(r) == "" {
			continue
		}
		events, err := c.App.Events(ctx, r.ID)
		if err != nil {
			continue
		}
		for _, ev := range events {
			if ev.Type == leadStalled && ev.Turn == t.Turn && ev.Outcome == stallTold && now.Sub(ev.Time) >= stallClear {
				items = append(items, notice{key: fmt.Sprintf("stalled:%s:%d", r.ID, t.Turn),
					line: taskLine(fmt.Sprintf("Stalled at %s, and its lead hasn't cleared it %s after it was told", t.State, span(now.Sub(ev.Time))), r, c.runLink(r))})
				break
			}
		}
	}
	return items
}

// stallOpen reports whether key is a stalled: key whose turn still runs.
func stallOpen(runs []Run, key string) bool {
	rest, ok := strings.CutPrefix(key, "stalled:")
	i := strings.LastIndex(rest, ":")
	if !ok || i < 0 {
		return false
	}
	for _, r := range runs {
		if r.ID == rest[:i] && r.Status == "running" && r.Turn != nil && strconv.Itoa(r.Turn.Turn) == rest[i+1:] {
			return true
		}
	}
	return false
}

// openDocs are the decisions/* and plans/* documents whose front matter
// says status: open, each version once: in the factory's notebook, or in a
// project's when the front matter names column/column, infra, grants or
// prod.
func (c *Conductor) openDocs(ctx context.Context) ([]notice, error) {
	all, err := c.App.Notes(ctx, "")
	if err != nil {
		return nil, fmt.Errorf("read the notebook: %w", err)
	}
	var items []notice
	for _, n := range all {
		id, ok := strings.CutPrefix(n.Scope, "project:")
		if !ok && n.Scope != "factory" || !strings.HasPrefix(n.Name, "decisions/") && !strings.HasPrefix(n.Name, "plans/") {
			continue
		}
		full, err := c.App.Note(ctx, n.ID)
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", n.Name, err)
		}
		front, status := docStatus(full.Body)
		if status != "open" || ok && !needsChief.MatchString(front) {
			continue
		}
		link := "https://internalapps.column.com/" + c.appName() + "/?proj=" + id + "&tab=notebook"
		if !ok {
			link = "https://internalapps.column.com/" + c.appName() + "/?tab=notebook"
		}
		items = append(items, notice{key: fmt.Sprintf("doc:%d:%d", n.ID, full.Version), line: fmt.Sprintf("Open: %s (version %d) in %s: %s", n.Name, full.Version, n.Scope, link)})
	}
	return items, nil
}

// needsChief is what a project's plan names in its front matter when it
// needs the chief's OK.
var needsChief = regexp.MustCompile(`(?i)column/column\b|\binfra|\bgrants?\b|\bprod\b`)

// docStatus is a document's YAML front matter and the status in it, if any.
func docStatus(body string) (front, status string) {
	body = strings.ReplaceAll(body, "\r\n", "\n")
	rest, ok := strings.CutPrefix(strings.TrimLeft(body, " \n"), "---\n")
	if !ok {
		return "", ""
	}
	front, _, ok = strings.Cut(rest, "\n---")
	var fm struct{ Status string }
	if !ok || yaml.Unmarshal([]byte(front), &fm) != nil {
		return "", ""
	}
	return front, fm.Status
}

// queued is one message in the chief's queue doc: to is the lead's agent id.
type queued struct {
	To      any    `json:"to"`
	Message string `json:"message"`
	Since   string `json:"since"`
}

// lead is a project's lead with its session's status.
type lead struct {
	Agent
	idle bool
}

// leads are the agents leading a project, with whether each is idle.
func (c *Conductor) leads(ctx context.Context, agents []Agent) []lead {
	var out []lead
	for _, a := range agents {
		if a.Role != "lead" || a.Project == nil || a.Session == "" || c.closed[a.Session] {
			continue
		}
		st, err := c.JPow.API.Status(ctx, a.Session)
		out = append(out, lead{a, err == nil && st == "idle"})
	}
	return out
}

// queueItems are the idle leads with messages queued for them in the
// chief's queue doc, keyed by what is queued.
func queueItems(body string, leads []lead) ([]notice, error) {
	var q []queued
	if err := json.Unmarshal([]byte(body), &q); err != nil {
		return nil, fmt.Errorf("%s is not [{\"to\", \"message\", \"since\"}]: %w", chiefQueueDoc, err)
	}
	var items []notice
	for _, l := range leads {
		var msgs []string
		for _, m := range q {
			if strings.TrimPrefix(fmt.Sprint(m.To), "agent:") == strconv.FormatInt(l.ID, 10) {
				msgs = append(msgs, m.Message)
			}
		}
		if !l.idle || len(msgs) == 0 {
			continue
		}
		h := sha256.Sum256([]byte(strings.Join(msgs, "\x00")))
		items = append(items, notice{key: fmt.Sprintf("queue:%d:%s", l.ID, hex.EncodeToString(h[:6])),
			line: fmt.Sprintf("The lead of project %s (agent %d) is idle, with %d messages queued for it in your %s doc: send them", l.Project.Name, l.ID, len(msgs), chiefQueueDoc)})
	}
	return items, nil
}

// handled counts what the conductor did since t, in tasks touched since:
// retries, and messages to leads.
func (c *Conductor) handled(ctx context.Context, runs []Run, since time.Time) (retried, leads int) {
	for _, r := range runs {
		if u, err := time.Parse(time.RFC3339Nano, r.Updated); err != nil || u.Before(since) {
			continue
		}
		events, _ := c.App.Events(ctx, r.ID)
		for _, ev := range events {
			switch {
			case ev.Time.Before(since):
			case ev.Type == runner.TurnRetry, ev.Type == runner.Answered && ev.Note == infraNote:
				retried++
			case (ev.Type == leadTold || ev.Type == leadStalled) && ev.Outcome == toldLead:
				leads++
			}
		}
	}
	return retried, leads
}

// sinceLines are what every message to the chief ends with: one line of
// what the conductor handled since its last wake, and its wakes today.
func (c *Conductor) sinceLines(ctx context.Context, doc notices, runs []Run) string {
	retried, leads := c.handled(ctx, runs, doc.Wake)
	return fmt.Sprintf("\nHandled since your last wake: %d merged, %d retried, %d sent to leads; %d refused (409); %d/%d wakes today.\n",
		doc.Auto, retried, leads, doc.Busy, doc.Wakes+1, c.Config.wakeCap())
}

// digest is the heartbeat message: the factory at a glance.
func (c *Conductor) digest(ctx context.Context, runs []Run, leads []lead, docs []notice, quiet time.Duration, states map[string]*prStatus) string {
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }
	byProject, open, prs := map[string][]string{}, 0, []string{}
	var projects []string
	factory := c.factoryRepos()
	for _, r := range runs {
		if r.Status == "running" || r.Status == "waiting" {
			proj := r.Effort
			if proj == "" {
				proj = "(no project)"
			}
			if byProject[proj] == nil {
				projects = append(projects, proj)
			}
			name := r.Name
			if name == "" {
				name = r.ID
			}
			byProject[proj] = append(byProject[proj], fmt.Sprintf("%s (%s at %s)", name, r.Status, r.State))
			open++
		}
		if r.PR != "" && r.PRState == "" && !c.prSettled(ctx, r.PR, states) {
			who := "for " + c.person() + " to review"
			if factory[prRepo(r.PR)] {
				who = "for the chief of staff to merge"
			}
			prs = append(prs, fmt.Sprintf("- %s: %s (%s)", r.ID, r.PR, who))
		}
	}
	p("factory-digest: %d tasks open, %d open docs\n\n", open, len(docs))
	p("From the conductor: nothing has gone to you for %s, so here is the factory. Run your wake routine; tell %s only what needs them.\n", span(quiet), c.person())
	section := func(title string, lines []string) {
		if len(lines) > 0 {
			p("\n## %s\n\n%s\n", title, strings.Join(lines, "\n"))
		}
	}
	var tasks []string
	for _, proj := range projects {
		tasks = append(tasks, fmt.Sprintf("- %s: %s", proj, strings.Join(byProject[proj], ", ")))
	}
	section("Tasks by project", tasks)
	var idle []string
	for _, l := range leads {
		if l.idle {
			idle = append(idle, fmt.Sprintf("- %s (agent %d)", l.Project.Name, l.ID))
		}
	}
	section("Idle leads", idle)
	section("Open PRs from tasks", prs)
	var lines []string
	for _, d := range docs {
		lines = append(lines, "- "+d.line)
	}
	section("Open decisions and plans", lines)
	return b.String()
}
