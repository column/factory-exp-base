package conductor

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

// The chief of staff runs only when the person messages it, so each tick
// messages it when something needs its judgment: a task waiting on the
// person with no lead to take it, or that its lead left for them; a task
// that succeeded with a PR for the person, or for the chief while
// auto-merge is off, once the PR is open, mergeable, green and has no
// unresolved threads; a PR auto-merge refused; and what held the tick back,
// once per error text. Task ends, merges, infra retries and conflicts are
// the conductor's or the leads' (automerge.go, retry.go, leads.go). Only
// ticks do this, never the watcher, so two passes never race on what was
// sent.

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
// the zero time when it was seeded as the chief was first told anything.
type notices struct {
	Sent  map[string]time.Time `json:"sent"`
	Wake  time.Time            `json:"wake,omitzero"`   // the chief's last message from the conductor
	Day   string               `json:"day,omitempty"`   // the Pacific day Wakes counts
	Wakes int                  `json:"wakes,omitempty"` // messages that day, for chief_wake_cap
	Busy  int                  `json:"busy,omitempty"`  // sends refused (409) since Wake
	Auto  int                  `json:"auto,omitempty"`  // PRs auto-merge merged since Wake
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
	scope := fmt.Sprintf("agent:%d", chief.ID)
	list, err := c.App.Notes(ctx, scope)
	if se := (*StatusError)(nil); errors.As(err, &se) && se.Status == 404 {
		fmt.Fprintf(c.Out, "%s the app has no notebook yet, so the chief of staff isn't told anything\n", stamp())
		return nil
	}
	if err != nil {
		return fmt.Errorf("read the chief's notebook: %w", err)
	}
	runs, err := c.App.Runs(ctx)
	if err != nil {
		return fmt.Errorf("read runs: %w", err)
	}
	items, err := c.notices(ctx, agents, runs, held)
	if err != nil {
		return err
	}
	items = append(append(items, c.stallItems(ctx, runs)...), c.refused...)
	// The new sources never hold back the notices: their failures are logged.
	docs, err := c.openDocs(ctx)
	if err != nil {
		fmt.Fprintf(c.Out, "%s tell the chief of staff about open docs: %v\n", stamp(), err)
	}
	items = append(items, docs...)
	leads := c.leads(ctx, agents)
	doc, base, old := notices{Sent: map[string]time.Time{}}, 0, ""
	for _, n := range list {
		if n.Name != noticesDoc && n.Name != chiefQueueDoc {
			continue
		}
		full, err := c.App.Note(ctx, n.ID)
		if err != nil && n.Name == chiefQueueDoc {
			fmt.Fprintf(c.Out, "%s read %s: %v\n", stamp(), n.Name, err)
			continue
		}
		if err != nil {
			return fmt.Errorf("read %s: %w", n.Name, err)
		}
		if n.Name == chiefQueueDoc {
			q, err := queueItems(full.Body, leads)
			if err != nil {
				fmt.Fprintf(c.Out, "%s %s in %s: %v\n", stamp(), chiefQueueDoc, scope, err)
			}
			items = append(items, q...)
			continue
		}
		if err := json.Unmarshal([]byte(full.Body), &doc); err != nil || doc.Sent == nil {
			return fmt.Errorf("%s in %s is not {\"sent\": {...}}: %v", noticesDoc, scope, err)
		}
		base = full.Version
		b, _ := json.Marshal(doc)
		old = string(b)
	}
	now := c.now().UTC()
	if day := now.In(pacific).Format(time.DateOnly); doc.Day != day {
		doc.Day, doc.Wakes = day, 0
	}
	if doc.Wake.IsZero() {
		doc.Wake = now // seeded, or written before wakes were kept
	}
	atCap := doc.Wakes >= c.Config.wakeCap()
	doc.Auto, c.merged = doc.Auto+c.merged, 0
	var fresh []notice
	kept := map[string]time.Time{}   // the keys still current, so the document doesn't grow with every wait
	states := map[string]*prStatus{} // each PR's state, asked of gh once a tick
	pending := false                 // whether a judgment item the chief wasn't told of waits on it
	var unseen []string
	for _, it := range items {
		if at, ok := doc.Sent[it.key]; ok {
			kept[it.key] = at
			// Told and unchanged, it never keeps the digest going; seeded
			// (sent at the zero time), it was never told.
			if judgment(it) && at.IsZero() {
				pending, unseen = true, append(unseen, it.key)
			}
		} else if base > 0 && it.pr != "" && c.prSettled(ctx, it.pr, states) {
			kept[it.key] = now // merged or closed already: settled, and never told
		} else if base > 0 && it.pr != "" && !c.prReady(ctx, it.pr, states) {
			// Not green, conflict-free and answered yet: told once it is.
		} else {
			pending = pending || judgment(it)
			if base == 0 || !atCap || capExempt(it) {
				fresh = append(fresh, it) // at the cap, the rest wait for tomorrow
			}
		}
	}
	recovered := false
	for k, at := range doc.Sent {
		if stallOpen(runs, k) || held != nil && strings.HasPrefix(k, "tick:") {
			kept[k] = at // a stall is told once per turn, and a hold once until the tick is clear
		}
		recovered = recovered || held == nil && strings.HasPrefix(k, "tick:")
	}
	if recovered && base > 0 {
		fresh = append(fresh, notice{key: "recovered", line: "Recovered: the tick is no longer held back"})
	}
	msg, digested := "", false
	quiet := now.Sub(doc.Wake)
	switch every := c.Config.heartbeat(now); {
	case base == 0:
	case len(fresh) > 0:
		msg = c.noticeMessage(fresh)
	case pending && !atCap && every > 0 && quiet >= every && !(night(now) && !slices.ContainsFunc(runs, func(r Run) bool { return r.Status == "running" || r.Status == "waiting" })):
		// A digest only while a judgment item it wasn't told of waits on
		// the chief, when no event goes, and never overnight with nothing
		// to report.
		msg, digested = c.digest(ctx, runs, leads, docs, quiet, states), true
	}
	if msg != "" {
		msg += c.sinceLines(ctx, doc, runs)
		sctx, cancel := context.WithTimeout(ctx, sessionTimeout)
		err := c.JPow.API.Send(sctx, chief.Session, msg)
		cancel()
		if sessionStatus(err) == 409 {
			if status, serr := c.JPow.API.Status(ctx, chief.Session); serr == nil && status == sessionClosed {
				if c.closed == nil {
					c.closed = map[string]bool{}
				}
				c.closed[chief.Session] = true
			}
			// Never interrupt: the items wait, and the next tick folds them into one message.
			doc.Busy++
			doc.Sent = kept
			err := fmt.Errorf("its session %s is busy or closed; the %d new items wait for the next tick", chief.Session, len(fresh))
			return errors.Join(err, c.putNotices(ctx, scope, doc, base))
		}
		if err != nil {
			return fmt.Errorf("send %d new items: %w", len(fresh), err)
		}
		doc.Wake, doc.Wakes, doc.Busy, doc.Auto = now, doc.Wakes+1, 0, 0
		for _, k := range unseen {
			if digested {
				kept[k] = now // told now, by the digest
			}
		}
	}
	for _, it := range fresh {
		if kept[it.key] = now; base == 0 {
			kept[it.key] = time.Time{} // seeded: recorded, never told
		}
	}
	doc.Sent = kept
	if b, _ := json.Marshal(doc); string(b) == old {
		return nil // nothing new, and nothing cleared
	}
	if err := c.putNotices(ctx, scope, doc, base); err != nil {
		return err
	}
	switch {
	case base == 0:
		fmt.Fprintf(c.Out, "%s seeded %d items the chief of staff won't be told about\n", stamp(), len(kept))
	case len(fresh) > 0:
		fmt.Fprintf(c.Out, "%s told the chief of staff (agent %d) about %d new items\n", stamp(), chief.ID, len(fresh))
	case msg != "":
		fmt.Fprintf(c.Out, "%s sent the chief of staff (agent %d) a digest\n", stamp(), chief.ID)
	}
	return nil
}

// putNotices writes the notices document on top of version base.
func (c *Conductor) putNotices(ctx context.Context, scope string, doc notices, base int) error {
	b, _ := json.MarshalIndent(doc, "", "  ")
	if err := c.App.PutJSONNote(ctx, scope, noticesDoc, string(b), base); err != nil {
		return fmt.Errorf("record what was sent in %s: %w", noticesDoc, err)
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

// notices lists what may need the person now, in a stable order: runs as
// GET /api/runs lists them, then what held the tick back.
func (c *Conductor) notices(ctx context.Context, agents []Agent, runs []Run, held error) ([]notice, error) {
	asks, err := c.App.Asks(ctx)
	if err != nil {
		return nil, fmt.Errorf("read asks: %w", err)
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
		items = append(items, notice{key: key, line: taskLine(what, run, link)})
	}
	factory := c.factoryRepos()
	for _, r := range runs {
		at := ""
		if r.State != "" {
			at = " at " + r.State
		}
		switch r.Status {
		case "waiting":
			if c.infraPending(r) {
				break // the conductor retries it (retry.go)
			}
			key := fmt.Sprintf("wait:%s:%d", r.ID, r.WaitSeq)
			if why, ok := left[fmt.Sprintf("%s/%d", r.ID, r.WaitSeq)]; ok {
				add(key, fmt.Sprintf("Its lead left a question%s for %s (%s)", at, person, summary(why)), r, c.runLink(r))
			} else if c.leadOf(agents, c.project(r)) == nil {
				add(key, fmt.Sprintf("Waits on %s%s, with no lead to ask", person, at), r, c.runLink(r))
			}
		case "succeeded":
			if r.PR != "" && !(c.Config.AutoMerge == "on" && slices.Contains(c.Config.VibeRepos, prRepo(r.PR))) {
				what := "Approved, with a PR for " + person + " to review"
				if factory[prRepo(r.PR)] {
					what = "Approved, with a PR for the chief of staff to merge"
				}
				if r.State == "awaiting-merge" {
					what = "Reviewbot-approved, ready for " + person + " to merge"
				}
				add("ready:"+r.ID+":"+r.PR, what, r, r.PR)
				items[len(items)-1].pr = r.PR
			}
		}
	}
	for _, msg := range heldBack(held) {
		// Keyed on the error without its commits, times and versions, so
		// an unchanged error isn't told again when main moves.
		h := sha256.Sum256([]byte(volatile.ReplaceAllString(msg, "")))
		items = append(items, notice{key: "tick:" + hex.EncodeToString(h[:6]), line: "The tick is held back: " + summary(msg)})
	}
	return items, nil
}

// prOf reads a PR's state and readiness through gh, once a tick through
// states. It is nil without gh, or when gh fails.
func (c *Conductor) prOf(ctx context.Context, pr string, states map[string]*prStatus) *prStatus {
	v, ok := states[pr]
	if !ok && c.GH != nil {
		var p ghPR
		out, stderr, err := c.GH(ctx, nil, "gh", "pr", "view", pr, "--json", "state,mergeable,statusCheckRollup")
		if err == nil {
			err = json.Unmarshal(out, &p)
		}
		if err == nil {
			v = &prStatus{State: p.State}
			if p.State == "OPEN" {
				v.gate, err = c.gate(ctx, pr, p)
			}
		}
		if err != nil {
			fmt.Fprintf(c.Out, "%s gh pr view %s: %v: %s\n", stamp(), pr, err, strings.TrimSpace(string(stderr)))
			v = nil
		}
		states[pr] = v
	}
	return v
}

// prStatus is a PR's state, and its readiness while it is open.
type prStatus struct {
	State string
	gate  PRGate
}

// prSettled is whether gh says pr already merged or closed. Without gh, or
// when gh fails, the item stays.
func (c *Conductor) prSettled(ctx context.Context, pr string, states map[string]*prStatus) bool {
	v := c.prOf(ctx, pr, states)
	return v != nil && (v.State == "MERGED" || v.State == "CLOSED")
}

// prReady is whether pr may be told as ready: open, mergeable, every check
// green and no unresolved review thread. When gh fails it isn't; without gh
// there is nothing to ask, and it is.
func (c *Conductor) prReady(ctx context.Context, pr string, states map[string]*prStatus) bool {
	v := c.prOf(ctx, pr, states)
	return c.GH == nil || v != nil && v.State == "OPEN" && v.gate.ready()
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

// volatile is what changes in a hold's text when its cause doesn't.
var volatile = regexp.MustCompile(`\b[0-9a-f]{7,40}\b|\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)?|\bv\d+\b`)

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
