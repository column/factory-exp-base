package provider

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Shell runs a state's run: command in the run's worktree. Exit 0 is ok, 1 is
// fail, and 2 or more is error. On exit 0 a last line of "outcome: <word>"
// names another outcome, and one of "pr: <url>" reports the run's PR, as an
// agent's "pr" field does.
type Shell struct {
	Local
	// Env is added to every turn's environment, such as what the runner
	// tells its recipes' scripts about itself. It comes last, so an agent's
	// outcome field never replaces one of its variables.
	Env []string
}

func (s Shell) Start(_ context.Context, in Handoff) (Handle, error) {
	wt, err := s.Worktree(in.Workspace)
	if err != nil {
		return Handle{}, err
	}
	dir, err := s.turnDir(in.Turn)
	if err != nil {
		return Handle{}, err
	}
	ws := in.Workspace
	env := []string{"LOOP_RUN=" + in.Run, "LOOP_REPO=" + ws.Repo, "LOOP_BRANCH=" + ws.Branch,
		"LOOP_BASE=" + ws.Base, "LOOP_HEAD=" + ws.Head}
	if in.Previous != nil {
		env = append(env, fieldEnv(in.Previous.Fields)...)
	}
	env = append(env, s.Env...)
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
	if pr := scriptPR(code, out); pr != "" {
		res.Fields = map[string]string{"pr": pr}
	}
	if s.Workdir == "" {
		if res.Head, err = git(p.Workdir, "rev-parse", "HEAD"); err != nil {
			res.Detail = err.Error()
		}
	}
	return res, nil
}

func (Shell) Cancel(ctx context.Context, h Handle) error {
	p, err := decodeProc(h)
	if err != nil {
		return err
	}
	return cancelProc(ctx, p)
}

var fieldName = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// unsafeEnv matches variables that change how a shell, git, a linker or a
// language runtime behaves, which an agent's output must not set for the
// next script.
//
// ponytail: a denylist, so a variable some other tool honours still gets
// through. Have recipes name the fields their scripts take once agents that
// can't be trusted with a shell emit fields.
var unsafeEnv = regexp.MustCompile(`^(LOOP_|FACTORY_|GIT_|GH_|GITHUB_|SSH_|LD_|DYLD_|BASH|ENV$|SHELL|IFS$|PS4$|PROMPT_COMMAND$|CDPATH$|HOME$|PATH$|TMPDIR$|PAGER$|EDITOR$|VISUAL$|NODE_|NPM_|PYTHON|PERL|RUBY|JAVA|_JAVA|GO[A-Z0-9]*$|CARGO|RUST|CURL_|HTTPS?_PROXY$|ALL_PROXY$|NO_PROXY$)`)

// fieldEnv turns an agent's extra outcome fields into environment variables,
// uppercased: "pr" becomes PR. A field never replaces a variable the runner
// already has, and never sets one in unsafeEnv.
func fieldEnv(fields map[string]string) []string {
	var env []string
	for k, v := range fields {
		name := strings.ToUpper(k)
		if !fieldName.MatchString(k) || unsafeEnv.MatchString(name) {
			continue
		}
		if _, set := os.LookupEnv(name); set {
			continue
		}
		env = append(env, name+"="+v)
	}
	return env
}

func scriptOutcome(code int, out []byte) string {
	switch code {
	case 0:
		if word := lastLine(out, "outcome: "); word != "" {
			return word
		}
		return "ok"
	case 1:
		return "fail"
	default:
		return "error"
	}
}

// scriptPR is the PR a script that passed reported on its last line.
func scriptPR(code int, out []byte) string {
	if code != 0 {
		return ""
	}
	return lastLine(out, "pr: ")
}

// lastLine is the word after prefix on out's last line, if it has one.
func lastLine(out []byte, prefix string) string {
	lines := bytes.Split(bytes.TrimRight(out, "\n"), []byte("\n"))
	word, ok := strings.CutPrefix(string(lines[len(lines)-1]), prefix)
	if !ok || strings.ContainsAny(word, " \t") {
		return ""
	}
	return word
}
