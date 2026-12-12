package conductor

import (
	"bytes"
	"cmp"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// checksGHScript stands in for gh in checks.sh and vibe-check.sh. It logs
// each call to $FIXTURES/calls and answers pr view, pr checks, api graphql
// and the REST lists from $FIXTURES/<view|checks|graphql|comments|
// rcomments|reviews|events|reactions>, or <key>.<n> for its nth call, through jq
// when the call has --jq. A fixture starting with ! is an error. repo clone
// clones $FIXTURES/origin. pr comment, ready, edit and merge pass unless
// their fixture exists.
const checksGHScript = `#!/bin/sh
echo "$*" >> "$FIXTURES/calls"
case "$1 $2" in
"pr view") k=view ;;
"pr checks") k=checks ;;
"api graphql") k=graphql ;;
"api repos/"*/issues/*/comments) k=comments ;;
"api repos/"*/pulls/*/comments) k=rcomments ;;
"api repos/"*/reviews) k=reviews ;;
"api repos/"*/events) k=events ;;
"api repos/"*/reactions) k=reactions ;;
"pr comment"|"pr ready"|"pr edit"|"pr merge") k=$2; [ -e "$FIXTURES/$k" ] || exit 0 ;;
"repo clone") dir=$4; shift 5; exec git clone "$@" "file://$FIXTURES/origin" "$dir" ;;
*) echo "unexpected gh $*" >&2; exit 1 ;;
esac
n=$(( $(cat "$FIXTURES/$k.n" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FIXTURES/$k.n"
f=$FIXTURES/$k.$n
[ -e "$f" ] || f=$FIXTURES/$k
case "$(head -c 1 "$f")" in "!") tail -c +2 "$f" >&2; exit 1 ;; esac
q=
while [ $# -gt 0 ]; do
	[ "$1" = --jq ] && q=$2
	shift
done
if [ -n "$q" ]; then jq -r "$q" "$f"; else cat "$f"; fi
`

const (
	seriousPR = "https://github.com/column/column/pull/7"
	vibePR    = "https://github.com/column/factory-exp-base/pull/1"
	vibeEnv   = "FACTORY_VIBE_REPOS=column/factory-exp-base column/factory-exp-cyu"
	headSHA   = "abc123"
)

// threads is a graphql answer: the repo's recent PRs reviewed by past, and
// this PR's reviews and review threads.
func threads(past, reviews, nodes string) string {
	return `{"data":{"repository":{"pullRequests":{"nodes":[{"reviews":{"nodes":[` + past + `]}}]},
"pullRequest":{"reviews":{"nodes":[` + reviews + `]},"reviewThreads":{"nodes":[` + nodes + `]}}}}}`
}

const unresolved = `{"isResolved":false,"comments":{"nodes":[{"author":{"login":"chatgpt-codex-connector"},"url":"https://github.com/c/1#r1"}]}}`

// runChecks runs a template recipe script with checksGHScript as gh and
// the fixtures given, and returns its exit code, output and gh calls.
func runChecks(t *testing.T, script string, fixtures map[string]string, env ...string) (int, string, string) {
	return runChecksIn(t, t.TempDir(), os.Getenv("PATH"), script, fixtures, env...)
}

// runChecksIn is runChecks with the fixtures in dir, and path after it on
// PATH.
func runChecksIn(t *testing.T, dir, path, script string, fixtures map[string]string, env ...string) (int, string, string) {
	t.Helper()
	if _, err := exec.LookPath("jq"); err != nil {
		t.Skip("no jq")
	}
	os.WriteFile(filepath.Join(dir, "gh"), []byte(checksGHScript), 0o755)
	for name, body := range fixtures {
		os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644)
	}
	abs, _ := filepath.Abs(filepath.Join("../template/recipes", script))
	cmd := exec.Command("sh", abs)
	cmd.Dir = dir
	cmd.Env = append([]string{"FIXTURES=" + dir, "PATH=" + dir + string(os.PathListSeparator) + path, "HOME=" + dir,
		"LOOP_REPO=column/column", "LOOP_BRANCH=factory/r1", "CHECKS_FIRST=0", "CHECKS_DELAY=0", "REVIEW_BOT_WAIT=0"}, env...)
	out, err := cmd.CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	calls, _ := os.ReadFile(filepath.Join(dir, "calls"))
	return code, string(out), strings.TrimSpace(string(calls))
}

func TestChecksScript(t *testing.T) {
	view := `{"headRefOid":"` + headSHA + `"}`
	pass := `[{"bucket":"pass","name":"build","link":"l1"},{"bucket":"skipping","name":"deploy","link":"l2"}]`
	codexOnHead := `{"state":"COMMENTED","author":{"login":"chatgpt-codex-connector"},"commit":{"oid":"` + headSHA + `"}}`
	for _, c := range []struct {
		name     string
		fixtures map[string]string
		code     int
		want     string
	}{
		{"a failing check", map[string]string{"view": view, "checks": `[{"bucket":"pass","name":"build","link":"l1"},{"bucket":"fail","name":"datadog-ci","link":"l3"}]`},
			1, "fail datadog-ci l3"},
		{"pending, then green", map[string]string{"view": view, "checks.1": "!no checks reported on the 'r1' branch",
			"checks.2": `[{"bucket":"pending","name":"build","link":"l1"}]`, "checks": pass, "graphql": threads("", "", "")},
			0, "every check green, nothing unresolved"},
		{"no checks at all", map[string]string{"view": view, "checks": "!no checks reported", "graphql": threads("", "", "")},
			0, "no checks on " + seriousPR + " after 4 looks"},
		{"gh fails", map[string]string{"view": view, "checks": "!HTTP 502"}, 2, "HTTP 502"},
		{"an unresolved thread", map[string]string{"view": view, "checks": pass, "graphql": threads("", "", unresolved)},
			1, "unresolved thread by chatgpt-codex-connector: https://github.com/c/1#r1"},
		{"changes requested", map[string]string{"view": view, "checks": pass, "graphql": threads("",
			`{"state":"APPROVED","author":{"login":"ann"}},{"state":"CHANGES_REQUESTED","author":{"login":"bob"}},{"state":"CHANGES_REQUESTED","author":{"login":"ann"}},{"state":"APPROVED","author":{"login":"ann"}}`, "")},
			1, "changes requested by bob"},
		{"a review bot never posts", map[string]string{"view": view, "checks": pass,
			"graphql": threads(`{"author":{"login":"chatgpt-codex-connector"}}`, "", "")},
			0, "chatgpt-codex-connector reviewed column/column before but not " + headSHA},
		{"two review bots never post", map[string]string{"view": view, "checks": pass,
			"graphql": threads(`{"author":{"login":"chatgpt-codex-connector"}},{"author":{"login":"column-reviewbot"}}`, "", "")},
			0, "column-reviewbot reviewed column/column before but not " + headSHA},
		{"a conflict", map[string]string{"view": `{"headRefOid":"` + headSHA + `","mergeable":"CONFLICTING","baseRefName":"main"}`, "checks": pass,
			"graphql": threads("", "", "")}, 1, "merge origin/main into the branch (a real merge, not a rebase)"},
		{"the head moves", map[string]string{"view": view, "view.2": `{"headRefOid":"def456"}`, "checks": pass,
			"graphql": threads("", "", "")}, 0, "the head moved from " + headSHA + " to def456: checking again"},
		{"a review bot posts", map[string]string{"view": view, "checks": pass,
			"graphql": threads(`{"author":{"login":"chatgpt-codex-connector"}}`, codexOnHead, "")},
			0, "every check green"},
	} {
		t.Run(c.name, func(t *testing.T) {
			code, out, calls := runChecks(t, "build-review/checks.sh", c.fixtures, "PR="+seriousPR)
			if code != c.code || !strings.Contains(out, c.want) {
				t.Fatalf("exit %d, want %d and %q\n%s", code, c.code, c.want, out)
			}
			if c.name == "changes requested" && strings.Contains(out, "by ann") {
				t.Fatalf("ann approved after asking for changes:\n%s", out)
			}
			// One shared wait: the past reviewers, one look for both bots, then
			// the threads.
			if n := strings.Count(calls, "api graphql"); c.name == "two review bots never post" && (n != 3 || !strings.Contains(out, "chatgpt-codex-connector reviewed")) {
				t.Fatalf("%d graphql calls, want 3, and both bots named:\n%s", n, out)
			}
			if c.name == "a review bot posts" && strings.Contains(out, "passing without") {
				t.Fatalf("waited out a bot that posted:\n%s", out)
			}
		})
	}
}

// origin makes the repo the fake gh clones: main with a README and the
// files in has (empty), and pull/1 changing file to body.
func origin(t *testing.T, dir, file, body string, has ...string) {
	t.Helper()
	repo := filepath.Join(dir, "origin")
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", repo, "-c", "user.name=t", "-c", "user.email=t@t"}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %s: %v\n%s", args, err, out)
		}
	}
	os.MkdirAll(repo, 0o755)
	git("init", "-q", "-b", "main")
	os.WriteFile(filepath.Join(repo, "README.md"), []byte("x\n"), 0o644)
	for _, f := range has {
		os.MkdirAll(filepath.Dir(filepath.Join(repo, f)), 0o755)
		os.WriteFile(filepath.Join(repo, f), nil, 0o644)
	}
	git("add", ".")
	git("commit", "-qm", "main")
	git("checkout", "-qb", "pr")
	os.MkdirAll(filepath.Dir(filepath.Join(repo, file)), 0o755)
	os.WriteFile(filepath.Join(repo, file), []byte(body), 0o644)
	git("add", ".")
	git("commit", "-qm", "pr")
	git("update-ref", "refs/pull/1/head", "pr")
	git("checkout", "-q", "main")
}

func TestVibeCheckScript(t *testing.T) {
	const ok = `{"mergeable":"MERGEABLE","baseRefName":"main","headRefOid":"abc123","state":"OPEN","isDraft":true,"additions":3,"deletions":1}`
	clean := threads("", "", `{"isResolved":true,"comments":{"nodes":[]}}`)
	// A PATH with what the script needs, but no go or node.
	nogo := t.TempDir()
	for _, tool := range []string{"sh", "git", "jq", "sed", "grep", "mktemp", "rm", "cat", "head", "tail", "dirname", "env", "sleep"} {
		if p, err := exec.LookPath(tool); err == nil {
			os.Symlink(p, filepath.Join(nogo, tool))
		}
	}
	// A go that only says it ran.
	fakego := t.TempDir()
	os.WriteFile(filepath.Join(fakego, "go"), []byte("#!/bin/sh\necho \"fake go $*\"\n"), 0o755)
	for _, c := range []struct {
		name, file string
		has        []string
		fixtures   map[string]string
		path       string
		code       int
		want       string
	}{
		{"a conflict", "", nil, map[string]string{"view": strings.Replace(ok, "MERGEABLE", "CONFLICTING", 1)}, "",
			1, "merge origin/main into the branch (a real merge, not a rebase)"},
		{"unknown, then mergeable", "notes.md", nil, map[string]string{"view.1": strings.Replace(ok, "MERGEABLE", "UNKNOWN", 1), "view": ok, "graphql": clean}, "",
			0, "mergeable, nothing unresolved, checks pass"},
		{"an unresolved thread", "", nil, map[string]string{"view": ok, "graphql": threads("", "", unresolved)}, "",
			1, "unresolved thread by chatgpt-codex-connector"},
		{"a Go change with no go", "x/x.go", []string{"go.mod"}, map[string]string{"view": ok, "graphql": clean}, nogo,
			2, "go is not on this box"},
		{"an app change with no node", "app/page.tsx", []string{"app/package.json"}, map[string]string{"view": ok, "graphql": clean}, nogo,
			2, "node is not on this box"},
		{"a yaml change without go.mod", "x/x.yaml", nil, map[string]string{"view": ok, "graphql": clean}, nogo,
			0, "no checks apply"},
		{"a yaml change with go.mod", "x/x.yaml", []string{"go.mod"}, map[string]string{"view": ok, "graphql": clean}, fakego + string(os.PathListSeparator) + nogo,
			0, "fake go test ./..."},
		{"an app change without app/package.json", "app/page.tsx", nil, map[string]string{"view": ok, "graphql": clean}, nogo,
			0, "no checks apply"},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			if c.file != "" {
				origin(t, dir, c.file, "package x\n", c.has...)
			}
			code, out, calls := runChecksIn(t, dir, cmp.Or(c.path, os.Getenv("PATH")), "build-review/vibe-check.sh", c.fixtures, "PR="+vibePR)
			if code != c.code || !strings.Contains(out, c.want) {
				t.Fatalf("exit %d, want %d and %q\n%s\ncalls:\n%s", code, c.code, c.want, out, calls)
			}
		})
	}
	// build-review's checks step and vibe-build's gate run it in vibe repos.
	code, out, _ := runChecks(t, "build-review/checks.sh", map[string]string{"view": strings.Replace(ok, "MERGEABLE", "CONFLICTING", 1)}, "PR="+vibePR, vibeEnv)
	if code != 1 || !strings.Contains(out, "conflicts with main") {
		t.Fatalf("checks.sh in a vibe repo: exit %d\n%s", code, out)
	}
	code, out, _ = runChecks(t, "vibe-build/gate.sh", map[string]string{"view": strings.Replace(ok, "MERGEABLE", "CONFLICTING", 1)}, "PR="+vibePR, vibeEnv)
	if code != 1 || !strings.Contains(out, "conflicts with main") || strings.Contains(out, "outcome:") {
		t.Fatalf("gate.sh in a vibe repo: exit %d\n%s", code, out)
	}
	a, _ := os.ReadFile("../template/recipes/build-review/vibe-check.sh")
	b, _ := os.ReadFile("../template/recipes/vibe-build/vibe-check.sh")
	if !bytes.Equal(a, b) {
		t.Fatal("vibe-build/vibe-check.sh differs from build-review/vibe-check.sh")
	}
}

// The checks don't see the script's $PR: tests that read PR from the
// environment run as on any box.
func TestVibeCheckHidesPR(t *testing.T) {
	ok := `{"mergeable":"MERGEABLE","baseRefName":"main"}`
	dir := t.TempDir()
	origin(t, dir, "x/x.go", "package x\n", "go.mod")
	os.WriteFile(filepath.Join(dir, "go"), []byte("#!/bin/sh\necho \"go sees PR=[${PR-unset}]\"\n"), 0o755)
	code, out, _ := runChecksIn(t, dir, os.Getenv("PATH"), "build-review/vibe-check.sh",
		map[string]string{"view": ok, "graphql": threads("", "", "")}, "PR="+vibePR)
	if code != 0 || !strings.Contains(out, "go sees PR=[unset]") {
		t.Fatalf("exit %d\n%s", code, out)
	}
}
