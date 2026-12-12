package conductor

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The PR check records what people did to a run's PR. Each tick reads every
// run's PR through gh until it merges or closes, and appends to the run:
//
//   - an intervention of kind hand_fix for each commit on the PR without the
//     run's Factory-Run trailer, once per sha;
//   - an intervention of kind closed_pr when the PR closed without merging;
//   - pr_merged when it merged;
//   - pr_state while it is open, when its readiness changed: mergeable,
//     checks and unresolved review threads (PRGate).
//
// Each is dated when it happened on GitHub: the commit's committed date, or
// when the PR merged or closed. So a first check of old PRs, or one after the
// conductor was down, doesn't put old work in today's window. The app counts
// these, with the answers and stops it already has, in GET
// /api/interventions. They don't move the run, which may still be going.
const (
	evIntervention = "intervention"
	evPRMerged     = "pr_merged"
	evPRState      = "pr_state"
	evBranchMerged = "branch_merged" // auto-merge merged a task's branch, with no PR
	evMergeHandoff = "merge_handoff" // it couldn't push that merge: the lead has it
)

var prURL = regexp.MustCompile(`^https://github\.com/[\w.-]+/[\w.-]+/pull/\d+$`)

// ghPR is what `gh pr view --json` with prFields says of a PR.
type ghPR struct {
	State     string     `json:"state"` // OPEN, CLOSED or MERGED
	MergedAt  time.Time  `json:"mergedAt"`
	ClosedAt  time.Time  `json:"closedAt"`
	Commits   []ghCommit `json:"commits"`
	Mergeable string     `json:"mergeable"` // MERGEABLE, CONFLICTING or UNKNOWN
	Checks    []ghCheck  `json:"statusCheckRollup"`
}

// ghCheck is a check on a PR's head: a check run or a commit status.
type ghCheck struct {
	Status     string `json:"status,omitempty"`     // a check run's: COMPLETED once done
	Conclusion string `json:"conclusion,omitempty"` // and how it ended
	State      string `json:"state,omitempty"`      // a commit status's: SUCCESS, PENDING, FAILURE or ERROR
}

const prFields = "state,mergedAt,closedAt,commits,mergeable,statusCheckRollup"

// PRGate is an open PR's readiness, as the pr_state event records it.
type PRGate struct {
	Mergeable  string    `json:"mergeable"`  // MERGEABLE, CONFLICTING or UNKNOWN
	Checks     string    `json:"checks"`     // green, pending or failing: every check on its head
	Unresolved int       `json:"unresolved"` // review threads not resolved
	At         time.Time `json:"at"`
}

// ready is whether a PR may be called ready: it merges, every check is
// green, and no review thread is open.
func (g PRGate) ready() bool {
	return g.Mergeable == "MERGEABLE" && g.Checks == "green" && g.Unresolved == 0
}

// gate reads an open PR's readiness: its checks from pr, and its review
// threads from gh's GraphQL API.
func (c *Conductor) gate(ctx context.Context, url string, pr ghPR) (PRGate, error) {
	g := PRGate{Mergeable: pr.Mergeable, Checks: "green", At: time.Now().UTC()}
	for _, ch := range pr.Checks {
		switch {
		case ch.State == "FAILURE" || ch.State == "ERROR" || ch.Status == "COMPLETED" && !slices.Contains([]string{"SUCCESS", "NEUTRAL", "SKIPPED"}, ch.Conclusion):
			g.Checks = "failing"
		case g.Checks == "green" && (ch.State == "PENDING" || ch.State == "EXPECTED" || ch.State == "" && ch.Status != "COMPLETED"):
			g.Checks = "pending"
		}
	}
	if !prURL.MatchString(url) {
		return g, fmt.Errorf("%q is not a GitHub PR", url)
	}
	parts := strings.Split(strings.TrimPrefix(url, "https://github.com/"), "/")
	out, stderr, err := c.GH(ctx, nil, "gh", "api", "graphql", "-F", "o="+parts[0], "-F", "n="+parts[1], "-F", "p="+parts[3],
		"-f", "query="+threadsQuery, "--jq", "[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length")
	if err == nil {
		g.Unresolved, err = strconv.Atoi(strings.TrimSpace(string(out)))
	}
	if err != nil {
		return g, fmt.Errorf("review threads: %w: %s", err, strings.TrimSpace(string(stderr)))
	}
	return g, nil
}

const threadsQuery = `query($o: String!, $n: String!, $p: Int!) { repository(owner: $o, name: $n) {
  pullRequest(number: $p) { reviewThreads(first: 100) { nodes { isResolved } } } } }`

type ghCommit struct {
	OID       string     `json:"oid"`
	Headline  string     `json:"messageHeadline"`
	Body      string     `json:"messageBody"`
	Committed time.Time  `json:"committedDate"`
	Authors   []ghAuthor `json:"authors"`
}

type ghAuthor struct {
	Login string `json:"login"`
	Name  string `json:"name"`
}

// prEvent is an event the PR check appends.
type prEvent struct {
	Seq     int       `json:"seq"`
	Time    time.Time `json:"time"`
	Type    string    `json:"type"`
	Kind    string    `json:"kind,omitempty"` // an intervention's: hand_fix or closed_pr
	SHA     string    `json:"sha,omitempty"`
	PR      string    `json:"pr"`
	Branch  string    `json:"branch,omitempty"` // a branch_merged's or merge_handoff's
	Head    string    `json:"head,omitempty"`   // a merge_handoff's branch head
	Base    string    `json:"base,omitempty"`   // and main's sha it merged onto
	Reason  string    `json:"reason,omitempty"` // and the push's error
	Detail  string    `json:"detail,omitempty"`
	By      string    `json:"by,omitempty"` // a branch_merged's: hand, when a person merged it
	*PRGate           // a pr_state's
}

// prCheckEvent reports whether an event is the PR check's, which the runner
// and the answers it applies look past.
func prCheckEvent(typ string) bool {
	return typ == evIntervention || typ == evPRMerged || typ == evPRState || typ == evBranchMerged || typ == evMergeHandoff
}

// checkPRs runs the PR check on every run with a GitHub PR the check hasn't
// seen merge or close.
func (c *Conductor) checkPRs(ctx context.Context) error {
	runs, err := c.App.Runs(ctx)
	if err != nil {
		return fmt.Errorf("check PRs: read runs: %w", err)
	}
	var errs []error
	for _, run := range runs {
		// A branch that will never merge has nothing more to count.
		dead := run.Status == "failed" || run.Status == "cancelled" || run.Status == "exhausted"
		if run.PRState != "" || !prURL.MatchString(run.PR) && (!c.branchRun(run) || dead) {
			continue
		}
		if err := c.checkPR(ctx, run); err != nil {
			errs = append(errs, fmt.Errorf("run %s: check %s: %w", run.ID, cmp.Or(run.PR, run.Branch), err))
		}
	}
	return errors.Join(errs...)
}

// branchCommits is the jq that turns GitHub's compare of main and a task's
// branch into the commits on the branch, as ghCommit reads them.
const branchCommits = `[.commits[] | {oid: .sha, messageHeadline: (.commit.message | split("\n")[0]), messageBody: .commit.message,
  committedDate: .commit.committer.date, authors: [{login: (.author.login // ""), name: .commit.author.name}]}]`

func (c *Conductor) checkPR(ctx context.Context, run Run) error {
	var pr ghPR
	if c.branchRun(run) {
		// No PR: a hand fix is a commit on the task's branch without its
		// trailer, and there is no state to record.
		out, err := c.gh(ctx, "api", "repos/"+run.Repo+"/compare/main..."+run.Branch, "--jq", branchCommits)
		if err != nil && strings.Contains(err.Error(), "Not Found") {
			return nil // not pushed yet, or gone
		} else if err == nil {
			err = json.Unmarshal([]byte(out), &pr.Commits)
		}
		if err != nil {
			return err
		}
	} else {
		out, stderr, err := c.GH(ctx, nil, "gh", "pr", "view", run.PR, "--json", prFields)
		if err != nil {
			return fmt.Errorf("gh pr view: %w: %s", err, strings.TrimSpace(string(stderr)))
		}
		if err := json.Unmarshal(out, &pr); err != nil {
			return fmt.Errorf("gh pr view: %w", err)
		}
	}
	rows, err := c.App.eventRows(ctx, run.ID)
	if err != nil {
		return err
	}
	seq := 0
	seen := map[string]bool{} // hand fixes already recorded
	var last PRGate           // the PR's readiness when last recorded
	for _, row := range rows {
		seq = max(seq, row.Seq)
		var d prEvent
		if row.Type == evIntervention && json.Unmarshal(row.Data, &d) == nil && d.SHA != "" {
			seen[d.SHA] = true
		}
		if row.Type == evPRState && json.Unmarshal(row.Data, &d) == nil && d.PR == run.PR && d.PRGate != nil {
			last = *d.PRGate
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
		if cm.OID == "" || seen[cm.OID] || agentCommit(cm) {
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
	case "OPEN":
		g, err := c.gate(ctx, run.PR, pr)
		if err != nil {
			return err
		}
		if last.At.IsZero() || g.Mergeable != last.Mergeable || g.Checks != last.Checks || g.Unresolved != last.Unresolved {
			detail := fmt.Sprintf("%s, checks %s, %d unresolved", g.Mergeable, g.Checks, g.Unresolved)
			return add(prEvent{Type: evPRState, Detail: detail, PRGate: &g}, g.At)
		}
	}
	return nil
}

// agentCommit reports whether a commit is an agent's, not a hand fix: it
// has a Factory-Run trailer, any task's (a task's branch carries other
// tasks' commits once it merges main), or the factory's bot wrote it.
func agentCommit(cm ghCommit) bool {
	for _, line := range strings.Split(cm.Body, "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), ":"); ok && k == "Factory-Run" && strings.TrimSpace(v) != "" {
			return true
		}
	}
	return slices.ContainsFunc(cm.Authors, func(a ghAuthor) bool { return a.Login == botLogin || a.Name == botLogin })
}

// botLogin is the factory's bot, which commits merges and agents' work.
const botLogin = "jpow-column[bot]"
