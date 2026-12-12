package conductor

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The end of build-review's loop in serious repos: codex-clean, ready,
// reviewbot and merge, against the fake gh.

const (
	codexUser = `{"login":"chatgpt-codex-connector[bot]"}`
	jpowUser  = `{"login":"jpow-column[bot]"}`
	headView  = `{"headRefOid":"` + headSHA + `"}`
)

// tagged is the conductor's @codex review comment for sha.
func tagged(sha string) string {
	return `{"id":50,"user":` + jpowUser + `,"created_at":"2026-12-12T02:00:00Z","body":"@codex review\n\n<!-- factory: head ` + sha + ` -->","html_url":"t"}`
}

func TestCodexCleanScript(t *testing.T) {
	inline := `{"id":1,"pull_request_review_id":8,"user":` + codexUser + `,"created_at":"2026-12-12T01:00:00Z","body":"![P2 Badge] nit","html_url":"u1"}`
	reply := `{"id":2,"in_reply_to_id":1,"user":` + jpowUser + `,"created_at":"2026-12-12T01:10:00Z","body":"fixed in def","html_url":"u2"}`
	oldReview := `{"id":8,"user":` + codexUser + `,"commit_id":"old","body":"### Codex Review"}`
	cleanReview := `{"id":9,"user":` + codexUser + `,"commit_id":"` + headSHA + `","body":"Codex Review: Didn't find any major issues."}`
	majorReview := `{"id":9,"user":` + codexUser + `,"commit_id":"` + headSHA + `","body":"### Codex Review"}`
	p1 := `{"id":3,"pull_request_review_id":9,"user":` + codexUser + `,"created_at":"2026-12-12T03:00:00Z","body":"**<sub>![P1 Badge](x)</sub>** drops the lock","html_url":"u3"}`
	p1reply := `{"id":4,"in_reply_to_id":3,"user":` + jpowUser + `,"created_at":"2026-12-12T03:10:00Z","body":"fixed","html_url":"u4"}`
	topLevel := `{"id":60,"user":` + codexUser + `,"created_at":"2026-12-12T02:30:00Z","body":"Codex Review: Didn't find any major issues. Keep it up!","html_url":"c60"}`
	for _, c := range []struct {
		name     string
		fixtures map[string]string
		env      []string
		code     int
		want     string
		tags     int // @codex review comments posted
	}{
		{"an unanswered inline comment", map[string]string{"comments": `[]`, "rcomments": `[` + inline + `]`, "reviews": `[` + oldReview + `]`},
			nil, 1, "unanswered: u1", 0},
		{"an unanswered top-level comment", map[string]string{"comments": `[{"id":61,"user":` + codexUser + `,"created_at":"2026-12-12T01:00:00Z","body":"Please set up an environment","html_url":"c61"}]`,
			"rcomments": `[]`, "reviews": `[]`}, nil, 1, "unanswered: c61", 0},
		{"answered, with a clean review of the head", map[string]string{"comments": `[]`, "rcomments": `[` + inline + `,` + reply + `]`,
			"reviews": `[` + oldReview + `,` + cleanReview + `]`}, nil, 0, "no major issues", 0},
		{"a P1 on the head", map[string]string{"comments": `[]`, "rcomments": `[` + p1 + `,` + p1reply + `]`, "reviews": `[` + majorReview + `]`},
			nil, 1, "major: u3", 0},
		{"a major finding in the review body", map[string]string{"comments": `[]`, "rcomments": `[]`,
			"reviews": `[{"id":9,"user":` + codexUser + `,"commit_id":"` + headSHA + `","body":"One major issue: the lock leaks","html_url":"r9"}]`},
			nil, 1, "major: r9", 0},
		{"many major issues", map[string]string{"comments": `[]`, "rcomments": `[]`,
			"reviews": `[{"id":9,"user":` + codexUser + `,"commit_id":"` + headSHA + `","body":"Found many major issues","html_url":"r9"}]`},
			nil, 1, "major: r9", 0},
		{"a later clean review of the same head", map[string]string{"comments": `[]`, "rcomments": `[` + p1 + `,` + p1reply + `]`,
			"reviews": `[` + majorReview + `,` + strings.Replace(cleanReview, `"id":9`, `"id":10`, 1) + `]`}, nil, 0, "no major issues", 0},
		{"tagged, then a clean comment", map[string]string{"comments.1": `[]`, "comments": `[` + tagged(headSHA) + `,` + topLevel + `]`, "rcomments": `[]`, "reviews": `[]`},
			[]string{"CODEX_WAIT=30"}, 0, "no major issues", 1},
		{"Codex's thumbs-up on the tag", map[string]string{"comments": `[` + tagged(headSHA) + `]`, "rcomments": `[]`, "reviews": `[]`,
			"reactions": `[{"content":"+1","user":` + codexUser + `}]`}, nil, 0, "no major issues", 0},
		{"someone else's thumbs-up", map[string]string{"comments": `[` + tagged(headSHA) + `]`, "rcomments": `[]`, "reviews": `[]`,
			"reactions": `[{"content":"+1","user":` + jpowUser + `}]`}, nil, 0, "Codex didn't review " + headSHA, 0},
		{"the head moves", map[string]string{"view.2": `{"headRefOid":"def456"}`, "comments": `[]`, "rcomments": `[]`, "reviews": `[` + cleanReview + `]`},
			nil, 0, "the head moved from " + headSHA + " to def456: checking again", 0},
		{"no answer: tags once and passes", map[string]string{"comments": `[]`, "rcomments": `[]`, "reviews": `[]`},
			nil, 0, "Codex didn't review " + headSHA, 1},
		{"already tagged on this head", map[string]string{"comments": `[` + tagged(headSHA) + `]`, "reactions": `[]`, "rcomments": `[]`, "reviews": `[]`},
			nil, 0, "Codex didn't review " + headSHA, 0},
		{"tagged on an older head", map[string]string{"comments": `[` + tagged("old") + `]`, "rcomments": `[]`, "reviews": `[]`},
			nil, 0, "asked Codex to review " + headSHA, 1},
		{"a vibe repo", nil, []string{"PR=" + vibePR}, 0, "outcome: skip", 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			fixtures := map[string]string{"view": headView}
			for k, v := range c.fixtures {
				fixtures[k] = v
			}
			env := append([]string{"PR=" + seriousPR, vibeEnv, "CODEX_WAIT=0"}, c.env...)
			code, out, calls := runChecks(t, "build-review/codex-clean.sh", fixtures, env...)
			if code != c.code || !strings.Contains(out, c.want) {
				t.Fatalf("exit %d, want %d and %q\n%s", code, c.code, c.want, out)
			}
			if n := strings.Count(calls, "pr comment"); n != c.tags {
				t.Fatalf("%d @codex review comments, want %d:\n%s", n, c.tags, calls)
			}
			if c.tags > 0 && !strings.Contains(calls, "@codex review") {
				t.Fatalf("no @codex review in:\n%s", calls)
			}
		})
	}
}

func TestReadyScript(t *testing.T) {
	code, out, calls := runChecks(t, "build-review/ready.sh", map[string]string{"view": `{"isDraft":true,"labels":[]}`}, "PR="+seriousPR, vibeEnv)
	if code != 0 || !strings.Contains(calls, "pr ready "+seriousPR) || !strings.Contains(calls, "pr edit "+seriousPR+" --add-label reviewbot") ||
		strings.Contains(calls, "--remove-label") {
		t.Fatalf("a draft: exit %d\n%s\n%s", code, out, calls)
	}
	// A second round: already ready, the label comes off and back on.
	code, out, calls = runChecks(t, "build-review/ready.sh", map[string]string{"view": `{"isDraft":false,"labels":[{"name":"reviewbot"}]}`}, "PR="+seriousPR, vibeEnv)
	if code != 0 || strings.Contains(calls, "pr ready") || !strings.Contains(calls, "--remove-label reviewbot\npr edit "+seriousPR+" --add-label reviewbot") {
		t.Fatalf("a labeled PR: exit %d\n%s\n%s", code, out, calls)
	}
	code, out, calls = runChecks(t, "build-review/ready.sh", nil, "PR="+vibePR, vibeEnv)
	if code != 0 || !strings.HasSuffix(strings.TrimSpace(out), "outcome: skip") || calls != "" {
		t.Fatalf("a vibe repo: exit %d\n%s\n%s", code, out, calls)
	}
}

func TestReviewbotScript(t *testing.T) {
	review := func(state, sha string) string {
		return `{"user":{"login":"column-reviewbot[bot]"},"state":"` + state + `","commit_id":"` + sha + `"}`
	}
	for _, c := range []struct {
		name, reviews string
		code          int
		want          string
	}{
		{"approves", `[` + review("CHANGES_REQUESTED", "old") + `,` + review("APPROVED", headSHA) + `]`, 0, "column-reviewbot approved " + headSHA},
		{"requests changes", `[` + review("APPROVED", headSHA) + `,` + review("COMMENTED", headSHA) + `,` + review("CHANGES_REQUESTED", headSHA) + `]`,
			1, "column-reviewbot requested changes on " + headSHA},
		{"times out", `[` + review("APPROVED", "old") + `]`, 2, "column-reviewbot didn't review " + headSHA},
		{"a dismissed approval", `[` + review("APPROVED", headSHA) + `,` + review("DISMISSED", headSHA) + `]`, 2, "column-reviewbot didn't review " + headSHA},
	} {
		t.Run(c.name, func(t *testing.T) {
			code, out, _ := runChecks(t, "build-review/reviewbot.sh", map[string]string{"view": headView, "reviews": c.reviews},
				"PR="+seriousPR, "REVIEWBOT_WAIT=0")
			if code != c.code || !strings.Contains(out, c.want) {
				t.Fatalf("exit %d, want %d and %q\n%s", code, c.code, c.want, out)
			}
		})
	}
}

func TestMergeScript(t *testing.T) {
	labeled := func(event, by string) string {
		kind := "User"
		if strings.HasSuffix(by, "[bot]") {
			kind = "Bot"
		}
		return `{"event":"` + event + `","label":{"name":"factory-merge-ok"},"actor":{"login":"` + by + `","type":"` + kind + `"}}`
	}
	approved := `[{"user":{"login":"column-reviewbot[bot]"},"state":"APPROVED","commit_id":"` + headSHA + `"}]`
	for _, c := range []struct {
		name, events, conductor string // conductor: the fake conductor's merge-ok, or none
		code                    int
		want                    string
		reviews                 string // column-reviewbot's, approved on the head unless set
	}{
		{"the person's label", `[{"event":"labeled","label":{"name":"reviewbot"},"actor":{"login":"x"}},` + labeled("labeled", "cyu") + `]`, "",
			0, "merged " + seriousPR + ": cyu labeled it factory-merge-ok", ""},
		{"a bot's label", `[` + labeled("labeled", "jpow-column[bot]") + `]`, "", 0, "outcome: awaiting-merge", ""},
		{"a label taken off", `[` + labeled("labeled", "cyu") + `,` + labeled("unlabeled", "cyu") + `]`, "", 0, "outcome: awaiting-merge", ""},
		{"an answer that OKs it", `[]`, "echo 'ok to merge'", 0, "merged " + seriousPR + ": ok to merge", ""},
		{"no OK anywhere", `[]`, "exit 1", 0, "outcome: awaiting-merge", ""},
		{"the app fails", `[]`, "exit 2", 2, "", ""},
		{"the head moved past the approval", `[` + labeled("labeled", "cyu") + `]`, "", 1, "approval doesn't hold for " + headSHA,
			`[{"user":{"login":"column-reviewbot[bot]"},"state":"APPROVED","commit_id":"old"}]`},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			env := []string{"PR=" + seriousPR}
			if c.conductor != "" {
				os.WriteFile(filepath.Join(dir, "conductor"), []byte("#!/bin/sh\n"+c.conductor+"\n"), 0o755)
				env = append(env, "FACTORY_CONDUCTOR="+filepath.Join(dir, "conductor"))
			}
			code, out, calls := runChecksIn(t, dir, os.Getenv("PATH"), "build-review/merge.sh", map[string]string{"view": headView, "events": c.events, "reviews": cmp.Or(c.reviews, approved)}, env...)
			if code != c.code || !strings.Contains(out, c.want) {
				t.Fatalf("exit %d, want %d and %q\n%s", code, c.code, c.want, out)
			}
			merged := strings.Contains(calls, "pr merge "+seriousPR+" --squash --match-head-commit "+headSHA)
			if merged != strings.Contains(out, "outcome: merged") {
				t.Fatalf("merged %v:\n%s\n%s", merged, out, calls)
			}
		})
	}
}

func TestMergeOK(t *testing.T) {
	app := func(events, requests string) App {
		return App{Do: func(_ context.Context, _, path string, _ []byte) ([]byte, error) {
			if strings.HasPrefix(path, "/api/events") {
				return []byte(`{"events":[` + events + `]}`), nil
			}
			return []byte(`{"requests":[` + requests + `]}`), nil
		}}
	}
	answer := func(hour int, note string) string {
		at := time.Date(2026, 12, 12, hour, 0, 0, 0, time.UTC).Format(time.RFC3339)
		return `{"run_id":"r1","seq":3,"type":"answer","data":{"seq":3,"time":"` + at + `","type":"answer","outcome":"go","note":"` + note + `"}}`
	}
	request := func(hour int, run, note string) string {
		at := time.Date(2026, 12, 12, hour, 0, 0, 0, time.UTC).Format(time.RFC3339)
		return `{"id":1,"run_id":"` + run + `","kind":"answer","created_at":"` + at + `","data":{"note":"` + note + `"}}`
	}
	for _, c := range []struct{ name, events, requests, want string }{
		{"an answer", answer(1, "looks good, ok to merge"), "", "looks good, ok to merge"},
		{"an answer holding it", answer(1, "don't merge yet"), "", ""},
		{"a question", answer(1, "why won't this merge?"), "", ""},
		{"a condition", answer(1, "merge it after the deploy"), "", ""},
		{"no answer", "", "", ""},
		{"a request note", "", request(2, "r1", "merge it") + `,` + request(3, "r2", "merge it"), "merge it"},
		{"another task's request", "", request(2, "r2", "merge it"), ""},
		{"an OK taken back later", answer(1, "ok to merge"), request(2, "r1", "wait, don't merge"), ""},
		{"an OK after a hold", answer(1, "hold off on merging"), request(2, "r1", "go ahead and merge"), "go ahead and merge"},
		{"a later note about something else", answer(1, "ok to merge"), request(2, "r1", "nice work"), "ok to merge"},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, err := MergeOK(context.Background(), app(c.events, c.requests), "r1")
			if err != nil || got != c.want {
				t.Fatalf("got %q, %v; want %q", got, err, c.want)
			}
		})
	}
}
