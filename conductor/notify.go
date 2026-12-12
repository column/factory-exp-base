package conductor

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"
)

// The chief of staff runs only when the person messages it, so each tick
// messages it when something may need the person: a task waiting on them
// with no lead to take it, or that its lead left for them; a task that
// failed or ran out of turns; one that succeeded with a PR to merge; and
// what held the tick back. Only ticks do this, never the watcher, so two
// passes never race on what was sent.

// chiefRole is the chief of staff's role, as the app names it.
const chiefRole = "chief_of_staff"

// noticesDoc is the JSON document, in the chief's own notebook, that keeps
// the key of every item the chief was told about. It lives in the app, not
// in the state directory, because the box a tick runs on can change.
const noticesDoc = "conductor/notices"

// notice is one item that may need the person, with the key that dedupes
// it across ticks, and the PR a ready item is about.
type notice struct{ key, line, pr string }

// notices is the document's body: each item's key and when it was sent, or
// seeded when the chief was first told anything.
type notices struct {
	Sent map[string]time.Time `json:"sent"`
}

// notifyChief sends the chief of staff's session one message listing the
// items not sent before, and records them as sent once it went through. The
// first time, with no document yet, it records everything already there
// without sending, so a new chief or a fresh deploy isn't flooded. held is
// what held the tick back. Errors are only logged: a chief that is busy
// hears it all next tick.
func (c *Conductor) notifyChief(ctx context.Context, held error) {
	if !c.NotifyChief || c.JPow == nil {
		return
	}
	// Two ticks that overlap on this box would both send what's new before
	// either records it, so they take turns.
	unlock, err := c.lockFile(ctx, "notify.lock", tickWait)
	if err != nil {
		fmt.Fprintf(c.Out, "%s tell the chief of staff: %v\n", stamp(), err)
		return
	}
	defer unlock()
	if err := c.notify(ctx, held); err != nil {
		fmt.Fprintf(c.Out, "%s tell the chief of staff: %v\n", stamp(), err)
	}
}

func (c *Conductor) notify(ctx context.Context, held error) error {
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return fmt.Errorf("read agents: %w", err)
	}
	chief := c.chiefOf(agents)
	if chief == nil {
		return nil
	}
	items, err := c.notices(ctx, agents, held)
	if err != nil {
		return err
	}
	scope := fmt.Sprintf("agent:%d", chief.ID)
	list, err := c.App.Notes(ctx, scope)
	if se := (*StatusError)(nil); errors.As(err, &se) && se.Status == 404 {
		fmt.Fprintf(c.Out, "%s the app has no notebook yet, so the chief of staff isn't told anything\n", stamp())
		return nil
	}
	if err != nil {
		return fmt.Errorf("read the chief's notebook: %w", err)
	}
	doc, base := notices{Sent: map[string]time.Time{}}, 0
	if i := slices.IndexFunc(list, func(n Note) bool { return n.Name == noticesDoc }); i >= 0 {
		n, err := c.App.Note(ctx, list[i].ID)
		if err != nil {
			return fmt.Errorf("read %s: %w", noticesDoc, err)
		}
		if err := json.Unmarshal([]byte(n.Body), &doc); err != nil || doc.Sent == nil {
			return fmt.Errorf("%s in %s is not {\"sent\": {...}}: %v", noticesDoc, scope, err)
		}
		base = n.Version
	}
	now := time.Now().UTC()
	var fresh []notice
	sent := map[string]time.Time{} // the keys still current, so the document doesn't grow with every wait
	states := map[string]string{}  // each PR's state, asked of gh once a tick
	for _, it := range items {
		if at, ok := doc.Sent[it.key]; ok {
			sent[it.key] = at
		} else if base > 0 && it.pr != "" && c.prSettled(ctx, it.pr, states) {
			sent[it.key] = now // merged or closed already: settled, and never told
		} else {
			fresh = append(fresh, it)
			sent[it.key] = now
		}
	}
	if base > 0 && len(fresh) == 0 && len(sent) == len(doc.Sent) {
		return nil // nothing new, and nothing cleared
	}
	if len(fresh) > 0 && base > 0 {
		sctx, cancel := context.WithTimeout(ctx, sessionTimeout)
		err := c.JPow.API.Send(sctx, chief.Session, c.noticeMessage(fresh))
		cancel()
		if sessionStatus(err) == 409 {
			if status, serr := c.JPow.API.Status(ctx, chief.Session); serr == nil && status == sessionClosed {
				if c.closed == nil {
					c.closed = map[string]bool{}
				}
				c.closed[chief.Session] = true
			}
			return fmt.Errorf("its session %s is busy or closed; the %d new items wait for the next tick", chief.Session, len(fresh))
		}
		if err != nil {
			return fmt.Errorf("send %d new items: %w", len(fresh), err)
		}
	}
	b, _ := json.MarshalIndent(notices{Sent: sent}, "", "  ")
	if err := c.App.PutJSONNote(ctx, scope, noticesDoc, string(b), base); err != nil {
		return fmt.Errorf("record what was sent in %s: %w", noticesDoc, err)
	}
	switch {
	case base == 0:
		fmt.Fprintf(c.Out, "%s seeded %d items the chief of staff won't be told about\n", stamp(), len(sent))
	case len(fresh) > 0:
		fmt.Fprintf(c.Out, "%s told the chief of staff (agent %d) about %d new items\n", stamp(), chief.ID, len(fresh))
	}
	return nil
}

// chiefOf is the chief of staff to tell: the newest agent with its role and
// a session that hasn't closed.
func (c *Conductor) chiefOf(agents []Agent) *Agent {
	for i := len(agents) - 1; i >= 0; i-- {
		if a := agents[i]; a.Role == chiefRole && a.Session != "" && !c.closed[a.Session] {
			return &a
		}
	}
	return nil
}

// notices lists everything that may need the person now, in a stable
// order: runs as GET /api/runs lists them, then requests that couldn't
// apply, then what held the tick back.
func (c *Conductor) notices(ctx context.Context, agents []Agent, held error) ([]notice, error) {
	runs, err := c.App.Runs(ctx)
	if err != nil {
		return nil, fmt.Errorf("read runs: %w", err)
	}
	asks, err := c.App.Asks(ctx)
	if err != nil {
		return nil, fmt.Errorf("read asks: %w", err)
	}
	reqs, err := c.App.RecentRequests(ctx)
	if err != nil {
		return nil, fmt.Errorf("read requests: %w", err)
	}
	left := map[string]string{} // run/wait_seq a lead left for the person, with why
	for _, a := range asks {
		if a.LeftAt != nil {
			left[fmt.Sprintf("%s/%d", a.RunID, a.WaitSeq)] = a.Why
		}
	}
	person := c.person()
	var items []notice
	add := func(key, what string, run Run, link string) {
		line := fmt.Sprintf("%s: task %s (%s)", what, run.ID, summary(run.Task))
		if run.Effort != "" {
			line += ", project " + run.Effort
		}
		items = append(items, notice{key: key, line: line + ": " + link})
	}
	factory := c.factoryRepos()
	for _, r := range runs {
		at := ""
		if r.State != "" {
			at = " at " + r.State
		}
		switch r.Status {
		case "waiting":
			key := fmt.Sprintf("wait:%s:%d", r.ID, r.WaitSeq)
			if why, ok := left[fmt.Sprintf("%s/%d", r.ID, r.WaitSeq)]; ok {
				add(key, fmt.Sprintf("Its lead left a question%s for %s (%s)", at, person, summary(why)), r, c.runLink(r))
			} else if c.leadOf(agents, r.Effort) == nil {
				add(key, fmt.Sprintf("Waits on %s%s, with no lead to ask", person, at), r, c.runLink(r))
			}
		case "failed", "exhausted":
			what := "Failed"
			if r.Status == "exhausted" {
				what = "Ran out of turns"
			}
			if r.Reason != "" {
				what += " (" + summary(r.Reason) + ")"
			}
			add("failed:"+r.ID, what, r, c.runLink(r))
		case "succeeded":
			if r.PR != "" {
				what := "Approved, with a PR for " + person + " to review"
				if factory[prRepo(r.PR)] {
					what = "Approved, with a PR for the chief of staff to merge"
				}
				add("ready:"+r.ID+":"+r.PR, what, r, r.PR)
				items[len(items)-1].pr = r.PR
			}
		}
	}
	for i := len(reqs) - 1; i >= 0; i-- {
		if q := reqs[i]; q.AppliedAt != nil && q.Error != "" {
			line := fmt.Sprintf("A %s request couldn't apply (%s)", q.Kind, summary(q.Error))
			if q.RunID != "" {
				line += ": " + c.runLink(Run{ID: q.RunID})
			}
			items = append(items, notice{key: fmt.Sprintf("request:%d", q.ID), line: line})
		}
	}
	for _, msg := range heldBack(held) {
		h := sha256.Sum256([]byte(msg))
		items = append(items, notice{key: "tick:" + hex.EncodeToString(h[:6]), line: "The tick is held back: " + summary(msg)})
	}
	return items, nil
}

// prSettled is whether gh says pr already merged or closed, asked once a
// tick through states. Without gh, or when gh fails, the item stays.
func (c *Conductor) prSettled(ctx context.Context, pr string, states map[string]string) bool {
	state, ok := states[pr]
	if !ok && c.GH != nil {
		out, stderr, err := c.GH(ctx, nil, "gh", "pr", "view", pr, "--json", "state,isDraft")
		var v struct {
			State string `json:"state"`
		}
		if err == nil {
			err = json.Unmarshal(out, &v)
		}
		if err != nil {
			fmt.Fprintf(c.Out, "%s gh pr view %s: %v: %s; the chief of staff is told of it\n", stamp(), pr, err, strings.TrimSpace(string(stderr)))
		}
		state, states[pr] = v.State, v.State
	}
	return state == "MERGED" || state == "CLOSED"
}

// factoryRepos is the factory's own repos, owner/name: the person's repo
// and its engine. Their PRs are the chief of staff's to merge.
func (c *Conductor) factoryRepos() map[string]bool {
	repos := map[string]bool{}
	if r, err := originRepo(c.Repo); err == nil {
		repos[r] = true
	}
	if cfg, err := LoadConfig(c.Repo); err == nil && cfg.EngineRepo != "" {
		repos[cfg.EngineRepo] = true
	}
	return repos
}

// prRepo is the owner/name of a GitHub PR's URL, or "".
func prRepo(pr string) string {
	rest, ok := strings.CutPrefix(pr, "https://github.com/")
	if !ok {
		return ""
	}
	if parts := strings.Split(rest, "/"); len(parts) >= 3 && parts[2] == "pull" {
		return parts[0] + "/" + parts[1]
	}
	return ""
}

// heldBack splits what held the tick back into its reasons.
func heldBack(err error) []string {
	if err == nil {
		return nil
	}
	if j, ok := err.(interface{ Unwrap() []error }); ok {
		var out []string
		for _, e := range j.Unwrap() {
			out = append(out, heldBack(e)...)
		}
		return out
	}
	return []string{err.Error()}
}

// noticeMessage is the chief's message: one line per new item.
func (c *Conductor) noticeMessage(items []notice) string {
	var b strings.Builder
	person := c.person()
	fmt.Fprintf(&b, "factory-notice: %d new\n\n", len(items))
	fmt.Fprintf(&b, "From the conductor: these changed since its last message and may need %s. Tell %s only what needs them.\n\n", person, person)
	for _, it := range items {
		fmt.Fprintf(&b, "- %s\n", it.line)
	}
	return b.String()
}

// runLink is a run's page in the factory app.
func (c *Conductor) runLink(r Run) string {
	return "https://internalapps.column.com/" + url.PathEscape(c.appName()) + "/?run=" + url.QueryEscape(r.ID)
}

// summary is text cut to one short line.
func summary(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > 100 {
		s = string(r[:99]) + "…"
	}
	return s
}
