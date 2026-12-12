package conductor

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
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
// it conflicts again, when the checks fail, or when the push fails twice,
// once per head. A push the bot is denied isn't retried: the lead gets the
// merge, once per task, as factory-merge: with the commands to make it, a
// merge_handoff event; once its head is on main and the branch is gone, a
// later tick records branch_merged. A branch a person merged by hand
// anyway, which a commit on main with the task's Factory-Run trailer shows,
// is recorded quietly, and its branch deleted if it's still there.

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
	ended, none := "", false // how the integrate task for it ended, once it has; whether its lead knows there is no branch
	for _, n := range notes {
		if _, id, ok := strings.Cut(n, " integrate: "); ok {
			i := slices.IndexFunc(runs, func(x Run) bool { return x.ID == id })
			if i < 0 || slices.Contains([]string{"running", "waiting", "succeeded"}, runs[i].Status) {
				return nil // the integrate task has it
			}
			ended = ", and the integrate task " + id + " ended " + runs[i].Status
		} else if strings.HasPrefix(n, "none ") {
			none = true
		}
	}
	if found, ok := c.trailed[r.Repo]; none && ok && found[r.ID] == "" {
		return nil // its lead knows there is no branch, and main has no hand merge of it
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
	if slices.ContainsFunc(events, func(e runner.Event) bool { return e.Type == evMergeHandoff }) {
		return c.handedMerged(ctx, r, runs, git)
	}
	found, err := c.trailers(r.Repo, git)
	if err != nil {
		return err
	}
	if sha := found[r.ID]; sha != "" {
		return c.handMerged(ctx, r, runs, sha, git)
	} else if none {
		return nil // its lead knows there is no branch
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
		if out, stderr, err := c.GH(ctx, nil, "env", slices.Concat(c.ScriptEnv, []string{"FACTORY_VIBE_MERGE=branch", "CHECK_DIR=" + dir, "LOOP_REPO=" + r.Repo, "LOOP_BRANCH=" + r.Branch, "sh", check})...); err != nil {
			return tell(head+" checks: vibe-check.sh failed on it merged into main", string(out)+string(stderr))
		}
		out, err := git("push", "--quiet", "origin", "HEAD:main")
		if err == nil {
			break
		} else if denied.MatchString(err.Error()) {
			base, err2 := git("rev-parse", "HEAD^1")
			if err2 != nil {
				return err2
			}
			return c.handOff(ctx, r, runs, head, base, err.Error())
		} else if try > 0 {
			return tell(head+" push: git push to main failed twice", out)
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
	if err := c.recordMerged(ctx, r, runs, sha, "vibe-check.sh green on it merged into main"); err != nil {
		return err
	}
	// Only the head it merged: a later push stays on the branch.
	if _, err := git("push", "--quiet", "--force-with-lease="+r.Branch+":"+head, "origin", ":"+r.Branch); err != nil {
		fmt.Fprintf(c.Out, "run %s: merged, but %v\n", r.ID, err)
	}
	return nil
}

// denied is a push the bot isn't allowed to make, which no retry fixes.
var denied = regexp.MustCompile(`(?i)\b403\b|Permission to \S+ denied|Authentication failed|Resource not accessible`)

// taskIDs are the runs a merge of r's branch lands: r, and the task it
// integrates, less those with a PR.
func taskIDs(r Run, runs []Run) []string {
	return slices.DeleteFunc([]string{integrated(r), r.ID}, func(s string) bool {
		return s == "" || slices.ContainsFunc(runs, func(x Run) bool { return x.ID == s && x.PRState != "" })
	})
}

// appendTask appends the event ev makes, given its seq, to each of r's
// task runs.
func (c *Conductor) appendTask(ctx context.Context, r Run, runs []Run, ev func(seq int) prEvent) error {
	for _, id := range taskIDs(r, runs) {
		evs, err := c.App.Events(ctx, id)
		if err != nil {
			return err
		}
		d := ev(len(evs) + 1)
		data, _ := json.Marshal(d)
		if err := c.App.appendRow(ctx, eventRow{RunID: id, Seq: d.Seq, Type: d.Type, Data: data}); err != nil {
			return err
		}
	}
	return nil
}

// recordMerged records sha on main as the merge of r's branch.
func (c *Conductor) recordMerged(ctx context.Context, r Run, runs []Run, sha, detail string) error {
	return c.appendTask(ctx, r, runs, func(seq int) prEvent {
		return prEvent{Seq: seq, Time: c.now().UTC(), Type: evBranchMerged, SHA: sha, Branch: r.Branch, Detail: detail}
	})
}

// handOff gives the merge the bot may not push to the project's lead: one
// factory-merge: message with the commands for a person to make it, and a
// merge_handoff event, after which auto-merge only watches for it on main.
func (c *Conductor) handOff(ctx context.Context, r Run, runs []Run, head, base, reason string) error {
	task, name := cmp.Or(integrated(r), r.ID), cmp.Or(strings.TrimSuffix(r.Name, "-integrate"), r.Name, r.ID)
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return err
	}
	session := ""
	if lead := c.leadOf(agents, c.project(r)); lead != nil && c.JPow != nil {
		msg := fmt.Sprintf("factory-merge: task %s (%s) can't merge: the bot may not push to %s main. Its branch %s is green merged into main; merge it as you.\n\n"+
			"Task: %s\nLink: %s\nCompare: https://github.com/%s/compare/main...%s\n\n```\n"+
			"git fetch origin main %s\ngit checkout -B main origin/main\ngit merge --no-ff origin/%s -m \"Merge task %s (%s)\" -m \"Factory-Run: %s\"\n"+
			"git push origin main\ngit push origin --delete %s\n```\n",
			name, task, r.Repo, r.Branch, summary(r.Task), c.runLink(Run{ID: task}), r.Repo, r.Branch, r.Branch, r.Branch, name, task, task, r.Branch)
		if err := c.JPow.API.Send(ctx, lead.Session, msg); sessionStatus(err) == 409 {
			return nil // busy: a later tick tells it
		} else if err != nil {
			return err
		}
		session = lead.Session
	}
	fmt.Fprintf(c.Out, "run %s: the bot may not push %s to main, handed it to %q\n", r.ID, r.Branch, session)
	return c.appendTask(ctx, r, runs, func(seq int) prEvent {
		return prEvent{Seq: seq, Time: c.now().UTC(), Type: evMergeHandoff, Branch: r.Branch, Head: head, Base: base, Reason: reason, Detail: session}
	})
}

// handedMerged records branch_merged once the lead merged a handed-off
// branch: it's gone, and its head is on main. Until then it does nothing.
func (c *Conductor) handedMerged(ctx context.Context, r Run, runs []Run, git func(...string) (string, error)) error {
	rows, err := c.App.eventRows(ctx, r.ID)
	if err != nil {
		return err
	}
	var h prEvent
	for _, row := range rows {
		if row.Type == evMergeHandoff {
			json.Unmarshal(row.Data, &h)
		}
	}
	if _, err := git("rev-parse", "--verify", "--quiet", "origin/"+r.Branch); err == nil || h.Head == "" {
		return nil // not merged yet
	}
	if _, err := git("merge-base", "--is-ancestor", h.Head, "origin/main"); err != nil {
		return nil // deleted, but not on main
	}
	// The merge is the first commit on main's first-parent line with the head in it.
	line, err := git("rev-list", "--first-parent", "--ancestry-path", "--reverse", h.Head+"..origin/main")
	if err != nil {
		return err
	}
	sha, _, _ := strings.Cut(line, "\n")
	sha = cmp.Or(sha, h.Head)
	fmt.Fprintf(c.Out, "run %s: %s was merged into main by hand as %.7s\n", r.ID, r.Branch, sha)
	return c.recordMerged(ctx, r, runs, sha, "merged by hand after the handoff")
}

// trailerLine is a commit message's Factory-Run trailer.
var trailerLine = regexp.MustCompile(`(?m)^Factory-Run: (\S+)\s*$`)

// trailers is each task with a Factory-Run trailer on repo's main, and the
// commit that lands it: the newest merge commit carrying it, else the newest
// commit. git is in a clone of repo; it's read once a tick.
func (c *Conductor) trailers(repo string, git func(...string) (string, error)) (map[string]string, error) {
	if found, ok := c.trailed[repo]; ok {
		return found, nil
	}
	out, err := git("log", "origin/main", "--format=%H %P%n%B%x00")
	if err != nil {
		return nil, err
	}
	found, merge := map[string]string{}, map[string]bool{}
	for _, entry := range strings.Split(out, "\x00") {
		top, body, _ := strings.Cut(strings.TrimSpace(entry), "\n")
		shas := strings.Fields(top)
		if len(shas) == 0 {
			continue
		}
		for _, m := range trailerLine.FindAllStringSubmatch(body, -1) {
			if id := m[1]; found[id] == "" || len(shas) > 2 && !merge[id] {
				found[id], merge[id] = shas[0], len(shas) > 2
			}
		}
	}
	if c.trailed == nil {
		c.trailed = map[string]map[string]string{}
	}
	c.trailed[repo] = found
	return found, nil
}

// handMerged records sha, a commit on main with r's Factory-Run trailer, as
// the merge of r's branch a person made, with no message, and deletes the
// branch if it's still there, all on main, and the bot may.
func (c *Conductor) handMerged(ctx context.Context, r Run, runs []Run, sha string, git func(...string) (string, error)) error {
	fmt.Fprintf(c.Out, "run %s: %s was merged into main by hand as %.7s\n", r.ID, r.Branch, sha)
	if err := c.appendTask(ctx, r, runs, func(seq int) prEvent {
		return prEvent{Seq: seq, Time: c.now().UTC(), Type: evBranchMerged, SHA: sha, Branch: r.Branch, By: "hand", Detail: "merged by hand: main has its Factory-Run trailer"}
	}); err != nil {
		return err
	}
	if head, err := git("rev-parse", "--verify", "--quiet", "origin/"+r.Branch); err == nil {
		if _, err := git("merge-base", "--is-ancestor", head, "origin/main"); err != nil {
			return nil // it has commits main doesn't: leave it
		}
		if _, err := git("push", "--quiet", "--force-with-lease="+r.Branch+":"+head, "origin", ":"+r.Branch); err != nil {
			fmt.Fprintf(c.Out, "run %s: merged by hand, but %v\n", r.ID, err)
		}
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
