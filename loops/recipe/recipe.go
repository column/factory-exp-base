// Package recipe loads and validates loop recipes: roles, states and the
// transitions between them.
package recipe

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// Human is the built-in actor that pauses a run until a person answers.
const Human = "human"

// Implicit outcomes every state can end in. They go to the escalate state.
const (
	Stuck = "stuck"
	Error = "error"
)

type Recipe struct {
	Name        string           `yaml:"name"`
	Description string           `yaml:"description"` // what the recipe is for, for whoever picks one
	Roles       map[string]Role  `yaml:"roles"`
	Start       string           `yaml:"start"`
	Escalate    string           `yaml:"escalate"`
	MaxTurns    int              `yaml:"max_turns"`
	States      map[string]State `yaml:"states"`

	// Dir is the directory the recipe was loaded from; role prompts are
	// relative to it.
	Dir string `yaml:"-"`
}

type Role struct {
	Prompt   string `yaml:"prompt"`
	Provider string `yaml:"provider"`
	Access   string `yaml:"access"` // read (default) or write
	Resume   bool   `yaml:"resume"`

	// The session's agent config, for the jpow provider. Each is optional:
	// one left out takes the platform's default.
	Agent         string  `yaml:"agent"`          // claude-code or codex
	Model         *string `yaml:"model"`          // such as claude-fable-5-1
	Effort        string  `yaml:"effort"`         // the agent's effort level
	ModelProvider string  `yaml:"model_provider"` // openai, openrouter, fireworks or baseten
	Fast          *bool   `yaml:"fast"`

	// PromptText is the content of the Prompt file.
	PromptText string `yaml:"-"`
}

type State struct {
	Actor   string            `yaml:"actor"`
	Run     string            `yaml:"run"`
	Final   string            `yaml:"final"`
	Next    string            `yaml:"next"`
	On      map[string]string `yaml:"on"`
	Max     int               `yaml:"max"`
	Timeout time.Duration     `yaml:"timeout"`
	Once    bool              `yaml:"once"`
}

// IsHuman reports whether the state waits on a person.
func (s State) IsHuman() bool { return s.Actor == Human }

// Outcomes lists the outcomes a turn in this state may report, sorted,
// without the implicit stuck and error.
func (s State) Outcomes() []string {
	if s.Next != "" {
		if s.Run != "" {
			return []string{"ok"}
		}
		return []string{"done"}
	}
	out := make([]string, 0, len(s.On))
	for k := range s.On {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Target returns the state an outcome leads to, if the state lists it.
func (s State) Target(outcome string) (string, bool) {
	if s.Next != "" {
		return s.Next, slices.Contains(s.Outcomes(), outcome)
	}
	t, ok := s.On[outcome]
	return t, ok
}

var finals = []string{"succeeded", "cancelled", "failed"}

// Load reads, parses and validates a recipe file and its role prompts.
func Load(path string) (*Recipe, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	var r Recipe
	if err := dec.Decode(&r); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	r.Dir = filepath.Dir(path)
	if err := r.validate(); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	for name, role := range r.Roles {
		text, err := os.ReadFile(filepath.Join(r.Dir, role.Prompt))
		if err != nil {
			return nil, fmt.Errorf("%s: role %s: %w", path, name, err)
		}
		role.PromptText = string(text)
		r.Roles[name] = role
	}
	return &r, nil
}

func (r *Recipe) validate() error {
	if len(r.States) == 0 {
		return fmt.Errorf("no states")
	}
	if _, ok := r.States[r.Start]; !ok {
		return fmt.Errorf("start %q is not a state", r.Start)
	}
	if r.Escalate != "" {
		s, ok := r.States[r.Escalate]
		if !ok {
			return fmt.Errorf("escalate %q is not a state", r.Escalate)
		}
		// Escalation must stop the loop: a person decides, or the run ends
		// without claiming success.
		if !s.IsHuman() && (s.Final == "" || s.Final == "succeeded") {
			return fmt.Errorf("escalate %q must be a human state or a final state other than succeeded", r.Escalate)
		}
	}
	if r.MaxTurns <= 0 {
		return fmt.Errorf("max_turns must be set")
	}
	for name, role := range r.Roles {
		if name == Human {
			return fmt.Errorf("role %q is reserved", name)
		}
		if role.Provider == "" {
			return fmt.Errorf("role %s: no provider", name)
		}
		if role.Prompt == "" || !filepath.IsLocal(role.Prompt) {
			return fmt.Errorf("role %s: prompt must be a file next to the recipe", name)
		}
		if err := role.validateConfig(); err != nil {
			return fmt.Errorf("role %s: %w", name, err)
		}
		switch role.Access {
		case "":
			role.Access = "read"
			r.Roles[name] = role
		case "read", "write":
		default:
			return fmt.Errorf("role %s: access must be read or write", name)
		}
	}
	for name, s := range r.States {
		if err := r.validateState(s); err != nil {
			return fmt.Errorf("state %s: %w", name, err)
		}
	}
	return r.checkCycles()
}

var (
	agents         = []string{"claude-code", "codex"}
	modelProviders = []string{"openai", "openrouter", "fireworks", "baseten"}
)

// validateConfig checks a role's agent config, so a typo fails `conductor
// check` rather than a session.
func (role Role) validateConfig() error {
	model := ""
	if role.Model != nil {
		model = strings.TrimSpace(*role.Model)
		if model == "" {
			return fmt.Errorf("model is empty")
		}
	}
	set := role.Agent != "" || role.Model != nil || role.Effort != "" || role.ModelProvider != "" || role.Fast != nil
	if set && role.Provider != "jpow" {
		return fmt.Errorf("agent, model, effort, model_provider and fast need provider jpow")
	}
	if role.Agent != "" && !slices.Contains(agents, role.Agent) {
		return fmt.Errorf("agent must be one of %v", agents)
	}
	if role.ModelProvider != "" && !slices.Contains(modelProviders, role.ModelProvider) {
		return fmt.Errorf("model_provider must be one of %v", modelProviders)
	}
	switch {
	case role.Agent == "codex" && strings.HasPrefix(model, "claude-"):
		return fmt.Errorf("agent codex can't run model %s", model)
	case role.Agent == "claude-code" && strings.HasPrefix(model, "gpt-"):
		return fmt.Errorf("agent claude-code can't run model %s", model)
	case role.Agent == "claude-code" && role.ModelProvider == "openrouter":
		return fmt.Errorf("agent claude-code can't use model_provider openrouter")
	}
	return nil
}

func (r *Recipe) validateState(s State) error {
	forms := 0
	for _, f := range []string{s.Actor, s.Run, s.Final} {
		if f != "" {
			forms++
		}
	}
	if forms != 1 {
		return fmt.Errorf("needs exactly one of actor, run or final")
	}
	if s.Max < 0 || s.Timeout < 0 {
		return fmt.Errorf("max and timeout must not be negative")
	}
	if s.Final != "" {
		if !slices.Contains(finals, s.Final) {
			return fmt.Errorf("final must be one of %v", finals)
		}
		if s.Next != "" || s.On != nil || s.Max != 0 || s.Timeout != 0 || s.Once {
			return fmt.Errorf("a final state takes no other fields")
		}
		return nil
	}
	if s.Actor != "" && !s.IsHuman() {
		if _, ok := r.Roles[s.Actor]; !ok {
			return fmt.Errorf("actor %q is not a role", s.Actor)
		}
	}
	if (s.Next == "") == (s.On == nil) {
		return fmt.Errorf("needs exactly one of next or on")
	}
	if s.IsHuman() && s.Next != "" {
		return fmt.Errorf("a human state needs on, not next")
	}
	if s.Next != "" {
		if _, ok := r.States[s.Next]; !ok {
			return fmt.Errorf("next %q is not a state", s.Next)
		}
	}
	if s.On != nil && len(s.On) == 0 {
		return fmt.Errorf("on lists no outcomes")
	}
	for outcome, target := range s.On {
		if outcome == Stuck || outcome == Error {
			return fmt.Errorf("outcome %q is implicit and goes to escalate", outcome)
		}
		if _, ok := r.States[target]; !ok {
			return fmt.Errorf("on %s: %q is not a state", outcome, target)
		}
	}
	return nil
}

// checkCycles rejects any cycle of explicit transitions that has no state
// with a max on it. Human states break cycles, since a person decides each
// pass, and so do the implicit stuck/error edges to escalate.
func (r *Recipe) checkCycles() error {
	const (
		unseen = iota
		open
		closed
	)
	color := map[string]int{}
	breaks := func(name string) bool {
		s := r.States[name]
		return s.Max > 0 || s.IsHuman()
	}
	var path []string
	var visit func(string) error
	visit = func(name string) error {
		color[name] = open
		path = append(path, name)
		s := r.States[name]
		targets := []string{s.Next}
		for _, k := range s.Outcomes() {
			targets = append(targets, s.On[k])
		}
		for _, t := range targets {
			if t == "" || breaks(t) {
				continue
			}
			switch color[t] {
			case open:
				i := slices.Index(path, t)
				return fmt.Errorf("cycle with no max: %v", append(slices.Clone(path[i:]), t))
			case unseen:
				if err := visit(t); err != nil {
					return err
				}
			}
		}
		path = path[:len(path)-1]
		color[name] = closed
		return nil
	}
	names := make([]string, 0, len(r.States))
	for n := range r.States {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if color[n] == unseen && !breaks(n) {
			if err := visit(n); err != nil {
				return err
			}
		}
	}
	return nil
}
