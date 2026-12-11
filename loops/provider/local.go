package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Local holds what the local providers share. Worktree paths, process ids
// and turn directories stay inside this package.
type Local struct {
	Home   string // runner home; worktrees live under Home/worktrees
	RunDir string // the run's store; turn files go under RunDir/turns/<n>
	// Workdir, when set, is where turns run instead of a worktree of the
	// workspace's repository, for a runner that has no checkout of it.
	Workdir string
}

// proc is the handle data of a local turn: a detached process whose exit
// code lands in a file, so a later runner can still read it.
type proc struct {
	PID     int    `json:"pid"`
	Dir     string `json:"dir"`     // turn directory
	Workdir string `json:"workdir"` // worktree the turn runs in
	Turn    int    `json:"turn"`
	State   string `json:"state"`
	Write   bool   `json:"write,omitempty"` // commit what the turn leaves behind
}

func (p proc) handle(session string) (Handle, error) {
	data, err := json.Marshal(p)
	return Handle{ID: strconv.Itoa(p.PID), Session: session, Data: data}, err
}

func decodeProc(h Handle) (proc, error) {
	var p proc
	err := json.Unmarshal(h.Data, &p)
	if err == nil && p.PID <= 0 {
		err = fmt.Errorf("handle %s has no pid", h.ID)
	}
	return p, err
}

// turnDir is absolute: a turn's wrapper runs in its worktree, and the handle
// outlives this runner's working directory.
func (l Local) turnDir(turn int) (string, error) {
	dir, err := filepath.Abs(filepath.Join(l.RunDir, "turns", strconv.Itoa(turn)))
	if err != nil {
		return "", err
	}
	return dir, os.MkdirAll(dir, 0o755)
}

// ref names a file under the run's store as an artifact reference.
func (l Local) ref(path string) string {
	if rel, err := filepath.Rel(l.RunDir, path); err == nil {
		return rel
	}
	return path
}

// path resolves an artifact reference on this machine.
func (l Local) path(ref string) string { return filepath.Join(l.RunDir, ref) }

// Worktree returns the local checkout of a workspace, adding it on first use.
func (l Local) Worktree(ws Workspace) (string, error) {
	if l.Workdir != "" {
		return filepath.Abs(l.Workdir)
	}
	dir := filepath.Join(l.Home, "worktrees", strings.ReplaceAll(ws.Branch, "/", "-"))
	if _, err := os.Stat(dir); err == nil {
		return dir, nil
	}
	if _, err := git(ws.Repo, "worktree", "add", "--quiet", dir, ws.Branch); err != nil {
		return "", err
	}
	return dir, nil
}

// CreateBranch makes a run's branch at base in a local repository and
// returns the base commit.
func CreateBranch(repo, branch, base string) (string, error) {
	sha, err := git(repo, "rev-parse", "--verify", base+"^{commit}")
	if err != nil {
		return "", err
	}
	if _, err := git(repo, "branch", branch, sha); err != nil {
		return "", err
	}
	return sha, nil
}

func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %v: %s", strings.Join(args, " "), err, bytes.TrimSpace(stderr.Bytes()))
	}
	return strings.TrimSpace(string(out)), nil
}

// commitAll commits what a write turn left in the worktree and returns the
// head. A clean worktree commits nothing, so a second call is harmless.
func commitAll(workdir, msg string) (string, error) {
	status, err := git(workdir, "status", "--porcelain")
	if err != nil {
		return "", err
	}
	if status != "" {
		if _, err := git(workdir, "add", "-A"); err != nil {
			return "", err
		}
		// Checkpoint commits skip hooks; the recipe's script states are the gates.
		if _, err := git(workdir, "commit", "-q", "--no-verify", "-m", msg); err != nil {
			return "", err
		}
	}
	return git(workdir, "rev-parse", "HEAD")
}

// The wrapper runs a turn's command with its files and records the exit code
// once the command ends. Killing the process group leaves no exit file.
const (
	wrapSplit  = `in=$1 out=$2 err=$3 code=$4; shift 4; "$@" <"$in" >"$out" 2>"$err"; echo $? >"$code.tmp"; mv "$code.tmp" "$code"`
	wrapMerged = `in=$1 out=$2 err=$3 code=$4; shift 4; "$@" <"$in" >"$out" 2>&1; echo $? >"$code.tmp"; mv "$code.tmp" "$code"`
)

// spawn starts argv detached in its own session, so it outlives the runner
// and the terminal. stdout goes to dir/out; stderr to dir/stderr.log, or into
// dir/out when merged.
func spawn(dir, workdir string, env []string, stdin, out string, merged bool, argv ...string) (int, error) {
	wrap := wrapSplit
	if merged {
		wrap = wrapMerged
	}
	args := append([]string{"-c", wrap, "loop-turn", stdin, filepath.Join(dir, out),
		filepath.Join(dir, "stderr.log"), filepath.Join(dir, "exit")}, argv...)
	cmd := exec.Command("/bin/sh", args...)
	cmd.Dir = workdir
	cmd.Env = append(os.Environ(), env...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	go cmd.Wait() // reap it if it ends while this runner lives
	return cmd.Process.Pid, nil
}

// waitProc waits for a local turn's exit code. lost means the turn's process
// group is gone without one: it was killed.
func waitProc(ctx context.Context, p proc) (code int, lost bool, err error) {
	exitFile := filepath.Join(p.Dir, "exit")
	readExit := func() (int, bool, error) {
		b, err := os.ReadFile(exitFile)
		if err != nil {
			return 0, false, nil
		}
		code, err := strconv.Atoi(strings.TrimSpace(string(b)))
		return code, true, err
	}
	checked := false
	for {
		if code, done, err := readExit(); done {
			return code, false, err
		}
		// Gone, or the pid now belongs to someone else. The wrapper writes
		// the exit file before it exits, so read it once more: the turn may
		// have ended during the checks.
		if (!checked && !ours(p)) || !groupAlive(p.PID) {
			if code, done, err := readExit(); done {
				return code, false, err
			}
			return 0, true, nil
		}
		checked = true
		select {
		case <-ctx.Done():
			return 0, false, ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// groupAlive reports whether any process of the turn's group is left. The
// wrapper leads the group, so the group id is its pid.
func groupAlive(pgid int) bool { return syscall.Kill(-pgid, 0) == nil }

// ours reports whether the stored pid still names the turn this provider
// started. A group id cannot be reused while the group has members, so a
// group whose leader is gone is still ours; a live leader must be our wrapper,
// whose command line holds the turn directory. This catches a pid reused
// after a reboot or after the turn ended.
func ours(p proc) bool {
	if syscall.Kill(p.PID, 0) != nil {
		return groupAlive(p.PID)
	}
	out, err := exec.Command("ps", "-ww", "-o", "command=", "-p", strconv.Itoa(p.PID)).Output()
	return err == nil && strings.Contains(string(out), p.Dir)
}

// cancelGrace is how long a cancelled turn gets between TERM and KILL.
var cancelGrace = 5 * time.Second

// cancelProc stops a turn's whole process group: TERM, then KILL for
// anything that ignored it.
func cancelProc(ctx context.Context, p proc) error {
	if !ours(p) {
		return nil
	}
	if err := syscall.Kill(-p.PID, syscall.SIGTERM); err != nil && !gone(err) {
		return err
	}
	for deadline := time.Now().Add(cancelGrace); time.Now().Before(deadline) && groupAlive(p.PID); {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	if err := syscall.Kill(-p.PID, syscall.SIGKILL); err != nil && !gone(err) {
		return err
	}
	return nil
}

// gone reports a kill that found nothing left to signal. macOS answers EPERM,
// not ESRCH, for a group whose processes have all exited but not been
// reaped; ours has already checked the group is this turn's.
func gone(err error) bool { return err == syscall.ESRCH || err == syscall.EPERM }

// tail returns the last n lines of b, at most 8 KiB.
func tail(b []byte, n int) string {
	b = bytes.TrimRight(b, "\n")
	lines := bytes.Split(b, []byte("\n"))
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	out := bytes.Join(lines, []byte("\n"))
	if len(out) > 8<<10 {
		out = out[len(out)-8<<10:]
	}
	return string(out)
}
