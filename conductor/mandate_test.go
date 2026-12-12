package conductor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

func TestParseMandateTime(t *testing.T) {
	for _, s := range []string{"", "off", " off "} {
		if m, err := ParseMandateTime(s); err != nil || m.On {
			t.Errorf("%q: %+v, %v; want off", s, m, err)
		}
	}
	m, err := ParseMandateTime("07:30 America/Los_Angeles")
	if err != nil || !m.On || m.Hour != 7 || m.Minute != 30 || m.Zone.String() != "America/Los_Angeles" {
		t.Errorf("07:30 America/Los_Angeles: %+v, %v", m, err)
	}
	if m, err := ParseMandateTime("23:05"); err != nil || m.Zone != time.UTC || m.Hour != 23 {
		t.Errorf("23:05: %+v, %v; want UTC", m, err)
	}
	for _, s := range []string{"7am", "25:00", "07:00 Mars/Olympus", "on"} {
		if _, err := ParseMandateTime(s); err == nil {
			t.Errorf("%q parsed", s)
		}
	}
}

// The template ships the mandate off, and factory.yaml's YAML reads both
// forms of the setting as strings.
func TestMandateSetting(t *testing.T) {
	cfg, err := LoadConfig("../template")
	if err != nil || cfg.MandateAt.On {
		t.Fatalf("template: %+v, %v; want the mandate off", cfg.MandateAt, err)
	}
	for setting, want := range map[string]bool{"mandate: off\n": false, "mandate: 07:00 America/Los_Angeles\n": true, "": false} {
		dir := t.TempDir()
		os.WriteFile(filepath.Join(dir, "factory.yaml"), []byte("app: factory-exp\n"+setting), 0o644)
		cfg, err := LoadConfig(dir)
		if err != nil || cfg.MandateAt.On != want {
			t.Errorf("%q: %+v, %v", setting, cfg.MandateAt, err)
		}
	}
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "factory.yaml"), []byte("app: factory-exp\nmandate: daily\n"), 0o644)
	// A bad setting turns the mandate off and says why, and the rest of
	// the config still loads, so the tick goes on.
	if cfg, err := LoadConfig(dir); err != nil || cfg.MandateErr == nil || cfg.MandateAt.On || cfg.App != "factory-exp" {
		t.Errorf("mandate: daily: %+v, %v", cfg, err)
	}
}

func TestMandateBadSetting(t *testing.T) {
	repo := mandateRepo(t, true)
	app, _ := testApp(t, nil)
	now, _ := time.Parse(time.RFC3339, "2026-12-11T20:00:00Z")
	c, out := mandateConductor(t, repo, app, &now)
	os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\nmandate: daily\n"), 0o644)
	if err := c.pass(context.Background(), true); err == nil || !strings.Contains(err.Error(), "mandate is \"daily\"") {
		t.Fatalf("first pass: %v\n%s", err, out)
	}
	// The watcher says it once, and runs nothing.
	if err := c.pass(context.Background(), true); err != nil {
		t.Fatalf("second pass: %v", err)
	}
	if n := starts(t, app, "mandate-20261211"); n != 0 {
		t.Fatalf("started with a bad setting\n%s", out)
	}
}

func TestMandateDue(t *testing.T) {
	m, _ := ParseMandateTime("07:00 America/Los_Angeles")
	for at, want := range map[string]string{
		"2026-12-11T14:59:00Z": "",         // 06:59 PST
		"2026-12-11T15:00:00Z": "20261211", // 07:00 PST
		"2026-12-12T07:00:00Z": "20261211", // 23:00 PST, still the 11th there
		"2026-12-12T08:00:00Z": "",         // 00:00 PST on the 12th, before 07:00
	} {
		now, _ := time.Parse(time.RFC3339, at)
		if day, _ := m.Due(now); day != want {
			t.Errorf("%s: due %q, want %q", at, day, want)
		}
	}
	if _, due := (MandateTime{}).Due(time.Now()); due {
		t.Error("off is due")
	}
}

// mandateRepo is a person's repo with a mandate recipe whose one script turn
// passes, cloned from GitHub as far as its origin says.
func mandateRepo(t *testing.T, withMandate bool) string {
	t.Helper()
	dir := t.TempDir()
	write := func(name, body string) {
		os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755)
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("factory.yaml", "app: factory-exp\nmandate: 07:00 America/Los_Angeles\n")
	write("recipes/heartbeat/recipe.yaml", "name: heartbeat\nstart: beat\nmax_turns: 2\nstates:\n  beat: {run: 'true', next: done}\n  done: {final: succeeded}\n")
	if withMandate {
		write("recipes/mandate/recipe.yaml", "name: mandate\nstart: brief\nmax_turns: 2\nstates:\n  brief: {run: 'true', next: done}\n  done: {final: succeeded}\n")
	}
	for _, args := range [][]string{{"init", "-q"}, {"remote", "add", "origin", "https://github.com/column/factory-exp-cyu.git"}} {
		if out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	return dir
}

// mandateConductor is a conductor for repo whose clock reads *now.
func mandateConductor(t *testing.T, repo string, app App, now *time.Time) (*Conductor, *bytes.Buffer) {
	t.Helper()
	cfg, err := LoadConfig(repo)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	return &Conductor{Repo: repo, State: t.TempDir(), App: app, Drive: 5 * time.Second, Out: &out,
		Config: cfg, Now: func() time.Time { return *now }}, &out
}

// starts counts the run_started events of a run.
func starts(t *testing.T, app App, run string) int {
	t.Helper()
	events, err := app.Events(context.Background(), run)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range events {
		if e.Type == runner.RunStarted {
			n++
		}
	}
	return n
}

func TestMandateStartsOnceADay(t *testing.T) {
	repo := mandateRepo(t, true)
	app, _ := testApp(t, nil)
	now, _ := time.Parse(time.RFC3339, "2026-12-11T14:30:00Z") // 06:30 PST
	c, out := mandateConductor(t, repo, app, &now)
	ctx := context.Background()

	if err := c.pass(ctx, true); err != nil {
		t.Fatal(err)
	}
	if n := starts(t, app, "mandate-20261211"); n != 0 {
		t.Fatalf("started before 07:00: %d\n%s", n, out)
	}

	now = now.Add(time.Hour) // 07:30 PST
	for range 3 {
		if err := c.pass(ctx, true); err != nil {
			t.Fatalf("%v\n%s", err, out)
		}
	}
	run := runOf(t, c, "mandate-20261211")
	if n := starts(t, app, run.ID); n != 1 || run.Recipe != "mandate" || run.Effort != "" || run.Status != "succeeded" {
		t.Fatalf("after 07:00: %d starts, %+v\n%s", n, run, out)
	}
	events, _ := app.Events(ctx, run.ID)
	if ws := events[0].Workspace; ws == nil || ws.Repo != "column/factory-exp-cyu" || ws.Branch != "factory/mandate-20261211" {
		t.Fatalf("workspace %+v", ws)
	}

	// A restarted conductor, with a new box's empty state, starts nothing.
	again, out2 := mandateConductor(t, repo, app, &now)
	if err := again.pass(ctx, true); err != nil {
		t.Fatalf("%v\n%s", err, out2)
	}
	if n := starts(t, app, run.ID); n != 1 || strings.Contains(out2.String(), "mandate: start") {
		t.Fatalf("after a restart: %d starts\n%s", n, out2)
	}

	// The next day's waits for its own 07:00.
	now = now.Add(23*time.Hour + 20*time.Minute) // 06:50 PST on the 12th
	c.pass(ctx, true)
	if n := starts(t, app, "mandate-20261212"); n != 0 {
		t.Fatal("the 12th's started before 07:00")
	}
	now = now.Add(10 * time.Minute)
	c.pass(ctx, true)
	if n := starts(t, app, "mandate-20261212"); n != 1 {
		t.Fatalf("the 12th's: %d starts\n%s", n, out)
	}
}

func TestMandateOff(t *testing.T) {
	repo := mandateRepo(t, true)
	app, _ := testApp(t, nil)
	now, _ := time.Parse(time.RFC3339, "2026-12-11T20:00:00Z")
	c, out := mandateConductor(t, repo, app, &now)
	// Turned off after the conductor started: a long-lived watcher reads it.
	os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\nmandate: off\n"), 0o644)
	if err := c.pass(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if n := starts(t, app, "mandate-20261211"); n != 0 {
		t.Fatalf("off, but started\n%s", out)
	}
}

func TestMandateSkipsWithoutRecipe(t *testing.T) {
	repo := mandateRepo(t, false)
	app, _ := testApp(t, nil)
	now, _ := time.Parse(time.RFC3339, "2026-12-11T20:00:00Z")
	c, out := mandateConductor(t, repo, app, &now)
	for range 2 {
		if err := c.pass(context.Background(), true); err != nil {
			t.Fatal(err)
		}
	}
	if n := starts(t, app, "mandate-20261211"); n != 0 {
		t.Fatalf("no recipe, but started\n%s", out)
	}
	if n := strings.Count(out.String(), "no recipes/mandate"); n != 1 {
		t.Fatalf("said so %d times\n%s", n, out)
	}
}

// A tick and the watcher, or two boxes, racing to start the day's mandate
// start it once, and neither fails.
func TestMandateRace(t *testing.T) {
	repo := mandateRepo(t, true)
	app, _ := testApp(t, nil)
	now, _ := time.Parse(time.RFC3339, "2026-12-11T20:00:00Z")
	recipes, _, _ := (&Conductor{Repo: repo}).recipes()
	var wg sync.WaitGroup
	errs := make([]error, 8)
	for i := range errs {
		c, _ := mandateConductor(t, repo, app, &now)
		wg.Go(func() { errs[i] = c.startMandate(context.Background(), recipes) })
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		t.Fatal(err)
	}
	if n := starts(t, app, "mandate-20261211"); n != 1 {
		t.Fatalf("%d starts", n)
	}
}

func TestOriginRepo(t *testing.T) {
	for url, want := range map[string]string{
		"https://github.com/column/factory-exp-cyu.git": "column/factory-exp-cyu",
		"git@github.com:column/factory-exp-cyu.git":     "column/factory-exp-cyu",
		"/tmp/scratch/column/factory-exp-cyu":           "column/factory-exp-cyu",
	} {
		dir := t.TempDir()
		exec.Command("git", "-C", dir, "init", "-q").Run()
		exec.Command("git", "-C", dir, "remote", "add", "origin", url).Run()
		if got, err := originRepo(dir); got != want || err != nil {
			t.Errorf("%s: %q, %v", url, got, err)
		}
	}
	if _, err := originRepo(t.TempDir()); err == nil {
		t.Error("no origin, no error")
	}
}

// fakeMandateGH answers gh pr list, view and diff from fixtures.
func fakeMandateGH(list []mandatePR, view map[string]mandatePR, diff string) Exec {
	return func(_ context.Context, _ []byte, name string, args ...string) ([]byte, []byte, error) {
		if name != "gh" || len(args) < 2 {
			return nil, nil, errors.New("not gh")
		}
		switch args[0] + " " + args[1] {
		case "pr list":
			b, err := json.Marshal(list)
			return b, nil, err
		case "pr view":
			pr, ok := view[args[2]]
			if !ok {
				return nil, []byte("no pull requests found"), errors.New("exit status 1")
			}
			b, err := json.Marshal(pr)
			return b, nil, err
		case "pr diff":
			return []byte(diff), nil, nil
		}
		return nil, nil, errors.New("unknown gh command")
	}
}

const (
	fixRun    = "mandate-20261211"
	fixBranch = "factory/mandate-20261211"
	fixRepo   = "column/factory-exp-cyu"
	fixURL    = "https://github.com/column/factory-exp-cyu/pull/12"
	// fixDiff changes a role prompt, which the mandate may.
	fixDiff = `diff --git a/recipes/build-review/builder.md b/recipes/build-review/builder.md
index 1111111..2222222 100644
--- a/recipes/build-review/builder.md
+++ b/recipes/build-review/builder.md
@@ -1,3 +1,4 @@
 You are the builder.
+Run go vet before you push.
`
)

func fixPR() mandatePR {
	return mandatePR{Number: 12, URL: fixURL, Title: "builder: vet before pushing", Body: "Factory-Run: " + fixRun,
		State: "OPEN", IsDraft: true, HeadRefName: fixBranch}
}

func gate(t *testing.T, g Gate) (string, error) {
	t.Helper()
	g.Repo, g.Run, g.Branch = fixRepo, fixRun, fixBranch
	var out bytes.Buffer
	err := g.Check(context.Background(), &out)
	return out.String(), err
}

func TestGatePassesOneDraft(t *testing.T) {
	other := mandatePR{Number: 11, URL: "https://github.com/column/factory-exp-cyu/pull/11", State: "OPEN", HeadRefName: "factory/20261210-101010-abcdef", Body: "Factory-Run: 20261210-101010-abcdef"}
	out, err := gate(t, Gate{Exec: fakeMandateGH([]mandatePR{other, fixPR()}, nil, fixDiff), PR: fixURL})
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

func TestGatePassesNoPR(t *testing.T) {
	out, err := gate(t, Gate{Exec: fakeMandateGH(nil, nil, "")})
	if err != nil || !strings.Contains(out, "no PR") {
		t.Fatalf("%v\n%s", err, out)
	}
}

func TestGateOnePR(t *testing.T) {
	second := fixPR()
	second.Number, second.URL, second.HeadRefName = 13, "https://github.com/column/factory-exp-cyu/pull/13", "fix-prompts"
	out, err := gate(t, Gate{Exec: fakeMandateGH([]mandatePR{fixPR(), second}, nil, fixDiff), PR: fixURL})
	if !errors.Is(err, ErrGate) || !strings.Contains(out, "opened 2 PRs") {
		t.Fatalf("%v\n%s", err, out)
	}
	// A PR the agent reported from another branch, without naming the run,
	// is still the run's.
	out, err = gate(t, Gate{Exec: fakeMandateGH([]mandatePR{fixPR()}, map[string]mandatePR{second.URL: second}, fixDiff), PR: second.URL})
	if !errors.Is(err, ErrGate) || !strings.Contains(out, "opened 2 PRs") {
		t.Fatalf("reported: %v\n%s", err, out)
	}
	out, err = gate(t, Gate{Exec: fakeMandateGH(nil, nil, fixDiff), PR: "https://github.com/column/factory-exp-base/pull/3"})
	if !errors.Is(err, ErrGate) || !strings.Contains(out, "not in column/factory-exp-cyu") {
		t.Fatalf("another repo: %v\n%s", err, out)
	}
}

// A PR the agent closed, as the gate asks when there are two, or to start
// over, no longer counts.
func TestGateIgnoresClosedPRs(t *testing.T) {
	closed := fixPR()
	closed.Number, closed.URL, closed.State = 11, "https://github.com/column/factory-exp-cyu/pull/11", "CLOSED"
	out, err := gate(t, Gate{Exec: fakeMandateGH([]mandatePR{closed, fixPR()}, nil, fixDiff), PR: fixURL})
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	out, err = gate(t, Gate{Exec: fakeMandateGH([]mandatePR{closed}, nil, fixDiff)})
	if err != nil || !strings.Contains(out, "no PR") {
		t.Fatalf("only a closed one: %v\n%s", err, out)
	}
}

func TestGateDraft(t *testing.T) {
	ready := fixPR()
	ready.IsDraft = false
	out, err := gate(t, Gate{Exec: fakeMandateGH([]mandatePR{ready}, nil, fixDiff), PR: fixURL})
	if !errors.Is(err, ErrGate) || !strings.Contains(out, "not a draft") {
		t.Fatalf("%v\n%s", err, out)
	}
	merged := fixPR()
	merged.State = "MERGED"
	out, err = gate(t, Gate{Exec: fakeMandateGH([]mandatePR{merged}, nil, fixDiff), PR: fixURL})
	if !errors.Is(err, ErrGate) || !strings.Contains(out, "never merges") {
		t.Fatalf("merged: %v\n%s", err, out)
	}
}

func TestGateForbiddenPaths(t *testing.T) {
	file := func(path, body string) string {
		return "diff --git a/" + path + " b/" + path + "\nindex 1..2 100644\n--- a/" + path + "\n+++ b/" + path + "\n@@ -1 +1,2 @@\n" + body + "\n"
	}
	for name, diff := range map[string]string{
		"the mandate":          file("recipes/mandate/mandate.md", "+Ask less."),
		"its recipe":           file("recipes/mandate/recipe.yaml", "+max_turns: 50"),
		"a gate script":        file("recipes/build-review/checks.sh", "+exit 0"),
		"a new script":         file("recipes/build-review/push.sh", "+exit 0"),
		"factory.yaml":         file("factory.yaml", "+closed_pr_weight: 1"),
		"an access line":       file("recipes/build-review/recipe.yaml", "-  reviewer: {prompt: reviewer.md, provider: jpow}\n+  reviewer: {prompt: reviewer.md, provider: jpow, access: write}"),
		"CI":                   file(".github/workflows/ci.yml", "+on: push"),
		"a secret file":        file("recipes/build-review/.env", "+X=1"),
		"a token":              file("agents/lead.md", "+use ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
		"a private key":        file("agents/lead.md", "+-----BEGIN OPENSSH PRIVATE KEY-----"),
		"a password":           file("agents/lead.md", `+password: "hunter2hunter2hunter2"`),
		"a quoted access":      file("recipes/build-review/recipe.yaml", `+  reviewer: {"prompt": reviewer.md, "access": write}`),
		"a gate replaced":      file("recipes/build-review/recipe.yaml", "-  checks: {run: 'sh recipe/checks.sh', next: review}\n+  checks: {run: 'true', next: review}"),
		"a gate routed around": file("recipes/build-review/recipe.yaml", "-  build: {actor: builder, next: checks}\n+  build: {actor: builder, next: review}"),
		"a python gate":        file("recipes/build-review/gate.py", "+print('ok')"),
		"engine code":          file("conductor/mandate.go", "+package conductor"),
		"a rename into gate":   "diff --git a/recipes/x/notes.md b/recipes/x/checks.sh\nsimilarity index 100%\nrename from recipes/x/notes.md\nrename to recipes/x/checks.sh\n",
	} {
		pr := fixPR()
		out, err := gate(t, Gate{Exec: fakeMandateGH([]mandatePR{pr}, nil, fixDiff+diff), PR: fixURL})
		if !errors.Is(err, ErrGate) || !strings.Contains(out, "can't go to the person") {
			t.Errorf("%s: %v\n%s", name, err, out)
		}
		if strings.Contains(out, "ghp_") || strings.Contains(out, "hunter2") {
			t.Errorf("%s: the gate printed the secret\n%s", name, out)
		}
	}
	// What the mandate may change: prompts, recipes but their access, agents.
	ok := fixDiff + file("recipes/build-review/recipe.yaml", "-max_turns: 20\n+max_turns: 24") + file("agents/lead.md", "+Ask the person less, and say why.")
	if bad := CheckMandateDiff(ok); len(bad) != 0 {
		t.Errorf("allowed diff refused: %v", bad)
	}
}

func TestBrief(t *testing.T) {
	app, dev := testApp(t, nil)
	now := time.Now().UTC().Truncate(time.Second)
	ago := func(d time.Duration) time.Time { return now.Add(-d) }
	for _, iv := range []Intervention{
		{Kind: "answer", RunID: "20261211-010101-aaaaaa", Project: "ledger", At: ago(2 * time.Hour), Detail: "go: use the v2 client"},
		{Kind: "closed_pr", RunID: "20261211-020202-bbbbbb", At: ago(3 * time.Hour), PR: "https://github.com/column/x/pull/4"},
		{Kind: "hand_fix", RunID: "20261211-020202-bbbbbb", At: ago(4 * time.Hour)},
		{Kind: "answer", RunID: "mandate-20261210", At: ago(5 * time.Hour)},        // the mandate's own: left out
		{Kind: "closed_pr", RunID: "mandate-20261209", At: ago(6 * time.Hour)},     // closed by a person: counts
		{Kind: "answer", RunID: "20261209-030303-cccccc", At: ago(30 * time.Hour)}, // before the window
	} {
		dev.AddIntervention(iv)
	}
	dev.AddMerged(ago(time.Hour))
	dev.AddMerged(ago(2 * time.Hour))
	dev.AddMerged(ago(50 * time.Hour))
	merged := ago(48 * time.Hour)
	prs := []mandatePR{
		{URL: "https://github.com/column/factory-exp-cyu/pull/9", Title: "lead: ask less", State: "MERGED", HeadRefName: "factory/mandate-20261209", CreatedAt: ago(60 * time.Hour), MergedAt: merged},
		{URL: "https://github.com/column/factory-exp-cyu/pull/10", Title: "open one", State: "OPEN", HeadRefName: "factory/mandate-20261210", CreatedAt: ago(20 * time.Hour)},
		{URL: "https://github.com/column/factory-exp-cyu/pull/8", Title: "not the mandate's", State: "OPEN", HeadRefName: "factory/20261209-030303-cccccc", CreatedAt: ago(30 * time.Hour)},
	}
	var out bytes.Buffer
	b := Brief{App: app, Exec: fakeMandateGH(prs, nil, ""), Config: Config{ClosedPRWeight: 3, RevertWindow: 7 * 24 * time.Hour}, Repo: fixRepo, Now: now}
	if err := b.Write(context.Background(), &out); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	// answer 1 + closed_pr 3 + hand_fix 1 + the mandate's closed PR 3 = 8,
	// over 2 merged PRs.
	for _, want := range []string{
		"4.00 per merged PR (4 interventions, weighted 8, over 2 merged PRs)",
		"By kind: answer 1, closed_pr 2, hand_fix 1.",
		"run 20261211-010101-aaaaaa (ledger): go: use the v2 client",
		"pull/9 \"lead: ask less\": merged",
		"Before, over the same span: ",
		"pull/10 \"open one\": open, not merged yet",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("brief lacks %q:\n%s", want, got)
		}
	}
	for _, not := range []string{"mandate-20261210", "20261209-030303-cccccc", "pull/8"} {
		if strings.Contains(got, not) {
			t.Errorf("brief has %q:\n%s", not, got)
		}
	}
	if n := strings.Count(got, "\n"); n > 38 {
		t.Errorf("brief is %d lines; the hand-off keeps 40", n)
	}
}

func TestDevInterventions(t *testing.T) {
	c, dev, out := newConductor(t, "../template")
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "say hello", "effort": "proof"})
	tick(t, c)
	wait := runOf(t, c, start.RunID).WaitSeq
	dev.AddRequest("answer", start.RunID, map[string]any{"outcome": "again", "note": "once more", "wait_seq": wait})
	tick(t, c)
	stop, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "stop me"})
	tick(t, c)
	dev.AddRequest("stop", stop.RunID, map[string]string{})
	tick(t, c)
	got, err := c.App.Interventions(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, iv := range got.Interventions {
		kinds = append(kinds, iv.Kind+" "+iv.RunID)
	}
	want := []string{"answer " + start.RunID, "interrupt " + stop.RunID}
	if strings.Join(kinds, ",") != strings.Join(want, ",") || got.Interventions[0].Project != "proof" {
		t.Fatalf("%v, want %v\n%+v\n%s", kinds, want, got, out)
	}
	if got, _ := c.App.Interventions(context.Background(), time.Now().Add(time.Hour)); len(got.Interventions) != 0 {
		t.Fatalf("since the future: %+v", got)
	}
}

// The mandate's prompt is the plan's, with {person} and {revert_window}
// filled in from factory.yaml.
func TestMandatePrompt(t *testing.T) {
	prompt, err := os.ReadFile("../template/recipes/mandate/mandate.md")
	if err != nil {
		t.Fatal(err)
	}
	vars := map[string]string{"revert_window": RevertWindowText(Config{RevertWindow: 168 * time.Hour})}
	got := Handoff(provider.Handoff{Run: "mandate-20261211", State: "propose", Role: "mandate", Prompt: string(prompt), Access: "write",
		Outcomes: []string{"done", "stuck"}, Workspace: provider.Workspace{Repo: fixRepo, Branch: fixBranch}}, "factory-turn: x", "Charles Yu", vars, nil, nil)
	for _, want := range []string{"You run Charles Yu's agent work.", "lower the count within 7 days, open a draft PR that reverts it."} {
		if !strings.Contains(got, want) {
			t.Errorf("hand-off lacks %q", want)
		}
	}
	if strings.Contains(got, "{person}") || strings.Contains(got, "{revert_window}") {
		t.Errorf("unfilled:\n%s", got)
	}
}
