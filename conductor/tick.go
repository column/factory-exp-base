package conductor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"gopkg.in/yaml.v3"

	"factory/loops/provider"
	"factory/loops/recipe"
	"factory/loops/runner"
)

// Config is a person's factory.yaml.
type Config struct {
	Person         string        `yaml:"person"`
	EngineRepo     string        `yaml:"engine_repo"`
	EngineRef      string        `yaml:"engine_ref"`
	App            string        `yaml:"app"`
	Tick           time.Duration `yaml:"tick"`
	RevertWindow   time.Duration `yaml:"revert_window"`
	ClosedPRWeight int           `yaml:"closed_pr_weight"`
	// AppDeploy is who deploys the factory app: "conductor" (the default),
	// where a tick uploads app/ when it changed and holds it for a
	// migration, or "off", where something else does and the tick neither
	// uploads nor checks migrations.
	AppDeploy string `yaml:"app_deploy"`
	// NotifyChief is whether each tick messages the chief of staff's
	// session about what may need the person: "on" (the default) or "off".
	NotifyChief string `yaml:"notify_chief"`
	// NowDoc is whether each tick regenerates the notebook's factory/now
	// doc (now.go): "on" (the default) or "off".
	NowDoc string `yaml:"now_doc"`
	// ChiefHeartbeat and ChiefHeartbeatNight are how long the chief of
	// staff goes without a message before it gets a digest, by day and
	// overnight: a duration or off (heartbeat.go). ChiefWakeCap is how many
	// messages it gets a Pacific day.
	ChiefHeartbeat      string `yaml:"chief_heartbeat"`
	ChiefHeartbeatNight string `yaml:"chief_heartbeat_night"`
	ChiefWakeCap        *int   `yaml:"chief_wake_cap"`
	// Mandate is when the daily mandate run starts: HH:MM and a zone, or
	// off (the default). MandateAt is it parsed.
	Mandate   string      `yaml:"mandate"`
	MandateAt MandateTime `yaml:"-"`
	// MandateErr says why Mandate didn't parse. The mandate is then off,
	// and everything else goes on.
	MandateErr error `yaml:"-"`
	// MandateLeadProject is the project whose lead gets the mandate's
	// waits, stalls, endings and merge hand-offs, as if the mandate were
	// filed under it. Empty (the default) leaves them with the person.
	MandateLeadProject string `yaml:"mandate_lead_project"`
	// VibeRepos are the factory's own repos (owner/name): the conductor
	// opens their task PRs as its own GitHub identity, and their checks run
	// on the conductor's box (vibe-check.sh). Every other repo is serious:
	// its checks and review bots on GitHub gate it. Scripts read them as
	// FACTORY_VIBE_REPOS. BotRepos is their old name, read for one release.
	VibeRepos []string `yaml:"vibe_repos"`
	BotRepos  []string `yaml:"bot_repos"`
	// AutoMerge is whether each tick merges the vibe repos' ready task PRs
	// (automerge.go): "on" or "off" (the default).
	AutoMerge string `yaml:"auto_merge"`
	// PRAuthor is who opens task PRs in VibeRepos: bot (the default), the
	// conductor's GitHub identity through the open-pr step, or person, the
	// builder itself, as in serious repos. Scripts read it as
	// FACTORY_PR_AUTHOR.
	PRAuthor string `yaml:"pr_author"`
	// VibeMerge is how VibeRepos' tasks land: pr (the default), a PR per
	// task, or branch, no PR: the builder pushes the task's branch and
	// auto-merge merges it into main (branchmerge.go). Scripts read it as
	// FACTORY_VIBE_MERGE.
	VibeMerge string `yaml:"vibe_merge"`
}

// BranchRepos are the repos whose tasks merge with no PR: VibeRepos when
// vibe_merge is branch.
func (c Config) BranchRepos() []string {
	if c.VibeMerge == "branch" {
		return c.VibeRepos
	}
	return nil
}

// BotPRRepos are the repos whose task PRs the conductor's bot opens:
// VibeRepos, unless pr_author is person or vibe_merge is branch.
func (c Config) BotPRRepos() []string {
	if c.PRAuthor == "person" || c.VibeMerge == "branch" {
		return nil
	}
	return c.VibeRepos
}

// closedPRWeight is how many interventions a closed PR counts as: 3 unless
// factory.yaml says.
func (c Config) closedPRWeight() int {
	if c.ClosedPRWeight > 0 {
		return c.ClosedPRWeight
	}
	return 3
}

// revertWindow is how long the mandate gives a change to lower the count: a
// week unless factory.yaml says.
func (c Config) revertWindow() time.Duration {
	if c.RevertWindow > 0 {
		return c.RevertWindow
	}
	return 7 * 24 * time.Hour
}

// LoadConfig reads factory.yaml from a person's repo checkout.
func LoadConfig(repo string) (Config, error) {
	var c Config
	b, err := os.ReadFile(filepath.Join(repo, "factory.yaml"))
	if err != nil {
		return c, err
	}
	dec := yaml.NewDecoder(bytes.NewReader(b))
	dec.KnownFields(true)
	if err := dec.Decode(&c); err != nil {
		return c, fmt.Errorf("factory.yaml: %w", err)
	}
	if c.App == "" {
		return c, errors.New("factory.yaml: app is not set")
	}
	switch c.AppDeploy {
	case "":
		c.AppDeploy = "conductor"
	case "conductor", "off":
	default:
		return c, fmt.Errorf("factory.yaml: app_deploy is %q; want conductor or off", c.AppDeploy)
	}
	c.MandateAt, c.MandateErr = ParseMandateTime(c.Mandate)
	switch c.NotifyChief {
	case "":
		c.NotifyChief = "on"
	case "on", "off":
	default:
		return c, fmt.Errorf("factory.yaml: notify_chief is %q; want on or off", c.NotifyChief)
	}
	switch c.AutoMerge {
	case "":
		c.AutoMerge = "off"
	case "on", "off":
	default:
		return c, fmt.Errorf("factory.yaml: auto_merge is %q; want on or off", c.AutoMerge)
	}
	switch c.NowDoc {
	case "":
		c.NowDoc = "on"
	case "on", "off":
	default:
		return c, fmt.Errorf("factory.yaml: now_doc is %q; want on or off", c.NowDoc)
	}
	if _, err := parseEvery("chief_heartbeat", c.ChiefHeartbeat, chiefHeartbeat); err != nil {
		return c, err
	}
	if _, err := parseEvery("chief_heartbeat_night", c.ChiefHeartbeatNight, chiefHeartbeatNight); err != nil {
		return c, err
	}
	if c.ChiefWakeCap != nil && *c.ChiefWakeCap < 1 {
		return c, fmt.Errorf("factory.yaml: chief_wake_cap is %d; want 1 or more", *c.ChiefWakeCap)
	}
	if len(c.BotRepos) > 0 && len(c.VibeRepos) > 0 {
		return c, errors.New("factory.yaml: bot_repos is the old name of vibe_repos; set only vibe_repos")
	} else if len(c.BotRepos) > 0 {
		c.VibeRepos, c.BotRepos = c.BotRepos, nil
	}
	switch c.PRAuthor {
	case "":
		c.PRAuthor = "bot"
	case "bot", "person":
	default:
		return c, fmt.Errorf("factory.yaml: pr_author is %q; want bot or person", c.PRAuthor)
	}
	switch c.VibeMerge {
	case "":
		c.VibeMerge = "pr"
	case "pr", "branch":
	default:
		return c, fmt.Errorf("factory.yaml: vibe_merge is %q; want branch or pr", c.VibeMerge)
	}
	for i, r := range c.VibeRepos {
		if !repoName.MatchString(r) || slices.Contains(c.VibeRepos[:i], r) {
			return c, fmt.Errorf("factory.yaml: vibe_repos has %q; want distinct owner/name repos", r)
		}
	}
	return c, nil
}

// Conductor advances one person's runs.
type Conductor struct {
	Repo  string        // the person's repo checkout: factory.yaml and recipes/<name>/
	State string        // local state: runs/<run>/ holds each run's recipe copy and turn files
	App   App           // the factory app, which keeps requests and every run's events
	Drive time.Duration // how long a pass drives each run; a turn still running waits for the next pass
	Out   io.Writer
	// Interval is the schedule's tick interval. The app calls the conductor
	// stale when no tick came for two of them.
	Interval time.Duration
	// JPow runs the agent turns of recipes whose roles use the jpow
	// provider. It is nil in dev mode, where those recipes can't start.
	JPow *JPow

	// Engine is the engine checkout the tick deploys the app from, if any.
	// AppName is the factory app, as factory.yaml names it, which the tick
	// deploys to and agents are told about. Exec runs git and
	// internalappsproxy-client for deploys.
	Engine  string
	AppName string
	Exec    Exec
	// GH runs gh for the PR check each tick; nil skips the check.
	GH Exec
	// StartBackoff is the wait before each retry of an agent turn whose
	// start failed on a transient error (retry.go); nil is startBackoff.
	StartBackoff []time.Duration

	// NotifyChief has each tick message the chief of staff's session about
	// what may need the person (see notify.go).
	NotifyChief bool
	// NowDoc has each tick regenerate factory/now (see now.go).
	NowDoc bool

	// Config is the person's factory.yaml. Its mandate setting starts the
	// daily mandate run.
	Config Config
	// ScriptEnv is added to the environment of every script turn, with
	// what Config says of vibe_repos and pr_author (scriptEnv).
	ScriptEnv []string
	// Now is the clock, for tests; nil is time.Now.
	Now func() time.Time

	mandateDay     string // the day whose mandate this process saw started
	mandateMissing string // the day it said the repo has no mandate recipe
	mandateBad     string // the bad mandate setting it last reported

	closed map[string]bool // lead sessions found closed, which are never asked again
	asked  map[string]bool // run/wait_seq the lead was asked about, as the app said or this process did
	told   map[string]bool // ended runs settled: their lead was told, or they need no telling
	since  time.Time       // when this box's conductor first told leads of ends

	stalls stallCache // what checkStalls knows of turns and steps (stalls.go)

	infra   map[string]*infraWait        // waits on an infra failure, by run/wait_seq (retry.go)
	refused []notice                     // PRs auto-merge refused this tick, for the chief (automerge.go)
	merged  int                          // and the PRs it merged, which the chief's notices count
	trailed map[string]map[string]string // by repo, each Factory-Run on main and its commit, this tick (branchmerge.go)

	quiet  bool   // print a run only when something happened in it
	posted []byte // the recipe list as last posted

	starts    sync.WaitGroup // turn starts running in the background
	startsMu  sync.Mutex
	started   []string // what finished background starts printed, for the next pass to show
	startErrs []error  // starts that recorded neither a handle nor a failure, for the next pass to report
}

// tickWait is how long a tick waits for the watcher's pass to end.
var tickWait = time.Minute

// Tick posts the recipes, applies pending requests, drives every open run
// for c.Drive, checks the runs' PRs (prs.go), merges the ready ones it may
// (automerge.go), records the tick in the app, and returns. Running it again, or after a crash, repeats nothing: every
// step starts from the app's record.
func (c *Conductor) Tick(ctx context.Context) error {
	start := time.Now()
	// Without the lock there is nothing to record: the pass that holds it
	// reports for itself.
	unlock, err := c.lock(ctx, tickWait)
	if err != nil {
		return err
	}
	err = c.pass(ctx, true)
	if c.GH != nil {
		err = errors.Join(err, c.checkPRs(ctx))
	}
	unlock()
	// The process ends with the tick: a start it began must record its
	// turn first, or the next pass would call the turn lost.
	err = errors.Join(err, c.settle(), c.autoMerge(ctx))
	// What keeps the factory from updating itself goes first: the app keeps
	// the first 1024 characters of a heartbeat's error.
	held := c.updates(ctx)
	err = errors.Join(held, err)
	c.notifyChief(ctx, held)
	c.writeNow(ctx)
	if berr := c.beat(ctx, "tick", c.Interval, start, err); berr != nil {
		err = errors.Join(err, fmt.Errorf("record the tick: %w", berr))
	}
	return err
}

// ErrRestart ends Watch when the conductor's binary changed.
var ErrRestart = errors.New("the conductor binary changed")

// beatEvery is how often a watcher tells the app it is alive.
const beatEvery = 30 * time.Second

// Watch repeats a tick's work every `every` until ctx ends, so an answer or a
// stop takes effect in seconds instead of at the next tick. It posts the
// recipes only when they change, and a heartbeat every beatEvery or when its
// passes start or stop failing. A watcher holds watch.pid for its whole life,
// so a box runs one. When changed reports true after a pass, Watch returns
// ErrRestart so the caller can run the new binary.
//
// ponytail: each pass reads every run through GET /api/runs, which folds all
// the person's events. Ask the app for open runs only when that gets slow.
func (c *Conductor) Watch(ctx context.Context, every time.Duration, changed func() bool) error {
	release, err := c.claimWatch()
	if err != nil {
		return err
	}
	defer release()
	// Before watch.pid is released, so a start never outlives its watcher.
	defer func() {
		if err := c.settle(); err != nil {
			fmt.Fprintf(c.Out, "%s %v\n", stamp(), err)
		}
	}()
	c.quiet = true
	fmt.Fprintf(c.Out, "%s watching every %s\n", stamp(), every)
	var beat time.Time
	lastErr := ""
	for {
		start := time.Now()
		var err error
		// A tick holding the lock does this pass's work.
		if unlock, lerr := c.lock(ctx, 0); lerr == nil {
			err = c.pass(ctx, false)
			unlock()
		}
		if err != nil {
			fmt.Fprintf(c.Out, "%s pass failed: %v\n", stamp(), err)
		}
		if msg := errText(err); msg != lastErr || time.Since(beat) >= beatEvery {
			if berr := c.beat(ctx, "watch", max(beatEvery, every), start, err); berr != nil {
				fmt.Fprintf(c.Out, "%s record the heartbeat: %v\n", stamp(), berr)
			} else {
				beat, lastErr = time.Now(), msg
			}
		}
		if changed != nil && changed() {
			return ErrRestart
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(every):
		}
	}
}

// pass is one round of a tick's work. A watcher posts the recipes only when
// they changed, and only when all of them load, so a checkout caught
// mid-update doesn't drop one.
func (c *Conductor) pass(ctx context.Context, post bool) error {
	var errs []error
	if err := c.flushStarts(); err != nil {
		errs = append(errs, err)
	}
	c.reload()
	recipes, infos, rerrs := c.recipes()
	errs = append(errs, rerrs...)
	roles := c.roles()
	body, err := json.Marshal([]any{infos, roles})
	if err != nil {
		return err
	}
	if post || (len(errs) == 0 && !bytes.Equal(body, c.posted)) {
		if err := c.App.PutRecipes(ctx, infos, roles); err != nil {
			errs = append(errs, fmt.Errorf("post recipes: %w", err))
		} else {
			c.posted = body
		}
	}
	reqs, err := c.App.Requests(ctx)
	if err != nil {
		return errors.Join(append(errs, fmt.Errorf("read requests: %w", err))...)
	}
	held := map[string]bool{} // runs whose request must be retried before they move
	for _, req := range reqs {
		var err error
		switch req.Kind {
		case "create_agent":
			err = c.createAgent(ctx, req)
		case "decide":
			err = c.decide(ctx, req)
		default:
			err = c.apply(ctx, req, recipes)
		}
		if errors.Is(err, errStarting) {
			held[req.RunID] = true // a later pass applies it
			continue
		}
		if errors.Is(err, errLeadBusy) {
			continue // the lead hears it on a later pass
		}
		if appError(err) {
			errs = append(errs, fmt.Errorf("request %d: %w", req.ID, err))
			held[req.RunID] = true
			continue
		}
		failure := ""
		if err != nil {
			failure = err.Error()
			fmt.Fprintf(c.Out, "request %d (%s %s) cannot apply: %s\n", req.ID, req.Kind, req.RunID, failure)
		}
		if err := c.App.Applied(ctx, req.ID, failure); err != nil {
			errs = append(errs, fmt.Errorf("request %d applied: %w", req.ID, err))
		}
	}
	if err := c.startMandate(ctx, recipes); err != nil {
		errs = append(errs, err)
	}
	runs, err := c.App.Runs(ctx)
	if err != nil {
		return errors.Join(append(errs, fmt.Errorf("read runs: %w", err))...)
	}
	for _, run := range runs {
		if run.Status != "running" || held[run.ID] {
			continue
		}
		r, err := c.runner(run.ID)
		if err == nil {
			_, err = c.drive(ctx, r, r.Drive)
		}
		if err != nil && !errors.Is(err, errStarting) {
			errs = append(errs, fmt.Errorf("run %s: %w", run.ID, err))
		}
	}
	if err := c.retryInfra(ctx, runs); err != nil {
		errs = append(errs, err)
	}
	if err := c.askLeads(ctx, runs); err != nil {
		errs = append(errs, err)
	}
	if err := c.tellLeads(ctx, runs); err != nil {
		errs = append(errs, err)
	}
	if err := c.checkStalls(ctx, runs); err != nil {
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}

// appError reports whether err came from reaching the app, or the sessions
// API for a decide, so the request should stay pending and be tried again
// next tick. Any other error means the request can never apply.
func appError(err error) bool {
	var se *StatusError
	return errors.As(err, &se) || errors.Is(err, ErrApp) || errors.Is(err, errSessions) || errors.Is(err, runner.ErrSeqTaken)
}

var (
	runID      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	taskName   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,39}$`) // as app/lib/names.ts checks it
	repoName   = regexp.MustCompile(`^[\w.-]+/[\w.-]+$`)
	branchName = regexp.MustCompile(`^[\w][\w./-]{0,199}$`)
)

// repoOrg is the one GitHub org a task may work in. The app refuses others
// too; the conductor checks again, since a request is data.
const repoOrg = "column"

// goodBranch is a branch name git takes, without a leading '-' that it
// could read as an option. app/lib/api.ts checks the same.
func goodBranch(b string) bool {
	if !branchName.MatchString(b) || strings.HasSuffix(b, "/") || strings.HasSuffix(b, ".") {
		return false
	}
	for _, bad := range []string{"..", "//", "/."} {
		if strings.Contains(b, bad) {
			return false
		}
	}
	for _, part := range strings.Split(b, "/") {
		if strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

// checkWorkspace refuses a start's repo outside repoOrg, its own or its
// project's, or a base branch git could read as an option or a range, or
// would refuse. app/lib/api.ts checks the same.
func checkWorkspace(repo, base string) error {
	if repo != "" && !repoName.MatchString(repo) {
		return fmt.Errorf("bad repo %q: want owner/name", repo)
	}
	if owner, _, _ := strings.Cut(repo, "/"); repo != "" && !strings.EqualFold(owner, repoOrg) {
		return fmt.Errorf("repo %s is outside the %s org: a task can only work in a %s repo", repo, repoOrg, repoOrg)
	}
	if base != "" && !goodBranch(base) {
		return fmt.Errorf("bad base branch %q", base)
	}
	if base != "" && repo == "" {
		return fmt.Errorf("base branch %q needs a repo", base)
	}
	return nil
}

// apply carries out one request. Each kind is safe to apply twice, since a
// crash can come between applying a request and marking it applied.
func (c *Conductor) apply(ctx context.Context, req Request, recipes map[string]*recipe.Recipe) error {
	if !runID.MatchString(req.RunID) {
		return fmt.Errorf("bad run id %q", req.RunID)
	}
	var d struct {
		Recipe, Task, Name, Effort, Outcome, Note string
		Repo, Base                                string // the repo a start works in, and the branch its task's branch starts from
		By                                        string // who answered, when not the person: "lead"
		WaitSeq                                   int    `json:"wait_seq"`
	}
	if err := json.Unmarshal(req.Data, &d); err != nil {
		return fmt.Errorf("bad data: %w", err)
	}
	if _, err := os.Stat(filepath.Join(c.runDir(req.RunID), "recipe")); err != nil && req.Kind == "start" {
		rec, ok := recipes[d.Recipe]
		if !ok {
			return fmt.Errorf("no recipe %q in %s", d.Recipe, c.Repo)
		}
		if err := c.snapshot(req.RunID, rec); err != nil {
			return err
		}
	}
	r, err := c.runner(req.RunID)
	if err != nil {
		return err
	}
	events, err := r.Store.Events(ctx)
	if err != nil {
		return err
	}
	// The PR check's events can come between a wait and its answer.
	events = slices.DeleteFunc(events, func(e runner.Event) bool { return prCheckEvent(e.Type) })
	var drive func(context.Context) (string, error)
	switch req.Kind {
	case "start":
		if len(events) > 0 {
			return nil // started by an earlier tick
		}
		fmt.Fprintf(c.Out, "request %d: start %s as %s\n", req.ID, d.Recipe, req.RunID)
		if err := checkWorkspace(d.Repo, d.Base); err != nil {
			return err
		}
		if d.Name != "" && !taskName.MatchString(d.Name) {
			return fmt.Errorf("bad task name %q", d.Name)
		}
		ws := provider.Workspace{Repo: d.Repo, Branch: "factory/" + req.RunID, Base: d.Base}
		r.Effort, r.Name = d.Effort, d.Name
		drive = func(ctx context.Context) (string, error) { return r.Begin(ctx, d.Task, ws) }
	case "answer":
		// An answer names the wait it answers, so a retry after the run has
		// moved on still finds it.
		w := slices.IndexFunc(events, func(e runner.Event) bool { return e.Seq == d.WaitSeq })
		switch {
		case w < 0 || events[w].Type != runner.Waiting:
			return fmt.Errorf("event %d of the run is not a wait on a person", d.WaitSeq)
		case w == len(events)-1:
		case events[w+1].Type != runner.Answered:
			return fmt.Errorf("the run is no longer waiting where this answer was given (event %d)", d.WaitSeq)
		case events[w+1].Outcome == d.Outcome && events[w+1].Note == d.Note && events[w+1].By == d.By:
			return nil // applied by an earlier tick
		default:
			return fmt.Errorf("that wait was already answered with %s", events[w+1].Outcome)
		}
		fmt.Fprintf(c.Out, "request %d: answer %s with %s\n", req.ID, req.RunID, d.Outcome)
		if d.By != "" && d.By != "lead" {
			return fmt.Errorf("bad answerer %q", d.By)
		}
		drive = func(ctx context.Context) (string, error) { return r.AnswerAs(ctx, d.By, d.Outcome, d.Note) }
	case "stop":
		reason := "stopped from the factory app"
		if d.By == "lead" {
			reason = leadStop
		}
		if d.Note != "" {
			reason += ": " + d.Note
		}
		fmt.Fprintf(c.Out, "request %d: stop %s\n", req.ID, req.RunID)
		drive = func(ctx context.Context) (string, error) { return r.Stop(ctx, reason) }
	default:
		return fmt.Errorf("unknown kind %q", req.Kind)
	}
	_, err = c.drive(ctx, r, drive)
	return err
}

// drive runs one step of a run under the pass's drive budget. Running out
// of budget is not an error: the turn goes on and the next pass reattaches.
//
// An agent turn's start goes to the background, since creating a session
// and sending it the hand-off can take minutes while its box boots: the
// drive returns once the turn is logged, and the rest of the pass goes on.
// The run's drive.lock stays held until the start has recorded the turn's
// handle or its failure, and until then every drive of the run, by this
// process or another on the box, returns errStarting. Script turns start
// inline: their start is a fork.
func (c *Conductor) drive(ctx context.Context, r *runner.Runner, f func(context.Context) (string, error)) (string, error) {
	release, err := c.claim(r.ID)
	if err != nil {
		return "", err
	}
	detached := false
	defer func() {
		if !detached {
			release()
		}
	}()
	var events bytes.Buffer
	r.Out = &events
	r.Go = func(prov string, start func(io.Writer) error) bool {
		if prov == "shell" {
			return false
		}
		detached = true
		c.starts.Add(1)
		go func() {
			defer c.starts.Done()
			defer release()
			var out bytes.Buffer
			err := start(&out)
			c.startsMu.Lock()
			c.started = append(c.started, fmt.Sprintf("run %s: start returned\n%s", r.ID, out.Bytes()))
			if err != nil {
				c.startErrs = append(c.startErrs, fmt.Errorf("run %s: start: %w", r.ID, err))
			}
			c.startsMu.Unlock()
		}()
		return true
	}
	dctx, cancel := context.WithTimeout(ctx, c.Drive)
	defer cancel()
	result, err := f(dctx)
	if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
		err = nil
	}
	if !c.quiet || events.Len() > 0 || err != nil {
		fmt.Fprintf(c.Out, "run %s:\n%srun %s: %s\n", r.ID, events.Bytes(), r.ID, result)
	}
	return result, err
}

// errStarting is a drive of a run whose turn is still starting.
var errStarting = errors.New("its turn is still starting")

// claim takes the run's drive.lock. The kernel drops it when its holder
// dies, so a start cut short by a crash never holds the run: the next pass
// finds the turn without a handle, calls it lost, and runs it again.
func (c *Conductor) claim(run string) (release func(), err error) {
	f, err := os.OpenFile(filepath.Join(c.runDir(run), "drive.lock"), os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, errStarting
		}
		return nil, err
	}
	return func() { f.Close() }, nil
}

// flushStarts prints what background starts printed since the last pass,
// and returns the errors of those that recorded nothing.
func (c *Conductor) flushStarts() error {
	c.startsMu.Lock()
	lines, errs := c.started, c.startErrs
	c.started, c.startErrs = nil, nil
	c.startsMu.Unlock()
	for _, l := range lines {
		fmt.Fprint(c.Out, l)
	}
	return errors.Join(errs...)
}

// settle waits for the background starts to record their turns.
func (c *Conductor) settle() error {
	c.starts.Wait()
	return c.flushStarts()
}

// beat records a tick or a watcher pass in the app: how long it took, whether
// it failed, and when the next one is due.
func (c *Conductor) beat(ctx context.Context, source string, interval time.Duration, start time.Time, err error) error {
	return c.App.Beat(ctx, Heartbeat{Source: source, DurationMS: time.Since(start).Milliseconds(),
		IntervalS: int(interval.Seconds()), Error: errText(err)})
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func stamp() string { return time.Now().UTC().Format(time.RFC3339) }

// lock keeps one pass at a time on this box, whether a tick's or the
// watcher's, waiting up to wait for the pass that holds it. Without it, a
// pass that reads a run between another's turn_started and turn_handle would
// call the turn lost and start it again.
func (c *Conductor) lock(ctx context.Context, wait time.Duration) (unlock func(), err error) {
	return c.lockFile(ctx, "tick.lock", wait)
}

// lockFile holds an flock on name in the state directory, waiting up to wait.
func (c *Conductor) lockFile(ctx context.Context, name string, wait time.Duration) (unlock func(), err error) {
	if err := os.MkdirAll(c.State, 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(c.State, name), os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(wait)
	for {
		err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			return func() { f.Close() }, nil
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			f.Close()
			return nil, fmt.Errorf("another pass is still running: %w", err)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// claimWatch takes watch.pid for this process's life and writes its pid
// there, which the tick script reads to see whether a watcher is alive.
func (c *Conductor) claimWatch() (release func(), err error) {
	if err := os.MkdirAll(c.State, 0o755); err != nil {
		return nil, err
	}
	path := filepath.Join(c.State, "watch.pid")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		pid, _ := os.ReadFile(path)
		f.Close()
		return nil, fmt.Errorf("a watcher is already running (pid %s)", bytes.TrimSpace(pid))
	}
	if err := f.Truncate(0); err == nil {
		_, err = f.WriteAt([]byte(strconv.Itoa(os.Getpid())+"\n"), 0)
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return func() { f.Truncate(0); f.Close() }, nil
}

func (c *Conductor) runDir(run string) string { return filepath.Join(c.State, "runs", run) }

// snapshot copies a recipe's directory, prompts and scripts with it, into
// the run, so the run never depends on a checkout that changes every tick.
func (c *Conductor) snapshot(run string, rec *recipe.Recipe) error {
	dst := filepath.Join(c.runDir(run), "recipe")
	tmp := dst + ".tmp"
	if err := os.RemoveAll(tmp); err != nil {
		return err
	}
	if err := os.CopyFS(tmp, os.DirFS(rec.Dir)); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

// reload reads factory.yaml again, so a watcher that lives for days applies
// a change to vibe_repos or pr_author on its next pass: in script turns'
// environment and in hand-offs. A factory.yaml that doesn't load keeps the
// last one.
func (c *Conductor) reload() {
	cfg, err := LoadConfig(c.Repo)
	if err != nil {
		return
	}
	c.Config = cfg
	if c.JPow != nil {
		c.JPow.SetConfig(cfg)
	}
}

// scriptEnv is ScriptEnv with the repos whose PRs the bot opens, from Config.
func (c *Conductor) scriptEnv() []string {
	vibe := strings.Join(c.Config.VibeRepos, " ")
	return append(slices.Clip(c.ScriptEnv), "FACTORY_VIBE_REPOS="+vibe, "FACTORY_BOT_REPOS="+vibe,
		"FACTORY_PR_AUTHOR="+c.Config.PRAuthor, "FACTORY_VIBE_MERGE="+c.Config.VibeMerge)
}

// runner opens a run with its own copy of its recipe. Shell turns run in the
// run's directory, where the recipe's scripts are under recipe/; the
// conductor never checks out the work repo.
func (c *Conductor) runner(run string) (*runner.Runner, error) {
	dir := c.runDir(run)
	rec, err := recipe.Load(filepath.Join(dir, "recipe", "recipe.yaml"))
	if err != nil {
		return nil, err
	}
	local := provider.Local{Home: c.State, RunDir: dir, Workdir: dir}
	providers := map[string]provider.Provider{"shell": provider.Shell{Local: local, Env: c.scriptEnv()}}
	if c.JPow != nil {
		providers["jpow"] = c.JPow
	}
	backoff := c.StartBackoff
	if backoff == nil {
		backoff = startBackoff
	}
	return &runner.Runner{
		ID: run, Dir: dir, Store: AppStore{App: c.App, Run: run, Dir: dir}, Recipe: rec, Out: c.Out,
		Providers: providers, RetryStart: retryStart(backoff),
	}, nil
}

// recipes loads every recipes/<name>/recipe.yaml in the person's repo, with
// the graph the app draws of each. A recipe that does not load is reported
// and left out.
func (c *Conductor) recipes() (map[string]*recipe.Recipe, []RecipeInfo, []error) {
	paths, _ := filepath.Glob(filepath.Join(c.Repo, "recipes", "*", "recipe.yaml"))
	if len(paths) == 0 {
		return nil, []RecipeInfo{}, []error{fmt.Errorf("no recipes in %s", filepath.Join(c.Repo, "recipes"))}
	}
	recipes := map[string]*recipe.Recipe{}
	infos := []RecipeInfo{}
	var errs []error
	for _, p := range paths {
		rec, err := recipe.Load(p)
		if err == nil && recipes[rec.Name] != nil {
			err = fmt.Errorf("%s: a second recipe named %s", p, rec.Name)
		}
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if len(rec.Description) > maxDescription {
			errs = append(errs, fmt.Errorf("%s: description is longer than %d characters", p, maxDescription))
			continue
		}
		recipes[rec.Name] = rec
		infos = append(infos, recipeInfo(rec))
	}
	return recipes, infos, errs
}

// Check loads every recipe and agent role in the person's repo and lists
// them, the way a tick would read them. It fails when any recipe doesn't
// load, so a change to the repo can be checked before it merges.
func (c *Conductor) Check(out io.Writer) error {
	recipes, infos, errs := c.recipes()
	for _, info := range infos {
		rec := recipes[info.Name]
		roles := make([]string, 0, len(rec.Roles))
		for name, r := range rec.Roles {
			desc := r.Provider + ", " + r.Access
			if r.Agent != "" {
				desc += ", " + r.Agent
			}
			if r.Model != nil {
				desc += ", " + strings.TrimSpace(*r.Model)
			}
			roles = append(roles, name+" ("+desc+")")
		}
		sort.Strings(roles)
		if len(roles) == 0 {
			roles = []string{"none"}
		}
		fmt.Fprintf(out, "workflow %s: %d steps, roles %s\n  %s\n", info.Name, len(info.States), strings.Join(roles, ", "), info.Description)
	}
	roles := c.roles()
	for _, role := range roles {
		b, err := os.ReadFile(filepath.Join(c.Repo, "agents", role+".md"))
		if err == nil && len(bytes.TrimSpace(b)) == 0 {
			err = errors.New("empty")
		}
		if err != nil {
			errs = append(errs, fmt.Errorf("agents/%s.md: %w", role, err))
		}
	}
	fmt.Fprintf(out, "agent roles: %s\n", strings.Join(roles, ", "))
	for _, err := range errs {
		fmt.Fprintf(out, "error: %v\n", err)
	}
	return errors.Join(errs...)
}

// maxDescription is the longest recipe description the app takes.
const maxDescription = 2000

// recipeInfo is a recipe's graph: each state's kind, max and transitions.
// Every agent and script state may also escalate (stuck, error or a spent
// max), which the app draws from Escalate.
func recipeInfo(rec *recipe.Recipe) RecipeInfo {
	info := RecipeInfo{Name: rec.Name, Description: strings.TrimSpace(rec.Description), Start: rec.Start, Escalate: rec.Escalate, States: []StateInfo{}}
	names := make([]string, 0, len(rec.States))
	for name := range rec.States {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		st := rec.States[name]
		s := StateInfo{Name: name, Max: st.Max, Final: st.Final}
		if st.Actor != "" && !st.IsHuman() {
			s.Actor = st.Actor
		}
		switch {
		case st.Final != "":
			s.Kind = "final"
		case st.IsHuman():
			s.Kind = "human"
		case st.Run != "":
			s.Kind = "script"
		default:
			s.Kind = "agent"
		}
		if st.Final == "" {
			s.On = map[string]string{}
			for _, o := range st.Outcomes() {
				s.On[o], _ = st.Target(o)
			}
		}
		info.States = append(info.States, s)
	}
	roles := make([]string, 0, len(rec.Roles))
	for name := range rec.Roles {
		roles = append(roles, name)
	}
	sort.Strings(roles)
	for _, name := range roles {
		r := rec.Roles[name]
		ri := RoleInfo{Name: name, Provider: r.Provider, Access: r.Access,
			Agent: r.Agent, Effort: r.Effort, ModelProvider: r.ModelProvider, Fast: r.Fast}
		if r.Model != nil {
			ri.Model = *r.Model
		}
		info.Roles = append(info.Roles, ri)
	}
	return info
}
