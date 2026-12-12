package conductor

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"factory/loops/runner"
)

// startBackoff is how long an agent turn whose start failed on a transient
// error waits before each retry: four attempts in all, over about three
// minutes, before the run escalates as an infra failure.
var startBackoff = []time.Duration{15 * time.Second, 45 * time.Second, 2 * time.Minute}

// Transient reports whether a failed start or resume of an agent turn may
// succeed if tried again: a 5xx, 408 or 429 from the Sessions API or the
// proxy, a timeout, or a connection reset or refused. Anything else, such
// as another 4xx or bad config, is permanent.
func Transient(err error) bool {
	if err == nil {
		return false
	}
	var se *SessionsError
	var ae *StatusError
	status := 0
	if errors.As(err, &se) {
		status = se.Status
	} else if errors.As(err, &ae) {
		status = ae.Status
	}
	if status != 0 {
		return status >= 500 || status == 408 || status == 429
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ETIMEDOUT) {
		return true
	}
	if ne := net.Error(nil); errors.As(err, &ne) && ne.Timeout() {
		return true
	}
	// The proxy client is a process: what it met reaches us only as text.
	return transientText.MatchString(strings.ToLower(err.Error()))
}

var transientText = regexp.MustCompile(`bad gateway|service unavailable|gateway time-?out|too many requests|` +
	`connection reset|connection refused|broken pipe|unexpected eof|timed out|i/o timeout|handshake timeout|` +
	`request timeout|timeout exceeded|deadline exceeded|\b(http(/[\d.]+)?|status|code) (5\d\d|408|429)\b`)

// retryStart is the runner's RetryStart: a transient failure is tried again
// after the attempt's backoff, with up to a fifth either way of jitter, until
// the backoff runs out.
func retryStart(backoff []time.Duration) func(err error, attempt int) (time.Duration, bool) {
	return func(err error, attempt int) (time.Duration, bool) {
		if !Transient(err) || attempt < 1 || attempt > len(backoff) {
			return 0, false
		}
		d := backoff[attempt-1]
		if j := int64(d / 5); j > 0 {
			d += time.Duration(rand.Int64N(2*j+1) - j)
		}
		return d, true
	}
}

// infraBackoff is how long after a task parks on an infra failure (its
// start retries ran out) the conductor answers it to try again, by retry:
// three in all, over about an hour. When those fail too, its lead gets the
// wait as one factory-infra: message (leads.go), never the chief.
var infraBackoff = []time.Duration{10 * time.Minute, 20 * time.Minute, 30 * time.Minute}

// infraNote is the note of the conductor's answer, given as the lead so the
// app doesn't count it as the person stepping in.
const infraNote = "conductor: retry after an infra failure"

// infraWait is a waiting task: when the conductor answers it, that it did,
// or that it's the lead's (no infra failure, no go, or no retries left).
type infraWait struct {
	due            time.Time
	answered, lead bool
}

// infraPending reports whether a waiting task is the conductor's to retry.
func (c *Conductor) infraPending(r Run) bool {
	w := c.infra[fmt.Sprintf("%s/%d", r.ID, r.WaitSeq)]
	return w != nil && !w.lead
}

// retryInfra answers go to each task parked on an infra failure whose
// retry is due.
func (c *Conductor) retryInfra(ctx context.Context, runs []Run) error {
	open, errs := map[string]*infraWait{}, []error(nil)
	for _, r := range runs {
		if r.Status != "waiting" {
			continue
		}
		key := fmt.Sprintf("%s/%d", r.ID, r.WaitSeq)
		w := c.infra[key]
		if w == nil {
			events, err := c.App.Events(ctx, r.ID)
			if err != nil {
				errs = append(errs, fmt.Errorf("run %s: read events: %w", r.ID, err))
				continue
			}
			w = &infraWait{lead: true}
			i := slices.IndexFunc(events, func(e runner.Event) bool { return e.Seq == r.WaitSeq })
			if n := infraRetries(events); i >= 0 && n < len(infraBackoff) && infraFailure(events, r.WaitSeq) != nil {
				if rn, err := c.runner(r.ID); err == nil && slices.Contains(rn.Recipe.States[r.State].Outcomes(), "go") {
					w = &infraWait{due: events[i].Time.Add(infraBackoff[n])}
				}
			}
		}
		open[key] = w
		if w.lead || w.answered || c.now().Before(w.due) {
			continue
		}
		rn, err := c.runner(r.ID)
		if err == nil {
			_, err = c.drive(ctx, rn, func(ctx context.Context) (string, error) { return rn.AnswerAs(ctx, "lead", "go", infraNote) })
		}
		if errors.Is(err, errStarting) {
			continue
		}
		w.answered, w.lead = err == nil, err != nil // a retry that can't be given goes to the lead
		if err != nil {
			errs = append(errs, fmt.Errorf("run %s: retry after an infra failure: %w", r.ID, err))
		}
	}
	c.infra = open
	return errors.Join(errs...)
}

// infraRetries counts the conductor's answers to infra failures since the
// last turn that started.
func infraRetries(events []runner.Event) int {
	n := 0
	for _, ev := range events {
		switch {
		case ev.Type == runner.TurnFinished && !ev.Infra:
			n = 0
		case ev.Type == runner.Answered && ev.Note == infraNote:
			n++
		}
	}
	return n
}
