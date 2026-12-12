package conductor

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"time"

	"factory/loops/runner"
)

// A note about merging mentions it; it OKs merging only when it says so
// outright ("ok to merge", "merge it", "go ahead and merge"), with nothing
// holding it back ("don't merge", "merge after the deploy") and no question.
var (
	mergeSaid   = regexp.MustCompile(`(?i)\bmerg(e|ing)\b`)
	mergeOK     = regexp.MustCompile(`(?i)\b(ok(ay)?|fine|good|go ahead|yes|please|just|you can)\b[^.!?\n]{0,20}\bmerg(e|ing)\b|\bmerge (it|this|this pr|away)\b`)
	mergeDenied = regexp.MustCompile(`(?i)\b(don'?t|do not|never|not|no|hold|wait|after|once|when|if|until|unless|before|later)\b|\?`)
)

// MergeOK returns the note in which the person OK'd merging run's PR: an
// answer to the run, or the note of a request about it. The newest note
// about merging decides, so a later "don't merge" takes an OK back. It is
// "" when there is none, and build-review's merge step leaves the PR for
// them.
func MergeOK(ctx context.Context, app App, run string) (string, error) {
	events, err := app.Events(ctx, run)
	if err != nil {
		return "", err
	}
	type said struct {
		at   time.Time
		note string
	}
	var notes []said
	for _, e := range events {
		if e.Type == runner.Answered {
			notes = append(notes, said{e.Time, e.Note})
		}
	}
	reqs, err := app.RecentRequests(ctx)
	if err != nil {
		return "", err
	}
	for _, q := range reqs {
		var d struct{ Note string }
		if q.RunID == run && json.Unmarshal(q.Data, &d) == nil {
			notes = append(notes, said{q.CreatedAt, d.Note})
		}
	}
	slices.SortStableFunc(notes, func(a, b said) int { return a.at.Compare(b.at) })
	for i := len(notes) - 1; i >= 0; i-- {
		if n := notes[i].note; mergeSaid.MatchString(n) {
			if mergeOK.MatchString(n) && !mergeDenied.MatchString(n) {
				return n, nil
			}
			return "", nil
		}
	}
	return "", nil
}
