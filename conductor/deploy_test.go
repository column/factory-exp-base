package conductor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// world stands in for git and internalappsproxy-client during a deploy: the
// engine's app/ at some commit, the platform's apps and versions, and the
// running app's schema.
type world struct {
	tree, commit string
	journal      int64  // the newest migration's when in the engine's app/
	schema       *int64 // the running app's latest applied migration; nil: too old to say
	owner        bool
	status       string // the pending version's status
	uploadErr    int    // a status the next upload fails with
	sqlFail      string // a statement containing this fails
	sql          []string
	uploads      []map[string]string
	calls        []string
}

func (w *world) exec(ctx context.Context, stdin []byte, name string, args ...string) ([]byte, []byte, error) {
	w.calls = append(w.calls, name+" "+strings.Join(args, " "))
	if name == "git" {
		switch strings.Join(args[2:], " ") {
		case "rev-parse HEAD:app":
			return []byte(w.tree + "\n"), nil, nil
		case "rev-parse --short HEAD":
			return []byte(w.commit + "\n"), nil, nil
		case "show HEAD:app/drizzle/meta/_journal.json":
			return fmt.Appendf(nil, `{"entries":[{"when":1,"tag":"0000_init"},{"when":%d,"tag":"0003_new"}]}`, w.journal), nil, nil
		case "show HEAD:app/catalog.json":
			return []byte(`{"description":"d","details":"x","aliases":[],"category":"Core Eng"}`), nil, nil
		case "show HEAD:app/lib/app-schema.ts":
			return []byte("export const APP_DB_SCHEMA = 'factory_exp';\n"), nil, nil
		case "show HEAD:app/drizzle/0003_new.sql":
			return []byte(newMigration), nil, nil
		case "archive --format=tar.gz HEAD:app":
			return []byte("TARBALL " + w.tree), nil, nil
		}
		if args[2] == "log" {
			return []byte("app: one\napp: two\n"), nil, nil
		}
		return nil, []byte("fatal: unexpected"), errors.New("exit status 128")
	}
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	app := fs.String("app", "", "")
	method := fs.String("method", "GET", "")
	header := fs.String("header", "", "")
	fs.String("data", "", "")
	fs.String("timeout", "", "")
	if name != "internalappsproxy-client" || fs.Parse(args) != nil {
		return nil, []byte("error: usage"), errors.New("exit status 2")
	}
	fail := func(status int) ([]byte, []byte, error) {
		return nil, fmt.Appendf(nil, "error: internal-apps proxy returned HTTP %d: Bad", status), errors.New("exit status 1")
	}
	if fs.Arg(0) == "sql" {
		stmt := fs.Arg(1)
		if w.sqlFail != "" && strings.Contains(stmt, w.sqlFail) {
			return nil, []byte("error: Error 1060 (42S21): Duplicate column name 'name'"), errors.New("exit status 1")
		}
		w.sql = append(w.sql, stmt)
		if strings.HasPrefix(stmt, "INSERT INTO `factory_exp`.`__drizzle_migrations`") {
			*w.schema = w.journal
		}
		return nil, nil, nil
	}
	if *app != "" {
		if fs.Arg(0) != "/api/schema" || w.schema == nil {
			return nil, fmt.Appendf(nil, "error: no app named %q, or it has no route at %s", *app, fs.Arg(0)), errors.New("exit status 1")
		}
		return fmt.Appendf(nil, `{"latest":%d}`, *w.schema), nil, nil
	}
	if fs.Arg(0) != "internalappsapi" {
		return fail(404)
	}
	path := fs.Arg(1)
	switch {
	case *method == "GET" && path == "/apps?limit=100":
		owned := `[{"id":"iapp_other","name":"other"}]`
		if w.owner {
			owned = `[{"id":"iapp_other","name":"other"},{"id":"iapp_f","name":"factory-exp"}]`
		}
		return []byte(`{"owned":` + owned + `,"owned_has_more":false,"can_access":[],"public":[]}`), nil, nil
	case *method == "POST" && path == "/apps/iapp_f/versions":
		if w.uploadErr != 0 {
			status := w.uploadErr
			w.uploadErr = 0
			return fail(status)
		}
		_, params, err := mime.ParseMediaType(strings.TrimPrefix(*header, "Content-Type: "))
		if err != nil {
			return fail(400)
		}
		form := map[string]string{}
		r := multipart.NewReader(bytes.NewReader(stdin), params["boundary"])
		for p, err := r.NextPart(); err == nil; p, err = r.NextPart() {
			b, _ := io.ReadAll(p)
			form[p.FormName()] = string(b)
		}
		w.uploads = append(w.uploads, form)
		n := len(w.uploads) + 5
		w.status = "building"
		return fmt.Appendf(nil, `{"internal_app_version_id":"iapv_%d","version":%d,"status":"created"}`, n, n), nil, nil
	case *method == "GET" && strings.HasPrefix(path, "/apps/iapp_f/versions/iapv_"):
		return fmt.Appendf(nil, `{"status":%q,"error":"npm ci failed\nmore"}`, w.status), nil, nil
	}
	return fail(404)
}

func deployConductor(t *testing.T, w *world) (*Conductor, *bytes.Buffer) {
	var out bytes.Buffer
	return &Conductor{State: t.TempDir(), Out: &out, Engine: "/engine", AppName: "factory-exp", Exec: w.exec,
		App: App{Do: Proxy("factory-exp", w.exec)}}, &out
}

func TestDeploy(t *testing.T) {
	ctx := context.Background()
	w := &world{tree: "t1", commit: "c1", journal: 100}
	c, out := deployConductor(t, w)

	// Someone who doesn't own the app never uploads.
	if err := c.deploy(ctx); err != nil || len(w.uploads) != 0 {
		t.Fatalf("not the owner: %v, %d uploads", err, len(w.uploads))
	}

	// The owner's first deploy, past an app too old to report its schema.
	w.owner = true
	if err := c.deploy(ctx); err != nil || len(w.uploads) != 1 {
		t.Fatalf("first deploy: %v, %d uploads\n%s", err, len(w.uploads), strings.Join(w.calls, "\n"))
	}
	up := w.uploads[0]
	if up["file"] != "TARBALL t1" || !strings.HasPrefix(up["description"], "From main c1: app: one; app: two") ||
		!strings.Contains(up["catalog"], `"category":"Core Eng"`) {
		t.Fatalf("upload = %q", up)
	}
	if !strings.Contains(out.String(), "uploaded the app from c1 as v6") {
		t.Fatalf("out = %s", out)
	}

	// Building: nothing more. Ready: live, and the same app/ isn't sent again.
	if err := c.deploy(ctx); err != nil || len(w.uploads) != 1 {
		t.Fatalf("building: %v, %d uploads", err, len(w.uploads))
	}
	w.status = "ready"
	if err := c.deploy(ctx); err != nil || len(w.uploads) != 1 {
		t.Fatalf("ready: %v, %d uploads", err, len(w.uploads))
	}
	if st, _ := c.loadDeploy(); st.Deployed == nil || st.Deployed.Version != 6 || st.Deployed.Tree != "t1" || st.Pending != nil {
		t.Fatalf("state = %+v", st)
	}

	// A new app/ that needs a migration the database lacks: a statement
	// that fails holds the upload and says where it stopped.
	w.tree, w.commit, w.journal = "t2", "c2", 300
	applied := int64(100)
	w.schema = &applied
	w.sqlFail = "ADD `name`"
	err := c.deploy(ctx)
	if err == nil || !strings.Contains(err.Error(), "migration 0003_new: statement 2 of 2 (statements 1-1 applied; finish it by hand): Error 1060") || len(w.uploads) != 1 {
		t.Fatalf("held for a migration: %v, %d uploads", err, len(w.uploads))
	}
	// Once it applies, the conductor records it as drizzle would and uploads.
	w.sqlFail, w.sql = "", nil
	if err := c.deploy(ctx); err != nil || len(w.uploads) != 2 || applied != 300 {
		t.Fatalf("migrated: %v, %d uploads, schema %d", err, len(w.uploads), applied)
	}
	sum := sha256.Sum256([]byte(newMigration))
	want := []string{
		"CREATE TABLE `factory_exp`.`asks` (\n\t`id` int NOT NULL\n);",
		"ALTER TABLE `factory_exp`.`agents` ADD `name` varchar(64);",
		"INSERT INTO `factory_exp`.`__drizzle_migrations` (hash, created_at) VALUES ('" + hex.EncodeToString(sum[:]) + "', 300)",
	}
	if strings.Join(w.sql, "\n") != strings.Join(want, "\n") {
		t.Fatalf("sql:\n%s", strings.Join(w.sql, "\n"))
	}
	if d := w.uploads[1]["description"]; !strings.HasPrefix(d, "From main c2: ") {
		t.Fatalf("description = %q", d)
	}
	if !strings.Contains(strings.Join(w.calls, "\n"), "git -C /engine log -n 20 --format=%s c1..HEAD -- app") {
		t.Fatalf("no log since the deployed commit:\n%s", strings.Join(w.calls, "\n"))
	}

	// A version that fails to build leaves the running one, and is reported
	// until a newer app/ goes out; the same app/ isn't sent again.
	w.status = "failed"
	for range 2 {
		err = c.deploy(ctx)
		if err == nil || !strings.Contains(err.Error(), "app from c2 failed to build as v7; the running version stays: npm ci failed") || len(w.uploads) != 2 {
			t.Fatalf("failed build: %v, %d uploads", err, len(w.uploads))
		}
	}
	if st, _ := c.loadDeploy(); st.Deployed.Version != 6 {
		t.Fatalf("deployed = %+v", st.Deployed)
	}
	w.tree, w.commit = "t3", "c3"
	if err := c.deploy(ctx); err != nil || len(w.uploads) != 3 {
		t.Fatalf("the next app/: %v, %d uploads", err, len(w.uploads))
	}

	// A denied upload says nothing about app/, so the next tick tries again.
	w.status = "ready"
	c.deploy(ctx)
	w.tree, w.commit, w.uploadErr = "t4", "c4", 403
	if err := c.deploy(ctx); err == nil || len(w.uploads) != 3 {
		t.Fatalf("denied upload: %v, %d uploads", err, len(w.uploads))
	}
	if err := c.deploy(ctx); err != nil || len(w.uploads) != 4 {
		t.Fatalf("after a denied upload: %v, %d uploads", err, len(w.uploads))
	}

	// An upload the platform refuses is reported and not retried.
	w.status = "ready"
	c.deploy(ctx)
	w.tree, w.commit, w.uploadErr = "t5", "c5", 400
	if err := c.deploy(ctx); err == nil || len(w.uploads) != 4 {
		t.Fatalf("refused upload: %v, %d uploads", err, len(w.uploads))
	}
	if err := c.deploy(ctx); err == nil || !strings.HasPrefix(err.Error(), "the platform refused the app from c5") || len(w.uploads) != 4 {
		t.Fatalf("after a refused upload: %v, %d uploads", err, len(w.uploads))
	}
}

func TestEngineFailureIsReported(t *testing.T) {
	c, dev, _ := newConductor(t, "../template")
	os.WriteFile(filepath.Join(c.State, engineFailed), []byte("abc1234\n9f8e7d6\n--- FAIL: TestWatch\nFAIL factory/conductor\n"), 0o644)
	err := c.Tick(context.Background())
	if err == nil {
		t.Fatal("a tick with a failed engine passed")
	}
	st, _ := dev.load()
	var hb Heartbeat
	json.Unmarshal(st.Heartbeats["tick"], &hb)
	if want := "engine abc1234 failed its checks; 9f8e7d6 keeps running: --- FAIL: TestWatch"; !strings.HasPrefix(hb.Error, want) {
		t.Fatalf("heartbeat error = %q", hb.Error)
	}
}

const newMigration = "CREATE TABLE `asks` (\n\t`id` int NOT NULL\n);\n--> statement-breakpoint\nALTER TABLE `agents` ADD `name` varchar(64);\n"

// Every statement in the app's own migrations names its tables in the app's
// schema once qualified, since the proxy's connection selects none.
func TestQualifyAppMigrations(t *testing.T) {
	paths, _ := filepath.Glob("../app/drizzle/*.sql")
	if len(paths) == 0 {
		t.Fatal("no migrations")
	}
	bare := regexp.MustCompile("(?i)\\b(TABLE|REFERENCES|ON|INTO)\\s+`[^`]+`[^.]")
	for _, p := range paths {
		b, _ := os.ReadFile(p)
		for _, stmt := range strings.Split(string(b), "--> statement-breakpoint") {
			q := qualify(stmt, "factory_exp")
			if m := bare.FindString(q); m != "" {
				t.Errorf("%s: unqualified %q in:\n%s", p, m, q)
			}
		}
	}
	for in, want := range map[string]string{
		"DROP INDEX `i` ON `t`;":                                  "DROP INDEX `i` ON `factory_exp`.`t`;",
		"ALTER TABLE `x`.`t` ADD `c` int;":                        "ALTER TABLE `x`.`t` ADD `c` int;",
		"CREATE TABLE IF NOT EXISTS `t` (`a` int REFERENCES `u`)": "CREATE TABLE IF NOT EXISTS `factory_exp`.`t` (`a` int REFERENCES `factory_exp`.`u`)",
	} {
		if got := qualify(in, "factory_exp"); got != want {
			t.Errorf("qualify(%q) = %q", in, got)
		}
	}
}
