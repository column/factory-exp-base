package conductor

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// SlackDM is how the chief of staff's messages look in the person's JPow
// DM, which registering its session allows.
type SlackDM struct {
	Username  string `json:"username,omitempty"`
	IconEmoji string `json:"icon_emoji,omitempty"`
	Header    string `json:"header,omitempty"`
}

// chiefDM is the chief of staff's registration, its header linking the app.
func (c *Conductor) chiefDM() SlackDM {
	return SlackDM{
		Username:  "Factory · Chief of staff",
		IconEmoji: ":factory:",
		Header:    "From your factory: https://internalapps.column.com/" + c.appName() + "/",
	}
}

// RegisterSlackDM lets the session DM its owner, the person, in place of
// any session they registered before. Only the session's own requestor may.
func (s Sessions) RegisterSlackDM(ctx context.Context, id string, dm SlackDM) error {
	return s.call(ctx, "PUT", "/"+url.PathEscape(id)+"/slack-dm", dm, nil)
}

// UnregisterSlackDM removes the person's registration if it names the session.
func (s Sessions) UnregisterSlackDM(ctx context.Context, id string) error {
	return s.call(ctx, "DELETE", "/"+url.PathEscape(id)+"/slack-dm", nil, nil)
}

// slackDMFile holds the chief's session that was last registered, so a pass
// registers it once, and again only when the chief's session changes.
func (c *Conductor) slackDMFile() string { return filepath.Join(c.State, "slack-dm") }

// registerChief registers the chief of staff's session for Slack DMs when
// factory.yaml's slack_dm is on; leads and workers are never registered.
// When it is off, a registration an earlier pass made is removed. A Sessions
// API without the route (404 or 405) is reported in the log and tried again
// on a later pass, without failing this one.
func (c *Conductor) registerChief(ctx context.Context) error {
	if c.JPow == nil {
		return nil
	}
	done, _ := os.ReadFile(c.slackDMFile())
	registered := strings.TrimSpace(string(done))
	if !c.SlackDM {
		if registered == "" {
			return nil
		}
		// A 404 is a registration already gone; a 405, a route taken away,
		// which a later tick tries again.
		err := c.JPow.API.UnregisterSlackDM(ctx, registered)
		if s := sessionStatus(err); s == 405 {
			fmt.Fprintf(c.Out, "%s slack DM: the Sessions API can't unregister %s now (HTTP 405); trying again later\n", stamp(), registered)
			return nil
		} else if err != nil && s != 404 {
			return fmt.Errorf("unregister the chief of staff's Slack DM: %w", err)
		}
		fmt.Fprintf(c.Out, "%s slack DM: unregistered the chief of staff's session %s\n", stamp(), registered)
		return os.Remove(c.slackDMFile())
	}
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return fmt.Errorf("read agents: %w", err)
	}
	chief := "" // the newest chief's session, as the app shows it
	for _, a := range agents {
		if a.Role == chiefRole {
			chief = a.Session
		}
	}
	if chief == "" || chief == registered {
		return nil
	}
	err = c.JPow.API.RegisterSlackDM(ctx, chief, c.chiefDM())
	if s := sessionStatus(err); s == 404 || s == 405 {
		fmt.Fprintf(c.Out, "%s slack DM: the Sessions API can't register %s yet (HTTP %d); trying again later\n", stamp(), chief, s)
		return nil
	}
	if err != nil {
		return fmt.Errorf("register the chief of staff's Slack DM: %w", err)
	}
	if err := os.MkdirAll(c.State, 0o755); err != nil {
		return err
	}
	fmt.Fprintf(c.Out, "%s slack DM: registered the chief of staff's session %s\n", stamp(), chief)
	return os.WriteFile(c.slackDMFile(), []byte(chief+"\n"), 0o644)
}

// chiefRole is the chief of staff's role, one per person.
const chiefRole = "chief_of_staff"
