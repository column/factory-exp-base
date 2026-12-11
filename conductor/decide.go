package conductor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// errLeadBusy keeps a decide request pending: its lead is in a turn, or
// still starting, and hears the decision on a later pass.
var errLeadBusy = errors.New("the lead is busy")

// errSessions keeps a request pending when the sessions API failed: the
// doc is decided already, so the lead must still hear it.
var errSessions = errors.New("sessions API")

// decide applies a decide request: the person settled one of a lead's
// decision docs in the app, which marked it decided, and the conductor
// tells the project's lead what they chose and why, the way it puts leads
// their asks. The message starts with a marker, so applying the request
// again after a crash doesn't send it twice.
func (c *Conductor) decide(ctx context.Context, req Request) error {
	var d struct {
		Project     string
		NoteID      int64 `json:"note_id"`
		NoteVersion int   `json:"note_version"`
		Choice      string
		Note        string
	}
	if err := json.Unmarshal(req.Data, &d); err != nil {
		return fmt.Errorf("bad data: %w", err)
	}
	if d.Project == "" || d.NoteID < 1 || d.Choice == "" {
		return errors.New("a decision names its project, its doc and the choice")
	}
	if c.JPow == nil {
		return errors.New("decisions go to leads' JPow sessions, which dev mode has none of")
	}
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return err
	}
	lead := c.leadOf(agents, d.Project)
	if lead == nil {
		if slices.ContainsFunc(agents, func(a Agent) bool {
			return a.Role == "lead" && a.Project != nil && a.Project.Name == d.Project && a.Session == ""
		}) {
			return errLeadBusy // its lead is starting: tell it once it has a session
		}
		return fmt.Errorf("project %q has no lead with a session to tell", d.Project)
	}
	api := c.JPow.API
	sctx, cancel := context.WithTimeout(ctx, sessionTimeout)
	defer cancel()
	marker := fmt.Sprintf("factory-decision: %d/%d", d.NoteID, d.NoteVersion)
	recent, _, err := api.Before(sctx, lead.Session, "")
	if err != nil {
		return fmt.Errorf("%w: read the lead's session: %w", errSessions, err)
	}
	if slices.ContainsFunc(recent, func(ev SessionEvent) bool {
		return ev.Type == "user_message_chunk" && strings.Contains(ev.Text, marker)
	}) {
		return nil // sent by an earlier pass
	}
	err = api.Send(sctx, lead.Session, c.decision(marker, d.Project, d.NoteID, d.Choice, d.Note))
	if sessionStatus(err) == 409 {
		if status, serr := api.Status(sctx, lead.Session); serr == nil && status == sessionClosed {
			if c.closed == nil {
				c.closed = map[string]bool{}
			}
			// A later pass tells a newer lead, or fails for want of one.
			c.closed[lead.Session] = true
		}
		return errLeadBusy
	}
	if err != nil {
		return fmt.Errorf("%w: tell the lead: %w", errSessions, err)
	}
	fmt.Fprintf(c.Out, "request %d: told the lead of %s (agent %d) the decision on doc %d: %s\n", req.ID, d.Project, lead.ID, d.NoteID, d.Choice)
	return nil
}

// decision is what a lead is told when the person decides one of its
// decision docs: the choice and their note, as the answer to act on.
func (c *Conductor) decision(marker, project string, noteID int64, choice, note string) string {
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }
	person := c.person()
	p("%s\n\n", marker)
	p("%s decided your decision doc %d in project %s. This is the answer: act on it.\n\n", person, noteID, project)
	p("- Choice: %s\n", choice)
	if note = strings.TrimSpace(note); note != "" {
		p("- Note from %s:\n\n%s\n", person, note)
	}
	p("\nThe doc now says `status: decided` and `choice: %s`. Read it with:\n\n", choice)
	p("```sh\ninternalappsproxy-client --app %s /api/notebook/%d\n```\n", c.appName(), noteID)
	return b.String()
}
