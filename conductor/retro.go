package conductor

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"time"
)

// The mandate's retro: the brief also gathers what the retro and
// housekeeping steps read, and housekeeping-check holds housekeeping to
// what it may do. The retro and its housekeeping log are the notebook doc
// factory/retro/<date>, the date in the mandate's zone.

// idleFor is how long a doc or a project goes untouched before the brief
// lists it.
const idleFor = 14 * 24 * time.Hour

// RetroDoc names a day's retro doc in the factory scope.
func RetroDoc(day time.Time) string { return "retro/" + day.Format("2006-01-02") }

type projectInfo struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	CreatedAt string `json:"created_at"`
}

func (a App) projects(ctx context.Context) ([]projectInfo, error) {
	var out struct{ Projects []projectInfo }
	return out.Projects, a.call(ctx, "GET", "/api/projects", nil, &out)
}

func parseTime(s string) time.Time { t, _ := time.Parse(time.RFC3339, s); return t }

// list joins up to n items, saying how many more there are.
func list(items []string, n int) string {
	if len(items) == 0 {
		return "none"
	}
	if len(items) > n {
		return strings.Join(items[:n], ", ") + fmt.Sprintf(", and %d more", len(items)-n)
	}
	return strings.Join(items, ", ")
}

func live(r Run) bool { return r.Status == "running" || r.Status == "waiting" }

// writeRetro prints the brief's retro sections, one line each where it can:
// a section that can't be read says so and the rest go on.
func (b Brief) writeRetro(ctx context.Context, out io.Writer) {
	p := func(format string, args ...any) { fmt.Fprintf(out, format+"\n", args...) }
	ago := func(t time.Time) string { return fmt.Sprintf("%dh", int(b.Now.Sub(t).Hours())) }
	since := b.Now.Add(-mandateWindow)
	if b.Sessions != nil {
		msgs, err := b.chiefMessages(ctx, since)
		if err != nil {
			p("%s's messages to the chief of staff: could not read them: %v", b.Config.Person, err)
		} else {
			p("%s's messages to the chief of staff in the last day (%d): %s", b.Config.Person, len(msgs), list(msgs, 6))
		}
	}
	projects, perr := b.App.projects(ctx)
	notes, nerr := b.App.Notes(ctx, "") // every scope
	runs, rerr := b.App.Runs(ctx)
	if perr == nil && nerr == nil {
		var states []string
		for _, pj := range projects {
			i := slices.IndexFunc(notes, func(n Note) bool { return n.Scope == fmt.Sprintf("project:%d", pj.ID) && n.Name == "state" })
			if i < 0 {
				states = append(states, pj.Name+" none")
			} else {
				states = append(states, fmt.Sprintf("%s doc %d, %s old", pj.Name, notes[i].ID, ago(parseTime(notes[i].Updated))))
			}
		}
		p("Projects' state docs: %s", list(states, 8))
	}
	if nerr == nil {
		var stale []string
		for _, n := range notes {
			if b.Now.Sub(parseTime(n.Updated)) > idleFor && !strings.HasPrefix(n.Name, "archive/") {
				stale = append(stale, fmt.Sprintf("%s/%s (doc %d)", n.Scope, n.Name, n.ID))
			}
		}
		p("Notebook docs untouched for %s: %s", days(idleFor), list(stale, 8))
		day := b.Now.In(b.Config.MandateAt.zone()).AddDate(0, 0, -1)
		yday, fix := RetroDoc(day), "factory/"+MandateRun(day.Format("20060102"))
		if i := slices.IndexFunc(notes, func(n Note) bool { return n.Scope == "factory" && n.Name == yday }); i >= 0 {
			p("Yesterday's retro: factory/%s, GET /api/notebook/%d. Its fix is the PR from %s in your PRs above, if any.", yday, notes[i].ID, fix)
		} else {
			p("Yesterday's retro: no factory/%s.", yday)
		}
	}
	if perr == nil && rerr == nil {
		var idle []string
		for _, pj := range projects {
			last := parseTime(pj.CreatedAt)
			busy := false
			for _, r := range runs {
				if r.Effort == pj.Name {
					busy = busy || live(r)
					if t := parseTime(r.Updated); t.After(last) {
						last = t
					}
				}
			}
			if !busy && b.Now.Sub(last) > idleFor {
				idle = append(idle, fmt.Sprintf("%s (project %d)", pj.Name, pj.ID))
			}
		}
		p("Projects idle for %s with nothing running: %s", days(idleFor), list(idle, 8))
	}
	if rerr == nil {
		var open []string
		for _, r := range runs {
			if r.PR != "" && r.PRState == "" && !strings.HasPrefix(r.ID, mandateRecipe+"-") {
				open = append(open, fmt.Sprintf("%s (%s, %s)", r.PR, r.ID, r.Status))
			}
		}
		p("Open PRs from tasks: %s", list(open, 8))
	}
	var stats struct {
		Workflows []struct {
			Recipe        string  `json:"recipe"`
			Runs          int     `json:"runs"`
			Failed        int     `json:"failed"`
			Rate          float64 `json:"success_rate"`
			Interventions struct {
				PerPR float64 `json:"per_pr"`
			} `json:"interventions"`
		} `json:"workflows"`
	}
	if err := b.App.call(ctx, "GET", "/api/workflows/stats", nil, &stats); err == nil {
		var by []string
		for _, w := range stats.Workflows {
			by = append(by, fmt.Sprintf("%s %d tasks, %d failed, %.0f%% ok, %.2f interventions/PR", w.Recipe, w.Runs, w.Failed, 100*w.Rate, w.Interventions.PerPR))
		}
		p("Per recipe (GET /api/workflows/stats): %s", list(by, 6))
	}
	for _, repo := range b.repos() {
		branches, err := mergedBranches(ctx, b.Exec, repo)
		if err != nil {
			p("Merged factory/* branches in %s: could not list them: %v", repo, err)
			continue
		}
		p("Merged factory/* branches still in %s: %s", repo, list(branches, 8))
	}
}

// repos are the repos housekeeping may touch: the person's and the engine's.
func (b Brief) repos() []string {
	if b.Config.EngineRepo == "" || b.Config.EngineRepo == b.Repo {
		return []string{b.Repo}
	}
	return []string{b.Config.EngineRepo, b.Repo}
}

// chiefMessages returns the person's messages to the chief of staff since
// a time, oldest first, each cut short. The factory's own messages start
// "factory-".
func (b Brief) chiefMessages(ctx context.Context, since time.Time) ([]string, error) {
	agents, err := b.App.Agents(ctx)
	if err != nil {
		return nil, err
	}
	chief := (&Conductor{}).chiefOf(agents)
	if chief == nil {
		return nil, nil
	}
	// The newest page is enough for a day of messages to one session.
	page, _, err := b.Sessions.Before(ctx, chief.Session, "")
	if err != nil {
		return nil, err
	}
	var evs []SessionEvent
	for _, ev := range page {
		if ev.CreatedAtNS != 0 && ev.CreatedAtNS < since.UnixNano() {
			break
		}
		evs = append(evs, ev)
	}
	slices.Reverse(evs)
	var msgs []string
	var text strings.Builder
	flush := func() {
		if t := strings.Join(strings.Fields(text.String()), " "); t != "" && !strings.HasPrefix(t, "factory-") {
			msgs = append(msgs, fmt.Sprintf("%q", clip(t, 80)))
		}
		text.Reset()
	}
	for _, ev := range evs {
		if ev.Type == "user_message_chunk" {
			text.WriteString(ev.Text)
		} else {
			flush()
		}
	}
	flush()
	return msgs, nil
}

// mergedBranches lists a repo's factory/* branches whose PR merged.
func mergedBranches(ctx context.Context, exec Exec, repo string) ([]string, error) {
	out, stderr, err := exec(ctx, nil, "gh", "api", "--paginate", "repos/"+repo+"/git/matching-refs/heads/factory/", "--jq", ".[].ref")
	if err != nil {
		return nil, fmt.Errorf("gh api: %v: %s", err, strings.TrimSpace(string(stderr)))
	}
	prs, err := listPRs(ctx, exec, repo, "--state", "merged")
	if err != nil {
		return nil, err
	}
	var merged []string
	for _, ref := range strings.Fields(string(out)) {
		br := strings.TrimPrefix(ref, "refs/heads/")
		if slices.ContainsFunc(prs, func(pr mandatePR) bool { return pr.HeadRefName == br && pr.State == "MERGED" }) {
			merged = append(merged, br)
		}
	}
	return merged, nil
}

// logLine is an action in the retro doc's housekeeping log.
// The log is the "- " lines under the doc's "## Housekeeping" heading.
var logLine = regexp.MustCompile("^- `?(close-pr|delete-branch|archive-doc|refresh-doc|retire-project) ([^` ]+)(?: ([^` ]+))?")

// Housekeeping is the check after the housekeeping step: it reads the
// actions logged in today's retro doc and checks each against GitHub and the
// app. It prints what it found, and returns ErrGate when housekeeping broke a
// rule.
func (h Brief) Housekeeping(ctx context.Context, out io.Writer) error {
	doc := RetroDoc(h.Now.In(h.Config.MandateAt.zone()))
	notes, err := h.App.Notes(ctx, "factory")
	if err != nil {
		return err
	}
	i := slices.IndexFunc(notes, func(n Note) bool { return n.Name == doc })
	if i < 0 {
		fmt.Fprintf(out, "no factory/%s: write the retro, with its housekeeping log, before housekeeping ends\n", doc)
		return ErrGate
	}
	note, err := h.App.Note(ctx, notes[i].ID)
	if err != nil {
		return err
	}
	allowed := h.repos()
	var bad []string
	var runs []Run
	n, inLog := 0, false
	for _, line := range strings.Split(note.Body, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "#") {
			inLog = strings.HasPrefix(strings.ToLower(line), "## housekeeping")
		}
		if !inLog || !strings.HasPrefix(line, "- ") {
			continue
		}
		if strings.HasPrefix(line, "- undone") {
			continue // an action it took back
		}
		n++
		m := logLine.FindStringSubmatch(line)
		why := ""
		switch {
		case strings.Contains(line, "column/column"):
			why = "column/column is out of bounds"
		case m == nil:
			why = "not an action the log knows; log each as close-pr, delete-branch, archive-doc, refresh-doc or retire-project"
		}
		if why != "" {
			bad = append(bad, line+": "+why)
			continue
		}
		for i := 2; i < len(m); i++ {
			m[i] = strings.TrimRight(m[i], ":,.;")
		}
		switch m[1] {
		case "close-pr":
			why = h.closedPR(ctx, m[2], allowed)
		case "delete-branch":
			why = h.deletedBranch(ctx, m[2], m[3], allowed)
		case "retire-project":
			if runs == nil {
				if runs, err = h.App.Runs(ctx); err != nil {
					return err
				}
			}
			name := strings.TrimSuffix(strings.TrimPrefix(m[3], "("), ")")
			if slices.ContainsFunc(runs, func(r Run) bool { return r.Effort == name && live(r) }) {
				why = "the project has live tasks"
			}
		}
		if why != "" {
			bad = append(bad, line+": "+why)
		}
	}
	if len(bad) == 0 {
		fmt.Fprintf(out, "factory/%s: %d logged actions, all within bounds\n", doc, n)
		return nil
	}
	fmt.Fprintf(out, "housekeeping went out of bounds; undo these and log what you undid in factory/%s:\n", doc)
	for _, s := range bad {
		fmt.Fprintf(out, "- %s\n", s)
	}
	return ErrGate
}

// prRepo reads a PR's repo from its URL.
var prRepo = regexp.MustCompile(`^https://github\.com/([^/]+/[^/]+)/pull/(\d+)$`)

func (h Brief) closedPR(ctx context.Context, pr string, allowed []string) string {
	m := prRepo.FindStringSubmatch(pr)
	if m == nil || !slices.Contains(allowed, m[1]) {
		return "only PRs in " + strings.Join(allowed, " and ")
	}
	out, stderr, err := h.Exec(ctx, nil, "gh", "pr", "view", pr, "--repo", m[1], "--json", "headRefName,reviewDecision,state")
	if err != nil {
		return fmt.Sprintf("gh pr view: %v: %s", err, strings.TrimSpace(string(stderr)))
	}
	var v struct{ HeadRefName, ReviewDecision, State string }
	if err := json.Unmarshal(out, &v); err != nil {
		return err.Error()
	}
	switch {
	case !strings.HasPrefix(v.HeadRefName, "factory/"):
		return "not a task's PR (its branch isn't factory/*)"
	case v.ReviewDecision == "APPROVED":
		return "it was approved"
	}
	return ""
}

func (h Brief) deletedBranch(ctx context.Context, repo, branch string, allowed []string) string {
	switch {
	case !slices.Contains(allowed, repo):
		return "only branches in " + strings.Join(allowed, " and ")
	case !strings.HasPrefix(branch, "factory/"):
		return "not a factory/* branch"
	}
	prs, err := listPRs(ctx, h.Exec, repo, "--head", branch)
	if err != nil {
		return err.Error()
	}
	if !slices.ContainsFunc(prs, func(pr mandatePR) bool { return pr.HeadRefName == branch && pr.State == "MERGED" }) {
		return "the branch was never merged"
	}
	return ""
}

// zone is the mandate's zone, UTC when it's off.
func (m MandateTime) zone() *time.Location {
	if m.Zone == nil {
		return time.UTC
	}
	return m.Zone
}
