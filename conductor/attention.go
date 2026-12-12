package conductor

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"
)

// The mandate's headline: the person's attention per merged PR, and how
// long a task's merge waited after it ended. The app counts answers, desk
// items, merges and merge lag from its events and docs (GET
// /api/interventions). The person's messages to agents are in their
// sessions, which only the conductor reads, so the brief counts those
// itself each time it runs rather than recording them: the sessions keep
// them, and a count can't go stale.

// MergeLag is GET /api/interventions' merge_lag: the p50 and p90 of how long
// merges in the window waited after their task ended, in seconds (null with
// none), and the tasks that ended in it and weren't merged by its end.
type MergeLag struct {
	P50      *float64 `json:"p50_s"`
	P90      *float64 `json:"p90_s"`
	Merged   int      `json:"merged"`
	Unmerged int      `json:"unmerged"`
}

// Window returns GET /api/interventions from since to until.
func (a App) Window(ctx context.Context, since, until time.Time) (Interventions, error) {
	var out Interventions
	q := url.Values{"since": {since.UTC().Format(time.RFC3339)}, "until": {until.UTC().Format(time.RFC3339)}}
	err := a.call(ctx, "GET", "/api/interventions?"+q.Encode(), nil, &out)
	return out, err
}

// Attention is what the person spent on the factory in a window:
// messages they sent agents, items put on their desk and answers they gave,
// over the PRs and branches merged.
type Attention struct {
	Messages, Desk, Answers, Merged int
	NoMessages                      error // why the messages couldn't be counted
	Lag                             MergeLag
}

func (a Attention) String() string {
	n := a.Messages + a.Desk + a.Answers
	msgs := fmt.Sprint(a.Messages)
	if a.NoMessages != nil {
		msgs = "? (" + a.NoMessages.Error() + ")"
	}
	parts := fmt.Sprintf("%s messages + %d desk items + %d answers = %d", msgs, a.Desk, a.Answers, n)
	if a.Merged == 0 {
		return fmt.Sprintf("no merges (%s)", parts)
	}
	return fmt.Sprintf("%.2f per merge (%s, over %d merged)", float64(n)/float64(a.Merged), parts, a.Merged)
}

// LagString is the merge lag's line.
func (a Attention) LagString() string {
	s := func(p *float64) string { return time.Duration(*p * float64(time.Second)).Round(time.Second).String() }
	l := a.Lag
	if l.P50 == nil || l.P90 == nil {
		return fmt.Sprintf("no merges; %d tasks ended unmerged", l.Unmerged)
	}
	return fmt.Sprintf("p50 %s, p90 %s over %d merges; %d tasks ended unmerged", s(l.P50), s(l.P90), l.Merged, l.Unmerged)
}

// attention reads the window's attention: the app's counts, and the
// person's messages in every agent's session.
func (b Brief) attention(ctx context.Context, since, until time.Time) (Attention, error) {
	got, err := b.App.Window(ctx, since, until)
	if err != nil {
		return Attention{}, err
	}
	a := Attention{Desk: got.DeskItems, Merged: got.MergedPRs, Lag: got.MergeLag}
	for _, iv := range got.Interventions {
		if iv.Kind == "answer" { // the person's: a lead's answer isn't an intervention
			a.Answers++
		}
	}
	if b.Sessions == nil {
		a.NoMessages = errors.New("no sessions API")
		return a, nil
	}
	agents, err := b.App.Agents(ctx)
	// The sessions are read at once: the chief's day can be tens of pages.
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, ag := range agents {
		if ag.Session == "" {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			n, serr := personMessages(ctx, *b.Sessions, ag.Session, since, until)
			mu.Lock()
			defer mu.Unlock()
			a.Messages += n
			err = errors.Join(err, serr)
		}()
	}
	wg.Wait()
	if err != nil {
		a.NoMessages = fmt.Errorf("read the agents' sessions: %w", err)
	}
	return a, nil
}

// notPerson starts the messages in an agent's session the person didn't
// write: the conductor's (factory-turn:, factory-notice: and the rest),
// Slack DMs relayed to the chief, and agents' and the conductor's relays
// ("From the research lead (agent 8): ...").
var notPerson = []string{"factory-", "[Slack DM", "From the "}

// maxSessionPages caps how far back personMessages reads a session: past it,
// the count is unknown rather than slow.
const maxSessionPages = 200

// personMessages counts the messages the person sent a session between since
// and until. A message may come in several chunks. The session's first
// message is the conductor's introduction, and doesn't count.
func personMessages(ctx context.Context, api Sessions, session string, since, until time.Time) (int, error) {
	type msg struct {
		at   time.Time
		text string
	}
	var msgs []msg // newest first
	before, inUser := "", false
	for page := 0; ; page++ {
		if page == maxSessionPages {
			return 0, fmt.Errorf("session %s: %d pages without reaching %s", session, page, since.UTC().Format(time.RFC3339))
		}
		events, more, err := api.Before(ctx, session, before)
		if err != nil {
			return 0, err
		}
		old := false
		for _, ev := range events {
			before = ev.ID
			at := time.Unix(0, ev.CreatedAtNS)
			old = old || at.Before(since)
			switch {
			case ev.Type != "user_message_chunk":
				inUser = false
			case inUser: // an earlier chunk of the same message
				msgs[len(msgs)-1].text = ev.Text + msgs[len(msgs)-1].text
			default:
				msgs, inUser = append(msgs, msg{at, ev.Text}), true
			}
		}
		if !more || len(events) < eventPage {
			if len(msgs) > 0 {
				msgs = msgs[:len(msgs)-1] // the introduction
			}
			break
		}
		if old && !inUser {
			break
		}
	}
	n := 0
	for _, m := range msgs {
		skip := m.at.Before(since) || m.at.After(until)
		for _, p := range notPerson {
			skip = skip || strings.HasPrefix(strings.TrimSpace(m.text), p)
		}
		if !skip {
			n++
		}
	}
	return n, nil
}
