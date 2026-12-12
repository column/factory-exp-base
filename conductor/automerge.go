package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"factory/loops/runner"
)

// With auto_merge on, each tick merges, as the bot, the PR of each task in
// a vibe repo that succeeded, once every review thread is resolved and none
// ends on Codex, it merges, and vibe-check.sh passes on it merged onto a
// base that didn't move meanwhile. A conflict gets one clean merge of the
// base into the branch; anything else goes to the project's lead once per
// head, as factory-automerge:. A PR touching the mandate's brakes, secrets
// or grants goes to the chief, as judgment. The merge is a pr_merged event
// of kind auto_merged, the lead's message a lead_stalled event with reason
// automerge: the app folds both without moving the run.
const (
	autoMerged  = "auto_merged"
	mergeReason = "automerge"
)

// brakes are the files a PR the conductor merges must not touch.
var brakes = regexp.MustCompile(`(?i)(^|/)recipes/mandate/|(^|/)gate\.sh$|(^|/)factory\.yaml$|secret|grant`)

// unansweredJQ counts the review threads open or ending on Codex.
const unansweredJQ = `[.data.repository.pullRequest.reviewThreads.nodes[] | select((.isResolved | not) or .comments.nodes[0].author.login == "chatgpt-codex-connector")] | length`

const lastCommentQuery = `query($o: String!, $n: String!, $p: Int!) { repository(owner: $o, name: $n) {
  pullRequest(number: $p) { reviewThreads(first: 100) { nodes { isResolved comments(last: 1) { nodes { author { login } } } } } } } }`

// mergePR is what gh says of a PR auto-merge looks at.
type mergePR struct {
	State, Mergeable, HeadRefOid, HeadRefName, BaseRefName string
	IsDraft                                                bool
	Files                                                  []struct{ Path string }
}

// autoMerge merges the vibe repos' ready task PRs, and sets c.refused to
// those it won't merge for the chief.
func (c *Conductor) autoMerge(ctx context.Context) error {
	c.refused = nil
	if c.Config.AutoMerge != "on" || c.GH == nil {
		return nil
	}
	runs, err := c.App.Runs(ctx)
	if err != nil {
		return fmt.Errorf("auto-merge: read runs: %w", err)
	}
	var errs []error
	for _, r := range runs {
		if r.Status == "succeeded" && r.PRState == "" && c.branchRun(r) {
			if err := c.mergeBranch(ctx, r, runs); err != nil {
				errs = append(errs, fmt.Errorf("run %s: auto-merge %s: %w", r.ID, r.Branch, err))
			}
			continue
		}
		if r.Status != "succeeded" || r.PRState != "" || !prURL.MatchString(r.PR) || !slices.Contains(c.Config.VibeRepos, prRepo(r.PR)) {
			continue
		}
		if err := c.mergeOne(ctx, r); err != nil {
			errs = append(errs, fmt.Errorf("run %s: auto-merge %s: %w", r.ID, r.PR, err))
		}
	}
	return errors.Join(errs...)
}

func (c *Conductor) mergeOne(ctx context.Context, r Run) error {
	var pr mergePR
	out, err := c.gh(ctx, "pr", "view", r.PR, "--json", "state,isDraft,mergeable,headRefOid,headRefName,baseRefName,files")
	if err == nil {
		err = json.Unmarshal([]byte(out), &pr)
	}
	if err != nil || pr.State != "OPEN" || pr.Mergeable == "UNKNOWN" {
		return err
	}
	var touched []string
	for _, f := range pr.Files {
		if brakes.MatchString(f.Path) {
			touched = append(touched, f.Path)
		}
	}
	if len(touched) > 0 {
		c.refused = append(c.refused, notice{key: "automerge:" + r.PR + ":" + pr.HeadRefOid,
			line: taskLine("Auto-merge refused, its PR touches "+summary(strings.Join(touched, ", ")), r, r.PR)})
		return nil
	}
	events, err := c.App.Events(ctx, r.ID)
	if err != nil {
		return err
	}
	told := func(kind string) bool {
		return slices.ContainsFunc(events, func(e runner.Event) bool {
			return e.Type == leadStalled && e.Reason == mergeReason && strings.HasPrefix(e.Note, pr.HeadRefOid+" "+kind)
		})
	}
	if told("conflict") || told("checks") || told("merge") {
		return nil // its lead has this head, which only a push changes
	}
	tell := func(kind, why, tail string) error {
		if ctx.Err() != nil {
			return ctx.Err() // cut short, not refused: a later tick tries again
		}
		return c.tellMerge(ctx, r, len(events)+1, pr.HeadRefOid+" "+kind+": "+why, tail)
	}
	repo, parts := prRepo(r.PR), strings.Split(r.PR, "/")
	n, err := c.gh(ctx, "api", "graphql", "-F", "o="+parts[3], "-F", "n="+parts[4], "-F", "p="+parts[6],
		"-f", "query="+lastCommentQuery, "--jq", unansweredJQ)
	if err != nil {
		return err
	}
	if n != "0" && told("threads") {
		return nil // checked again each tick, as a thread resolves without a push
	} else if n != "0" {
		return tell("threads", n+" review threads unresolved or ending on an unanswered Codex comment", "")
	}
	if pr.Mergeable == "CONFLICTING" {
		if out, err := c.mergeBase(ctx, r, repo, pr); err != nil {
			return tell("conflict", "it conflicts with "+pr.BaseRefName+", and merging "+pr.BaseRefName+" in isn't clean", out)
		}
		fmt.Fprintf(c.Out, "run %s: merged origin/%s into %s; a later tick checks it\n", r.ID, pr.BaseRefName, r.PR)
		return nil
	}
	base := func() (string, error) {
		return c.gh(ctx, "api", "repos/"+repo+"/commits/"+pr.BaseRefName, "--jq", ".sha")
	}
	before, err := base()
	if err != nil {
		return err
	}
	check := filepath.Join(c.Repo, "recipes", "build-review", "vibe-check.sh")
	if stdout, stderr, err := c.GH(ctx, nil, "env", "PR="+r.PR, "sh", check); err != nil {
		return tell("checks", "vibe-check.sh failed on it merged onto "+pr.BaseRefName, string(stdout)+string(stderr))
	}
	if after, err := base(); err != nil || after != before {
		return err // the base moved: a later tick checks again
	}
	// The bot may lack the right to edit or merge, as with pr_author:
	// person: its lead hears once per head, and this doesn't retry.
	if pr.IsDraft {
		if _, err := c.gh(ctx, "pr", "ready", r.PR); err != nil {
			return tell("merge", "the bot can't mark it ready for review", err.Error())
		}
	}
	if _, err := c.gh(ctx, "pr", "merge", r.PR, "--merge", "--match-head-commit", pr.HeadRefOid); err != nil {
		return tell("merge", "the bot can't merge it", err.Error())
	}
	d := prEvent{Seq: len(events) + 1, Time: c.now().UTC(), Type: evPRMerged, Kind: autoMerged, SHA: pr.HeadRefOid, PR: r.PR,
		Detail: fmt.Sprintf("vibe-check.sh green on %s at %.7s", pr.BaseRefName, before)}
	data, _ := json.Marshal(d)
	fmt.Fprintf(c.Out, "run %s: auto-merged %s: %s\n", r.ID, r.PR, d.Detail)
	c.merged++
	return c.App.appendRow(ctx, eventRow{RunID: r.ID, Seq: d.Seq, Type: d.Type, Data: data})
}

// mergeBase merges the PR's base into its branch as the bot, only when
// that is clean, and pushes it.
func (c *Conductor) mergeBase(ctx context.Context, r Run, repo string, pr mergePR) (string, error) {
	dir, err := os.MkdirTemp("", "automerge-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	msg := fmt.Sprintf("Merge origin/%s into %s\n\nFactory-Run: %s", pr.BaseRefName, pr.HeadRefName, r.ID)
	for _, args := range [][]string{
		{"gh", "repo", "clone", repo, dir, "--", "--quiet", "--branch", pr.HeadRefName},
		{"git", "-C", dir, "-c", "user.name=jpow-column[bot]", "-c", "user.email=jpow-column[bot]@users.noreply.github.com",
			"merge", "--no-edit", "-m", msg, "origin/" + pr.BaseRefName},
		{"git", "-C", dir, "push", "origin", "HEAD:" + pr.HeadRefName},
	} {
		if out, stderr, err := c.GH(ctx, nil, args[0], args[1:]...); err != nil {
			return string(out) + string(stderr), err
		}
	}
	return "", nil
}

// tellMerge sends the project's lead, if any, one factory-automerge:
// message, and records it by note: the head, the kind and why.
func (c *Conductor) tellMerge(ctx context.Context, r Run, seq int, note, tail string) error {
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return err
	}
	lead, ev := c.leadOf(agents, r.Effort), runner.Event{Seq: seq, Time: c.now().UTC(), Type: leadStalled, Reason: mergeReason, Note: note}
	if lead != nil && c.JPow != nil {
		ref, what := r.PR, "the PR"
		if c.branchRun(r) {
			ref, what = branchLink(r), "the branch "+r.Branch
		}
		msg := fmt.Sprintf("factory-automerge: %s\n\nThe conductor can't merge %s of task %s (%s) in your project %s: %s.\n",
			ref, what, r.ID, summary(r.Task), r.Effort, note[strings.Index(note, ": ")+2:])
		if lines := strings.Split(strings.TrimSpace(tail), "\n"); tail != "" {
			msg += "\n```\n" + strings.Join(lines[max(0, len(lines)-20):], "\n") + "\n```\n"
		}
		if err := c.JPow.API.Send(ctx, lead.Session, msg); sessionStatus(err) == 409 {
			return nil // busy: a later tick tells it
		} else if err != nil {
			return err
		}
		ev.Session, ev.Outcome = lead.Session, stallTold
	}
	fmt.Fprintf(c.Out, "run %s: its PR can't auto-merge, told %q: %s\n", r.ID, ev.Session, note)
	return c.App.Append(ctx, r.ID, ev)
}

// gh runs gh and returns its trimmed output.
func (c *Conductor) gh(ctx context.Context, args ...string) (string, error) {
	out, stderr, err := c.GH(ctx, nil, "gh", args...)
	if err != nil {
		return "", fmt.Errorf("gh %s: %w: %s", args[0], err, strings.TrimSpace(string(stderr)))
	}
	return strings.TrimSpace(string(out)), nil
}
