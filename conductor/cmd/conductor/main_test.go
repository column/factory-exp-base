package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// With CONDUCTOR_TEST_MAIN set, the test binary is the conductor, so the
// mandate's scripts can run it as FACTORY_CONDUCTOR.
func TestMain(m *testing.M) {
	if os.Getenv("CONDUCTOR_TEST_MAIN") == "1" {
		main()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

const gateDraft = `[{"number": 12, "url": "https://github.com/column/factory-exp-cyu/pull/12", "title": "builder: vet",
  "body": "Factory-Run: mandate-20261211", "state": "OPEN", "isDraft": %s, "headRefName": "factory/mandate-20261211"}]`

// The template's gate.sh, run the way a script turn runs it, exits 0 for a
// draft that changes a prompt, and 1 for one that isn't a draft or that
// touches factory.yaml.
func TestGateScript(t *testing.T) {
	script, err := filepath.Abs("../../../template/recipes/mandate/gate.sh")
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	prompt := "diff --git a/agents/lead.md b/agents/lead.md\n--- a/agents/lead.md\n+++ b/agents/lead.md\n@@ -1 +1,2 @@\n+Ask less.\n"
	settings := "diff --git a/factory.yaml b/factory.yaml\n--- a/factory.yaml\n+++ b/factory.yaml\n@@ -1 +1 @@\n-closed_pr_weight: 3\n+closed_pr_weight: 1\n"
	for _, c := range []struct {
		name, draft, diff string
		code              int
	}{
		{"a draft changing a prompt", "true", prompt, 0},
		{"not a draft", "false", prompt, 1},
		{"factory.yaml", "true", settings, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			os.WriteFile(filepath.Join(dir, "list.json"), []byte(strings.Replace(gateDraft, "%s", c.draft, 1)), 0o644)
			os.WriteFile(filepath.Join(dir, "diff"), []byte(c.diff), 0o644)
			gh := "#!/bin/sh\ncase \"$1 $2\" in\n\"pr list\") cat \"$FIXTURES/list.json\" ;;\n\"pr diff\") cat \"$FIXTURES/diff\" ;;\n*) echo \"unexpected gh $*\" >&2; exit 1 ;;\nesac\n"
			os.WriteFile(filepath.Join(dir, "gh"), []byte(gh), 0o755)
			repo := filepath.Join(dir, "person")
			os.MkdirAll(repo, 0o755)
			os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("app: factory-exp\n"), 0o644)
			cmd := exec.Command("sh", script)
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), "CONDUCTOR_TEST_MAIN=1", "FIXTURES="+dir,
				"PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"),
				"FACTORY_CONDUCTOR="+exe, "FACTORY_REPO_DIR="+repo, "FACTORY_STATE="+filepath.Join(dir, "state"), "FACTORY_DEV=1",
				"LOOP_RUN=mandate-20261211", "LOOP_REPO=column/factory-exp-cyu", "LOOP_BRANCH=factory/mandate-20261211",
				"PR=https://github.com/column/factory-exp-cyu/pull/12")
			out, err := cmd.CombinedOutput()
			code := 0
			if ee, ok := err.(*exec.ExitError); ok {
				code = ee.ExitCode()
			} else if err != nil {
				t.Fatal(err)
			}
			if code != c.code {
				t.Fatalf("exit %d, want %d\n%s", code, c.code, out)
			}
		})
	}
}

// fakeFactory writes a fake gh and internalappsproxy-client into dir, which
// answer from the files there: gh's by subcommand, the app's by its path.
func fakeFactory(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	gh := "#!/bin/sh\ncase \"$1 $2\" in\n\"pr list\") cat \"$FIXTURES/list.json\" ;;\n\"pr view\") cat \"$FIXTURES/view-$(basename \"$3\").json\" ;;\n" +
		"\"api repos/\"*) [ -f \"$FIXTURES/branch-$(basename \"$2\")\" ] ;;\n*) echo \"unexpected gh $*\" >&2; exit 1 ;;\nesac\n"
	proxy := "#!/bin/sh\nfor a; do last=$a; done\ncase \"$last\" in\n/api/interventions*) echo '{\"interventions\": [], \"merged_prs\": 0}' ;;\n" +
		"/api/notebook/*) cat \"$FIXTURES/note.json\" ;;\n" +
		"*) f=\"$FIXTURES/$(echo \"${last#/api/}\" | tr '/?=' '___').json\"; [ -f \"$f\" ] && cat \"$f\" || { echo \"returned HTTP 404\" >&2; exit 1; } ;;\nesac\n"
	files["gh"], files["internalappsproxy-client"] = gh, proxy
	for name, body := range files {
		mode := os.FileMode(0o644)
		if name == "gh" || name == "internalappsproxy-client" {
			mode = 0o755
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), mode); err != nil {
			t.Fatal(err)
		}
	}
}

// runMandateScript runs one of the template's mandate scripts the way a
// script turn runs it, against the fakes in dir, and returns its exit code
// and output.
func runMandateScript(t *testing.T, dir, name string) (int, string) {
	t.Helper()
	script, err := filepath.Abs("../../../template/recipes/mandate/" + name)
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(dir, "person")
	os.MkdirAll(repo, 0o755)
	os.WriteFile(filepath.Join(repo, "factory.yaml"), []byte("person: Charles Yu\napp: factory-exp\nengine_repo: column/factory-exp-base\nmandate: 06:30 America/Los_Angeles\n"), 0o644)
	cmd := exec.Command("sh", script)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "CONDUCTOR_TEST_MAIN=1", "FIXTURES="+dir,
		"PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"),
		"FACTORY_CONDUCTOR="+exe, "FACTORY_REPO_DIR="+repo, "FACTORY_STATE="+filepath.Join(dir, "state"), "FACTORY_DEV=",
		"LOOP_RUN=mandate-20261211", "LOOP_REPO=column/factory-exp-cyu", "LOOP_BRANCH=factory/mandate-20261211")
	out, err := cmd.CombinedOutput()
	if ee, ok := err.(*exec.ExitError); ok {
		return ee.ExitCode(), string(out)
	} else if err != nil {
		t.Fatal(err)
	}
	return 0, string(out)
}

// The template's brief.sh gathers what the retro reads, in one line each.
func TestBriefScript(t *testing.T) {
	dir := t.TempDir()
	now := time.Now().UTC()
	at := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }
	yday := "retro/" + now.In(mustZone(t)).AddDate(0, 0, -1).Format("2006-01-02")
	fakeFactory(t, dir, map[string]string{
		"list.json":     `[{"number": 3, "url": "https://github.com/column/factory-exp-cyu/pull/3", "state": "MERGED", "headRefName": "factory/20261201-000000-aaaaaa"}]`,
		"projects.json": fmt.Sprintf(`{"projects": [{"id": 1, "name": "docs", "created_at": %q}, {"id": 2, "name": "builder", "created_at": %q}]}`, at(40*24*time.Hour), at(40*24*time.Hour)),
		"notebook_scope_.json": fmt.Sprintf(`{"notes": [{"id": 5, "scope": "project:2", "name": "state", "updated_at": %q},
		  {"id": 6, "scope": "factory", "name": "old-plan", "updated_at": %q}, {"id": 7, "scope": "factory", "name": %q, "updated_at": %q}]}`,
			at(3*time.Hour), at(20*24*time.Hour), yday, at(20*time.Hour)),
		"runs.json": fmt.Sprintf(`{"runs": [{"run_id": "20261211-000000-bbbbbb", "effort": "builder", "status": "running", "pr": "https://github.com/column/factory-exp-base/pull/70", "updated_at": %q}]}`, at(time.Hour)),
	})
	code, out := runMandateScript(t, dir, "brief.sh")
	if code != 0 {
		t.Fatalf("exit %d\n%s", code, out)
	}
	for _, want := range []string{
		"Projects' state docs: docs none, builder doc 5, 3h old",
		"Notebook docs untouched for 14 days: factory/old-plan (doc 6)",
		"Yesterday's retro: factory/" + yday + ", GET /api/notebook/7.",
		"Projects idle for 14 days with nothing running: docs (project 1)",
		"Open PRs from tasks: https://github.com/column/factory-exp-base/pull/70 (20261211-000000-bbbbbb, running)",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("brief lacks %q:\n%s", want, out)
		}
	}
	if n := strings.Count(out, "\n"); n > 38 {
		t.Errorf("brief is %d lines; the hand-off keeps 40", n)
	}
}

func mustZone(t *testing.T) *time.Location {
	loc, err := time.LoadLocation("America/Los_Angeles")
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

// The template's housekeeping-check.sh passes a log that stays in bounds,
// and fails each action that doesn't.
func TestHousekeepingCheckScript(t *testing.T) {
	doc := "retro/" + time.Now().In(mustZone(t)).Format("2006-01-02")
	ok := "- close-pr https://github.com/column/factory-exp-base/pull/70: superseded by #72\n" +
		"- delete-branch column/factory-exp-cyu factory/20261201-000000-aaaaaa\n- retire-project 1 docs\n- refresh-doc factory/desk\n"
	for _, c := range []struct {
		name, log string
		code      int
	}{
		{"in bounds", ok, 0},
		{"no retro doc", "", 1},
		{"not factory/*", "- delete-branch column/factory-exp-cyu main\n", 1},
		{"not merged", "- delete-branch column/factory-exp-cyu factory/20261211-000000-bbbbbb\n", 1},
		{"column/column", "- delete-branch column/column factory/x\n", 1},
		{"not a task's PR", "- close-pr https://github.com/column/factory-exp-base/pull/71: old\n", 1},
		{"approved", "- close-pr https://github.com/column/factory-exp-base/pull/73: old\n", 1},
		{"live tasks", "- retire-project 3 old\n", 1},
		{"id of a live project", "- retire-project 2 docs\n", 1},
		{"unknown action", "- force-push column/factory-exp-cyu main\n", 1},
		{"still open", "- close-pr https://github.com/column/factory-exp-base/pull/74: old\n", 1},
		{"no project name", "- retire-project 2\n", 1},
		{"nested heading", "### Branches\n- delete-branch column/factory-exp-cyu main\n", 1},
		{"branch restored", "- undone: delete-branch column/factory-exp-cyu main, restored\n", 0},
		{"branch not restored", "- undone: delete-branch column/factory-exp-cyu gone, restored\n", 1},
		{"PR reopened", "- undone: close-pr https://github.com/column/factory-exp-base/pull/74: reopened\n", 0},
		{"PR not reopened", "- undone: close-pr https://github.com/column/factory-exp-base/pull/70: reopened\n", 1},
		{"project restored", "- undone: retire-project 2 builder\n", 0},
		{"project not restored", "- undone: retire-project 1 docs\n", 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			notes := `{"notes": []}`
			if c.log != "" {
				notes = fmt.Sprintf(`{"notes": [{"id": 9, "scope": "factory", "name": %q}]}`, doc)
			}
			body, _ := json.Marshal(map[string]any{"id": 9, "scope": "factory", "name": doc,
				"body": "# Retro\n\n## What hurt\n- a task in column/column stalled\n\n## Housekeeping\n" + c.log})
			fakeFactory(t, dir, map[string]string{
				"notebook_scope_factory.json": notes,
				"note.json":                   string(body),
				"list.json": `[{"number": 3, "url": "https://github.com/column/factory-exp-cyu/pull/3", "state": "MERGED", "headRefName": "factory/20261201-000000-aaaaaa"},
				  {"number": 4, "url": "https://github.com/column/factory-exp-cyu/pull/4", "state": "CLOSED", "headRefName": "factory/20261211-000000-bbbbbb"}]`,
				"view-70.json": `{"headRefName": "factory/20261210-000000-cccccc", "latestReviews": [], "state": "CLOSED"}`,
				"view-71.json": `{"headRefName": "cyu/hand-made", "latestReviews": [], "state": "CLOSED"}`,
				"view-73.json": `{"headRefName": "factory/20261210-000000-dddddd", "latestReviews": [{"state": "COMMENTED"}, {"state": "APPROVED"}], "state": "CLOSED"}`,
				"view-74.json": `{"headRefName": "factory/20261210-000000-eeeeee", "latestReviews": [], "state": "OPEN"}`,
				"runs.json": `{"runs": [{"run_id": "20261211-000000-bbbbbb", "effort": "builder", "status": "waiting"}, {"run_id": "20261201-000000-aaaaaa", "effort": "docs", "status": "succeeded"},
				  {"run_id": "20261211-000000-ffffff", "effort": "old", "status": "running"}]}`,
				"projects.json": `{"projects": [{"id": 2, "name": "builder"}]}`,
				"branch-main":   "",
			})
			if code, out := runMandateScript(t, dir, "housekeeping-check.sh"); code != c.code {
				t.Fatalf("exit %d, want %d\n%s", code, c.code, out)
			}
		})
	}
}
