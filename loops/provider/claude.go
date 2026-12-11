package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// Claude runs a turn as `claude -p` in the run's worktree. A read role runs in
// plan mode; a write role may edit files, and what it leaves is committed.
// The user's own settings (hooks, plugins) are not loaded, so a turn depends
// only on the repository and the hand-off.
type Claude struct {
	Local
	Bin string // default "claude"
}

func (c Claude) Start(_ context.Context, in Handoff) (Handle, error) { return c.start(in, "") }

func (c Claude) Resume(_ context.Context, session string, in Handoff) (Handle, error) {
	return c.start(in, session)
}

func (c Claude) start(in Handoff, resume string) (Handle, error) {
	wt, err := c.Worktree(in.Workspace)
	if err != nil {
		return Handle{}, err
	}
	dir, err := c.turnDir(in.Turn)
	if err != nil {
		return Handle{}, err
	}
	promptPath := filepath.Join(dir, "prompt.md")
	if err := os.WriteFile(promptPath, []byte(c.prompt(in, wt)), 0o644); err != nil {
		return Handle{}, err
	}
	mode := "plan"
	if in.Access == "write" {
		mode = "acceptEdits"
	}
	bin := c.Bin
	if bin == "" {
		bin = "claude"
	}
	argv := []string{bin, "-p", "--output-format", "json", "--json-schema", string(Schema(in.Outcomes)),
		"--permission-mode", mode, "--setting-sources", "project,local"}
	session := resume
	if resume != "" {
		argv = append(argv, "--resume", resume)
	} else {
		session = newUUID()
		argv = append(argv, "--session-id", session)
	}
	pid, err := spawn(dir, wt, nil, promptPath, "output.json", false, argv...)
	if err != nil {
		return Handle{}, err
	}
	return proc{PID: pid, Dir: dir, Workdir: wt, Turn: in.Turn, State: in.State, Write: in.Access == "write"}.handle(session)
}

func (c Claude) Wait(ctx context.Context, h Handle) (Result, error) {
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
	stdout, _ := os.ReadFile(filepath.Join(p.Dir, "output.json"))
	stderr, _ := os.ReadFile(filepath.Join(p.Dir, "stderr.log"))
	res := claudeResult(code, stdout, stderr)
	res.Log = c.ref(filepath.Join(p.Dir, "output.json"))
	return finishAgent(p, res), nil
}

func (Claude) Cancel(ctx context.Context, h Handle) error {
	p, err := decodeProc(h)
	if err != nil {
		return err
	}
	return cancelProc(ctx, p)
}

// claudeResult reads `claude -p --output-format json` output.
func claudeResult(code int, stdout, stderr []byte) Result {
	var out struct {
		IsError    bool            `json:"is_error"`
		Subtype    string          `json:"subtype"`
		Result     string          `json:"result"`
		SessionID  string          `json:"session_id"`
		Structured json.RawMessage `json:"structured_output"`
	}
	jerr := json.Unmarshal(stdout, &out)
	if code != 0 || jerr != nil || out.IsError {
		detail := fmt.Sprintf("claude exited %d", code)
		if out.Subtype != "" || out.Result != "" {
			detail += fmt.Sprintf(" (%s): %s", out.Subtype, out.Result)
		}
		if s := tail(stderr, 5); s != "" {
			detail += ": " + s
		}
		return Result{Status: Failed, Detail: detail}
	}
	res := Result{Status: Completed, Session: out.SessionID}
	var err error
	if res.Outcome, res.Note, res.Fields, err = parseOutcome(out.Structured); err != nil {
		res.Note, res.Detail = out.Result, "no structured outcome"
	}
	return res
}

// finishAgent commits what a write turn left behind and records the head.
func finishAgent(p proc, res Result) Result {
	var head string
	var err error
	if p.Write {
		head, err = commitAll(p.Workdir, fmt.Sprintf("loop: turn %d (%s)", p.Turn, p.State))
	} else {
		head, err = git(p.Workdir, "rev-parse", "HEAD")
	}
	res.Head = head
	if err != nil && res.Status == Completed {
		// Not a retryable failure: running the turn again would redo its work.
		res.Outcome, res.Detail = "error", err.Error()
	}
	return res
}
