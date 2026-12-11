package conductor

import (
	"context"
	"errors"
	"math/rand/v2"
	"net"
	"regexp"
	"strings"
	"syscall"
	"time"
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
