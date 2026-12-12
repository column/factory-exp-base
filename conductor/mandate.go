package conductor

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	_ "time/tzdata" // factory.yaml names the mandate's zone; a box may have no zoneinfo

	"factory/loops/provider"
	"factory/loops/recipe"
	"factory/loops/runner"
)

// The daily mandate: once a day the conductor starts the person's
// recipes/mandate, whose run reads the interventions of the last day and
// proposes at most one change to the factory's repo as a draft PR.
//
// Its run id is mandateRecipe-<day>, the day in the person's zone, so one day
// never gets two: a pass that finds the run's events in the app starts
// nothing, and two passes racing to start it (a tick and the watcher, or two
// boxes) both append its first event, where the app's unique (run, seq) lets
// only one through. Its runs are filed under no project: the person answers
// when it waits, unless factory.yaml's mandate_lead_project names a project
// whose lead gets its waits instead (see project).
const mandateRecipe = "mandate"

// project is the project whose lead a run's waits, stalls, endings and
// merges go to: its own, or for the mandate, mandate_lead_project.
func (c *Conductor) project(r Run) string {
	if r.Effort == "" && strings.HasPrefix(r.ID, mandateRecipe+"-") {
		return c.Config.MandateLeadProject
	}
	return r.Effort
}

// mandateWindow is how far back the mandate reads interventions.
const mandateWindow = 24 * time.Hour

// MandateTime is when the daily mandate starts: a time of day in a zone. Its
// zero value is off.
type MandateTime struct {
	On           bool
	Hour, Minute int
	Zone         *time.Location
}

// ParseMandateTime reads factory.yaml's mandate setting: off (or unset), or
// HH:MM with an optional IANA zone, such as "07:00 America/Los_Angeles". A
// time without a zone is UTC.
func ParseMandateTime(s string) (MandateTime, error) {
	s = strings.TrimSpace(s)
	if s == "" || s == "off" {
		return MandateTime{}, nil
	}
	bad := fmt.Errorf("factory.yaml: mandate is %q; want off, or HH:MM and a zone, such as 07:00 America/Los_Angeles", s)
	clock, zone, _ := strings.Cut(s, " ")
	t, err := time.Parse("15:04", clock)
	if err != nil {
		return MandateTime{}, bad
	}
	loc := time.UTC
	if zone = strings.TrimSpace(zone); zone != "" {
		if loc, err = time.LoadLocation(zone); err != nil {
			return MandateTime{}, bad
		}
	}
	return MandateTime{On: true, Hour: t.Hour(), Minute: t.Minute(), Zone: loc}, nil
}

// Due returns the day, as yyyymmdd in the mandate's zone, whose mandate is
// due at now: today's, once its time of day has passed. A day the conductor
// missed entirely is not made up.
func (m MandateTime) Due(now time.Time) (string, bool) {
	if !m.On {
		return "", false
	}
	local := now.In(m.Zone)
	at := time.Date(local.Year(), local.Month(), local.Day(), m.Hour, m.Minute, 0, 0, m.Zone)
	if local.Before(at) {
		return "", false
	}
	return local.Format("20060102"), true
}

// MandateRun is the run id of a day's mandate.
func MandateRun(day string) string { return mandateRecipe + "-" + day }

// startMandate starts today's mandate run once its time has come, if the
// person's repo has recipes/mandate and no pass has started it yet.
func (c *Conductor) startMandate(ctx context.Context, recipes map[string]*recipe.Recipe) error {
	// A watcher lives for days: read the setting each pass, so turning it
	// off takes effect at once. A factory.yaml that doesn't load keeps the
	// last one.
	if cfg, err := LoadConfig(c.Repo); err == nil {
		c.Config = cfg
	}
	if err := c.Config.MandateErr; err != nil {
		// Reported once per process: each tick, and a watcher when it changes.
		if err.Error() == c.mandateBad {
			return nil
		}
		c.mandateBad = err.Error()
		return fmt.Errorf("%w; the mandate is off until it's fixed", err)
	}
	c.mandateBad = ""
	day, due := c.Config.MandateAt.Due(c.now())
	if !due || c.mandateDay == day {
		return nil
	}
	rec, ok := recipes[mandateRecipe]
	if !ok {
		if c.mandateMissing != day {
			fmt.Fprintf(c.Out, "mandate: no recipes/%s in %s; none today\n", mandateRecipe, c.Repo)
			c.mandateMissing = day
		}
		return nil
	}
	run := MandateRun(day)
	events, err := c.App.Events(ctx, run)
	if err != nil {
		return fmt.Errorf("mandate %s: %w", run, err)
	}
	if len(events) > 0 {
		c.mandateDay = day // started by an earlier pass, here or on another box
		return nil
	}
	err = c.beginMandate(ctx, run, rec)
	switch {
	case errors.Is(err, runner.ErrSeqTaken) || errors.Is(err, runner.ErrStarted):
		// Another pass started it between our read and our start.
	case err != nil:
		if events, rerr := c.App.Events(ctx, run); rerr == nil && len(events) > 0 {
			c.mandateDay = day // it started; the error is from its first drive
		} else if !appError(err) {
			// It won't start today, and saying so on every pass helps nobody.
			fmt.Fprintf(c.Out, "mandate %s cannot start: %v\n", run, err)
			c.mandateDay = day
		}
		return fmt.Errorf("mandate %s: %w", run, err)
	}
	c.mandateDay = day
	return nil
}

func (c *Conductor) beginMandate(ctx context.Context, run string, rec *recipe.Recipe) error {
	repo, err := originRepo(c.Repo)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(c.runDir(run), "recipe")); err != nil {
		if err := c.snapshot(run, rec); err != nil {
			return err
		}
	}
	r, err := c.runner(run)
	if err != nil {
		return err
	}
	since := c.now().Add(-mandateWindow).UTC().Format(time.RFC3339)
	task := fmt.Sprintf("The daily mandate: read the interventions since %s and propose at most one change to %s, or none.", since, repo)
	ws := provider.Workspace{Repo: repo, Branch: "factory/" + run}
	fmt.Fprintf(c.Out, "mandate: start %s in %s\n", run, repo)
	_, err = c.drive(ctx, r, func(ctx context.Context) (string, error) { return r.Begin(ctx, task, ws) })
	return err
}

func (c *Conductor) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// originRepo names the GitHub repo, owner/name, that a checkout was cloned
// from: the last two parts of its origin's URL.
func originRepo(dir string) (string, error) {
	out, stderr, err := RunCommand(context.Background(), nil, "git", "-C", dir, "config", "--get", "remote.origin.url")
	if err != nil {
		return "", fmt.Errorf("read %s's origin: %v: %s", dir, err, strings.TrimSpace(string(stderr)))
	}
	u := strings.TrimSuffix(strings.TrimSuffix(strings.TrimSpace(string(out)), "/"), ".git")
	u = strings.ReplaceAll(u, ":", "/") // git@github.com:owner/name
	parts := strings.Split(u, "/")
	if len(parts) < 2 {
		return "", fmt.Errorf("%s's origin %q names no owner/name", dir, u)
	}
	repo := parts[len(parts)-2] + "/" + parts[len(parts)-1]
	if !repoName.MatchString(repo) {
		return "", fmt.Errorf("%s's origin %q names no owner/name", dir, u)
	}
	return repo, nil
}

// Intervention is a time the person stepped in, as GET /api/interventions
// lists it.
type Intervention struct {
	Kind    string    `json:"kind"` // answer, interrupt, hand_fix, closed_pr, failed or stalled
	RunID   string    `json:"run_id"`
	Project string    `json:"project"`
	At      time.Time `json:"at"`
	PR      string    `json:"pr"`
	Detail  string    `json:"detail"`
}

// Interventions is GET /api/interventions: what cost the person attention
// since a time, how many PRs merged since then and how long they waited,
// and the items new on their desk.
type Interventions struct {
	Since         time.Time      `json:"since"`
	Interventions []Intervention `json:"interventions"`
	MergedPRs     int            `json:"merged_prs"`
	MergeLag      MergeLag       `json:"merge_lag"`
	DeskItems     int            `json:"desk_items"`
}

// Interventions returns the person's interventions since a time.
func (a App) Interventions(ctx context.Context, since time.Time) (Interventions, error) {
	var out Interventions
	err := a.call(ctx, "GET", "/api/interventions?since="+url.QueryEscape(since.UTC().Format(time.RFC3339)), nil, &out)
	return out, err
}

// Score is the number the mandate pushes down: weighted interventions per
// merged PR.
type Score struct {
	Count    int // interventions
	Weighted int // with a closed PR counted as closed_pr_weight
	Merged   int // merged PRs
}

func (s Score) String() string {
	if s.Merged == 0 {
		return fmt.Sprintf("%d interventions (weighted %d), no merged PRs", s.Count, s.Weighted)
	}
	return fmt.Sprintf("%.2f per merged PR (%d interventions, weighted %d, over %d merged PRs)",
		float64(s.Weighted)/float64(s.Merged), s.Count, s.Weighted, s.Merged)
}

// counts reports whether an intervention counts against the mandate. Its
// own runs don't, except for a PR of its own that a person closed.
func counts(iv Intervention) bool {
	return !strings.HasPrefix(iv.RunID, mandateRecipe+"-") || iv.Kind == "closed_pr"
}

// score weighs interventions: a closed PR counts as closedPRWeight, every
// other kind as one.
func score(ivs []Intervention, merged, closedPRWeight int) Score {
	s := Score{Merged: merged}
	for _, iv := range ivs {
		s.Count++
		if iv.Kind == "closed_pr" {
			s.Weighted += closedPRWeight
		} else {
			s.Weighted++
		}
	}
	return s
}

// Brief is the mandate's first step: the window's interventions and score,
// and the mandate's own PRs from the revert window with the score before and
// after each merged, written for the agent's hand-off.
type Brief struct {
	App    App
	Exec   Exec // runs gh
	Config Config
	Repo   string // the person's repo, owner/name, where the mandate's PRs are
	Now    time.Time
	// Sessions reads the agents' sessions for the person's messages; without
	// it the brief says they're unknown.
	Sessions *Sessions
	// GatherTimeout bounds each part of the brief; zero is gatherTimeout.
	GatherTimeout time.Duration
}

// The agent's hand-off keeps a script's last 40 lines, so the brief stays
// under that.
const (
	briefInterventions = 12
	briefPRs           = 6
)

// gatherTimeout bounds each of the brief's gathers by default: the step's
// own timeout is 10m, and a gather past this is skipped so the rest print.
const gatherTimeout = 3 * time.Minute

// gather is one part of the brief, printed under its name's skip line if it
// runs too long.
type gather struct {
	name string
	run  func(ctx context.Context, out io.Writer)
}

// Write prints the brief. Its parts are read at once and printed in order;
// one that fails or runs past its timeout says so, and the rest go on.
func (b Brief) Write(ctx context.Context, out io.Writer) error {
	weight := b.Config.closedPRWeight()
	var gs []gather
	// The headline, today's then yesterday's.
	for i, day := range []string{"Today", "Yesterday"} {
		end := b.Now.Add(-time.Duration(i) * mandateWindow)
		gs = append(gs, gather{day + "'s attention", func(ctx context.Context, out io.Writer) {
			a, err := b.attention(ctx, end.Add(-mandateWindow), end)
			if err != nil {
				fmt.Fprintf(out, "%s: attention unknown: %v\n", day, err)
				return
			}
			fmt.Fprintf(out, "%s: attention %s. Merge lag (task end to merge): %s.\n", day, a, a.LagString())
		}})
	}
	gs = append(gs,
		gather{"Interventions", func(ctx context.Context, out io.Writer) { b.writeInterventions(ctx, out, weight) }},
		gather{"Your PRs", func(ctx context.Context, out io.Writer) { b.writePRs(ctx, out, weight) }},
		gather{"The retro's reading", b.writeRetro})
	b.gatherAll(ctx, out, gs)
	return nil
}

// gatherAll runs the gathers at once, each within the brief's gather
// timeout, and prints their output in the order given.
func (b Brief) gatherAll(ctx context.Context, out io.Writer, gs []gather) {
	limit := cmp.Or(b.GatherTimeout, gatherTimeout)
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	done := make([]chan []byte, len(gs))
	for i, g := range gs {
		done[i] = make(chan []byte, 1)
		go func() {
			var buf bytes.Buffer
			g.run(ctx, &buf)
			done[i] <- buf.Bytes()
		}()
	}
	for i, g := range gs {
		select {
		case got := <-done[i]:
			out.Write(got)
			continue
		default:
		}
		select {
		case got := <-done[i]:
			out.Write(got)
		case <-ctx.Done():
			fmt.Fprintf(out, "%s: skipped, not read within %s.\n", g.name, limit)
		}
	}
}

// writeInterventions prints the window's interventions and score.
func (b Brief) writeInterventions(ctx context.Context, out io.Writer, weight int) {
	p := func(format string, args ...any) { fmt.Fprintf(out, format+"\n", args...) }
	since := b.Now.Add(-mandateWindow)
	got, err := b.App.Interventions(ctx, since)
	if err != nil {
		p("Interventions since %s: could not read them: %v", since.UTC().Format(time.RFC3339), err)
		return
	}
	ivs := slices.DeleteFunc(got.Interventions, func(iv Intervention) bool { return !counts(iv) })
	sort.SliceStable(ivs, func(i, j int) bool { return ivs[i].At.After(ivs[j].At) })
	s := score(ivs, got.MergedPRs, weight)
	p("Interventions since %s (the last %s): %s.", since.UTC().Format(time.RFC3339), days(mandateWindow), s)
	p("A closed PR weighs %d. Your own runs are left out, except a PR of yours that a person closed.", weight)
	if len(ivs) > 0 {
		kinds := map[string]int{}
		for _, iv := range ivs {
			kinds[iv.Kind]++
		}
		var by []string
		for _, k := range slices.Sorted(maps.Keys(kinds)) {
			by = append(by, fmt.Sprintf("%s %d", k, kinds[k]))
		}
		p("By kind: %s. Newest first:", strings.Join(by, ", "))
		for i, iv := range ivs {
			if i == briefInterventions {
				p("- and %d more: GET /api/interventions?since=%s lists them all", len(ivs)-i, url.QueryEscape(since.UTC().Format(time.RFC3339)))
				break
			}
			p("- %s", ivLine(iv))
		}
	}
}

func ivLine(iv Intervention) string {
	line := fmt.Sprintf("%s %s, run %s", iv.At.UTC().Format(time.RFC3339), iv.Kind, iv.RunID)
	if iv.Project != "" {
		line += " (" + iv.Project + ")"
	}
	if iv.PR != "" {
		line += ", " + iv.PR
	}
	if d := strings.Join(strings.Fields(iv.Detail), " "); d != "" {
		if len(d) > 160 {
			d = d[:157] + "..."
		}
		line += ": " + d
	}
	return line
}

// mandatePR is a pull request as gh pr list --json reports it, for the
// mandate (the PR check reads a run's PR as ghPR).
type mandatePR struct {
	Number      int       `json:"number"`
	URL         string    `json:"url"`
	Title       string    `json:"title"`
	Body        string    `json:"body"`
	State       string    `json:"state"` // OPEN, CLOSED or MERGED
	IsDraft     bool      `json:"isDraft"`
	HeadRefName string    `json:"headRefName"`
	CreatedAt   time.Time `json:"createdAt"`
	MergedAt    time.Time `json:"mergedAt"`
}

// writePRs lists the mandate's PRs opened in the revert window, each merged
// one with the score in equal spans before and after it merged.
func (b Brief) writePRs(ctx context.Context, out io.Writer, weight int) {
	p := func(format string, args ...any) { fmt.Fprintf(out, format+"\n", args...) }
	window := b.Config.revertWindow()
	p("Your PRs from the last %s (the revert window):", days(window))
	from := b.Now.Add(-window).UTC().Format("2006-01-02")
	prs, err := listPRs(ctx, b.Exec, b.Repo, "--search", "created:>="+from)
	if err != nil {
		p("- could not list them: %v", err)
		return
	}
	prs = slices.DeleteFunc(prs, func(pr mandatePR) bool { return !strings.HasPrefix(pr.HeadRefName, "factory/"+mandateRecipe+"-") })
	if len(prs) == 0 {
		p("- none")
		return
	}
	sort.Slice(prs, func(i, j int) bool { return prs[i].CreatedAt.After(prs[j].CreatedAt) })
	for i, pr := range prs {
		if i == briefPRs {
			p("- and %d older", len(prs)-i)
			break
		}
		head := fmt.Sprintf("- %s %q: ", pr.URL, pr.Title)
		switch {
		case pr.State == "MERGED" && !pr.MergedAt.IsZero():
			before, after, err := b.beforeAfter(ctx, pr.MergedAt, weight)
			if err != nil {
				p("%smerged %s; the score around it: %v", head, pr.MergedAt.UTC().Format(time.RFC3339), err)
				continue
			}
			p("%smerged %s %s ago. Before, over the same span: %s. After: %s.", head,
				pr.MergedAt.UTC().Format(time.RFC3339), days(b.Now.Sub(pr.MergedAt)), before, after)
		case pr.State == "CLOSED":
			p("%sclosed without merging (a closed PR of yours counts against you)", head)
		default:
			p("%sopen, not merged yet", head)
		}
	}
}

// beforeAfter scores the span from merged to now, and the span as long
// just before it.
func (b Brief) beforeAfter(ctx context.Context, merged time.Time, weight int) (before, after Score, err error) {
	span := b.Now.Sub(merged)
	all, err := b.App.Interventions(ctx, merged.Add(-span))
	if err != nil {
		return before, after, err
	}
	since, err := b.App.Interventions(ctx, merged)
	if err != nil {
		return before, after, err
	}
	var pre, post []Intervention
	for _, iv := range all.Interventions {
		switch {
		case !counts(iv):
		case iv.At.Before(merged):
			pre = append(pre, iv)
		default:
			post = append(post, iv)
		}
	}
	return score(pre, max(all.MergedPRs-since.MergedPRs, 0), weight), score(post, since.MergedPRs, weight), nil
}

// listPRs runs gh pr list on a repo, with extra arguments.
func listPRs(ctx context.Context, exec Exec, repo string, args ...string) ([]mandatePR, error) {
	args = append([]string{"pr", "list", "--repo", repo, "--state", "all", "--limit", "100",
		"--json", "number,url,title,body,state,isDraft,headRefName,createdAt,mergedAt"}, args...)
	out, stderr, err := exec(ctx, nil, "gh", args...)
	if err != nil {
		return nil, fmt.Errorf("gh pr list: %v: %s", err, strings.TrimSpace(string(stderr)))
	}
	var prs []mandatePR
	if err := json.Unmarshal(out, &prs); err != nil {
		return nil, fmt.Errorf("gh pr list: %w", err)
	}
	return prs, nil
}

// RevertWindowText is factory.yaml's revert window as the mandate's prompt
// says it, such as "7 days".
func RevertWindowText(c Config) string { return days(c.revertWindow()) }

// days says a duration in days when it is whole days, else as Go does.
func days(d time.Duration) string {
	if d >= 24*time.Hour && d%(24*time.Hour) == 0 {
		if n := int(d / (24 * time.Hour)); n > 1 {
			return fmt.Sprintf("%d days", n)
		}
		return "day"
	}
	return d.Round(time.Minute).String()
}

// Gate is the mandate's last step. It passes a run that opened no PR, or
// one draft PR that leaves alone what the mandate may never change: itself,
// the gates and checks, factory.yaml, access grants and secrets.
type Gate struct {
	Exec   Exec   // runs gh
	Repo   string // the person's repo, owner/name
	Run    string
	Branch string
	PR     string // the PR the agent reported, if any
}

// ErrGate is a gate that found something wrong, as opposed to one that
// could not look.
var ErrGate = errors.New("the mandate's change can't go to the person")

// Check prints what it found, and returns ErrGate when the run broke a rule.
func (g Gate) Check(ctx context.Context, out io.Writer) error {
	prs, err := listPRs(ctx, g.Exec, g.Repo)
	if err != nil {
		return err
	}
	mine := slices.DeleteFunc(prs, func(pr mandatePR) bool { return !g.owns(pr) })
	if g.PR != "" && !slices.ContainsFunc(mine, func(pr mandatePR) bool { return pr.URL == g.PR }) {
		if !strings.HasPrefix(g.PR, "https://github.com/"+g.Repo+"/pull/") {
			fmt.Fprintf(out, "the PR you reported, %s, is not in %s\n", g.PR, g.Repo)
			return ErrGate
		}
		pr, err := g.view(ctx, g.PR)
		if err != nil {
			return err
		}
		mine = append(mine, pr)
	}
	// A PR the agent closed without merging is one it took back, as the
	// gate asks when there are two.
	mine = slices.DeleteFunc(mine, func(pr mandatePR) bool { return pr.State == "CLOSED" })
	switch len(mine) {
	case 0:
		fmt.Fprintf(out, "no PR from %s: nothing to check\n", g.Run)
		return nil
	case 1:
	default:
		fmt.Fprintf(out, "this run opened %d PRs; the mandate opens at most one. Close all but one:\n", len(mine))
		for _, pr := range mine {
			fmt.Fprintf(out, "- %s (%s)\n", pr.URL, pr.HeadRefName)
		}
		return ErrGate
	}
	pr := mine[0]
	var bad []string
	switch {
	case pr.State == "MERGED":
		bad = append(bad, "it was merged; the mandate never merges")
	case !pr.IsDraft:
		bad = append(bad, "it is not a draft; open it as a draft and never mark it ready")
	}
	diff, stderr, err := g.Exec(ctx, nil, "gh", "pr", "diff", fmt.Sprint(pr.Number), "--repo", g.Repo)
	if err != nil {
		return fmt.Errorf("gh pr diff: %v: %s", err, strings.TrimSpace(string(stderr)))
	}
	bad = append(bad, CheckMandateDiff(string(diff))...)
	if len(bad) == 0 {
		fmt.Fprintf(out, "%s: one draft PR, and it touches nothing the mandate may not change\n", pr.URL)
		return nil
	}
	fmt.Fprintf(out, "%s can't go to the person as it is:\n", pr.URL)
	for _, b := range bad {
		fmt.Fprintf(out, "- %s\n", b)
	}
	return ErrGate
}

// owns reports whether a PR is this run's: from its branch, or naming the
// run in its branch, title or body.
func (g Gate) owns(pr mandatePR) bool {
	return pr.HeadRefName == g.Branch || strings.Contains(pr.HeadRefName, g.Run) ||
		strings.Contains(pr.Title, g.Run) || strings.Contains(pr.Body, g.Run)
}

func (g Gate) view(ctx context.Context, pr string) (mandatePR, error) {
	out, stderr, err := g.Exec(ctx, nil, "gh", "pr", "view", pr, "--repo", g.Repo,
		"--json", "number,url,title,body,state,isDraft,headRefName,createdAt,mergedAt")
	if err != nil {
		return mandatePR{}, fmt.Errorf("gh pr view: %v: %s", err, strings.TrimSpace(string(stderr)))
	}
	var p mandatePR
	return p, json.Unmarshal(out, &p)
}

var (
	diffGit     = regexp.MustCompile(`^diff --git a/(.+) b/(.+)$`)
	accessLine  = regexp.MustCompile(`(?i)\baccess\b`)
	runLine     = regexp.MustCompile(`(^|[\s{,"'])run["']?\s*:`)
	routeLine   = regexp.MustCompile(`(^|[\s{,"'])(next|on|start|escalate)["']?\s*:`)
	secretPath  = regexp.MustCompile(`(?i)(^|/)(\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|p12|pfx|jks|keystore)|[^/]*(secret|credential|password)[^/]*)$`)
	secretValue = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bsk-(ant-)?[A-Za-z0-9_-]{20,}|\bAKIA[0-9A-Z]{16}\b|\bxox[abposr]-[A-Za-z0-9-]{10,}|(?i)\b(password|passwd|secret|token|api_?key|private_?key)\b["']?\s*[:=]\s*["']?[A-Za-z0-9_\-+/=.]{12,}`)
	recipeFile  = regexp.MustCompile(`^recipes/[^/]+/recipe\.yaml$`)
)

// CheckMandateDiff lists what in a PR's diff the mandate may not change. It
// may change prompts (markdown files) and recipes' recipe.yaml, except for
// the mandate's own (recipes/mandate/), any access or run: line (grants, and
// the script steps that gate a recipe), any next:, on:, start: or escalate:
// line (which could route around a gate), check* files, and anything that
// looks like a secret. Everything else, such as factory.yaml, scripts and .github/,
// is the person's to change.
func CheckMandateDiff(diff string) []string {
	var bad []string
	seen := map[string]bool{}
	add := func(s string) {
		if !seen[s] {
			seen[s] = true
			bad = append(bad, s)
		}
	}
	checkPath := func(f string) {
		if why := forbiddenPath(f); why != "" {
			add(fmt.Sprintf("%s: %s", f, why))
		}
	}
	file := ""
	for i, line := range strings.Split(diff, "\n") {
		if m := diffGit.FindStringSubmatch(line); m != nil {
			file = m[2]
			checkPath(m[1])
			checkPath(m[2])
			continue
		}
		for _, prefix := range []string{"rename from ", "rename to ", "copy from ", "copy to "} {
			if f, ok := strings.CutPrefix(line, prefix); ok {
				checkPath(f)
			}
		}
		if strings.HasPrefix(line, "+++ ") || strings.HasPrefix(line, "--- ") || len(line) == 0 {
			continue
		}
		changed := line[0] == '+' || line[0] == '-'
		if changed && recipeFile.MatchString(file) {
			if accessLine.MatchString(line[1:]) {
				add(fmt.Sprintf("%s: changes an access line; access grants are the person's to change", file))
			}
			if runLine.MatchString(line[1:]) {
				add(fmt.Sprintf("%s: changes a run: line; the script steps are the recipe's gates", file))
			}
			if routeLine.MatchString(line[1:]) {
				add(fmt.Sprintf("%s: changes a next:, on:, start: or escalate: line, which could route around a gate", file))
			}
		}
		if line[0] == '+' && secretValue.MatchString(line[1:]) {
			add(fmt.Sprintf("%s: diff line %d looks like a secret", file, i+1))
		}
	}
	return bad
}

// forbiddenPath says why the mandate may not change a file, or "".
func forbiddenPath(f string) string {
	base := path.Base(f)
	switch {
	case f == "factory.yaml":
		return "factory.yaml holds the person's settings"
	case strings.HasPrefix(f, "recipes/"+mandateRecipe+"/"):
		return "the mandate may not change itself"
	case strings.HasPrefix(base, "check"):
		return "a check"
	case strings.HasPrefix(f, ".github/"):
		return "CI checks and repo settings"
	case strings.Contains(strings.ToLower(f), "grant"):
		return "an access grant"
	case secretPath.MatchString(f):
		return "looks like a secret"
	case strings.HasPrefix(f, "recipes/") && !strings.HasSuffix(f, ".md") && !recipeFile.MatchString(f):
		return "a script or other file a recipe runs; its gates are the person's to change"
	case !strings.HasSuffix(f, ".md") && !recipeFile.MatchString(f):
		return "the mandate changes only prompts (.md) and recipes' recipe.yaml"
	}
	return ""
}
