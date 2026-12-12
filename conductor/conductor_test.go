package conductor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"factory/loops/provider"
	"factory/loops/runner"
)

// fakeClient stands in for internalappsproxy-client: it parses the same
// arguments, hands the call to a DevApp in this process, and fails the way
// the client does, with exit status 1 and the HTTP status only in stderr.
func fakeClient(app *DevApp, calls *[]string) Exec {
	return func(ctx context.Context, stdin []byte, name string, args ...string) ([]byte, []byte, error) {
		if err := ctx.Err(); err != nil {
			return nil, nil, err
		}
		fs := flag.NewFlagSet(name, flag.ContinueOnError)
		appName := fs.String("app", "", "")
		method := fs.String("method", "GET", "")
		data := fs.String("data", "", "")
		if name != "internalappsproxy-client" || fs.Parse(args) != nil || fs.NArg() != 1 {
			return nil, []byte("error: usage"), errors.New("exit status 2")
		}
		var body []byte
		if *data == "@-" {
			body = stdin
		}
		if calls != nil {
			*calls = append(*calls, strings.Join(args, " ")+" <"+string(body)+">")
		}
		out, err := app.Do(ctx, *method, fs.Arg(0), body)
		if se := (*StatusError)(nil); errors.As(err, &se) {
			stderr := fmt.Sprintf("%s\nerror: app %q returned HTTP %d: %s\n", se.Body, *appName, se.Status, http.StatusText(se.Status))
			return nil, []byte(stderr), errors.New("exit status 1")
		}
		return out, nil, err
	}
}

func testApp(t *testing.T, calls *[]string) (App, *DevApp) {
	dev := &DevApp{Path: filepath.Join(t.TempDir(), "app.json")}
	return App{Do: Proxy("factory-exp", fakeClient(dev, calls))}, dev
}

func TestAppStore(t *testing.T) {
	var calls []string
	app, _ := testApp(t, &calls)
	s := AppStore{App: app, Run: "r1", Dir: t.TempDir()}
	log, events, err := s.Open(context.Background())
	if err != nil || len(events) != 0 {
		t.Fatalf("open: %v, %v", events, err)
	}
	ev := runner.Event{Seq: 1, Type: runner.RunStarted, Task: "t", Workspace: &provider.Workspace{Branch: "factory/r1"}}
	if err := log.Append(ev); err != nil {
		t.Fatal(err)
	}
	if want := `--app factory-exp --method POST --data @- /api/events <{"run_id":"r1","seq":1,"type":"run_started"`; !strings.HasPrefix(calls[1], want) {
		t.Fatalf("call = %s", calls[1])
	}
	// A second writer that took seq 1 first.
	if err := log.Append(ev); !errors.Is(err, runner.ErrSeqTaken) {
		t.Fatalf("duplicate seq: %v", err)
	}
	got, err := s.Events(context.Background())
	if err != nil || len(got) != 1 || got[0].Task != "t" || got[0].Workspace.Branch != "factory/r1" {
		t.Fatalf("events = %+v, %v", got, err)
	}
	if err := log.SaveTurn(1, "handoff.json", []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.Dir, "turns", "1", "handoff.json")); err != nil {
		t.Fatal(err)
	}
}

func TestProxyErrors(t *testing.T) {
	missing := func(context.Context, []byte, string, ...string) ([]byte, []byte, error) {
		return nil, nil, errors.New(`exec: "internalappsproxy-client": executable file not found in $PATH`)
	}
	_, err := App{Do: Proxy("factory-exp", missing)}.Runs(context.Background())
	if !errors.Is(err, ErrApp) || !appError(err) {
		t.Fatalf("missing client: %v", err)
	}
	denied := func(context.Context, []byte, string, ...string) ([]byte, []byte, error) {
		return nil, []byte(`error: app "factory-exp" returned HTTP 500: Internal Server Error`), errors.New("exit status 1")
	}
	_, err = App{Do: Proxy("factory-exp", denied)}.Runs(context.Background())
	if se := (*StatusError)(nil); !errors.As(err, &se) || se.Status != 500 {
		t.Fatalf("500: %v", err)
	}
}

func newConductor(t *testing.T, repo string) (*Conductor, *DevApp, *bytes.Buffer) {
	t.Helper()
	app, dev := testApp(t, nil)
	var out bytes.Buffer
	return &Conductor{Repo: repo, State: t.TempDir(), App: app, Drive: 5 * time.Second, Out: &out}, dev, &out
}

func tick(t *testing.T, c *Conductor) {
	t.Helper()
	if err := c.Tick(context.Background()); err != nil {
		t.Fatalf("tick: %v\n%s", err, c.Out)
	}
}

func runOf(t *testing.T, c *Conductor, id string) Run {
	t.Helper()
	runs, err := c.App.Runs(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range runs {
		if r.ID == id {
			return r
		}
	}
	t.Fatalf("no run %s in %+v", id, runs)
	return Run{}
}

func pending(t *testing.T, c *Conductor) []Request {
	t.Helper()
	reqs, err := c.App.Requests(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return reqs
}

// requestError is what the app recorded for an applied request.
func requestError(t *testing.T, dev *DevApp, id int64) string {
	t.Helper()
	st, err := dev.load()
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range st.Requests {
		if r.ID == id {
			if r.AppliedAt == nil {
				t.Fatalf("request %d is not applied", id)
			}
			return r.Error
		}
	}
	t.Fatalf("no request %d", id)
	return ""
}

func TestHeartbeat(t *testing.T) {
	c, dev, out := newConductor(t, "../template")
	c.Interval = 10 * time.Minute
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "say hello", "name": "say-hello", "effort": "proof"})
	tick(t, c)
	run := runOf(t, c, start.RunID)
	if run.Status != "waiting" || run.State != "you" || run.Recipe != "heartbeat" || run.Task != "say hello" || run.Name != "say-hello" {
		t.Fatalf("after start: %+v\n%s", run, out)
	}
	if len(pending(t, c)) != 0 {
		t.Fatal("the start request is still pending")
	}
	log, _ := os.ReadFile(filepath.Join(c.State, "runs", start.RunID, "turns", "1", "output.log"))
	if !strings.HasPrefix(string(log), "heartbeat from run "+start.RunID) {
		t.Fatalf("output = %q", log)
	}
	events, _ := c.App.Events(context.Background(), start.RunID)
	if events[0].Effort != "proof" || events[0].Name != "say-hello" || events[2].Command == "" {
		t.Fatalf("run_started = %+v, turn_started = %+v", events[0], events[2])
	}
	st, _ := dev.load()
	var recipes bytes.Buffer
	json.Compact(&recipes, st.Recipes)
	want := `{"name":"heartbeat","description":"Prove the factory is alive: a script says hello, then the task waits for an answer. For checking the conductor, not for real work.","start":"beat","escalate":"you","states":[` +
		`{"name":"beat","kind":"script","on":{"ok":"you"}},` +
		`{"name":"done","kind":"final","final":"succeeded"},` +
		`{"name":"you","kind":"human","on":{"again":"beat","done":"done"}}]}`
	if !strings.Contains(recipes.String(), want) {
		t.Fatalf("recipes = %s", recipes.String())
	}
	var hb Heartbeat
	json.Unmarshal(st.Heartbeats["tick"], &hb)
	if hb.Source != "tick" || hb.IntervalS != 600 || hb.Error != "" {
		t.Fatalf("heartbeat = %+v", hb)
	}

	// The inbox answers the wait it shows. A different answer to the same
	// wait, from a stale tab, fails and changes nothing.
	ans, _ := dev.AddRequest("answer", start.RunID, map[string]any{"outcome": "done", "note": "alive", "wait_seq": run.WaitSeq})
	again, _ := dev.AddRequest("answer", start.RunID, map[string]any{"outcome": "again", "wait_seq": run.WaitSeq})
	tick(t, c)
	if run := runOf(t, c, start.RunID); run.Status != "succeeded" {
		t.Fatalf("after answer: %+v\n%s", run, out)
	}
	if e := requestError(t, dev, ans.ID); e != "" {
		t.Fatalf("answer: %s", e)
	}
	if e := requestError(t, dev, again.ID); !strings.Contains(e, "already answered with done") || turnsStarted(t, c, start.RunID) != 1 {
		t.Fatalf("second answer: %q\n%s", e, out)
	}
	tick(t, c) // nothing left to do
}

func TestRequestsThatCannotApply(t *testing.T) {
	c, dev, _ := newConductor(t, "../template")
	// build-review needs the jpow provider, which dev mode lacks.
	br, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "x"})
	nope, _ := dev.AddRequest("start", "", map[string]string{"recipe": "nope", "task": "x"})
	hb, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "x"})
	badName, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "x", "name": "Not A Slug"})
	tick(t, c)
	if e := requestError(t, dev, badName.ID); !strings.Contains(e, `bad task name "Not A Slug"`) {
		t.Fatalf("bad name: %q", e)
	}
	if e := requestError(t, dev, br.ID); !strings.Contains(e, `no provider "jpow"`) {
		t.Fatalf("build-review: %q", e)
	}
	if e := requestError(t, dev, nope.ID); !strings.Contains(e, `no recipe "nope"`) {
		t.Fatalf("nope: %q", e)
	}
	run := runOf(t, c, hb.RunID)
	none, _ := dev.AddRequest("answer", hb.RunID, map[string]any{"outcome": "done"})
	notWait, _ := dev.AddRequest("answer", hb.RunID, map[string]any{"outcome": "done", "wait_seq": run.WaitSeq - 1})
	bad, _ := dev.AddRequest("answer", hb.RunID, map[string]any{"outcome": "ship", "wait_seq": run.WaitSeq})
	tick(t, c)
	for _, r := range []Request{none, notWait} {
		if e := requestError(t, dev, r.ID); !strings.Contains(e, "is not a wait on a person") {
			t.Fatalf("answer %s: %q", r.Data, e)
		}
	}
	if e := requestError(t, dev, bad.ID); !strings.Contains(e, "takes one of") {
		t.Fatalf("bad outcome: %q", e)
	}
	if run := runOf(t, c, hb.RunID); run.Status != "waiting" {
		t.Fatalf("run = %+v", run)
	}

	// Stopped while an answer to its wait was pending: the answer is stale.
	stop, _ := dev.AddRequest("stop", hb.RunID, map[string]string{})
	stale, _ := dev.AddRequest("answer", hb.RunID, map[string]any{"outcome": "done", "wait_seq": run.WaitSeq})
	tick(t, c)
	if e := requestError(t, dev, stop.ID); e != "" {
		t.Fatalf("stop: %q", e)
	}
	if e := requestError(t, dev, stale.ID); !strings.Contains(e, "no longer waiting") {
		t.Fatalf("stale: %q", e)
	}
}

// An answer applied by a tick that then failed to mark it applied is
// recognised on the retry, even after the run has moved on to a new wait.
func TestAnswerRetriedAfterTheRunMovedOn(t *testing.T) {
	c, dev, _ := newConductor(t, "../template")
	hb, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "x"})
	tick(t, c)
	first := runOf(t, c, hb.RunID).WaitSeq
	data := map[string]any{"outcome": "again", "note": "once more", "wait_seq": first}
	dev.AddRequest("answer", hb.RunID, data)
	tick(t, c)
	if run := runOf(t, c, hb.RunID); run.Status != "waiting" || run.WaitSeq == first {
		t.Fatalf("run = %+v", run)
	}
	retry, _ := dev.AddRequest("answer", hb.RunID, data)
	tick(t, c)
	if e := requestError(t, dev, retry.ID); e != "" || turnsStarted(t, c, hb.RunID) != 2 {
		t.Fatalf("retry: %q, turns = %d", e, turnsStarted(t, c, hb.RunID))
	}
}

func TestOnePassAtATime(t *testing.T) {
	c, dev, _ := newConductor(t, "../template")
	unlock, err := c.lock(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	defer func(w time.Duration) { tickWait = w }(tickWait)
	tickWait = 200 * time.Millisecond
	if err := c.Tick(context.Background()); err == nil || !strings.Contains(err.Error(), "another pass") {
		t.Fatalf("err = %v", err)
	}
	// The pass that holds the lock reports, so a tick that waited records nothing.
	if st, _ := dev.load(); st.Heartbeats != nil {
		t.Fatalf("heartbeats = %s", st.Heartbeats)
	}
}

func TestFailedTickIsRecorded(t *testing.T) {
	c, dev, _ := newConductor(t, t.TempDir()) // a repo with no recipes
	if err := c.Tick(context.Background()); err == nil {
		t.Fatal("a tick with no recipes passed")
	}
	st, _ := dev.load()
	var hb Heartbeat
	json.Unmarshal(st.Heartbeats["tick"], &hb)
	if !strings.Contains(hb.Error, "no recipes") {
		t.Fatalf("heartbeat = %+v", hb)
	}
}

// waitFor polls until ok or fails the test after a few seconds.
func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
	}
}

func TestWatch(t *testing.T) {
	c, dev, _ := newConductor(t, "../template")
	var mu sync.Mutex
	puts := 0
	do := c.App.Do
	c.App.Do = func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		if method == "PUT" && path == "/api/recipes" {
			mu.Lock()
			puts++
			mu.Unlock()
		}
		return do(ctx, method, path, body)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() { done <- c.Watch(ctx, 20*time.Millisecond, nil) }()

	// Reads go through their own client, so they don't race the watcher.
	reader := &Conductor{App: App{Do: dev.Do}}
	status := func(run string) string {
		runs, _ := reader.App.Runs(context.Background())
		for _, r := range runs {
			if r.ID == run {
				return r.Status
			}
		}
		return ""
	}
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "x"})
	waitFor(t, "the start", func() bool { return status(start.RunID) == "waiting" })
	if err := (&Conductor{State: c.State}).Watch(ctx, time.Second, nil); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("second watcher: %v", err)
	}
	pid, _ := os.ReadFile(filepath.Join(c.State, "watch.pid"))
	if strings.TrimSpace(string(pid)) != fmt.Sprint(os.Getpid()) {
		t.Fatalf("watch.pid = %q", pid)
	}
	runs, _ := reader.App.Runs(context.Background())
	dev.AddRequest("answer", start.RunID, map[string]any{"outcome": "done", "wait_seq": runs[0].WaitSeq})
	waitFor(t, "the answer", func() bool { return status(start.RunID) == "succeeded" })
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if puts != 1 {
		t.Fatalf("posted the unchanged recipes %d times", puts)
	}
	if st, _ := dev.load(); st.Heartbeats["watch"] == nil {
		t.Fatal("no watch heartbeat")
	}
	if pid, _ := os.ReadFile(filepath.Join(c.State, "watch.pid")); len(pid) != 0 {
		t.Fatalf("watch.pid after exit = %q", pid)
	}

	// A rebuilt binary ends the watcher after its pass.
	if err := c.Watch(context.Background(), time.Hour, func() bool { return true }); !errors.Is(err, ErrRestart) {
		t.Fatalf("restart: %v", err)
	}
}

// slowRepo is a person's repo with one recipe whose script turn takes d.
func slowRepo(t *testing.T, script string) string {
	repo := t.TempDir()
	dir := filepath.Join(repo, "recipes", "slow")
	os.MkdirAll(dir, 0o755)
	src := `name: slow
start: work
max_turns: 5
states:
  work: {run: "` + script + `", next: you}
  you:  {actor: human, on: {done: done}}
  done: {final: succeeded}
`
	if err := os.WriteFile(filepath.Join(dir, "recipe.yaml"), []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	return repo
}

func turnsStarted(t *testing.T, c *Conductor, run string) int {
	events, err := c.App.Events(context.Background(), run)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, ev := range events {
		if ev.Type == runner.TurnStarted {
			n++
		}
	}
	return n
}

func TestTurnOutlivesATick(t *testing.T) {
	c, dev, out := newConductor(t, slowRepo(t, "sleep 1"))
	c.Drive = 200 * time.Millisecond
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "slow", "task": "x"})
	tick(t, c)
	if run := runOf(t, c, start.RunID); run.Status != "running" {
		t.Fatalf("after a short tick: %+v\n%s", run, out)
	}
	c.Drive = 5 * time.Second
	tick(t, c)
	if run := runOf(t, c, start.RunID); run.Status != "waiting" {
		t.Fatalf("after the next tick: %+v\n%s", run, out)
	}
	if n := turnsStarted(t, c, start.RunID); n != 1 {
		t.Fatalf("the turn started %d times\n%s", n, out)
	}
}

func TestStop(t *testing.T) {
	c, dev, out := newConductor(t, slowRepo(t, "sleep 30"))
	c.Drive = 300 * time.Millisecond
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "slow", "task": "x"})
	tick(t, c)
	dev.AddRequest("stop", start.RunID, map[string]string{"note": "wrong task"})
	tick(t, c)
	run := runOf(t, c, start.RunID)
	if run.Status != "cancelled" || run.Reason != "stopped from the factory app: wrong task" {
		t.Fatalf("after stop: %+v\n%s", run, out)
	}
	events, _ := c.App.Events(context.Background(), start.RunID)
	if r := events[len(events)-2].Result; r == nil || r.Status != provider.Stopped {
		t.Fatalf("events = %+v", events)
	}
}

func TestAppDownLeavesRequestsPending(t *testing.T) {
	c, dev, out := newConductor(t, "../template")
	down := true
	do := c.App.Do
	c.App.Do = func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		if down && method == "POST" && path == "/api/events" {
			return nil, &StatusError{Status: 503, Body: "unavailable"}
		}
		return do(ctx, method, path, body)
	}
	start, _ := dev.AddRequest("start", "", map[string]string{"recipe": "heartbeat", "task": "x"})
	if err := c.Tick(context.Background()); err == nil || !strings.Contains(err.Error(), "503") {
		t.Fatalf("tick with the app down: %v", err)
	}
	if len(pending(t, c)) != 1 {
		t.Fatal("the start request was dropped")
	}
	down = false
	tick(t, c)
	if run := runOf(t, c, start.RunID); run.Status != "waiting" {
		t.Fatalf("after the app came back: %+v\n%s", run, out)
	}
}

// The app's tests read the recipe list a conductor posts for template/, so
// the two sides agree on its shape.
func TestRecipesFixture(t *testing.T) {
	_, infos, errs := (&Conductor{Repo: "../template"}).recipes()
	if len(errs) != 0 {
		t.Fatal(errs)
	}
	want, _ := json.MarshalIndent(map[string]any{"recipes": infos}, "", "  ")
	got, _ := os.ReadFile("../app/test/recipes.json")
	if !bytes.Equal(bytes.TrimSpace(got), want) {
		t.Fatalf("app/test/recipes.json is out of date; it should be:\n%s", want)
	}
}

func TestAppDeploySetting(t *testing.T) {
	for _, tc := range []struct{ line, want, err string }{
		{"", "conductor", ""},
		{"app_deploy: conductor\n", "conductor", ""},
		{"app_deploy: off\n", "off", ""},
		{"app_deploy: laptop\n", "", "want conductor or off"},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"+tc.line), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Errorf("%q: err = %v", tc.line, err)
			}
			continue
		}
		if err != nil || cfg.AppDeploy != tc.want {
			t.Errorf("%q: %q, %v", tc.line, cfg.AppDeploy, err)
		}
	}
}

// vibe_repos, with bot_repos read as its old name for one release.
func TestVibeReposSetting(t *testing.T) {
	for _, tc := range []struct{ line, want, err string }{
		{"", "", ""},
		{"vibe_repos: [column/a, column/b]\n", "column/a column/b", ""},
		{"bot_repos: [column/a, column/b]\n", "column/a column/b", ""},
		{"bot_repos: [column/a]\nvibe_repos: [column/a]\n", "", "set only vibe_repos"},
		{"vibe_repos: [column/a, column/a]\n", "", "vibe_repos has \"column/a\""},
		{"bot_repos: [column]\n", "", "vibe_repos has \"column\""},
		{"vibe_repos: [\"column/a b\"]\n", "", "want distinct owner/name"},
		{"vibe_repos: column/a\n", "", "cannot unmarshal"},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"+tc.line), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Errorf("%q: err = %v", tc.line, err)
			}
			continue
		}
		if got := strings.Join(cfg.VibeRepos, " "); err != nil || got != tc.want || cfg.BotRepos != nil {
			t.Errorf("%q: %q, %v", tc.line, got, err)
		}
	}
	if cfg, err := LoadConfig("../template"); err != nil || !slices.Contains(cfg.VibeRepos, "column/factory-exp-base") {
		t.Fatalf("template: %v, %v", cfg.VibeRepos, err)
	}
}

// pr_author: bot unless set, strictly bot or person.
func TestPRAuthorSetting(t *testing.T) {
	for _, tc := range []struct{ line, want, err string }{
		{"", "bot", ""},
		{"pr_author: bot\n", "bot", ""},
		{"pr_author: person\n", "person", ""},
		{"pr_author: Person\n", "", "pr_author is \"Person\"; want bot or person"},
		{"pr_author: me\n", "", "want bot or person"},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\nbot_repos: [column/a]\n"+tc.line), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Errorf("%q: err = %v", tc.line, err)
			}
			continue
		}
		if err != nil || cfg.PRAuthor != tc.want {
			t.Errorf("%q: %q, %v", tc.line, cfg.PRAuthor, err)
		}
		// bot_repos still names the vibe repos; person only stops the bot opening PRs there.
		wantBot := []string{"column/a"}
		if tc.want == "person" {
			wantBot = nil
		}
		if !slices.Equal(cfg.VibeRepos, []string{"column/a"}) || !slices.Equal(cfg.BotPRRepos(), wantBot) {
			t.Errorf("%q: vibe %v, bot PR %v", tc.line, cfg.VibeRepos, cfg.BotPRRepos())
		}
	}
}

// With app_deploy off there is no engine to deploy from, but an engine
// commit that failed its checks still holds the factory back.
func TestEngineFailedWithoutDeploys(t *testing.T) {
	c := &Conductor{State: t.TempDir()}
	if err := c.updates(context.Background()); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(c.State, engineFailed), []byte("abc123\ndef456\ngo test failed\n"), 0o644)
	if err := c.updates(context.Background()); err == nil || !strings.Contains(err.Error(), "engine abc123 failed its checks") {
		t.Fatalf("updates = %v", err)
	}
}

// A watcher lives for days: a change to factory.yaml's vibe_repos or
// pr_author reaches script turns and hand-offs on the next pass, with no
// restart. Here codex-clean.sh treats column/factory-exp-base as serious
// until vibe_repos lists it, and then skips.
func TestConfigAppliesNextPass(t *testing.T) {
	bin := t.TempDir()
	os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\necho \"gh $* as the bot\" >&2\nexit 1\n"), 0o755)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	codex, _ := filepath.Abs("../template/recipes/build-review/codex-clean.sh")
	repo := slowRepo(t, "echo author=$FACTORY_PR_AUTHOR merge=$FACTORY_VIBE_MERGE; PR="+vibePR+" sh "+codex+" 2>&1 || true")
	yaml := func(s string) {
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"+s), 0o644)
	}
	c, dev, out := newConductor(t, repo)
	c.JPow = &JPow{}
	tail := func(run string) string {
		events, err := c.App.Events(context.Background(), run)
		if err != nil {
			t.Fatal(err)
		}
		for _, ev := range events {
			if ev.Type == runner.TurnFinished && ev.Result != nil {
				return ev.Result.Tail
			}
		}
		t.Fatalf("no script turn in %s\n%s", run, out)
		return ""
	}

	yaml("vibe_repos: [column/factory-exp-cyu]\n")
	first, _ := dev.AddRequest("start", "", map[string]string{"recipe": "slow", "task": "x"})
	tick(t, c)
	if got := tail(first.RunID); !strings.Contains(got, "author=bot") || !strings.Contains(got, "gh pr view") {
		t.Fatalf("before the change:\n%s", got)
	}

	yaml("vibe_repos: [column/factory-exp-base, column/factory-exp-cyu]\npr_author: person\n")
	second, _ := dev.AddRequest("start", "", map[string]string{"recipe": "slow", "task": "y"})
	tick(t, c)
	if got := tail(second.RunID); !strings.Contains(got, "author=person") || !strings.Contains(got, "column/factory-exp-base is a vibe repo: no Codex stage") ||
		strings.Contains(got, "gh ") {
		t.Fatalf("after the change:\n%s", got)
	}
	if c.JPow.Vars["vibe_repos"] != "column/factory-exp-base, column/factory-exp-cyu" || c.JPow.Vars["bot_pr_repos"] != "no repo" || c.JPow.VibeRepos != nil {
		t.Fatalf("hand-offs: %v, %v", c.JPow.Vars, c.JPow.VibeRepos)
	}

	yaml("vibe_repos: [column/factory-exp-base]\nvibe_merge: branch\n")
	third, _ := dev.AddRequest("start", "", map[string]string{"recipe": "slow", "task": "z"})
	tick(t, c)
	if got := tail(third.RunID); !strings.Contains(got, "merge=branch") {
		t.Fatalf("branch mode:\n%s", got)
	}
	if c.JPow.Vars["branch_repos"] != "column/factory-exp-base" || c.JPow.Vars["bot_pr_repos"] != "no repo" || len(c.JPow.BranchRepos) != 1 {
		t.Fatalf("hand-offs: %v, %v", c.JPow.Vars, c.JPow.BranchRepos)
	}
}
