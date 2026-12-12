package conductor

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"factory/loops/provider"
	"factory/loops/runner"
)

// With vibe_merge: branch, a vibe repo's tasks open no PR, and with
// auto_merge on each tick merges the branch of each that succeeded into
// main as the bot: a real merge commit in a temp checkout, vibe-check.sh
// green on it, then a push, retried once when main moved meanwhile. The
// merge is a branch_merged event, and the branch is deleted. A branch
// touching the brakes goes to the chief, as a PR does. A conflict starts
// one vibe-build integrate task on the same branch, which auto-merge then
// merges; the lead hears, as factory-automerge:, when that task fails, when
// it conflicts again, or when the checks fail, once per head.

// integratePrefix starts an integrate task's text, then the run it is for.
const integratePrefix = "factory-integrate: "

// branchRun is whether a run's task lands by a merge of its branch, with
// no PR: a build in a vibe repo, in branch mode.
func (c *Conductor) branchRun(r Run) bool {
	return c.Config.VibeMerge == "branch" && r.Branch != "" && !prURL.MatchString(r.PR) && slices.Contains(c.Config.VibeRepos, r.Repo) &&
		(r.Recipe == "build-review" || r.Recipe == "vibe-build")
}

// integrated is the run whose branch an integrate task merges main into,
// or "".
func integrated(r Run) string {
	rest, ok := strings.CutPrefix(r.Task, integratePrefix)
	if !ok {
		return ""
	}
	id, _, _ := strings.Cut(rest, "\n")
	return strings.TrimSpace(id)
}

// branchLink is the task's change on GitHub: its merge commit once merged,
// else its branch compared with main.
func branchLink(r Run) string {
	if r.MergeSHA != "" {
		return "https://github.com/" + r.Repo + "/commit/" + r.MergeSHA
	}
	return "https://github.com/" + r.Repo + "/compare/main..." + r.Branch
}

func (c *Conductor) mergeBranch(ctx context.Context, r Run, runs []Run) error {
	events, err := c.App.Events(ctx, r.ID)
	if err != nil {
		return err
	}
	var notes []string // what its lead and the integrate task already have
	for _, e := range events {
		if e.Type == leadStalled && e.Reason == mergeReason {
			notes = append(notes, e.Note)
		}
	}
	tell := func(note, tail string) error {
		if ctx.Err() != nil {
			return ctx.Err() // cut short: a later tick tries again
		}
		return c.tellMerge(ctx, r, len(events)+1, note, tail)
	}
	ended := "" // how the integrate task for it ended, once it has
	for _, n := range notes {
		if _, id, ok := strings.Cut(n, " integrate: "); ok {
			i := slices.IndexFunc(runs, func(x Run) bool { return x.ID == id })
			if i < 0 || slices.Contains([]string{"running", "waiting", "succeeded"}, runs[i].Status) {
				return nil // the integrate task has it
			}
			ended = ", and the integrate task " + id + " ended " + runs[i].Status
		} else if strings.HasPrefix(n, "none ") {
			return nil // its lead knows there is no branch
		}
	}
	dir, err := os.MkdirTemp("", "branchmerge-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	run := func(what string, args ...string) (string, error) {
		out, stderr, err := c.GH(ctx, nil, args[0], args[1:]...)
		if err != nil {
			return string(out) + string(stderr), fmt.Errorf("%s: %w: %s", what, err, strings.TrimSpace(string(stderr)))
		}
		return strings.TrimSpace(string(out)), nil
	}
	git := func(args ...string) (string, error) {
		return run("git "+args[0], append([]string{"git", "-C", dir, "-c", "user.name=jpow-column[bot]",
			"-c", "user.email=jpow-column[bot]@users.noreply.github.com"}, args...)...)
	}
	if _, err := run("gh repo clone", "gh", "repo", "clone", r.Repo, dir, "--", "--quiet", "--branch", "main"); err != nil {
		return err
	}
	head, err := git("rev-parse", "--verify", "--quiet", "origin/"+r.Branch)
	if err != nil {
		return tell("none no branch: it succeeded, but its branch "+r.Branch+" isn't on GitHub", "")
	}
	if slices.ContainsFunc(notes, func(n string) bool { return strings.HasPrefix(n, head+" ") && !strings.Contains(n, " integrate: ") }) {
		return nil // its lead has this head, which only a push changes
	}
	files, err := git("diff", "--name-only", "HEAD...origin/"+r.Branch)
	if err != nil {
		return err
	}
	var touched []string
	for _, f := range strings.Fields(files) {
		if brakes.MatchString(f) {
			touched = append(touched, f)
		}
	}
	if len(touched) > 0 {
		c.refused = append(c.refused, notice{key: "automerge:" + r.Repo + ":" + r.Branch + ":" + head,
			line: taskLine("Auto-merge refused, its branch touches "+summary(strings.Join(touched, ", ")), r, branchLink(r))})
		return nil
	}
	task, name := cmp.Or(integrated(r), r.ID), cmp.Or(strings.TrimSuffix(r.Name, "-integrate"), r.Name, r.ID)
	msg := fmt.Sprintf("Merge task %s (%s)\n\nFactory-Run: %s", name, task, task)
	check := filepath.Join(c.Repo, "recipes", "build-review", "vibe-check.sh")
	for try := 0; ; try++ {
		if out, err := git("merge", "--no-ff", "-m", msg, head); err != nil {
			if integrated(r) != "" || ended != "" {
				return tell(head+" conflict: it still conflicts with main after merging main in"+ended, out)
			}
			return c.integrate(ctx, r, len(events)+1, head)
		}
		if out, stderr, err := c.GH(ctx, nil, "env", "FACTORY_VIBE_MERGE=branch", "CHECK_DIR="+dir, "LOOP_REPO="+r.Repo, "LOOP_BRANCH="+r.Branch, "sh", check); err != nil {
			return tell(head+" checks: vibe-check.sh failed on it merged into main", string(out)+string(stderr))
		}
		if _, err := git("push", "--quiet", "origin", "HEAD:main"); err == nil {
			break
		} else if try > 0 {
			return err
		}
		// main moved: merge again on top of it, once.
		if _, err := git("fetch", "--quiet", "origin"); err != nil {
			return err
		}
		if _, err := git("reset", "--quiet", "--hard", "origin/main"); err != nil {
			return err
		}
	}
	sha, err := git("rev-parse", "HEAD")
	if err != nil {
		return err
	}
	fmt.Fprintf(c.Out, "run %s: merged %s into main as %.7s\n", r.ID, r.Branch, sha)
	c.merged++
	for _, id := range slices.DeleteFunc([]string{integrated(r), r.ID}, func(s string) bool {
		return s == "" || slices.ContainsFunc(runs, func(x Run) bool { return x.ID == s && x.PRState != "" })
	}) {
		evs, err := c.App.Events(ctx, id)
		if err != nil {
			return err
		}
		d := prEvent{Seq: len(evs) + 1, Time: c.now().UTC(), Type: evBranchMerged, SHA: sha, Branch: r.Branch,
			Detail: "vibe-check.sh green on it merged into main"}
		data, _ := json.Marshal(d)
		if err := c.App.appendRow(ctx, eventRow{RunID: id, Seq: d.Seq, Type: d.Type, Data: data}); err != nil {
			return err
		}
	}
	// Only the head it merged: a later push stays on the branch.
	if _, err := git("push", "--quiet", "--force-with-lease="+r.Branch+":"+head, "origin", ":"+r.Branch); err != nil {
		fmt.Fprintf(c.Out, "run %s: merged, but %v\n", r.ID, err)
	}
	return nil
}

// integrate starts the one vibe-build task that merges main into a
// conflicting branch, on that branch, and notes it on the run.
func (c *Conductor) integrate(ctx context.Context, r Run, seq int, head string) error {
	id := r.ID + "-integrate"
	recipes, _, _ := c.recipes()
	rec, ok := recipes["vibe-build"]
	if !ok {
		return c.tellMerge(ctx, r, seq, head+" conflict: it conflicts with main, and there is no vibe-build to merge main in", "")
	}
	if _, err := os.Stat(filepath.Join(c.runDir(id), "recipe")); err != nil {
		if err := c.snapshot(id, rec); err != nil {
			return err
		}
	}
	rn, err := c.runner(id)
	if err != nil {
		return err
	}
	rn.Effort = r.Effort
	if name := r.Name + "-integrate"; taskName.MatchString(name) {
		rn.Name = name
	}
	task := fmt.Sprintf("%s%s\n\nThe branch %s of task %s conflicts with main. Merge origin/main into it (a real merge, not a rebase), "+
		"resolve the conflicts keeping what the task meant, push it, and change nothing else. The task was: %s",
		integratePrefix, r.ID, r.Branch, cmp.Or(r.Name, r.ID), r.Task)
	ws := provider.Workspace{Repo: r.Repo, Branch: r.Branch}
	_, err = c.drive(ctx, rn, func(ctx context.Context) (string, error) { return rn.Begin(ctx, task, ws) })
	if err = errors.Join(err, c.settle()); err != nil && !errors.Is(err, runner.ErrStarted) {
		return err
	}
	fmt.Fprintf(c.Out, "run %s: %s conflicts with main; started %s to merge main in\n", r.ID, r.Branch, id)
	return c.App.Append(ctx, r.ID, runner.Event{Seq: seq, Time: c.now().UTC(), Type: leadStalled, Reason: mergeReason, Note: head + " integrate: " + id})
}
