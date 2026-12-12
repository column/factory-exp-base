package conductor

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// fakeGH stands in for gh: `gh pr view <url> --json ...` answers from prs,
// by URL, and records the URLs it was asked about. Every PR has unresolved
// review threads.
type fakeGH struct {
	prs        map[string]*ghPR
	asked      []string
	unresolved int
}

func (f *fakeGH) exec(_ context.Context, _ []byte, name string, args ...string) ([]byte, []byte, error) {
	if name == "gh" && len(args) > 1 && args[0] == "api" && args[1] == "graphql" {
		return []byte(fmt.Sprintln(f.unresolved)), nil, nil
	}
	if name != "gh" || len(args) != 5 || args[0] != "pr" || args[1] != "view" || args[3] != "--json" || args[4] != prFields && args[4] != "state,mergeable,statusCheckRollup" {
		return nil, []byte("unknown command"), errors.New("exit status 1")
	}
	f.asked = append(f.asked, args[2])
	pr, ok := f.prs[args[2]]
	if !ok {
		return nil, []byte("GraphQL: Could not resolve to a PullRequest"), errors.New("exit status 1")
	}
	out, err := json.Marshal(pr)
	return out, nil, err
}

func commit(oid, headline, body, login string) ghCommit {
	c := ghCommit{OID: oid, Headline: headline, Body: body}
	c.Authors = append(c.Authors, struct {
		Login string `json:"login"`
		Name  string `json:"name"`
	}{Login: login})
	return c
}

// seedRun writes a run that opened pr and then ended with end, or waits
// when end is empty.
func seedRun(t *testing.T, app App, run, pr, end string) {
	t.Helper()
	now := time.Now().UTC()
	events := []runner.Event{
		{Type: runner.RunStarted, Recipe: "build-review", Task: "x", Effort: "payments", Workspace: &provider.Workspace{}},
		{Type: runner.StateEntered, State: "build"},
		{Type: runner.TurnFinished, Turn: 1, State: "build", Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": pr}}},
	}
	if end == "" {
		events = append(events, runner.Event{Type: runner.StateEntered, State: "you"}, runner.Event{Type: runner.Waiting, State: "you"})
	} else {
		events = append(events, runner.Event{Type: runner.RunEnded, End: end})
	}
	for i, ev := range events {
		ev.Seq, ev.Time = i+1, now
		if err := app.Append(context.Background(), run, ev); err != nil {
			t.Fatal(err)
		}
	}
}

// prEvents lists the PR check's events on a run as "type kind sha".
func prEvents(t *testing.T, app App, run string) []string {
	t.Helper()
	rows, err := app.eventRows(context.Background(), run)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for i, row := range rows {
		if row.Seq != i+1 {
			t.Fatalf("run %s: event %d has seq %d", run, i+1, row.Seq)
		}
		if !prCheckEvent(row.Type) {
			continue
		}
		var d prEvent
		json.Unmarshal(row.Data, &d)
		out = append(out, strings.TrimSpace(fmt.Sprintf("%s %s %s", row.Type, d.Kind, d.SHA)))
	}
	return out
}

func TestPRCheck(t *testing.T) {
	c, _, out := newConductor(t, "../template")
	pr := func(n int) string { return fmt.Sprintf("https://github.com/column/factory-exp-cyu/pull/%d", n) }
	gh := &fakeGH{prs: map[string]*ghPR{
		pr(1): {State: "OPEN", Commits: []ghCommit{
			commit("aaa1111", "build it", "why\n\nFactory-Run: r1", "jpow-column[bot]"),
			commit("bbb2222", "fix typo", "", "cyu"),
			commit("ccc3333", "from another run", "Factory-Run: r9", "jpow-column[bot]"),
		}},
		pr(2): {State: "CLOSED", Commits: []ghCommit{commit("ddd4444", "try", "Factory-Run: r2", "bot")}},
		pr(3): {State: "MERGED", Commits: []ghCommit{commit("eee5555", "done", "Factory-Run: r3", "bot")}},
	}}
	c.GH = gh.exec
	seedRun(t, c.App, "r1", pr(1), "")
	seedRun(t, c.App, "r2", pr(2), "failed")
	seedRun(t, c.App, "r3", pr(3), "succeeded")
	seedRun(t, c.App, "r4", "not a link", "succeeded")
	tick(t, c)

	want := map[string]string{
		"r1": "intervention hand_fix bbb2222|pr_state", // ccc3333 is another task's
		"r2": "intervention closed_pr",
		"r3": "pr_merged",
		"r4": "",
	}
	for run, w := range want {
		if got := strings.Join(prEvents(t, c.App, run), "|"); got != w {
			t.Fatalf("run %s: %q, want %q\n%s", run, got, w, out)
		}
	}
	if r := runOf(t, c, "r1"); r.Status != "waiting" || r.WaitSeq != 5 || r.PRState != "" {
		t.Fatalf("r1 = %+v", r)
	}
	if r2, r3 := runOf(t, c, "r2"), runOf(t, c, "r3"); r2.Status != "failed" || r2.PRState != "closed" || r3.PRState != "merged" {
		t.Fatalf("r2 = %+v, r3 = %+v", r2, r3)
	}

	// The next tick asks only about the open PR, and records nothing twice.
	// A person fixes it once more by hand, then it merges.
	gh.asked = nil
	tick(t, c)
	if strings.Join(gh.asked, " ") != pr(1) || len(prEvents(t, c.App, "r1")) != 2 {
		t.Fatalf("asked %q; r1: %q", gh.asked, prEvents(t, c.App, "r1"))
	}
	gh.prs[pr(1)].Commits = append(gh.prs[pr(1)].Commits, commit("fff6666", "last fix", "Co-Authored-By: x", "cyu"))
	gh.prs[pr(1)].State = "MERGED"
	tick(t, c)
	if got := strings.Join(prEvents(t, c.App, "r1"), "|"); got != want["r1"]+"|intervention hand_fix fff6666|pr_merged" {
		t.Fatalf("r1: %q", got)
	}
	gh.asked = nil
	tick(t, c)
	if len(gh.asked) != 0 {
		t.Fatalf("asked %q after every PR merged or closed", gh.asked)
	}

	// The app's emulation counts them all.
	b, err := c.App.Do(context.Background(), "GET", "/api/interventions", nil)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Interventions []devIntervention `json:"interventions"`
		MergedPRs     int               `json:"merged_prs"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, i := range got.Interventions {
		kinds = append(kinds, i.Kind+" "+i.RunID)
	}
	if strings.Join(kinds, "|") != "failed r2|hand_fix r1|closed_pr r2|hand_fix r1" || got.MergedPRs != 2 {
		t.Fatalf("interventions = %q, merged = %d", kinds, got.MergedPRs)
	}
	if i := got.Interventions[1]; *i.Project != "payments" || *i.PR != pr(1) || i.Detail != "bbb2222 by cyu: fix typo" {
		t.Fatalf("hand fix = %+v", i)
	}
}

// A hand fix is a commit with no Factory-Run trailer, any task's, that the
// bot didn't write: agents commit as Charles too, but with the trailer.
func TestHandFixSkipsAgentCommits(t *testing.T) {
	c, _, _ := newConductor(t, "../template")
	const pr = "https://github.com/column/factory-exp-base/pull/1"
	trailer := "why\n\nFactory-Run: r1\nCo-authored-by: Charles Yu <cyu@column.com>"
	c.GH = (&fakeGH{prs: map[string]*ghPR{pr: {State: "OPEN", Commits: []ghCommit{
		commit("aaa1111", "bot with trailer", trailer, "jpow-column[bot]"),
		commit("bbb2222", "charles with trailer", trailer, "charlesyu108"),
		commit("ccc3333", "bot without", "Co-authored-by: Charles Yu <cyu@column.com>", "jpow-column[bot]"),
		commit("ddd4444", "charles without", "", "charlesyu108"),
		commit("eee5555", "another task's, merged in", "Factory-Run: 20261211-234321-10d25d", "charlesyu108"),
		commit("fff6666", "bot merge", "Merge main", "jpow-column[bot]"),
	}}}}).exec
	seedRun(t, c.App, "r1", pr, "")
	tick(t, c)
	if got := strings.Join(prEvents(t, c.App, "r1"), "|"); got != "intervention hand_fix ddd4444|pr_state" {
		t.Fatalf("r1: %q", got)
	}
}

func TestPRCheckFailureLeavesOtherRuns(t *testing.T) {
	c, _, _ := newConductor(t, "../template")
	gh := &fakeGH{prs: map[string]*ghPR{"https://github.com/o/r/pull/2": {State: "CLOSED"}}}
	c.GH = gh.exec
	seedRun(t, c.App, "r1", "https://github.com/o/r/pull/1", "succeeded")
	seedRun(t, c.App, "r2", "https://github.com/o/r/pull/2", "succeeded")
	err := c.Tick(context.Background())
	if err == nil || !strings.Contains(err.Error(), "run r1: check https://github.com/o/r/pull/1: gh pr view") {
		t.Fatalf("tick: %v", err)
	}
	if got := prEvents(t, c.App, "r2"); strings.Join(got, "|") != "intervention closed_pr" {
		t.Fatalf("r2: %q", got)
	}

	// A later turn's new PR is checked afresh.
	next := "https://github.com/o/r/pull/3"
	ev := runner.Event{Seq: 6, Time: time.Now().UTC(), Type: runner.TurnFinished, Turn: 2, Role: "builder", Result: &provider.Result{Status: provider.Completed, Fields: map[string]string{"pr": next}}}
	if err := c.App.Append(context.Background(), "r2", ev); err != nil {
		t.Fatal(err)
	}
	gh.asked = nil
	c.Tick(context.Background())
	if strings.Join(gh.asked, " ") != "https://github.com/o/r/pull/1 "+next {
		t.Fatalf("asked %q", gh.asked)
	}
}

// The PR check dates each event when it happened on GitHub, so a first
// check of old PRs doesn't count them in today's window.
func TestPRCheckUsesGitHubTimes(t *testing.T) {
	c, _, _ := newConductor(t, "../template")
	old := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	fix1 := commit("aaa1111", "old fix", "", "cyu")
	fix1.Committed = old
	fix2 := commit("bbb2222", "older fix", "", "cyu")
	fix2.Committed = old.Add(-time.Hour)
	gh := &fakeGH{prs: map[string]*ghPR{
		"https://github.com/o/r/pull/1": {State: "MERGED", MergedAt: old.Add(time.Hour), Commits: []ghCommit{fix1}},
		"https://github.com/o/r/pull/2": {State: "CLOSED", ClosedAt: old.Add(2 * time.Hour), Commits: []ghCommit{fix2}},
	}}
	c.GH = gh.exec
	seedRun(t, c.App, "r1", "https://github.com/o/r/pull/1", "succeeded")
	seedRun(t, c.App, "r2", "https://github.com/o/r/pull/2", "succeeded")
	tick(t, c)

	times := map[string]time.Time{}
	for _, run := range []string{"r1", "r2"} {
		rows, err := c.App.eventRows(context.Background(), run)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			var d prEvent
			if json.Unmarshal(row.Data, &d) == nil && prCheckEvent(row.Type) {
				times[run+" "+cmp.Or(d.Kind, row.Type)] = d.Time
			}
		}
	}
	want := map[string]time.Time{
		"r1 hand_fix": old, "r1 pr_merged": old.Add(time.Hour),
		"r2 hand_fix": old.Add(-time.Hour), "r2 closed_pr": old.Add(2 * time.Hour),
	}
	for k, w := range want {
		if !times[k].Equal(w) {
			t.Fatalf("%s at %v, want %v (all: %v)", k, times[k], w, times)
		}
	}

	interventions := func(since string) (kinds []string, merged int) {
		t.Helper()
		b, err := c.App.Do(context.Background(), "GET", "/api/interventions?since="+since, nil)
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Interventions []devIntervention `json:"interventions"`
			MergedPRs     int               `json:"merged_prs"`
		}
		if err := json.Unmarshal(b, &got); err != nil {
			t.Fatal(err)
		}
		for _, i := range got.Interventions {
			kinds = append(kinds, i.Kind+" "+i.RunID)
		}
		return kinds, got.MergedPRs
	}
	if kinds, merged := interventions(time.Now().Add(-24 * time.Hour).UTC().Format(time.RFC3339)); len(kinds) != 0 || merged != 0 {
		t.Fatalf("in the last day: %q, merged %d", kinds, merged)
	}
	kinds, merged := interventions(old.Add(-24 * time.Hour).Format(time.RFC3339))
	if strings.Join(kinds, "|") != "hand_fix r2|hand_fix r1|closed_pr r2" || merged != 1 {
		t.Fatalf("since November: %q, merged %d", kinds, merged)
	}
}

// While a PR is open, the check records its readiness as a pr_state event
// when it changes: mergeable, its checks summed up, and unresolved threads.
func TestPRStateEvent(t *testing.T) {
	c, _, _ := newConductor(t, "../template")
	const pr = "https://github.com/o/r/pull/1"
	gh := &fakeGH{prs: map[string]*ghPR{pr: {State: "OPEN", Mergeable: "MERGEABLE",
		Checks: []ghCheck{{Status: "COMPLETED", Conclusion: "SUCCESS"}, {State: "PENDING"}}}}, unresolved: 2}
	c.GH = gh.exec
	seedRun(t, c.App, "r1", pr, "succeeded")
	states := func() []string {
		t.Helper()
		rows, err := c.App.eventRows(context.Background(), "r1")
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, row := range rows {
			var d map[string]any
			if row.Type == evPRState && json.Unmarshal(row.Data, &d) == nil {
				out = append(out, fmt.Sprintf("%v %v %v %v", d["mergeable"], d["checks"], d["unresolved"], d["at"] != nil))
			}
		}
		return out
	}
	tick(t, c)
	tick(t, c) // unchanged: nothing new
	gh.prs[pr].Mergeable, gh.prs[pr].Checks[1].State = "CONFLICTING", "FAILURE"
	tick(t, c)
	gh.prs[pr].Mergeable, gh.prs[pr].Checks, gh.unresolved = "MERGEABLE", gh.prs[pr].Checks[:1], 0
	tick(t, c)
	want := "MERGEABLE pending 2 true|CONFLICTING failing 2 true|MERGEABLE green 0 true"
	if got := strings.Join(states(), "|"); got != want {
		t.Fatalf("pr_state events %q, want %q", got, want)
	}
	if r := runOf(t, c, "r1"); r.Status != "succeeded" || r.PRState != "" {
		t.Fatalf("pr_state moved the run: %+v", r)
	}
}

// A hand fix recorded while a run waits on a person doesn't stop its answer.
func TestAnswerAfterAHandFix(t *testing.T) {
	c, dev, out := newConductor(t, "../template")
	hb, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "x"})
	tick(t, c)
	run := runOf(t, c, hb.RunID)
	data, _ := json.Marshal(prEvent{Seq: run.WaitSeq + 1, Type: evIntervention, Kind: "hand_fix", SHA: "abc"})
	if err := c.App.appendRow(context.Background(), eventRow{RunID: hb.RunID, Seq: run.WaitSeq + 1, Type: evIntervention, Data: data}); err != nil {
		t.Fatal(err)
	}
	if r := runOf(t, c, hb.RunID); r.Status != "waiting" || r.WaitSeq != run.WaitSeq {
		t.Fatalf("after the hand fix: %+v", r)
	}
	ans, _ := dev.AddRequest("answer", hb.RunID, map[string]any{"outcome": "done", "wait_seq": run.WaitSeq})
	tick(t, c)
	if e := requestError(t, dev, ans.ID); e != "" {
		t.Fatalf("answer: %q\n%s", e, out)
	}
	if r := runOf(t, c, hb.RunID); r.Status != "succeeded" {
		t.Fatalf("run = %+v\n%s", r, out)
	}
}
