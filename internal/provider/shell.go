package provider

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
)

// Shell runs a state's run: command in the run's worktree. Exit 0 is ok, 1 is
// fail, and 2 or more is error. On exit 0 a last line of "outcome: <word>"
// names another outcome.
type Shell struct{ Local }

func (s Shell) Start(_ context.Context, in Handoff) (Handle, error) {
	wt, err := s.Worktree(in.Workspace)
	if err != nil {
		return Handle{}, err
	}
	dir, err := s.turnDir(in.Turn)
	if err != nil {
		return Handle{}, err
	}
	env := []string{"LOOP_RUN=" + in.Run, "LOOP_BRANCH=" + in.Workspace.Branch, "LOOP_BASE=" + in.Workspace.Base}
	pid, err := spawn(dir, wt, env, os.DevNull, "output.log", true, "/bin/sh", "-c", in.Command)
	if err != nil {
		return Handle{}, err
	}
	return proc{PID: pid, Dir: dir, Workdir: wt, Turn: in.Turn, State: in.State}.handle("")
}

func (Shell) Resume(context.Context, string, Handoff) (Handle, error) {
	return Handle{}, ErrNoResume
}

func (s Shell) Wait(ctx context.Context, h Handle) (Result, error) {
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
	logPath := filepath.Join(p.Dir, "output.log")
	out, _ := os.ReadFile(logPath)
	res := Result{Status: Completed, Outcome: scriptOutcome(code, out), Tail: tail(out, 40), Log: s.ref(logPath)}
	res.Head, err = git(p.Workdir, "rev-parse", "HEAD")
	if err != nil {
		res.Detail = err.Error()
	}
	return res, nil
}

func (Shell) Cancel(ctx context.Context, h Handle) error {
	p, err := decodeProc(h)
	if err != nil {
		return err
	}
	return cancelProc(ctx, p.PID)
}

func scriptOutcome(code int, out []byte) string {
	switch code {
	case 0:
		lines := bytes.Split(bytes.TrimRight(out, "\n"), []byte("\n"))
		if word, ok := strings.CutPrefix(string(lines[len(lines)-1]), "outcome: "); ok && word != "" && !strings.ContainsAny(word, " \t") {
			return word
		}
		return "ok"
	case 1:
		return "fail"
	default:
		return "error"
	}
}
