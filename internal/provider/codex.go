package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// Codex runs a turn as `codex exec` in the run's worktree. A read role runs
// in the read-only sandbox. `codex exec resume` has no --sandbox or --cd
// flag, so a resumed turn sets the sandbox through -c and runs in the
// worktree as its working directory.
type Codex struct {
	Local
	Bin string // default "codex"
}

func (c Codex) Start(_ context.Context, in Handoff) (Handle, error) { return c.start(in, "") }

func (c Codex) Resume(_ context.Context, session string, in Handoff) (Handle, error) {
	return c.start(in, session)
}

func (c Codex) start(in Handoff, resume string) (Handle, error) {
	wt, err := c.Worktree(in.Workspace)
	if err != nil {
		return Handle{}, err
	}
	dir, err := c.turnDir(in.Turn)
	if err != nil {
		return Handle{}, err
	}
	promptPath := filepath.Join(dir, "prompt.md")
	schemaPath := filepath.Join(dir, "schema.json")
	if err := os.WriteFile(promptPath, []byte(c.prompt(in, wt)), 0o644); err != nil {
		return Handle{}, err
	}
	if err := os.WriteFile(schemaPath, Schema(in.Outcomes), 0o644); err != nil {
		return Handle{}, err
	}
	mode := "read-only"
	if in.Access == "write" {
		mode = "workspace-write"
	}
	bin := c.Bin
	if bin == "" {
		bin = "codex"
	}
	out := []string{"--json", "--output-schema", schemaPath, "-o", filepath.Join(dir, "last.json")}
	var argv []string
	if resume != "" {
		argv = append(append([]string{bin, "exec", "resume", "-c", fmt.Sprintf("sandbox_mode=%q", mode)}, out...), resume, "-")
	} else {
		argv = append(append([]string{bin, "exec", "-s", mode, "-C", wt}, out...), "-")
	}
	pid, err := spawn(dir, wt, nil, promptPath, "events.jsonl", false, argv...)
	if err != nil {
		return Handle{}, err
	}
	return proc{PID: pid, Dir: dir, Workdir: wt, Turn: in.Turn, State: in.State, Write: in.Access == "write"}.handle(resume)
}

func (c Codex) Wait(ctx context.Context, h Handle) (Result, error) {
	p, err := decodeProc(h)
	if err != nil {
		return Result{}, err
	}
	code, lost, err := waitProc(ctx, p)
	if err != nil {
		return Result{}, err
	}
	if lost {
		return Result{Status: Lost}, nil
	}
	events, _ := os.ReadFile(filepath.Join(p.Dir, "events.jsonl"))
	last, _ := os.ReadFile(filepath.Join(p.Dir, "last.json"))
	stderr, _ := os.ReadFile(filepath.Join(p.Dir, "stderr.log"))
	res := codexResult(code, events, last, stderr)
	res.Log = c.ref(filepath.Join(p.Dir, "events.jsonl"))
	return finishAgent(p, res), nil
}

func (Codex) Cancel(ctx context.Context, h Handle) error {
	p, err := decodeProc(h)
	if err != nil {
		return err
	}
	return cancelProc(ctx, p.PID)
}

// codexResult reads `codex exec --json` events and the -o last message.
func codexResult(code int, events, last, stderr []byte) Result {
	var session, failure string
	failed := code != 0
	for line := range bytes.SplitSeq(events, []byte("\n")) {
		var ev struct {
			Type     string `json:"type"`
			ThreadID string `json:"thread_id"`
			Message  string `json:"message"`
			Error    struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(line, &ev) != nil {
			continue
		}
		switch ev.Type {
		case "thread.started":
			session = ev.ThreadID
		case "error": // may be a retry notice in a turn that still completes
			failure = ev.Message
		case "turn.failed":
			failure, failed = ev.Error.Message, true
		}
	}
	if failed {
		detail := fmt.Sprintf("codex exited %d", code)
		if failure != "" {
			detail += ": " + failure
		}
		if s := tail(stderr, 5); s != "" && failure == "" {
			detail += ": " + s
		}
		return Result{Status: Failed, Session: session, Detail: detail}
	}
	res := Result{Status: Completed, Session: session}
	var msg outcomeMsg
	if err := json.Unmarshal(last, &msg); err != nil {
		res.Note, res.Detail = string(last), "no structured outcome"
		return res
	}
	res.Outcome, res.Note = msg.Outcome, msg.Note
	return res
}
