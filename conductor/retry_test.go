package conductor

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"syscall"
	"testing"
	"time"

	"factory/loops/runner"
)

func TestTransient(t *testing.T) {
	for _, c := range []struct {
		err  error
		want bool
	}{
		{&SessionsError{Status: 502, Msg: "POST : bad gateway"}, true},
		{fmt.Errorf("create a session: %w", &SessionsError{Status: 503}), true},
		{&SessionsError{Status: 500}, true},
		{&SessionsError{Status: 429}, true},
		{&SessionsError{Status: 408}, true},
		{&StatusError{Status: 504, Body: "upstream"}, true},
		{&SessionsError{Status: 400, Msg: "bad request"}, false},
		{&SessionsError{Status: 401}, false},
		{&SessionsError{Status: 403}, false},
		{&SessionsError{Status: 404}, false},
		{&SessionsError{Status: 409}, false},
		// A status wins over words in the body.
		{&SessionsError{Status: 400, Msg: "timeout must be a duration"}, false},
		{fmt.Errorf("create a session: %w", context.DeadlineExceeded), true},
		{fmt.Errorf("create a session: internalappsproxy-client: signal: killed (%w)", context.DeadlineExceeded), true},
		{fmt.Errorf("dial: %w", syscall.ECONNREFUSED), true},
		{fmt.Errorf("read: %w", syscall.ECONNRESET), true},
		{&net.OpError{Op: "dial", Err: timeoutErr{}}, true},
		{errors.New("create a session: bad gateway"), true},
		{errors.New("internalappsproxy-client: exit status 1: 503 Service Unavailable"), true},
		{errors.New("internalappsproxy-client: exit status 1: read tcp: connection reset by peer"), true},
		{errors.New("internalappsproxy-client: exit status 1: dial tcp: connection refused"), true},
		{errors.New("net/http: TLS handshake timeout"), true},
		{errors.New("proxy: upstream returned status 502"), true},
		{errors.New("upstream: HTTP/1.1 500 Internal Server Error"), true},
		{errors.New("upstream returned code 429"), true},
		{errors.New("context deadline exceeded (Client.Timeout exceeded while awaiting headers)"), true},
		{errors.New("internalappsproxy-client: exit status 1: timeout must be a duration"), false},
		{errors.New("internalappsproxy-client: exit status 1"), false},
		{errors.New("sessions API: created a session with no id"), false},
		{errors.New("bad jpow handle"), false},
		{nil, false},
	} {
		if got := Transient(c.err); got != c.want {
			t.Errorf("Transient(%v) = %v, want %v", c.err, got, c.want)
		}
	}
}

type timeoutErr struct{}

func (timeoutErr) Error() string   { return "i/o timeout" }
func (timeoutErr) Timeout() bool   { return true }
func (timeoutErr) Temporary() bool { return true }

func TestRetryStartBackoff(t *testing.T) {
	retry := retryStart(startBackoff)
	bad := &SessionsError{Status: 502}
	for attempt, want := range startBackoff {
		for range 20 {
			d, ok := retry(bad, attempt+1)
			if !ok || d < want-want/5 || d > want+want/5 {
				t.Fatalf("attempt %d: %s, %v; want about %s", attempt+1, d, ok, want)
			}
		}
	}
	if _, ok := retry(bad, len(startBackoff)+1); ok {
		t.Fatal("retried a fourth failure")
	}
	if _, ok := retry(&SessionsError{Status: 400}, 1); ok {
		t.Fatal("retried a 400")
	}
}

// passUntil runs passes, letting their starts finish, until ok.
func passUntil(t *testing.T, c *Conductor, what string, ok func() bool) {
	t.Helper()
	for range 50 {
		passNow(t, c)
		if err := c.settle(); err != nil {
			t.Fatal(err)
		}
		if ok() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("never %s\n%s", what, c.Out)
}

var badGateway = &StatusError{Status: 502, Body: "bad gateway"}

// A start that fails twice with a 502 is retried as the same turn, each
// retry recorded on the run, and the third attempt gets the turn going.
func TestStartRetriedAfter502s(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	c.StartBackoff = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	boxes.failNext(2, badGateway)
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a"})
	passUntil(t, c, "got a handle", func() bool { return len(eventsOf(t, c, a.RunID, runner.TurnHandle)) > 0 })

	retries := eventsOf(t, c, a.RunID, runner.TurnRetry)
	if len(retries) != 2 || retries[0].Attempt != 1 || retries[1].Attempt != 2 || retries[0].Turn != 1 ||
		!strings.Contains(retries[0].Error, "create a session: sessions API: HTTP 502") || retries[0].RetryAt.IsZero() {
		t.Fatalf("retries = %+v\n%s", retries, c.Out)
	}
	if h := eventsOf(t, c, a.RunID, runner.TurnHandle); len(h) != 1 || h[0].Turn != 1 {
		t.Fatalf("handles = %+v", h)
	}
	if n := len(eventsOf(t, c, a.RunID, runner.TurnStarted)); n != 1 {
		t.Fatalf("turns started = %d", n)
	}
	if n := len(eventsOf(t, c, a.RunID, runner.TurnFinished)); n != 0 {
		t.Fatalf("turns finished = %d", n)
	}
	if run := runOf(t, c, a.RunID); run.Status != "running" || run.State != "build" {
		t.Fatalf("run = %+v", run)
	}
	if n := boxes.count(); n != 3 {
		t.Fatalf("%d creates", n)
	}
	if !strings.Contains(fmt.Sprint(c.Out), "turn 1: start failed (attempt 1), retrying at") {
		t.Fatalf("out:\n%s", c.Out)
	}
}

// leadFor gives the conductor's person a lead for project docs, with an idle
// session.
func leadFor(t *testing.T, dev *DevApp, boxes *coldBoxes) {
	lead := Agent{Role: "lead", Session: "lead-1"}
	lead.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"docs", "", ""}
	dev.AddAgent(lead, "")
	boxes.f.sessions["lead-1"] = &fakeSession{status: "idle"}
	dev.Do(context.Background(), "POST", "/api/requests/1/applied", []byte(`{}`)) // the lead exists already
}

// A start that always 502s is tried four times, then the run escalates as
// an infra failure. The conductor answers go 10m later, and twice more
// after that; when those fail too, the question goes to the project's lead
// as factory-infra:, saying so, and the lead's go starts the step again.
func TestStartAlways502sGoesToTheLead(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	c.StartBackoff = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	var later time.Duration
	c.Now = func() time.Time { return time.Now().Add(later) }
	leadFor(t, dev, boxes)
	boxes.failNext(-1, badGateway)
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a", "effort": "docs"})
	st, _ := dev.load()
	passUntil(t, c, "parked", func() bool { return runOf(t, c, a.RunID).Status == "waiting" })
	passUntil(t, c, "held", func() bool { return true })
	if st, _ = dev.load(); len(st.Asks) != 0 || len(eventsOf(t, c, a.RunID, runner.TurnStarted)) != 1 {
		t.Fatalf("before 10m: asks %+v\n%s", st.Asks, c.Out)
	}
	later = 10 * time.Minute
	passUntil(t, c, "retried", func() bool { return len(eventsOf(t, c, a.RunID, runner.TurnStarted)) == 2 })
	if ans := eventsOf(t, c, a.RunID, runner.Answered); len(ans) != 1 || ans[0].Outcome != "go" || ans[0].Note != infraNote || ans[0].By != "lead" {
		t.Fatalf("answers = %+v", ans)
	}
	later = 2 * time.Hour
	passUntil(t, c, "asked the lead", func() bool { st, _ = dev.load(); return len(st.Asks) > 0 })

	run := runOf(t, c, a.RunID)
	if run.Status != "waiting" || run.State != "you" || !strings.Contains(run.Reason, "build: infra failure: start: create a session") ||
		!strings.Contains(run.Reason, "gave up after 4 attempts") {
		t.Fatalf("run = %+v", run)
	}
	if n := len(eventsOf(t, c, a.RunID, runner.TurnRetry)); n != 12 {
		t.Fatalf("retries = %d", n)
	}
	if n := boxes.count(); n != 16 {
		t.Fatalf("%d creates", n)
	}
	if fin := eventsOf(t, c, a.RunID, runner.TurnFinished); len(fin) != 4 || !fin[3].Infra {
		t.Fatalf("finished = %+v", fin)
	}
	// The lead was asked, not Charles: the app shows the task with the lead.
	if len(st.Asks) != 1 || st.Asks[0].AgentID != 1 || st.Asks[0].RunID != a.RunID || st.Asks[0].WaitSeq != run.WaitSeq {
		t.Fatalf("asks = %+v", st.Asks)
	}
	evs := boxes.f.sessions["lead-1"].events
	q := evs[len(evs)-1].Text
	for _, want := range []string{"factory-infra: " + a.RunID, "waiting because of an infra failure", "its builder turn at build could not start, and the conductor's retries (3) didn't fix it", "Answer go to try it again",
		"## Infra failure", "- Error: start: create a session: sessions API: HTTP 502", "- Tried: 4 starts", "attempt 1 failed at", "attempt 3 failed at", "/api/asks/leave"} {
		if !strings.Contains(q, want) {
			t.Errorf("question lacks %q:\n%s", want, q)
		}
	}

	// The lead answers go; the boxes are back.
	boxes.failNext(0, nil)
	dev.AddRequest("answer", run.ID, map[string]any{"outcome": "go", "note": "retry the infra failure", "wait_seq": run.WaitSeq, "by": "lead"})
	passUntil(t, c, "started the build again", func() bool { return len(eventsOf(t, c, a.RunID, runner.TurnHandle)) > 0 })
	if h := eventsOf(t, c, a.RunID, runner.TurnHandle); h[0].Turn != 5 {
		t.Fatalf("handles = %+v", h)
	}
}

// A 400 is not retried: the run escalates at once, and with no project it
// waits on the person, the question asked of no lead.
func TestStart400IsNotRetried(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	c.StartBackoff = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	leadFor(t, dev, boxes)
	boxes.failNext(-1, &StatusError{Status: 400, Body: "bad request"})
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a"})
	passUntil(t, c, "escalated", func() bool { return runOf(t, c, a.RunID).Status == "waiting" })
	passNow(t, c)
	run := runOf(t, c, a.RunID)
	if !strings.Contains(run.Reason, "infra failure") || !strings.Contains(run.Reason, "HTTP 400") || !strings.Contains(run.Reason, "(not retried)") {
		t.Fatalf("run = %+v", run)
	}
	if n := len(eventsOf(t, c, a.RunID, runner.TurnRetry)); n != 0 {
		t.Fatalf("retries = %d", n)
	}
	if n := boxes.count(); n != 1 {
		t.Fatalf("%d creates", n)
	}
	if st, _ := dev.load(); len(st.Asks) != 0 || len(boxes.f.sessions["lead-1"].events) != 0 {
		t.Fatalf("asks = %+v", st.Asks)
	}
}

// A retry waits for its time, in every process on the box, and a retry
// that is starting is made once, while a tick's pass and the watcher's both
// run, and after a restart.
func TestRetryStartsOnce(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	c.StartBackoff = []time.Duration{time.Second}
	_, release := boxes.coldNext(badGateway)
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "build-review", "task": "a"})
	passNow(t, c)
	release()
	if err := c.settle(); err != nil {
		t.Fatal(err)
	}
	// Not due: neither this watcher nor a restarted one tries again.
	restarted := func() *Conductor {
		return &Conductor{Repo: c.Repo, State: c.State, App: c.App, JPow: c.JPow, Drive: c.Drive, Out: c.Out, quiet: true}
	}
	for _, p := range []*Conductor{c, restarted()} {
		passNow(t, p)
		if err := p.settle(); err != nil {
			t.Fatal(err)
		}
	}
	retries := eventsOf(t, c, a.RunID, runner.TurnRetry)
	if n := boxes.count(); n != 1 || len(retries) != 1 || time.Now().After(retries[0].RetryAt) {
		t.Fatalf("%d creates before the retry was due; retries %+v", n, retries)
	}

	// Due: the watcher retries, on a cold box, and a tick's pass meanwhile
	// leaves the run alone.
	time.Sleep(time.Until(retries[0].RetryAt))
	entered, release := boxes.coldNext(nil)
	passNow(t, c)
	<-entered
	tickPass := restarted()
	passNow(t, tickPass)
	passNow(t, c)
	release()
	for _, p := range []*Conductor{c, tickPass} {
		if err := p.settle(); err != nil {
			t.Fatal(err)
		}
	}
	if n := boxes.count(); n != 2 {
		t.Fatalf("%d creates", n)
	}
	if h := eventsOf(t, c, a.RunID, runner.TurnHandle); len(h) != 1 || h[0].Turn != 1 {
		t.Fatalf("handles = %+v\n%s", h, c.Out)
	}
	if n := len(eventsOf(t, c, a.RunID, runner.TurnStarted)); n != 1 {
		t.Fatalf("turns started = %d", n)
	}
}

// A lead whose session is gone is not asked again: the question goes to the
// project's next newest lead instead of waiting on the person.
func TestGoneLeadIsSkipped(t *testing.T) {
	c, dev, boxes := startsConductor(t)
	leadFor(t, dev, boxes)
	gone := Agent{Role: "lead", Session: "lead-gone"}
	gone.Project = &struct {
		Name  string `json:"name"`
		Brief string `json:"brief"`
		Repo  string `json:"repo"`
	}{"docs", "", ""}
	dev.AddAgent(gone, "")
	dev.Do(context.Background(), "POST", "/api/requests/2/applied", []byte(`{}`))
	a, _ := dev.AddRequest("start", "", map[string]string{"recipe": "hello", "task": "hi", "effort": "docs"})
	st, _ := dev.load()
	passUntil(t, c, "asked a lead", func() bool { st, _ = dev.load(); return len(st.Asks) > 0 })
	if st.Asks[0].AgentID != 1 || st.Asks[0].RunID != a.RunID || !c.closed["lead-gone"] {
		t.Fatalf("asks = %+v, closed %v\n%s", st.Asks, c.closed, c.Out)
	}
}
