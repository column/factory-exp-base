package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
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
