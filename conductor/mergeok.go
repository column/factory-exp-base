package conductor

import (
	"context"
	"encoding/json"
	"regexp"

	"factory/loops/runner"
)

// mergeSaid and mergeDenied tell a note that OKs merging ("ok to merge",
// "merge it") from one that holds it back ("don't merge yet").
var (
	mergeSaid   = regexp.MustCompile(`(?i)\bmerge\b`)
	mergeDenied = regexp.MustCompile(`(?i)\b(don'?t|do not|never|not|no)\b[^.!?\n]*\bmerge\b`)
)

// MergeOK returns the note in which the person OK'd merging run's PR: an
// answer to the run, or the note of a request about it. It is "" when
// there is none, and build-review's merge step leaves the PR for them.
func MergeOK(ctx context.Context, app App, run string) (string, error) {
	events, err := app.Events(ctx, run)
	if err != nil {
		return "", err
	}
	var notes []string
	for _, e := range events {
		if e.Type == runner.Answered {
			notes = append(notes, e.Note)
		}
	}
	reqs, err := app.RecentRequests(ctx)
	if err != nil {
		return "", err
	}
	for _, q := range reqs {
		var d struct{ Note string }
		if q.RunID == run && json.Unmarshal(q.Data, &d) == nil {
			notes = append(notes, d.Note)
		}
	}
	for _, n := range notes {
		if mergeSaid.MatchString(n) && !mergeDenied.MatchString(n) {
			return n, nil
		}
	}
	return "", nil
}
