package provider

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSchema(t *testing.T) {
	var s struct {
		Properties struct {
			Outcome struct{ Enum []string }
		}
		Required             []string
		AdditionalProperties bool
	}
	if err := json.Unmarshal(Schema([]string{"approve", "changes", "stuck"}), &s); err != nil {
		t.Fatal(err)
	}
	if strings.Join(s.Properties.Outcome.Enum, ",") != "approve,changes,stuck" || len(s.Required) != 2 || s.AdditionalProperties {
		t.Fatalf("%+v", s)
	}
}

func TestClaudeResult(t *testing.T) {
	// Trimmed from a real `claude -p --output-format json --json-schema` run.
	ok := `{"type":"result","subtype":"success","is_error":false,"result":"{\"outcome\":\"approve\",\"note\":\"hi\"}",
		"session_id":"3f6c2b1e-1111-4a2b-9c3d-123456789abc","structured_output":{"outcome":"approve","note":"hi"}}`
	res := claudeResult(0, []byte(ok), nil)
	if res.Status != Completed || res.Outcome != "approve" || res.Note != "hi" || res.Session != "3f6c2b1e-1111-4a2b-9c3d-123456789abc" {
		t.Fatalf("%+v", res)
	}

	withPR := `{"subtype":"success","is_error":false,"session_id":"s","structured_output":{"outcome":"done","note":"opened","pr":"https://github.com/o/r/pull/1","n":3}}`
	if res := claudeResult(0, []byte(withPR), nil); res.Outcome != "done" || len(res.Fields) != 1 || res.Fields["pr"] != "https://github.com/o/r/pull/1" {
		t.Fatalf("fields: %+v", res)
	}

	noSchema := `{"subtype":"success","is_error":false,"result":"I could not decide","session_id":"s"}`
	if res := claudeResult(0, []byte(noSchema), nil); res.Status != Completed || res.Outcome != "" {
		t.Fatalf("no schema: %+v", res)
	}
	apiErr := `{"subtype":"error_during_execution","is_error":true,"result":"overloaded","session_id":"s"}`
	if res := claudeResult(1, []byte(apiErr), nil); res.Status != Failed || !strings.Contains(res.Detail, "overloaded") {
		t.Fatalf("api error: %+v", res)
	}
	if res := claudeResult(1, nil, []byte("unknown option\n")); res.Status != Failed || !strings.Contains(res.Detail, "unknown option") {
		t.Fatalf("bad flag: %+v", res)
	}
}

func TestCodexResult(t *testing.T) {
	// Trimmed from a real `codex exec --json -o last.json` run.
	events := []byte(`{"type":"thread.started","thread_id":"01a25352-9f40-7ce0-a87c-b7ca1129dce3"}
{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Ignoring unknown features requirement"}}
{"type":"turn.started"}
{"type":"error","message":"Reconnecting... 1/5"}
{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"{\"outcome\":\"approve\",\"note\":\"hi\"}"}}
{"type":"turn.completed","usage":{"input_tokens":95420}}
`)
	res := codexResult(0, events, []byte(`{"outcome":"approve","note":"hi"}`), nil)
	if res.Status != Completed || res.Outcome != "approve" || res.Note != "hi" || res.Session != "01a25352-9f40-7ce0-a87c-b7ca1129dce3" {
		t.Fatalf("%+v", res)
	}
	failed := append(events, []byte(`{"type":"turn.failed","error":{"message":"usage limit reached"}}`+"\n")...)
	if res := codexResult(1, failed, nil, nil); res.Status != Failed || !strings.Contains(res.Detail, "usage limit") {
		t.Fatalf("failed: %+v", res)
	}
	if res := codexResult(0, events, []byte("not json"), nil); res.Status != Completed || res.Outcome != "" {
		t.Fatalf("no outcome: %+v", res)
	}
}

func TestPrompt(t *testing.T) {
	l, ws := newRepo(t)
	wt, err := l.Worktree(ws)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(wt, "a.go"), []byte("package a\n"), 0o644)
	ws.Head, _ = commitAll(wt, "add a")
	in := Handoff{
		Task: "fix it", Role: "reviewer", Prompt: "Review.", Access: "read", Workspace: ws,
		Outcomes: []string{"approve", "changes", "stuck"},
		Previous: &Output{Turn: 1, State: "build", Role: "builder", Outcome: "done", Note: "added a.go"},
		Own:      &Output{Turn: 3, State: "review", Role: "reviewer", Outcome: "changes", Note: "a.go is empty"},
		Scripts:  []ScriptRun{{Turn: 2, State: "test", Command: "go test ./...", Outcome: "ok", Tail: "PASS", Log: "turns/2/output.log"}},
		Note:     "be quick",
	}
	got := l.prompt(in, wt)
	for _, want := range []string{
		"## Task\n\nfix it", "read-only access", "+package a", "added a.go", "a.go is empty",
		"go test ./...", filepath.Join(l.RunDir, "turns/2/output.log"), "be quick", "approve, changes, stuck",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("prompt lacks %q", want)
		}
	}
	in.Access = "write"
	if got := l.prompt(in, wt); strings.Contains(got, "+package a") || !strings.Contains(got, "a.go | 1 +") {
		t.Errorf("write prompt should show a diffstat, not the diff:\n%s", got)
	}
}
