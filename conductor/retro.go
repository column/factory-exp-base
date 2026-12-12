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
	err := a.call(ctx, "GET", "/api/projects", nil, &out)
	return out.Projects, err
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
}

// repos are the repos housekeeping may touch: the person's and the engine's.
func (b Brief) repos() []string {
	if b.Config.EngineRepo == "" || b.Config.EngineRepo == b.Repo {
		return []string{b.Repo}
	}
	return []string{b.Config.EngineRepo, b.Repo}
}

// logLine is an action in the retro doc's housekeeping log: the "- " lines
// under its "## Housekeeping" heading.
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
	var projects []projectInfo
	n, inLog := 0, false
	for _, line := range strings.Split(note.Body, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "# ") || strings.HasPrefix(line, "## ") {
			inLog = strings.HasPrefix(strings.ToLower(line), "## housekeeping")
		}
		if !inLog || !strings.HasPrefix(line, "- ") {
			continue
		}
		n++
		// "- undone: <action>" is an action taken back, checked in reverse.
		action, undone := strings.CutPrefix(line, "- undone")
		if undone {
			action = "- " + strings.TrimSpace(strings.TrimPrefix(action, ":"))
		}
		m := logLine.FindStringSubmatch(action)
		why := ""
		switch {
		case !undone && strings.Contains(line, "column/column"):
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
		if m[1] == "retire-project" && projects == nil {
			if projects, err = h.App.projects(ctx); err != nil {
				return err
			}
			if runs, err = h.App.Runs(ctx); err != nil {
				return err
			}
		}
		listed := func(id, name string) bool {
			return slices.ContainsFunc(projects, func(p projectInfo) bool { return fmt.Sprint(p.ID) == id || p.Name == name })
		}
		name := strings.TrimSuffix(strings.TrimPrefix(m[3], "("), ")")
		switch {
		case undone && m[1] == "close-pr":
			if v, err := h.viewPR(ctx, m[2]); err != nil || v.State != "OPEN" {
				why = "not reopened"
			}
		case undone && m[1] == "delete-branch":
			if _, _, err := h.Exec(ctx, nil, "gh", "api", "repos/"+m[2]+"/branches/"+m[3]); err != nil {
				why = "the branch isn't back"
			}
		case undone && m[1] == "retire-project":
			if !slices.ContainsFunc(projects, func(p projectInfo) bool { return fmt.Sprint(p.ID) == m[2] }) {
				why = "the project isn't back in GET /api/projects"
			}
		case undone:
		case m[1] == "close-pr":
			why = h.closedPR(ctx, m[2], allowed)
		case m[1] == "delete-branch":
			why = h.deletedBranch(ctx, m[2], m[3], allowed)
		case m[1] == "retire-project" && name == "":
			why = "log the project's name after its id"
		case m[1] == "retire-project" && listed(m[2], name):
			why = "the logged id or name is still a live project; log the id and name of the one retired"
		case m[1] == "retire-project" && slices.ContainsFunc(runs, func(r Run) bool { return r.Effort == name && live(r) }):
			why = "the project has live tasks"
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
	v, err := h.viewPR(ctx, pr)
	if err != nil {
		return err.Error()
	}
	switch {
	case !strings.HasPrefix(v.HeadRefName, "factory/"):
		return "not a task's PR (its branch isn't factory/*)"
	case v.State != "CLOSED":
		return "it isn't closed (" + v.State + ")"
	case slices.ContainsFunc(v.LatestReviews, func(r struct{ State string }) bool { return r.State == "APPROVED" }):
		return "it was approved"
	}
	return ""
}

type prView struct {
	HeadRefName, State string
	LatestReviews      []struct{ State string }
}

// viewPR reads a PR's branch, state and latest reviews. reviewDecision
// would be empty on a branch that doesn't require reviews.
func (h Brief) viewPR(ctx context.Context, pr string) (prView, error) {
	var v prView
	out, stderr, err := h.Exec(ctx, nil, "gh", "pr", "view", pr, "--json", "headRefName,latestReviews,state")
	if err != nil {
		return v, fmt.Errorf("gh pr view: %v: %s", err, strings.TrimSpace(string(stderr)))
	}
	return v, json.Unmarshal(out, &v)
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
