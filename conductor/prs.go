package conductor

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// The PR check records what people did to a run's PR. Each tick reads every
// run's PR through gh until it merges or closes, and appends to the run:
//
//   - an intervention of kind hand_fix for each commit on the PR without the
//     run's Factory-Run trailer, once per sha;
//   - an intervention of kind closed_pr when the PR closed without merging;
//   - pr_merged when it merged.
//
// Each is dated when it happened on GitHub: the commit's committed date, or
// when the PR merged or closed. So a first check of old PRs, or one after the
// conductor was down, doesn't put old work in today's window. The app counts
// these, with the answers and stops it already has, in GET
// /api/interventions. They don't move the run, which may still be going.
const (
	evIntervention = "intervention"
	evPRMerged     = "pr_merged"
)

var prURL = regexp.MustCompile(`^https://github\.com/[\w.-]+/[\w.-]+/pull/\d+$`)

// ghPR is what `gh pr view --json state,mergedAt,closedAt,commits` says of
// a PR.
type ghPR struct {
	State    string     `json:"state"` // OPEN, CLOSED or MERGED
	MergedAt time.Time  `json:"mergedAt"`
	ClosedAt time.Time  `json:"closedAt"`
	Commits  []ghCommit `json:"commits"`
}

type ghCommit struct {
	OID       string    `json:"oid"`
	Headline  string    `json:"messageHeadline"`
	Body      string    `json:"messageBody"`
	Committed time.Time `json:"committedDate"`
	Authors   []struct {
		Login string `json:"login"`
		Name  string `json:"name"`
	} `json:"authors"`
}

// prEvent is an event the PR check appends.
type prEvent struct {
	Seq    int       `json:"seq"`
	Time   time.Time `json:"time"`
	Type   string    `json:"type"`
	Kind   string    `json:"kind,omitempty"` // an intervention's: hand_fix or closed_pr
	SHA    string    `json:"sha,omitempty"`
	PR     string    `json:"pr"`
	Detail string    `json:"detail,omitempty"`
}

// prCheckEvent reports whether an event is the PR check's, which the runner
// and the answers it applies look past.
func prCheckEvent(typ string) bool { return typ == evIntervention || typ == evPRMerged }

// checkPRs runs the PR check on every run with a GitHub PR the check hasn't
// seen merge or close.
func (c *Conductor) checkPRs(ctx context.Context) error {
	runs, err := c.App.Runs(ctx)
	if err != nil {
		return fmt.Errorf("check PRs: read runs: %w", err)
	}
	var errs []error
	for _, run := range runs {
		if run.PRState != "" || !prURL.MatchString(run.PR) {
			continue
		}
		if err := c.checkPR(ctx, run); err != nil {
			errs = append(errs, fmt.Errorf("run %s: check %s: %w", run.ID, run.PR, err))
		}
	}
	return errors.Join(errs...)
}

func (c *Conductor) checkPR(ctx context.Context, run Run) error {
	out, stderr, err := c.GH(ctx, nil, "gh", "pr", "view", run.PR, "--json", "state,mergedAt,closedAt,commits")
	if err != nil {
		return fmt.Errorf("gh pr view: %w: %s", err, strings.TrimSpace(string(stderr)))
	}
	var pr ghPR
	if err := json.Unmarshal(out, &pr); err != nil {
		return fmt.Errorf("gh pr view: %w", err)
	}
	rows, err := c.App.eventRows(ctx, run.ID)
	if err != nil {
		return err
	}
	seq := 0
	seen := map[string]bool{} // hand fixes already recorded
	for _, row := range rows {
		seq = max(seq, row.Seq)
		var d prEvent
		if row.Type == evIntervention && json.Unmarshal(row.Data, &d) == nil && d.SHA != "" {
			seen[d.SHA] = true
		}
	}
	add := func(d prEvent, at time.Time) error {
		seq++
		if at.IsZero() {
			at = time.Now()
		}
		d.Seq, d.Time, d.PR = seq, at.UTC(), run.PR
		data, err := json.Marshal(d)
		if err != nil {
			return err
		}
		fmt.Fprintf(c.Out, "run %s: %s %s %s\n", run.ID, d.Type, d.Kind, d.Detail)
		return c.App.appendRow(ctx, eventRow{RunID: run.ID, Seq: seq, Type: d.Type, Data: data})
	}
	// Hand fixes go first, so one that lands just before the PR merges or
	// closes is still counted.
	for _, cm := range pr.Commits {
		if cm.OID == "" || seen[cm.OID] || hasTrailer(cm.Body, run.ID) {
			continue
		}
		by := "someone"
		if len(cm.Authors) > 0 {
			by = cmp.Or(cm.Authors[0].Login, cm.Authors[0].Name)
		}
		detail := fmt.Sprintf("%s by %s: %s", cm.OID[:min(7, len(cm.OID))], by, cm.Headline)
		if err := add(prEvent{Type: evIntervention, Kind: "hand_fix", SHA: cm.OID, Detail: detail}, cm.Committed); err != nil {
			return err
		}
	}
	switch pr.State {
	case "MERGED":
		return add(prEvent{Type: evPRMerged}, pr.MergedAt)
	case "CLOSED":
		return add(prEvent{Type: evIntervention, Kind: "closed_pr", Detail: "closed without merging"}, pr.ClosedAt)
	}
	return nil
}

// hasTrailer reports whether a commit message's body names the run in a
// Factory-Run trailer.
func hasTrailer(body, run string) bool {
	for _, line := range strings.Split(body, "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), ":"); ok && k == "Factory-Run" && strings.TrimSpace(v) == run {
			return true
		}
	}
	return false
}
