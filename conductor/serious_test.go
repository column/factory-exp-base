package conductor

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"regexp"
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

// ghWrites are the gh calls that write to GitHub: the bot may only push.
func ghWrites(calls string) []string {
	var w []string
	for _, l := range strings.Split(calls, "\n") {
		if regexp.MustCompile(`^pr (comment|ready|edit|merge|create|review|close)\b|^api .*(-X|--method) *(POST|PATCH|PUT|DELETE)|^label `).MatchString(l) {
			w = append(w, l)
		}
	}
	return w
}

// tagged is the builder's @codex review comment for sha.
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
		tags     int // factory-do: lines asking the builder to tag Codex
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
		{"tagged, then a clean comment", map[string]string{"comments.1": `[` + tagged(headSHA) + `]`, "comments": `[` + tagged(headSHA) + `,` + topLevel + `]`,
			"reactions": `[]`, "rcomments": `[]`, "reviews": `[]`}, []string{"CODEX_WAIT=30"}, 0, "no major issues", 0},
		{"Codex's thumbs-up on the tag", map[string]string{"comments": `[` + tagged(headSHA) + `]`, "rcomments": `[]`, "reviews": `[]`,
			"reactions": `[{"content":"+1","user":` + codexUser + `}]`}, nil, 0, "no major issues", 0},
		{"someone else's thumbs-up", map[string]string{"comments": `[` + tagged(headSHA) + `]`, "rcomments": `[]`, "reviews": `[]`,
			"reactions": `[{"content":"+1","user":` + jpowUser + `}]`}, nil, 0, "Codex didn't review " + headSHA, 0},
		{"the head moves", map[string]string{"view.2": `{"headRefOid":"def456"}`, "comments": `[]`, "rcomments": `[]`, "reviews": `[` + cleanReview + `]`},
			nil, 0, "the head moved from " + headSHA + " to def456: checking again", 0},
		{"untagged: the builder tags it", map[string]string{"comments": `[]`, "rcomments": `[]`, "reviews": `[]`},
			[]string{"CODEX_WAIT=30"}, 0, "outcome: tag", 1},
		{"already tagged on this head", map[string]string{"comments": `[` + tagged(headSHA) + `]`, "reactions": `[]`, "rcomments": `[]`, "reviews": `[]`},
			nil, 0, "Codex didn't review " + headSHA, 0},
		{"tagged on an older head", map[string]string{"comments": `[` + tagged("old") + `]`, "rcomments": `[]`, "reviews": `[]`},
			nil, 0, "outcome: tag", 1},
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
			if w := ghWrites(calls); len(w) > 0 {
				t.Fatalf("the bot wrote to GitHub: %q", w)
			}
			tag := "factory-do: gh pr comment " + seriousPR + " --body '@codex review <!-- factory: head " + headSHA + " -->'"
			if n := strings.Count(out, tag); n != c.tags {
				t.Fatalf("%d tags for the builder, want %d:\n%s", n, c.tags, out)
			}
		})
	}
}

func TestReadyScript(t *testing.T) {
	code, out, calls := runChecks(t, "build-review/ready.sh", map[string]string{"view": `{"isDraft":true,"labels":[]}`}, "PR="+seriousPR, vibeEnv)
	want := "factory-do: gh pr ready " + seriousPR + "\nfactory-do: gh pr edit " + seriousPR + " --add-label reviewbot\noutcome: publish"
	if code != 0 || !strings.HasSuffix(strings.TrimSpace(out), want) || len(ghWrites(calls)) > 0 {
		t.Fatalf("a draft: exit %d\n%s\n%s", code, out, calls)
	}
	// A second round: already ready, the label comes off and back on.
	code, out, calls = runChecks(t, "build-review/ready.sh", map[string]string{"view": `{"isDraft":false,"labels":[{"name":"reviewbot"}]}`}, "PR="+seriousPR, vibeEnv)
	want = "factory-do: gh pr edit " + seriousPR + " --remove-label reviewbot\nfactory-do: gh pr edit " + seriousPR + " --add-label reviewbot\noutcome: publish"
	if code != 0 || strings.Contains(out, "pr ready") || !strings.HasSuffix(strings.TrimSpace(out), want) || len(ghWrites(calls)) > 0 {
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
			code, out, calls := runChecks(t, "build-review/reviewbot.sh", map[string]string{"view": headView, "reviews": c.reviews},
				"PR="+seriousPR, "REVIEWBOT_WAIT=0")
			if code != c.code || !strings.Contains(out, c.want) || len(ghWrites(calls)) > 0 {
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
			0, "cyu labeled it factory-merge-ok: the builder merges", ""},
		{"a bot's label", `[` + labeled("labeled", "jpow-column[bot]") + `]`, "", 0, "outcome: awaiting-merge", ""},
		{"a label taken off", `[` + labeled("labeled", "cyu") + `,` + labeled("unlabeled", "cyu") + `]`, "", 0, "outcome: awaiting-merge", ""},
		{"an answer that OKs it", `[]`, "echo 'ok to merge'", 0, "ok to merge: the builder merges", ""},
		{"merged by the builder", `[]`, "exit 1", 0, "outcome: merged", ""},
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
			view := headView
			if c.name == "merged by the builder" {
				view = `{"state":"MERGED","headRefOid":"` + headSHA + `"}`
			}
			code, out, calls := runChecksIn(t, dir, os.Getenv("PATH"), "build-review/merge.sh", map[string]string{"view": view, "events": c.events, "reviews": cmp.Or(c.reviews, approved)}, env...)
			if code != c.code || !strings.Contains(out, c.want) {
				t.Fatalf("exit %d, want %d and %q\n%s", code, c.code, c.want, out)
			}
			if w := ghWrites(calls); len(w) > 0 {
				t.Fatalf("the bot wrote to GitHub: %q", w)
			}
			merge := strings.Contains(out, "factory-do: gh pr merge "+seriousPR+" --squash --match-head-commit "+headSHA+"\n")
			if merge != strings.HasSuffix(strings.TrimSpace(out), "outcome: merge-now") {
				t.Fatalf("merge %v:\n%s\n%s", merge, out, calls)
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
