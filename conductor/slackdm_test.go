package conductor

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// slackDMServer is the Sessions API's slack-dm route over HTTP. Until
// deployed is set it answers 404, as before column/column#40406 ships.
type slackDMServer struct {
	mu       sync.Mutex
	deployed bool
	refuse   bool     // answer 405
	calls    []string // method, session and body of each call
}

func (s *slackDMServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	id, ok := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/api/sessions/"), "/slack-dm")
	s.calls = append(s.calls, strings.TrimSpace(r.Method+" "+id+" "+string(body)))
	switch {
	case !ok || !s.deployed:
		http.NotFound(w, r)
	case s.refuse:
		w.WriteHeader(http.StatusMethodNotAllowed)
	case r.Method == "PUT":
		w.Write(body)
	case r.Method == "DELETE":
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// slackDMSessions sends slack-dm calls to the server over HTTP and the rest
// to the in-memory Sessions API.
func slackDMSessions(t *testing.T, f *fakeSessions, s *slackDMServer) Sessions {
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)
	return Sessions{Do: func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		if !strings.HasSuffix(path, "/slack-dm") {
			return f.Do(ctx, method, path, body)
		}
		req, err := http.NewRequestWithContext(ctx, method, srv.URL+path, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		out, _ := io.ReadAll(resp.Body)
		if resp.StatusCode >= 300 {
			return nil, &StatusError{Status: resp.StatusCode, Body: string(out)}
		}
		return out, nil
	}}
}

func (s *slackDMServer) took() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	calls := s.calls
	s.calls = nil
	return calls
}

// The chief of staff's session is registered for Slack DMs once, and again
// when the chief gets a new session; leads never are. A Sessions API without
// the route is retried each tick without failing it.
func TestChiefSlackDM(t *testing.T) {
	repo := buildReviewRepo(t)
	os.MkdirAll(filepath.Join(repo, "agents"), 0o755)
	os.WriteFile(filepath.Join(repo, "agents", "chief_of_staff.md"), []byte("You are {person}'s chief of staff."), 0o644)
	os.WriteFile(filepath.Join(repo, "agents", "lead.md"), []byte("You are a lead."), 0o644)
	c, dev, out := newConductor(t, repo)
	f, s := newFakeSessions(), &slackDMServer{}
	c.JPow = &JPow{API: slackDMSessions(t, f, s), Person: "Charles"}
	c.SlackDM = true

	// A lead first: never registered.
	dev.AddAgent(Agent{Role: "lead"}, "")
	tick(t, c)
	if calls := s.took(); len(calls) != 0 {
		t.Fatalf("calls for a lead: %q", calls)
	}

	// The chief, before the route is deployed: one try a tick, logged.
	dev.AddAgent(Agent{Role: "chief_of_staff"}, "")
	tick(t, c)
	tick(t, c)
	if calls := s.took(); len(calls) != 2 || !strings.HasPrefix(calls[0], "PUT api-2 ") {
		t.Fatalf("calls = %q", calls)
	}
	if n := strings.Count(out.String(), "can't register api-2 yet (HTTP 404)"); n != 2 {
		t.Fatalf("logged %d times:\n%s", n, out)
	}

	// Deployed: registered on the next tick, with the chief's name and a
	// link to the app, and not again.
	s.mu.Lock()
	s.deployed = true
	s.mu.Unlock()
	tick(t, c)
	tick(t, c)
	calls := s.took()
	if len(calls) != 1 {
		t.Fatalf("calls = %q", calls)
	}
	var dm SlackDM
	json.Unmarshal([]byte(strings.TrimPrefix(calls[0], "PUT api-2 ")), &dm)
	if want := (SlackDM{"Factory · Chief of staff", ":factory:", "From your factory: https://internalapps.column.com/factory-exp/"}); dm != want {
		t.Fatalf("registered %q as %+v", calls[0], dm)
	}

	// A new chief session is registered in the pass that creates it.
	dev.AddAgent(Agent{Role: "chief_of_staff"}, "")
	tick(t, c)
	if calls := s.took(); len(calls) != 1 || !strings.HasPrefix(calls[0], "PUT api-3 ") {
		t.Fatalf("calls = %q", calls)
	}

	// Off: the registration is removed, retried while the route refuses
	// it, then once, and nothing else is called.
	c.SlackDM = false
	s.mu.Lock()
	s.refuse = true
	s.mu.Unlock()
	tick(t, c)
	s.mu.Lock()
	s.refuse = false
	s.mu.Unlock()
	tick(t, c)
	tick(t, c)
	if calls := s.took(); strings.Join(calls, "\n") != "DELETE api-3\nDELETE api-3" {
		t.Fatalf("calls = %q", calls)
	}
}

// Off by default, a factory registers nothing.
func TestChiefSlackDMOff(t *testing.T) {
	repo := buildReviewRepo(t)
	os.MkdirAll(filepath.Join(repo, "agents"), 0o755)
	os.WriteFile(filepath.Join(repo, "agents", "chief_of_staff.md"), []byte("chief"), 0o644)
	c, dev, _ := newConductor(t, repo)
	f, s := newFakeSessions(), &slackDMServer{deployed: true}
	c.JPow = &JPow{API: slackDMSessions(t, f, s), Person: "Charles"}
	dev.AddAgent(Agent{Role: "chief_of_staff"}, "")
	tick(t, c)
	tick(t, c)
	if calls := s.took(); len(calls) != 0 {
		t.Fatalf("calls = %q", calls)
	}
}

func TestSlackDMConfig(t *testing.T) {
	for _, tc := range []struct{ line, want, err string }{
		{"", "off", ""},
		{"slack_dm: on\n", "on", ""},
		{"slack_dm: off\n", "off", ""},
		{"slack_dm: yes\n", "", `slack_dm is "yes"`},
	} {
		repo := t.TempDir()
		os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"+tc.line), 0o644)
		cfg, err := LoadConfig(repo)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Errorf("%q: err = %v", tc.line, err)
			}
			continue
		}
		if err != nil || cfg.SlackDM != tc.want {
			t.Errorf("%q: slack_dm = %q, %v", tc.line, cfg.SlackDM, err)
		}
	}
}
