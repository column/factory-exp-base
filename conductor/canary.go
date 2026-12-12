package conductor

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"factory/loops/provider"
	"factory/loops/recipe"
)

// Canary checks recipes before a change to them merges: each jpow role runs
// one real turn with its agent config, every outcome a run: script can
// produce must have a route, and no run: script may write to GitHub, since
// the factory's bot may only push.
type Canary struct {
	Repo string
	API  Sessions
	Wait time.Duration // for each role's reply; default 3m
	Poll time.Duration // between reads of a session's events; default 2s
}

const canaryMessage = "reply with the single word ok"

// Run checks the recipes named (by name or directory), or all of them, and
// fails when any check does.
func (c Canary) Run(ctx context.Context, names []string, out io.Writer) error {
	recipes, _, errs := (&Conductor{Repo: c.Repo}).recipes()
	var picked []*recipe.Recipe
	for _, rec := range recipes {
		if len(names) == 0 || slices.Contains(names, rec.Name) || slices.Contains(names, filepath.Base(rec.Dir)) {
			picked = append(picked, rec)
		}
	}
	if len(picked) < len(names) {
		errs = append(errs, fmt.Errorf("%s has %d of the recipes %v", c.Repo, len(picked), names))
	}
	sort.Slice(picked, func(i, j int) bool { return picked[i].Name < picked[j].Name })
	for _, rec := range picked {
		for _, p := range lintRecipe(rec) {
			errs = append(errs, fmt.Errorf("%s: %s", rec.Name, p))
		}
		for _, name := range slices.Sorted(maps.Keys(rec.Roles)) {
			role := rec.Roles[name]
			if role.Provider != "jpow" {
				fmt.Fprintf(out, "%s/%s: skipped (provider %s)\n", rec.Name, name, role.Provider)
				continue
			}
			id, err := c.turn(ctx, role)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s/%s: %w", rec.Name, name, err))
				continue
			}
			fmt.Fprintf(out, "%s/%s: ok (session %s)\n", rec.Name, name, id)
		}
	}
	for _, err := range errs {
		fmt.Fprintf(out, "error: %v\n", err)
	}
	return errors.Join(errs...)
}

// turn runs one turn in a new session with the role's agent config, and
// fails unless the agent replies ok within Wait. The Sessions API can't
// close a session, so it aborts the turn after, and the session idles out.
func (c Canary) turn(ctx context.Context, role recipe.Role) (id string, err error) {
	cfg := provider.AgentConfig{Agent: role.Agent, Provider: role.ModelProvider, EffortLevel: role.Effort, FastMode: role.Fast}
	if role.Model != nil {
		cfg.Model = strings.TrimSpace(*role.Model)
	}
	wait, poll := cmp.Or(c.Wait, 3*time.Minute), cmp.Or(c.Poll, 2*time.Second)
	// Creating a session can take minutes while its box starts.
	sctx, cancel := context.WithTimeout(ctx, sessionTimeout)
	defer cancel()
	if id, err = c.API.Create(sctx, cfg); err != nil {
		return "", fmt.Errorf("create a session: %w", timedOut(sctx, err))
	}
	defer func() {
		actx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		c.API.Abort(actx, id)
	}()
	if err := c.API.Send(sctx, id, canaryMessage); err != nil {
		return id, fmt.Errorf("session %s: send: %w", id, err)
	}
	ctx, cancel = context.WithTimeout(ctx, wait)
	defer cancel()
	var reply strings.Builder
	after := ""
	for {
		events, _, err := c.API.Events(ctx, id, after)
		if err != nil && ctx.Err() == nil {
			return id, fmt.Errorf("session %s: %w", id, err)
		}
		for _, ev := range events {
			after = ev.ID
			switch {
			case ev.Type == "agent_message_chunk":
				reply.WriteString(ev.Text)
			case ev.Type == "session_closed" || strings.Contains(ev.Type, "error"):
				return id, fmt.Errorf("session %s: %s: %s", id, ev.Type, strings.TrimSpace(ev.Text+" "+reply.String()))
			case ev.Type == "turn_complete":
				got := strings.TrimSpace(reply.String())
				if !strings.EqualFold(strings.Trim(got, ".!`*\"' "), "ok") {
					return id, fmt.Errorf("session %s: the turn ended (%s) with %q, not ok", id, ev.StopReason, clip(got, 500))
				}
				return id, nil
			}
		}
		select {
		case <-ctx.Done():
			return id, fmt.Errorf("session %s: no reply in %s: %q", id, wait, clip(reply.String(), 500))
		case <-time.After(poll):
		}
	}
}

var (
	scriptFile   = regexp.MustCompile(`^(?:sh|bash) recipe/(\S+)$`)
	outcomeEcho  = regexp.MustCompile(`\becho\s+["']?outcome: ([\w-]+)`)
	exitCode     = regexp.MustCompile(`\bexit\s+(\d+)\b`)
	funcDef      = regexp.MustCompile(`^\s*([\w-]+)\(\)\s*\{`)
	ghWrite      = regexp.MustCompile(`\bgh\s+pr\s+(create|ready|merge|comment|edit)\b`)
	ghMethod     = regexp.MustCompile(`(?:-X|--method)[\s=]*["']?(\w+)`)
	ghField      = regexp.MustCompile(`\s(?:-[fF]|--field|--raw-field|--input)[\s=]`)
	botWriteMark = regexp.MustCompile(`#\s*bot-write-ok:\s*\S`)
)

// lintRecipe lists the problems in a recipe's run: scripts: outcomes with
// no route, and GitHub writes not marked bot-write-ok.
func lintRecipe(rec *recipe.Recipe) []string {
	var probs []string
	for _, name := range slices.Sorted(maps.Keys(rec.States)) {
		st := rec.States[name]
		if st.Run == "" {
			continue
		}
		text, where := st.Run, "run"
		if m := scriptFile.FindStringSubmatch(strings.TrimSpace(st.Run)); m != nil {
			b, err := os.ReadFile(filepath.Join(rec.Dir, m[1]))
			if err != nil {
				probs = append(probs, fmt.Sprintf("state %s: %v", name, err))
				continue
			}
			text, where = string(b), m[1]
		}
		for _, o := range scriptOutcomes(text) {
			// The runner sends stuck, and error (an outcome no on: lists),
			// to escalate; with none it ends the run.
			implicit := rec.Escalate != "" && (o == recipe.Stuck || o == recipe.Error)
			if _, ok := st.Target(o); !ok && !implicit {
				probs = append(probs, fmt.Sprintf("state %s: %s can end in %q, which isn't one of %v (stuck and error go to escalate, when there is one)", name, where, o, st.Outcomes()))
			}
		}
		for _, l := range scriptGHWrites(text) {
			probs = append(probs, fmt.Sprintf("state %s: %s writes to GitHub, which the bot can't (mark it # bot-write-ok: <reason> if it may): %s", name, where, l))
		}
	}
	return probs
}

// scriptOutcomes lists, sorted, the outcomes a shell script can end in:
// its "outcome: X" lines, and exit 0 (ok), 1 (fail) and 2 or more (error).
// An exit 0 right after printing an outcome, or falling off the end after
// one, is that outcome, not ok.
func scriptOutcomes(text string) []string {
	var lines []string
	for _, l := range strings.Split(text, "\n") {
		if l = strings.TrimSpace(l); l != "" && !strings.HasPrefix(l, "#") {
			lines = append(lines, l)
		}
	}
	// Functions that print an outcome, such as vibe-build gate.sh's verdict.
	printers := map[string]bool{}
	for i, l := range lines {
		m := funcDef.FindStringSubmatch(l)
		for j := i; m != nil && j < len(lines); j++ {
			if outcomeEcho.MatchString(lines[j]) {
				printers[m[1]] = true
			}
			if strings.HasSuffix(lines[j], "}") {
				break
			}
		}
	}
	prints := func(l string) bool {
		return outcomeEcho.MatchString(l) || printers[strings.Fields(l)[0]]
	}
	set := map[string]bool{}
	for i, l := range lines {
		if m := outcomeEcho.FindStringSubmatch(l); m != nil {
			set[m[1]] = true
		}
		for _, m := range exitCode.FindAllStringSubmatch(l, -1) {
			switch {
			case m[1] == "0" && i > 0 && prints(lines[i-1]):
			case m[1] == "0":
				set["ok"] = true
			case m[1] == "1":
				set["fail"] = true
			default:
				set[recipe.Error] = true
			}
		}
	}
	if n := len(lines); n == 0 || !(prints(lines[n-1]) || strings.HasPrefix(lines[n-1], "exit ")) {
		set["ok"] = true
	}
	return slices.Sorted(maps.Keys(set))
}

// scriptGHWrites lists a script's lines that write to GitHub through gh,
// leaving out comments, printed lines (a factory-do: for the agent to run)
// and lines marked # bot-write-ok: <reason>.
func scriptGHWrites(text string) []string {
	var out []string
	for _, l := range strings.Split(text, "\n") {
		l = strings.TrimSpace(l)
		if l == "" || strings.HasPrefix(l, "#") || strings.HasPrefix(l, "echo ") || strings.HasPrefix(l, "printf ") || botWriteMark.MatchString(l) {
			continue
		}
		write := ghWrite.MatchString(l)
		if _, rest, ok := strings.Cut(l, "gh api "); ok {
			// A field without -X makes gh api POST, but graphql reads.
			m := ghMethod.FindStringSubmatch(rest)
			write = write || m != nil && !strings.EqualFold(m[1], "GET") ||
				m == nil && !strings.HasPrefix(rest, "graphql") && ghField.MatchString(rest)
		}
		if write {
			out = append(out, l)
		}
	}
	return out
}
