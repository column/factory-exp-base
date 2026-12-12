package conductor

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"factory/loops/runner"
)

// A start that names another repo and base works there: the run_started
// workspace carries them, script turns get them as LOOP_REPO and LOOP_BASE,
// and the recipe still comes from the person's repo.
func TestStartInAnotherRepo(t *testing.T) {
	c, dev, out := newConductor(t, slowRepo(t, "echo repo=$LOOP_REPO base=$LOOP_BASE branch=$LOOP_BRANCH"))
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "slow", "task": "x", "repo": "column/column", "base": "release/2026-12"})
	tick(t, c)
	if e := requestError(t, dev, start.ID); e != "" {
		t.Fatalf("start: %q\n%s", e, out)
	}
	events, err := c.App.Events(context.Background(), start.RunID)
	if err != nil {
		t.Fatal(err)
	}
	var tail string
	for _, ev := range events {
		switch ev.Type {
		case runner.RunStarted:
			ws := ev.Workspace
			if ws == nil || ws.Repo != "column/column" || ws.Base != "release/2026-12" || ws.Branch != "factory/"+start.RunID {
				t.Fatalf("workspace = %+v", ws)
			}
		case runner.TurnFinished:
			tail = ev.Result.Tail
		}
	}
	if want := "repo=column/column base=release/2026-12 branch=factory/" + start.RunID; !strings.Contains(tail, want) {
		t.Fatalf("script saw %q, want %q\n%s", tail, want, out)
	}
	if _, err := os.Stat(filepath.Join(c.runDir(start.RunID), "recipe", "recipe.yaml")); err != nil {
		t.Fatalf("the recipe is not the person's repo's: %v", err)
	}
}

// The builder's hand-off names the target repo and base, so it clones that
// repo, branches from base, and opens its PR there against base.
func TestBuilderHandoffNamesTheTarget(t *testing.T) {
	c, dev, out := newConductor(t, buildReviewRepo(t))
	f := newFakeSessions()
	c.JPow = &JPow{API: f.api(), Person: "Charles", Poll: 10 * time.Millisecond}
	c.Drive = 200 * time.Millisecond
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "x", "repo": "column/column", "base": "release/2026-12"})
	plain, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "y", "repo": "column/factory-exp-cyu"})
	tick(t, c)
	if len(f.sessions) != 2 {
		t.Fatalf("%d sessions\n%s", len(f.sessions), out)
	}
	var other, def string
	for _, s := range f.sessions {
		if text := s.events[0].Text; strings.Contains(text, "## Task\n\nx\n") {
			other = text
		} else {
			def = text
		}
	}
	for _, want := range []string{"Repo: column/column (https://github.com/column/column)", "Branch: factory/" + start.RunID,
		"create it from release/2026-12", "Open the pull request in column/column, against release/2026-12"} {
		if !strings.Contains(other, want) {
			t.Errorf("hand-off lacks %q:\n%s", want, other)
		}
	}
	for _, want := range []string{"Repo: column/factory-exp-cyu", "Branch: factory/" + plain.RunID,
		"create it from the repo's default branch", "against the repo's default branch"} {
		if !strings.Contains(def, want) {
			t.Errorf("default hand-off lacks %q:\n%s", want, def)
		}
	}
}

// Only repos in the column org, and base branches git can't read as an
// option or a range.
func TestStartRepoRefused(t *testing.T) {
	c, dev, _ := newConductor(t, slowRepo(t, "true"))
	for _, tc := range []struct{ key, value, want string }{
		{"repo", "someone/column", "outside the column org"},
		{"repo", "column", "want owner/name"},
		{"base", "-x", "bad base branch"},
		{"base", "main..evil", "bad base branch"},
		{"base", "main/", "bad base branch"},
		{"base", "a/.b", "bad base branch"},
		{"base", "x.lock", "bad base branch"},
		{"repo", "", "needs a repo"}, // a base, main, with no repo
	} {
		d := map[string]string{"recipe": "slow", "task": "x", "repo": "column/column", tc.key: tc.value}
		if tc.key == "repo" && tc.value == "" {
			d["base"] = "main"
		}
		r, _ := dev.AddRequest("start", "", d)
		tick(t, c)
		if e := requestError(t, dev, r.ID); !strings.Contains(e, tc.want) {
			t.Errorf("%s %q: error %q, want %q", tc.key, tc.value, e, tc.want)
		}
		if turnsStarted(t, c, r.RunID) != 0 {
			t.Errorf("%s %q: the run started", tc.key, tc.value)
		}
	}
}
