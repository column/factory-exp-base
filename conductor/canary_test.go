package conductor

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// canaryRepo writes a repo with recipes/<name>/recipe.yaml for each recipe
// given, and the files given next to them.
func canaryRepo(t *testing.T, recipes map[string]string, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, yaml := range recipes {
		os.MkdirAll(filepath.Join(dir, "recipes", name), 0o755)
		os.WriteFile(filepath.Join(dir, "recipes", name, "recipe.yaml"), []byte(yaml), 0o644)
		os.WriteFile(filepath.Join(dir, "recipes", name, "role.md"), []byte("you are a role\n"), 0o644)
		for f, body := range files {
			os.WriteFile(filepath.Join(dir, "recipes", name, f), []byte(body), 0o644)
		}
	}
	return dir
}

const canaryRecipe = `name: one
roles:
  builder: {prompt: role.md, provider: jpow}
  reviewer: {prompt: role.md, provider: jpow, agent: claude-code, model: claude-fable-5-1}
start: build
escalate: you
max_turns: 5
states:
  build: {actor: builder, next: review}
  review: {actor: reviewer, on: {approve: done}}
  you: {actor: human, on: {drop: done}}
  done: {final: succeeded}
`

// canarySessions is a Sessions API whose sessions answer as reply says,
// by the model in the create's agent config: "ok", "closed", or "400" to
// refuse the create.
type canarySessions struct {
	reply  map[string]string
	models map[string]string // by session
	calls  []string
}

func (f *canarySessions) Do(_ context.Context, method, path string, body []byte) ([]byte, error) {
	f.calls = append(f.calls, method+" "+path)
	id, _, _ := strings.Cut(strings.TrimPrefix(path, "/api/sessions/"), "/")
	switch {
	case method == "POST" && path == "/api/sessions":
		var in struct {
			AgentConfig struct{ Model string } `json:"agent_config"`
		}
		json.Unmarshal(body, &in)
		if f.reply[in.AgentConfig.Model] == "400" {
			return nil, &StatusError{Status: 400, Body: "organization must have data retention enabled"}
		}
		id := "s-" + in.AgentConfig.Model
		f.models[id] = in.AgentConfig.Model
		return json.Marshal(map[string]any{"session": map[string]string{"session_id": id}})
	case method == "GET" && strings.Contains(path, "/events"):
		evs := []SessionEvent{{ID: "e1", Type: "user_message_chunk", Text: canaryMessage}}
		switch f.reply[f.models[id]] {
		case "ok":
			evs = append(evs, SessionEvent{ID: "e2", Type: "agent_message_chunk", Text: "ok"}, SessionEvent{ID: "e3", Type: "turn_complete", StopReason: "end_turn"})
		case "closed":
			evs = append(evs, SessionEvent{ID: "e2", Type: "session_closed", Text: "the agent exited: model not found"})
		}
		return json.Marshal(map[string]any{"events": evs})
	}
	return nil, nil
}

func TestCanaryTurns(t *testing.T) {
	repo := canaryRepo(t, map[string]string{"one": canaryRecipe}, nil)
	for _, c := range []struct {
		name, reviewer string
		fails          []string
	}{
		{"ok", "ok", nil},
		{"closed", "closed", []string{"one/reviewer: session s-claude-fable-5-1: session_closed: the agent exited: model not found"}},
		{"error 400", "400", []string{"one/reviewer: create a session", "HTTP 400", "data retention"}},
		{"no reply", "", []string{"one/reviewer: session s-claude-fable-5-1: no reply in"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := &canarySessions{reply: map[string]string{"": "ok", "claude-fable-5-1": c.reviewer}, models: map[string]string{}}
			var out bytes.Buffer
			err := Canary{Repo: repo, API: Sessions{Do: f.Do}, Wait: 50 * time.Millisecond, Poll: time.Millisecond}.Run(context.Background(), []string{"one"}, &out)
			if (err != nil) != (c.fails != nil) || !strings.Contains(out.String(), "one/builder: ok") {
				t.Fatalf("err %v\n%s", err, out.String())
			}
			for _, w := range c.fails {
				if !strings.Contains(out.String(), w) {
					t.Fatalf("want %q in\n%s", w, out.String())
				}
			}
			// Each session it created is stopped (the API can't close one),
			// and the 400 created none.
			for id := range f.models {
				if !slices.Contains(f.calls, "POST /api/sessions/"+id+"/abort") {
					t.Fatalf("session %s not aborted: %v", id, f.calls)
				}
			}
		})
	}
	var out bytes.Buffer
	if err := (Canary{Repo: repo, API: Sessions{Do: (&canarySessions{}).Do}}).Run(context.Background(), []string{"two"}, &out); err == nil {
		t.Fatalf("a recipe that isn't there passed:\n%s", out.String())
	}
}

// lintOne lints a recipe with one run: state whose script is script, and
// whose on: and escalate are given.
func lintOne(t *testing.T, script, on, escalate string) []string {
	t.Helper()
	yaml := "name: one\nroles: {}\nstart: step\nmax_turns: 5\n" + escalate +
		"states:\n  step: {run: 'sh recipe/step.sh', " + on + ", max: 3}\n  you: {actor: human, on: {go: step}}\n  fix: {final: failed}\n  done: {final: succeeded}\n"
	repo := canaryRepo(t, map[string]string{"one": yaml}, map[string]string{"step.sh": script})
	recipes, _, errs := (&Conductor{Repo: repo}).recipes()
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	return lintRecipe(recipes["one"])
}

func TestCanaryOutcomeLint(t *testing.T) {
	old, err := os.ReadFile("testdata/old-open-pr.sh")
	if err != nil {
		t.Fatal(err)
	}
	const okFail = "on: {ok: done, fail: fix}"
	for _, c := range []struct {
		name, script, on, escalate string
		want                       []string // the problems, by a part of each
	}{
		{"exit 0 and 1 routed", "[ -n \"$X\" ] || exit 1\necho hi\n", okFail, "", nil},
		{"exit 2 with no escalate", "x || exit 2\n", okFail, "", []string{`can end in "error"`}},
		{"exit 2 escalates", "x || exit 2\n", okFail, "escalate: you\n", nil},
		{"outcome: stuck escalates", "echo \"outcome: stuck\"\n", okFail, "escalate: you\n", nil},
		{"an unrouted outcome", "if x; then\n\techo \"outcome: tag\"\n\texit 0\nfi\nexit 1\n", okFail, "escalate: you\n", []string{`can end in "tag"`}},
		{"an unrouted fail", "x || exit 1\necho \"outcome: small\"\n", "on: {small: done}", "", []string{`can end in "fail"`}},
		// gate.sh's verdict: exit 0 after a function that prints the
		// outcome isn't ok.
		{"an outcome function", "verdict() {\n\techo \"outcome: small\"\n}\nif x; then\n\tverdict\n\texit 0\nfi\nverdict\n", "on: {small: done}", "", nil},
		// The open-pr.sh that exited 2 when gh pr create failed: unrouted
		// in a recipe with no escalate, and a bot write in any.
		{"old open-pr.sh", string(old), okFail, "", []string{`open-pr`, `can end in "error"`, `gh pr create`, `gh pr edit`}},
		{"old open-pr.sh with escalate", string(old), okFail, "escalate: you\n", []string{`gh pr create`, `gh pr edit`}},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := lintOne(t, c.script, c.on, c.escalate)
			all := strings.Join(got, "\n")
			if len(c.want) == 0 && len(got) > 0 || len(c.want) > 0 && len(got) == 0 {
				t.Fatalf("got %q, want %q", got, c.want)
			}
			for _, w := range c.want {
				if w != "open-pr" && !strings.Contains(all, w) {
					t.Fatalf("want %q in\n%s", w, all)
				}
			}
			if c.escalate != "" && strings.Contains(all, `"error"`) {
				t.Fatalf("error escalates, but it was flagged:\n%s", all)
			}
		})
	}
	// The template's recipes pass.
	recipes, _, errs := (&Conductor{Repo: "../template"}).recipes()
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	for name, rec := range recipes {
		if p := lintRecipe(rec); len(p) > 0 {
			t.Errorf("template recipe %s: %q", name, p)
		}
	}
}

func TestCanaryWriteLint(t *testing.T) {
	script := `#!/bin/sh
# gh pr merge "$PR" in a comment is fine
pr=$(gh pr list --repo "$R" --json url) || exit 2
gh api "repos/$R/pulls/1/reviews" --paginate
gh api graphql -F o=x -f query='query { viewer { login } }'
echo "factory-do: gh pr ready $PR"
gh pr comment "$PR" --body hi
gh pr merge "$PR" --squash # bot-write-ok: the person's own merge queue
gh pr ready "$PR" # bot-write-ok:
gh api -X POST "repos/$R/issues/1/labels" -f labels[]=x
gh api --method=GET "repos/$R/pulls"
gh api "repos/$R/issues/1/comments" -f body=hi
`
	got := scriptGHWrites(script)
	want := []string{
		`gh pr comment "$PR" --body hi`,
		`gh pr ready "$PR" # bot-write-ok:`, // a marker needs a reason
		`gh api -X POST "repos/$R/issues/1/labels" -f labels[]=x`,
		`gh api "repos/$R/issues/1/comments" -f body=hi`,
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// vibe-check.sh runs the canary only for a change to recipes or agents, on
// the dir that holds them, with the recipes the change touches.
func TestVibeCheckCanary(t *testing.T) {
	const ok = `{"mergeable":"MERGEABLE","baseRefName":"main"}`
	clean := threads("", "", "")
	fake := "#!/bin/sh\necho \"$*\" >> \"$FIXTURES/canary\"\necho \"canary says: reviewer failed\"\n[ ! -e \"$FIXTURES/red\" ]\n"
	for _, c := range []struct {
		name, file string
		red        bool
		code       int
		want       string // the canary's arguments, or none
	}{
		{"a template recipe", "template/recipes/vibe-build/reviewer.md", false, 0, "canary -repo template -recipes vibe-build"},
		{"a recipe", "recipes/build-review/b.md", false, 0, "canary -repo . -recipes build-review"},
		{"an agents prompt a recipe role uses", "agents/builder.md", false, 0, "canary -repo . -recipes build-review"},
		{"a template agents prompt no recipe uses", "template/agents/lead.md", false, 0, ""},
		{"docs", "docs/conductor.md", false, 0, ""},
		{"a failing canary", "recipes/build-review/reviewer.md", true, 1, "canary -repo . -recipes build-review"},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			origin(t, dir, c.file, "x\n", "template/recipes/vibe-build/recipe.yaml")
			// A main with recipes whose roles agents/ prompts may name.
			repo := filepath.Join(dir, "origin")
			os.MkdirAll(filepath.Join(repo, "recipes", "build-review"), 0o755)
			os.WriteFile(filepath.Join(repo, "recipes", "build-review", "recipe.yaml"), []byte("roles:\n  builder: {prompt: b.md}\n"), 0o644)
			if out, err := exec.Command("sh", "-c", "cd "+repo+" && git add . && git -c user.name=t -c user.email=t@t commit -qm recipes").CombinedOutput(); err != nil {
				t.Fatalf("%v\n%s", err, out)
			}
			os.WriteFile(filepath.Join(dir, "conductor"), []byte(fake), 0o755)
			if c.red {
				os.WriteFile(filepath.Join(dir, "red"), nil, 0o644)
			}
			code, out, _ := runChecksIn(t, dir, os.Getenv("PATH"), "build-review/vibe-check.sh",
				map[string]string{"view": ok, "graphql": clean}, "PR="+vibePR, "FACTORY_CONDUCTOR="+filepath.Join(dir, "conductor"))
			calls, _ := os.ReadFile(filepath.Join(dir, "canary"))
			if code != c.code || strings.TrimSpace(string(calls)) != c.want {
				t.Fatalf("exit %d (want %d), canary calls %q (want %q)\n%s", code, c.code, calls, c.want, out)
			}
			if c.red && (!strings.Contains(out, "canary says: reviewer failed") || !strings.Contains(out, "the canary failed")) {
				t.Fatalf("the canary's output is missing:\n%s", out)
			}
		})
	}
}
