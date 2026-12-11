package recipe

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReferenceRecipeLoads(t *testing.T) {
	r, err := Load("../examples/build-review/recipe.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if r.Start != "build" || r.Escalate != "you" || r.MaxTurns != 20 {
		t.Fatalf("header: %+v", r)
	}
	if got := r.States["checks"].Timeout; got != 30*time.Minute {
		t.Fatalf("checks timeout = %v", got)
	}
	if !r.States["push"].Once {
		t.Fatal("push should be once")
	}
	if got := r.States["review"].Outcomes(); strings.Join(got, ",") != "approve,changes" {
		t.Fatalf("review outcomes = %v", got)
	}
	if r.Roles["reviewer"].Access != "read" || r.Roles["builder"].PromptText == "" {
		t.Fatalf("roles: %+v", r.Roles)
	}
	if to, ok := r.States["build"].Target("done"); !ok || to != "test" {
		t.Fatalf("build done -> %q %v", to, ok)
	}
	if _, ok := r.States["test"].Target("error"); ok {
		t.Fatal("error must not be a listed outcome")
	}
}

func TestLoadRejects(t *testing.T) {
	const head = "name: x\nroles: {a: {prompt: a.md, provider: p}}\nmax_turns: 5\n"
	cases := map[string]string{
		"missing target":      head + "start: s\nstates:\n  s: {actor: a, next: nope}\n",
		"no start":            head + "start: nope\nstates:\n  s: {final: succeeded}\n",
		"bad escalate":        head + "start: s\nescalate: nope\nstates:\n  s: {final: succeeded}\n",
		"escalate to success": head + "start: s\nescalate: d\nstates:\n  s: {actor: a, next: d}\n  d: {final: succeeded}\n",
		"escalate to script": head + "start: s\nescalate: r\nstates:\n" +
			"  s: {actor: a, next: d}\n  r: {run: x, next: s}\n  d: {final: succeeded}\n",
		"two forms":     head + "start: s\nstates:\n  s: {actor: a, run: x, next: s}\n",
		"no form":       head + "start: s\nstates:\n  s: {next: s}\n",
		"next and on":   head + "start: s\nstates:\n  s: {run: x, next: d, on: {ok: d}}\n  d: {final: succeeded}\n",
		"unknown role":  head + "start: s\nstates:\n  s: {actor: b, next: d}\n  d: {final: succeeded}\n",
		"bad final":     head + "start: s\nstates:\n  s: {final: great}\n",
		"implicit on":   head + "start: s\nstates:\n  s: {run: x, on: {stuck: d}}\n  d: {final: succeeded}\n",
		"unknown field": head + "start: s\nstates:\n  s: {final: succeeded, colour: red}\n",
		"no max_turns":  "roles: {}\nstart: s\nstates:\n  s: {final: succeeded}\n",
		"cycle no max": head + "start: s\nstates:\n" +
			"  s: {actor: a, next: t}\n  t: {run: x, on: {ok: d, fail: s}}\n  d: {final: succeeded}\n",
		"self loop": head + "start: s\nstates:\n  s: {run: x, on: {ok: d, fail: s}}\n  d: {final: succeeded}\n",
		"prompt escapes": "max_turns: 5\nroles: {a: {prompt: ../a.md, provider: p}}\nstart: s\nstates:\n" +
			"  s: {actor: a, next: d}\n  d: {final: succeeded}\n",
	}
	for name, src := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := Load(write(t, src))
			if err == nil {
				t.Fatal("loaded")
			}
			t.Log(err)
		})
	}
}

func TestCycleWithMaxOrHumanLoads(t *testing.T) {
	src := "max_turns: 5\nroles: {a: {prompt: a.md, provider: p}}\nstart: s\nescalate: h\nstates:\n" +
		"  s: {actor: a, next: t}\n  t: {run: x, on: {ok: d, fail: s}, max: 3}\n" +
		"  h: {actor: human, on: {go: s, drop: c}}\n  d: {final: succeeded}\n  c: {final: cancelled}\n"
	if _, err := Load(write(t, src)); err != nil {
		t.Fatal(err)
	}
}

func TestRoleAgentConfig(t *testing.T) {
	load := func(role string) (*Recipe, error) {
		return Load(write(t, "name: x\nroles: {a: {prompt: a.md, "+role+"}}\nmax_turns: 5\n"+
			"start: s\nstates:\n  s: {actor: a, next: d}\n  d: {final: succeeded}\n"))
	}
	r, err := load("provider: jpow, agent: claude-code, model: claude-fable-5-1, effort: high, model_provider: fireworks, fast: false")
	if err != nil {
		t.Fatal(err)
	}
	a := r.Roles["a"]
	if a.Agent != "claude-code" || *a.Model != "claude-fable-5-1" || a.Effort != "high" || a.ModelProvider != "fireworks" || a.Fast == nil || *a.Fast {
		t.Fatalf("role: %+v", a)
	}
	if r, err := load("provider: jpow"); err != nil || r.Roles["a"].Model != nil || r.Roles["a"].Fast != nil {
		t.Fatalf("no config: %v", err)
	}
	bad := map[string]string{
		"bad agent":          "provider: jpow, agent: claude",
		"bad provider":       "provider: jpow, model_provider: anthropic",
		"empty model":        "provider: jpow, model: ''",
		"codex with claude":  "provider: jpow, agent: codex, model: claude-fable-5-1",
		"claude with gpt":    "provider: jpow, agent: claude-code, model: gpt-5.5",
		"claude openrouter":  "provider: jpow, agent: claude-code, model_provider: openrouter",
		"not jpow":           "provider: shell, model: claude-fable-5-1",
		"unknown role field": "provider: jpow, modle: claude-fable-5-1",
	}
	for name, role := range bad {
		t.Run(name, func(t *testing.T) {
			_, err := load(role)
			if err == nil {
				t.Fatal("loaded")
			}
			t.Log(err)
		})
	}
}

func write(t *testing.T, src string) string {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.md"), []byte("prompt"), 0o644); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "recipe.yaml")
	if err := os.WriteFile(path, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}
