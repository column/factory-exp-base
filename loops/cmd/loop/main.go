// Command loop runs agent loops: recipes of roles and states that pass work
// between agents, scripts and people.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"factory/loops/provider"
	"factory/loops/recipe"
	"factory/loops/runner"
)

const usage = `usage:
  loop run [-repo DIR] [-base REF] <recipe> <task>
  loop resume <run>
  loop answer <run> <outcome> [note]
  loop status <run>

Runs live under $LOOP_HOME (default ~/.loop).`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "loop:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, out io.Writer) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	home, err := loopHome()
	if err != nil {
		return err
	}
	cmd, args := args[0], args[1:]
	if cmd == "run" {
		return start(ctx, home, args, out)
	}
	if len(args) == 0 {
		return errors.New(usage)
	}
	r, err := open(home, args[0], out)
	if err != nil {
		return err
	}
	var result string
	switch cmd {
	case "resume":
		result, err = r.Drive(ctx)
	case "answer":
		if len(args) < 2 {
			return errors.New(usage)
		}
		result, err = r.Answer(ctx, args[1], strings.Join(args[2:], " "))
	case "status":
		return status(r, out)
	default:
		return errors.New(usage)
	}
	return finish(r, result, err, out)
}

func start(ctx context.Context, home string, args []string, out io.Writer) error {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	repo := fs.String("repo", "", "repository to work in (default: the one around the current directory)")
	base := fs.String("base", "HEAD", "commit the run's branch starts from")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 2 {
		return errors.New(usage)
	}
	recipePath, task := fs.Arg(0), fs.Arg(1)
	if fi, err := os.Stat(recipePath); err == nil && fi.IsDir() {
		recipePath = filepath.Join(recipePath, "recipe.yaml")
	}
	rec, err := recipe.Load(recipePath)
	if err != nil {
		return err
	}
	if *repo == "" {
		b, err := exec.Command("git", "rev-parse", "--show-toplevel").Output()
		if err != nil {
			return errors.New("not in a git repository; pass -repo")
		}
		*repo = strings.TrimSpace(string(b))
	}
	if *repo, err = filepath.Abs(*repo); err != nil {
		return err
	}

	id := newID()
	if err := newRunner(home, id, rec, out).CheckBindings(); err != nil {
		return err
	}
	if err := copyRecipe(rec, recipePath, filepath.Join(home, "runs", id, "recipe")); err != nil {
		return err
	}
	r, err := open(home, id, out)
	if err != nil {
		return err
	}
	branch := "loop/" + id
	sha, err := provider.CreateBranch(*repo, branch, *base)
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "run %s on branch %s from %.12s\n", id, branch, sha)
	result, err := r.Begin(ctx, task, provider.Workspace{Repo: *repo, Branch: branch, Base: sha})
	return finish(r, result, err, out)
}

// open loads a run's own copy of its recipe and wires up the providers.
func open(home, id string, out io.Writer) (*runner.Runner, error) {
	rec, err := recipe.Load(filepath.Join(home, "runs", id, "recipe", "recipe.yaml"))
	if err != nil {
		return nil, fmt.Errorf("run %s: %w", id, err)
	}
	return newRunner(home, id, rec, out), nil
}

func newRunner(home, id string, rec *recipe.Recipe, out io.Writer) *runner.Runner {
	dir := filepath.Join(home, "runs", id)
	local := provider.Local{Home: home, RunDir: dir}
	return &runner.Runner{
		ID: id, Dir: dir, Recipe: rec, Out: out, RetryDelay: 10 * time.Second,
		Providers: map[string]provider.Provider{
			"shell":  provider.Shell{Local: local},
			"claude": provider.Claude{Local: local},
			"codex":  provider.Codex{Local: local},
		},
	}
}

func finish(r *runner.Runner, result string, err error, out io.Writer) error {
	if errors.Is(err, context.Canceled) {
		fmt.Fprintf(out, "stopped; any running turn goes on. Continue with: loop resume %s\n", r.ID)
		return nil
	}
	if err != nil {
		return err
	}
	if result == "failed" || result == "exhausted" {
		return fmt.Errorf("run %s %s", r.ID, result)
	}
	return nil
}

func status(r *runner.Runner, out io.Writer) error {
	s, err := r.Summary(context.Background())
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "run:    %s\ntask:   %s\nstatus: %s\nstate:  %s\nturns:  %d\nhead:   %s\n", r.ID, s.Task, s.Status, s.State, s.Turns, s.Head)
	if s.Reason != "" {
		fmt.Fprintf(out, "reason: %s\n", s.Reason)
	}
	if p := s.Pending; p != nil {
		fmt.Fprintf(out, "turn %d running in %s via %s until %s\n", p.Turn, p.State, p.Provider, p.Deadline.Local().Format(time.Kitchen))
	}
	return nil
}

// copyRecipe copies a recipe and its prompts into the run, so the run never
// depends on a checkout that may change.
func copyRecipe(rec *recipe.Recipe, path, dst string) error {
	files := map[string]string{path: filepath.Join(dst, "recipe.yaml")}
	for _, role := range rec.Roles {
		files[filepath.Join(rec.Dir, role.Prompt)] = filepath.Join(dst, role.Prompt)
	}
	for from, to := range files {
		b, err := os.ReadFile(from)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(to, b, 0o644); err != nil {
			return err
		}
	}
	return nil
}

func loopHome() (string, error) {
	if h := os.Getenv("LOOP_HOME"); h != "" {
		return filepath.Abs(h)
	}
	h, err := os.UserHomeDir()
	return filepath.Join(h, ".loop"), err
}

func newID() string {
	b := make([]byte, 3)
	rand.Read(b)
	return time.Now().UTC().Format("20060102-150405") + "-" + hex.EncodeToString(b)
}
