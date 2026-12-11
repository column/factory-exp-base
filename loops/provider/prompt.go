package provider

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// Schema is the JSON schema of an agent turn's final message.
func Schema(outcomes []string) []byte {
	b, _ := json.Marshal(map[string]any{
		"type": "object",
		"properties": map[string]any{
			"outcome": map[string]any{"type": "string", "enum": outcomes},
			"note":    map[string]any{"type": "string"},
		},
		"required":             []string{"outcome", "note"},
		"additionalProperties": false,
	})
	return b
}

// ParseOutcome reads an agent's final message: its outcome and note, and any
// other string fields, such as "pr", which scripts later get as $PR.
func ParseOutcome(b []byte) (outcome, note string, fields map[string]string, err error) {
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return "", "", nil, err
	}
	if m == nil {
		return "", "", nil, errors.New("no outcome object")
	}
	for k, v := range m {
		s, ok := v.(string)
		switch {
		case k == "outcome":
			outcome = s
		case k == "note":
			note = s
		case ok:
			if fields == nil {
				fields = map[string]string{}
			}
			fields[k] = s
		}
	}
	return outcome, note, fields, nil
}

const maxDiff = 60 << 10

// prompt renders a hand-off as an agent's prompt, resolving artifact
// references and the branch's changes on this machine.
func (l Local) prompt(in Handoff, worktree string) string {
	var b strings.Builder
	p := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }

	p("You are taking one turn in an automated loop. Work only on the task below, then end your turn as the last section says.\n\n")
	p("## Task\n\n%s\n\n", in.Task)
	p("## Your role: %s\n\n%s\n\n", in.Role, strings.TrimSpace(in.Prompt))
	if in.Access != "write" {
		p("You have read-only access. Do not change any files.\n\n")
	}

	ws := in.Workspace
	p("## Workspace\n\nYou are in a git worktree on branch %s. The run started at commit %s", ws.Branch, ws.Base)
	if ws.Head != "" && ws.Head != ws.Base {
		rng := ws.Base + ".." + ws.Head
		p("; the branch head is now %s.\n\n", ws.Head)
		if in.Access == "write" {
			stat, _ := git(worktree, "diff", "--stat", rng)
			p("Changes so far (git diff --stat %s):\n\n```\n%s\n```\n\n", rng, stat)
		} else {
			diff, _ := git(worktree, "diff", rng)
			if len(diff) > maxDiff {
				diff = diff[:maxDiff] + "\n... (truncated; run git diff " + rng + " for the rest)"
			}
			p("The changes to review (git diff %s):\n\n```diff\n%s\n```\n\n", rng, diff)
		}
	} else {
		p(", and nothing has been committed on the branch since.\n\n")
	}

	if o := in.Previous; o != nil {
		p("## Previous actor: %s (state %s, turn %d, outcome %s)\n\n%s\n\n", o.Role, o.State, o.Turn, o.Outcome, o.Note)
	}
	if o := in.Own; o != nil {
		p("## Your last output (state %s, turn %d, outcome %s)\n\n%s\n\n", o.State, o.Turn, o.Outcome, o.Note)
	}
	if len(in.Scripts) > 0 {
		p("## Scripts run since your last turn\n\n")
		for _, s := range in.Scripts {
			p("### %s: `%s`, outcome %s\n\nFull log: %s\n\n```\n%s\n```\n\n", s.State, s.Command, s.Outcome, l.path(s.Log), s.Tail)
		}
	}
	if in.Note != "" {
		from := "the person"
		if in.NoteBy != "" {
			from = in.NoteBy + ", answering for the person"
		}
		p("## Note from %s\n\n%s\n\n", from, in.Note)
	}
	p("## How to end your turn\n\nYour final message is a JSON object with two fields, outcome and note.\n")
	p("- outcome is one of: %s. Use \"stuck\" only if you cannot go on without a person.\n", strings.Join(in.Outcomes, ", "))
	p("- note is your full report for whoever acts next: what you did or found, and why.\n")
	return b.String()
}

func newUUID() string {
	b := make([]byte, 16)
	rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}
