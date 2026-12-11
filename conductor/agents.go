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

	"factory/loops/provider"
)

// rolePattern is a role's name, the base name of agents/<role>.md in the
// person's repo. The app checks it the same way.
var rolePattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,63}$`)

// roles lists the agent roles in the person's repo, sorted.
func (c *Conductor) roles() []string {
	paths, _ := filepath.Glob(filepath.Join(c.Repo, "agents", "*.md"))
	roles := []string{}
	for _, p := range paths {
		if name := strings.TrimSuffix(filepath.Base(p), ".md"); rolePattern.MatchString(name) {
			roles = append(roles, name)
		}
	}
	slices.Sort(roles)
	return roles
}

// createAgent applies a create_agent request: it creates the agent's JPow
// session as the person, records it in the app, and sends it its role's
// prompt, its project's brief and the person's first message. Each step
// checks whether an earlier pass did it, so applying the request again
// repeats nothing, short of a crash between creating the session and
// recording it.
func (c *Conductor) createAgent(ctx context.Context, req Request) error {
	var d struct {
		AgentID int64 `json:"agent_id"`
		Message string
	}
	if err := json.Unmarshal(req.Data, &d); err != nil {
		return fmt.Errorf("bad data: %w", err)
	}
	if c.JPow == nil {
		return errors.New("agents need JPow sessions, which dev mode has none of")
	}
	agents, err := c.App.Agents(ctx)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(agents, func(a Agent) bool { return a.ID == d.AgentID })
	if i < 0 {
		return fmt.Errorf("no agent %d", d.AgentID)
	}
	a := agents[i]
	prompt, err := os.ReadFile(filepath.Join(c.Repo, "agents", a.Role+".md"))
	if !rolePattern.MatchString(a.Role) || err != nil {
		return fmt.Errorf("no role %q in agents/ of the person's repo", a.Role)
	}
	api := c.JPow.API
	sctx, cancel := context.WithTimeout(ctx, sessionTimeout)
	defer cancel()
	if a.Session == "" {
		if a.Session, err = api.Create(sctx, provider.AgentConfig{}); err != nil {
			return fmt.Errorf("create the agent's session: %w", err)
		}
		if err := c.App.SetAgentSession(ctx, a.ID, a.Session); err != nil {
			return err
		}
		fmt.Fprintf(c.Out, "request %d: agent %d (%s) is session %s\n", req.ID, a.ID, a.Role, a.Session)
	}
	events, _, err := api.Events(sctx, a.Session, "")
	if err != nil {
		return err
	}
	if slices.ContainsFunc(events, func(ev SessionEvent) bool { return ev.Type == "user_message_chunk" }) {
		return nil // sent by an earlier pass
	}
	if err := api.Send(sctx, a.Session, c.agentIntro(a, string(prompt), d.Message)); err != nil {
		return fmt.Errorf("send the agent its first message: %w", err)
	}
	return nil
}

// agentIntro is an agent's first message: its role's prompt, with {person}
// and {workflows} (the recipes in the person's repo and what each is for)
// filled in, its project, and what the person said.
func (c *Conductor) agentIntro(a Agent, prompt, message string) string {
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }
	prompt = strings.ReplaceAll(strings.TrimSpace(prompt), "{person}", c.person())
	p("%s\n\n", strings.ReplaceAll(prompt, "{workflows}", c.workflowList()))
	if pr := a.Project; pr != nil {
		p("## Your project: %s\n\n", pr.Name)
		if pr.Brief != "" {
			p("%s\n\n", strings.TrimSpace(pr.Brief))
		}
		if pr.Repo != "" {
			p("Its tasks work in https://github.com/%s.\n\n", pr.Repo)
		}
	}
	p("You are agent %d in the factory app, `%s`.\n\n", a.ID, c.appName())
	if message = strings.TrimSpace(message); message != "" {
		p("## From %s\n\n%s\n", c.person(), message)
	}
	return b.String()
}

func (c *Conductor) person() string {
	if c.JPow != nil && c.JPow.Person != "" {
		return c.JPow.Person
	}
	return "the person you work for"
}

func (c *Conductor) appName() string {
	if c.AppName != "" {
		return c.AppName
	}
	return "factory-exp"
}

// workflowList lists the recipes in the person's repo, one line each with
// what it is for.
func (c *Conductor) workflowList() string {
	_, infos, _ := c.recipes()
	var b strings.Builder
	for _, info := range infos {
		desc := strings.Join(strings.Fields(info.Description), " ")
		if desc == "" {
			desc = "(no description)"
		}
		fmt.Fprintf(&b, "- `%s`: %s\n", info.Name, desc)
	}
	return strings.TrimSpace(b.String())
}
