// Command conductor advances one person's factory runs. A JPow schedule runs
// `conductor tick` every few minutes; see docs/conductor.md.
package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"factory/conductor"
)

const usage = `usage:
  conductor tick [-dev] [-repo DIR] [-state DIR] [-drive DURATION] [-engine DIR]
  conductor watch [-dev] [-repo DIR] [-state DIR] [-drive DURATION] [-every DURATION]
  conductor runs [-dev] [-repo DIR] [-state DIR]
  conductor check [-repo DIR]
  conductor canary [-repo DIR] [-recipes a,b]
  conductor mandate brief|housekeeping-check|gate
  conductor merge-ok
  conductor request [-state DIR] [-task-repo OWNER/NAME] [-task-base BRANCH] start <recipe> <task>
  conductor request [-state DIR] answer <run> <outcome> [note]
  conductor request [-state DIR] stop <run> [note]

-repo is a checkout of the person's repo (factory.yaml and recipes/). Without
-dev the conductor reaches the app through internalappsproxy-client, which
exists only in a JPow session. With -dev the app is a file, <state>/app.json,
-repo defaults to template/, and request stands in for the board and inbox.
-task-repo and -task-base name the repo a started task works in and the
branch it starts from, as a lead's start does.

check loads every recipe and agent role in -repo the way a tick reads them,
lists them, and fails when one doesn't load.

canary checks the recipes in -recipes (all without it) before a change to
them merges: each jpow role runs one real turn with its agent config, every
outcome a run: script can produce must be routed, and no run: script may
write to GitHub unless the line says # bot-write-ok: <reason>.

mandate runs a step of the daily mandate recipe, as its scripts do: brief
prints the last day's interventions, the mandate's own recent PRs and what the
retro reads, housekeeping-check checks the actions logged in the day's retro
doc, and gate checks the PR the run opened. The conductor gives script turns what they
need in FACTORY_CONDUCTOR, FACTORY_REPO_DIR, FACTORY_STATE and FACTORY_DEV.
housekeeping-check and gate exit 1 when the run broke a rule, and all three exit 2 when they can't look.

merge-ok, from build-review's merge step, prints the note of the task's
answer or request that OK'd merging its PR, and exits 1 when there is none.

watch does a tick's work every few seconds until it is stopped, so answers
and stops apply within seconds. scripts/conductor-tick.sh keeps one running.

tick -engine DIR also deploys the factory app from DIR/app when it changed,
if engine_ref is main, app_deploy isn't off, and the person owns the app.`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "conductor:", err)
		var ee exitError
		if errors.As(err, &ee) {
			os.Exit(ee.code)
		}
		os.Exit(1)
	}
}

// exitError is an error that exits with its own status.
type exitError struct {
	code int
	err  error
}

func (e exitError) Error() string { return e.err.Error() }
func (e exitError) Unwrap() error { return e.err }

func run(ctx context.Context, args []string, out io.Writer) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	cmd, args := args[0], args[1:]
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	dev := fs.Bool("dev", false, "keep the app in a file under -state")
	repo := fs.String("repo", "", "the person's repo checkout (default: template/ with -dev, else .)")
	state := fs.String("state", "", "local state directory (default: ~/.factory, or ~/.factory-dev with -dev)")
	drive := fs.Duration("drive", 0, "how long a pass drives each run (default 5s, or 1s for watch)")
	every := fs.Duration("every", 3*time.Second, "how often watch does a pass")
	taskRepo := fs.String("task-repo", "", "request start: the repo the task works in (owner/name)")
	taskBase := fs.String("task-base", "", "request start: the branch the task starts from (default: the repo's default branch)")
	recipes := fs.String("recipes", "", "canary: the recipes to check, comma-separated (default: all)")
	engine := fs.String("engine", "", "tick: the engine checkout; when factory.yaml's engine_ref is main, the tick deploys the app from its app/")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *drive == 0 {
		*drive = 5 * time.Second
		if cmd == "watch" {
			*drive = time.Second
		}
	}
	if cmd == "request" {
		*dev = true
	}
	if cmd == "mandate" || cmd == "merge-ok" {
		// A script turn of the conductor that started it: the same repo,
		// state and app.
		*repo, *state = cmp.Or(*repo, os.Getenv("FACTORY_REPO_DIR")), cmp.Or(*state, os.Getenv("FACTORY_STATE"))
		*dev = *dev || os.Getenv("FACTORY_DEV") == "1"
	}
	if cmd == "check" {
		// Only reads the repo: no app, no state.
		if *repo == "" {
			*repo = "."
		}
		return (&conductor.Conductor{Repo: *repo, Out: out}).Check(out)
	}
	if cmd == "canary" {
		var names []string
		if *recipes != "" {
			names = strings.Split(*recipes, ",")
		}
		c := conductor.Canary{Repo: cmp.Or(*repo, "."), API: conductor.SessionsAPI(conductor.RunCommand)}
		return c.Run(ctx, names, out)
	}
	if err := defaults(*dev, repo, state); err != nil {
		return err
	}
	var app conductor.App
	var cfg conductor.Config
	devApp := &conductor.DevApp{Path: filepath.Join(*state, "app.json")}
	if *dev {
		app = conductor.App{Do: devApp.Do}
		cfg, _ = conductor.LoadConfig(*repo) // only for the tick interval
	} else if cmd != "request" {
		var err error
		if cfg, err = conductor.LoadConfig(*repo); err != nil {
			return err
		}
		app = conductor.App{Do: conductor.Proxy(cfg.App, conductor.RunCommand)}
	}
	if cfg.Tick == 0 {
		cfg.Tick = 10 * time.Minute
	}
	c := &conductor.Conductor{Repo: *repo, State: *state, App: app, Drive: *drive, Out: out,
		Interval: cfg.Tick, Config: cfg}
	env, err := scriptEnv(*dev, *repo, *state)
	if err != nil {
		return err
	}
	c.ScriptEnv = env
	if *engine != "" && !*dev && cfg.EngineRef == "main" && cfg.AppDeploy == "conductor" {
		c.Engine, c.AppName, c.Exec = *engine, cfg.App, conductor.RunCommand
	}
	if !*dev {
		c.JPow = &conductor.JPow{API: conductor.SessionsAPI(conductor.RunCommand), Person: cfg.Person}
		c.JPow.SetConfig(cfg) // and again each pass, as factory.yaml changes
		c.AppName = cfg.App
		c.GH = conductor.RunCommand
		c.NotifyChief = cfg.NotifyChief == "on"
		c.NowDoc = cfg.NowDoc == "on"
	}

	switch cmd {
	case "tick":
		if fs.NArg() != 0 {
			return errors.New(usage)
		}
		return c.Tick(ctx)
	case "watch":
		if fs.NArg() != 0 {
			return errors.New(usage)
		}
		return watch(ctx, c, *every)
	case "runs":
		runs, err := app.Runs(ctx)
		for _, r := range runs {
			fmt.Fprintf(out, "%s  %-10s %-9s %-8s %s%s\n", r.ID, r.Recipe, r.Status, r.State, r.Task, prSuffix(r.PR))
		}
		return err
	case "request":
		return request(ctx, devApp, app, fs.Args(), *taskRepo, *taskBase, out)
	case "mandate":
		return mandate(ctx, app, cfg, fs.Args(), out)
	case "merge-ok":
		note, err := conductor.MergeOK(ctx, app, os.Getenv("LOOP_RUN"))
		if err != nil {
			return exitError{2, err}
		}
		if note == "" {
			return exitError{1, errors.New("nobody OK'd merging this task's PR")}
		}
		fmt.Fprintln(out, note)
		return nil
	}
	return errors.New(usage)
}

// mandate runs a step of the mandate recipe in a script turn. The run's
// workspace comes from the runner's LOOP_ variables, and the PR the agent
// reported from $PR.
func mandate(ctx context.Context, app conductor.App, cfg conductor.Config, args []string, out io.Writer) error {
	if len(args) != 1 {
		return errors.New(usage)
	}
	repo := os.Getenv("LOOP_REPO")
	if repo == "" {
		return exitError{2, errors.New("LOOP_REPO is not set: run this from the mandate recipe")}
	}
	var err error
	switch args[0] {
	case "brief":
		api := conductor.SessionsAPI(conductor.RunCommand)
		b := conductor.Brief{App: app, Exec: conductor.RunCommand, Config: cfg, Repo: repo, Now: time.Now(), Sessions: &api}
		err = b.Write(ctx, out)
	case "housekeeping-check":
		h := conductor.Brief{App: app, Exec: conductor.RunCommand, Config: cfg, Repo: repo, Now: time.Now()}
		if err = h.Housekeeping(ctx, out); errors.Is(err, conductor.ErrGate) {
			return exitError{1, err}
		}
	case "gate":
		g := conductor.Gate{Exec: conductor.RunCommand, Repo: repo, Run: os.Getenv("LOOP_RUN"),
			Branch: os.Getenv("LOOP_BRANCH"), PR: os.Getenv("PR")}
		if err = g.Check(ctx, out); errors.Is(err, conductor.ErrGate) {
			return exitError{1, err}
		}
	default:
		return errors.New(usage)
	}
	if err != nil {
		return exitError{2, err}
	}
	return nil
}

// scriptEnv tells script turns how to reach this conductor: its binary, and
// the repo, state and app it runs with. Each pass adds the repos whose PRs
// it opens, from factory.yaml as it then reads.
func scriptEnv(dev bool, repo, state string) ([]string, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	if repo, err = filepath.Abs(repo); err != nil {
		return nil, err
	}
	if state, err = filepath.Abs(state); err != nil {
		return nil, err
	}
	env := []string{"FACTORY_CONDUCTOR=" + exe, "FACTORY_REPO_DIR=" + repo, "FACTORY_STATE=" + state, "FACTORY_DEV="}
	if dev {
		env[len(env)-1] += "1"
	}
	return env, nil
}

// watch runs the watcher, and runs it again from the new binary when the
// tick script rebuilds the conductor. The path is read once, before the
// binary can be replaced under it.
func watch(ctx context.Context, c *conductor.Conductor, every time.Duration) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	was, err := os.Stat(exe)
	if err != nil {
		return err
	}
	changed := func() bool {
		now, err := os.Stat(exe)
		return err == nil && !now.ModTime().Equal(was.ModTime())
	}
	err = c.Watch(ctx, every, changed)
	if errors.Is(err, conductor.ErrRestart) {
		fmt.Fprintln(c.Out, "the conductor binary changed; restarting")
		return syscall.Exec(exe, os.Args, os.Environ())
	}
	return err
}

func defaults(dev bool, repo, state *string) error {
	if *repo == "" {
		*repo = "."
		if dev {
			*repo = "template"
		}
	}
	if *state == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		*state = filepath.Join(home, ".factory")
		if dev {
			*state += "-dev"
		}
	}
	return nil
}

// request records a request in the dev app, as the board or inbox would.
func request(ctx context.Context, dev *conductor.DevApp, app conductor.App, args []string, repo, base string, out io.Writer) error {
	if len(args) < 2 {
		return errors.New(usage)
	}
	note := func(from int) string { return strings.Join(args[min(from, len(args)):], " ") }
	var r conductor.Request
	var err error
	switch kind := args[0]; {
	case kind == "start" && len(args) >= 3:
		r, err = dev.AddRequest("start", "", map[string]string{"recipe": args[1], "task": note(2), "repo": repo, "base": base})
	case kind == "answer" && len(args) >= 3:
		// Answer the wait the run is in now, as the inbox does.
		waitSeq := 0
		runs, err := app.Runs(ctx)
		if err != nil {
			return err
		}
		for _, run := range runs {
			if run.ID == args[1] {
				waitSeq = run.WaitSeq
			}
		}
		if waitSeq == 0 {
			return fmt.Errorf("run %s is not waiting on a person", args[1])
		}
		r, err = dev.AddRequest("answer", args[1], map[string]any{"outcome": args[2], "note": note(3), "wait_seq": waitSeq})
		if err != nil {
			return err
		}
	case kind == "stop":
		r, err = dev.AddRequest("stop", args[1], map[string]string{"note": note(2)})
	default:
		return errors.New(usage)
	}
	if err != nil {
		return err
	}
	data, _ := json.Marshal(r.Data)
	fmt.Fprintf(out, "request %d: %s %s %s\n", r.ID, r.Kind, r.RunID, data)
	return nil
}

func prSuffix(pr string) string {
	if pr == "" {
		return ""
	}
	return "  " + pr
}
