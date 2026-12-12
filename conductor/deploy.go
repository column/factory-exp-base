package conductor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/textproto"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// The factory updates itself: the tick script moves the engine and the
// conductor binary to main only past a commit that passes its checks, and
// the tick deploys the factory app from that engine's app/ when it changed.
// Both report what holds them back in the tick's heartbeat, which turns the
// app's health red and puts the reason in front of the person.

// engineFailed is where the tick script leaves a commit that failed its
// checks: the commit, the one still running, then the end of the output.
const engineFailed = "engine-failed"

// updates is what keeps the factory from updating itself, or nil.
func (c *Conductor) updates(ctx context.Context) error {
	var errs []error
	if b, err := os.ReadFile(filepath.Join(c.State, engineFailed)); err == nil {
		lines := strings.SplitN(strings.TrimSpace(string(b)), "\n", 3)
		for len(lines) < 3 {
			lines = append(lines, "")
		}
		errs = append(errs, fmt.Errorf("engine %s failed its checks; %s keeps running: %s", lines[0], lines[1], lines[2]))
	}
	if c.Engine != "" {
		errs = append(errs, c.deploy(ctx))
	}
	return errors.Join(errs...)
}

// deployState is state/deploy.json: what the app runs, and what it doesn't.
type deployState struct {
	AppID    string      `json:"app_id,omitempty"`
	Deployed *appVersion `json:"deployed,omitempty"`
	Pending  *appVersion `json:"pending,omitempty"` // uploaded, not yet ready or failed
	Failed   *appVersion `json:"failed,omitempty"`  // the last tree that failed, so it isn't sent again
	// Migrating is a migration partly applied: DDL commits statement by
	// statement, so the next tick goes on from the first not done.
	Migrating *migrating `json:"migrating,omitempty"`
}

type migrating struct {
	Tag  string `json:"tag"`
	Done int    `json:"done"` // statements applied; all of them means only its record is missing
}

type appVersion struct {
	ID      string `json:"id,omitempty"`
	Version int    `json:"version,omitempty"`
	Tree    string `json:"tree"`   // app/'s git tree hash
	Commit  string `json:"commit"` // the engine commit it came from
	Error   string `json:"error,omitempty"`
}

// deploy uploads the engine's app/ as a new version of the person's app
// when it differs from what the app runs. Only the app's owner can upload,
// so it does nothing for anyone else. A version that fails to build leaves
// the running one alone; deploy reports it until a newer app/ goes out.
// A migration the new app/ needs and the database lacks is applied first,
// as the person; one that fails holds the upload.
func (c *Conductor) deploy(ctx context.Context) (err error) {
	st, err := c.loadDeploy()
	if err != nil {
		return err
	}
	tree, err := c.git(ctx, "rev-parse", "HEAD:app")
	if err != nil {
		return err
	}
	commit, err := c.git(ctx, "rev-parse", "--short", "HEAD")
	if err != nil {
		return err
	}
	if st.AppID == "" {
		if st.AppID, err = c.ownedApp(ctx); err != nil || st.AppID == "" {
			return err
		}
	}
	defer func() {
		if serr := c.saveDeploy(st); serr != nil {
			err = errors.Join(err, serr)
		}
	}()
	if p := st.Pending; p != nil {
		var v struct {
			Status string `json:"status"`
			Error  string `json:"error"`
		}
		if err := c.callAPI(ctx, "GET", "/apps/"+st.AppID+"/versions/"+p.ID, nil, &v); err != nil {
			return fmt.Errorf("app v%d: %w", p.Version, err)
		}
		switch v.Status {
		case "ready":
			st.Deployed, st.Pending = p, nil
			fmt.Fprintf(c.Out, "%s app v%d is live, from %s\n", stamp(), p.Version, p.Commit)
		case "failed":
			p.Error = firstLine(v.Error)
			st.Failed, st.Pending = p, nil
		default:
			return nil // still building
		}
	}
	if st.Deployed != nil && st.Deployed.Tree == tree {
		return nil
	}
	if f := st.Failed; f != nil && f.Tree == tree {
		if f.Version == 0 {
			return fmt.Errorf("the platform refused the app from %s; the running version stays: %s", f.Commit, f.Error)
		}
		return fmt.Errorf("app from %s failed to build as v%d; the running version stays: %s", f.Commit, f.Version, f.Error)
	}
	if err := c.migrated(ctx, &st); err != nil {
		return fmt.Errorf("app from %s: %w", commit, err)
	}
	v, err := c.upload(ctx, st.AppID, st.Deployed, commit)
	if err != nil {
		// Only a refusal of the archive itself is worth remembering; a denial,
		// timeout or rate limit says nothing about app/, so it's retried.
		var se *StatusError
		if errors.As(err, &se) && (se.Status == 400 || se.Status == 413 || se.Status == 422) {
			st.Failed = &appVersion{Tree: tree, Commit: commit, Error: firstLine(err.Error())}
		}
		return fmt.Errorf("upload the app from %s: %w", commit, err)
	}
	v.Tree, v.Commit = tree, commit
	st.Pending = v
	fmt.Fprintf(c.Out, "%s uploaded the app from %s as v%d\n", stamp(), commit, v.Version)
	return nil
}

// ownedApp is the id of the person's app if they own it, else "".
//
// ponytail: reads the first page of owned apps; page through when someone
// owns more than 100.
func (c *Conductor) ownedApp(ctx context.Context) (string, error) {
	var list struct {
		Owned []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"owned"`
	}
	if err := c.callAPI(ctx, "GET", "/apps?limit=100", nil, &list); err != nil {
		return "", fmt.Errorf("find the app: %w", err)
	}
	for _, a := range list.Owned {
		if a.Name == c.AppName {
			return a.ID, nil
		}
	}
	return "", nil
}

// migrated applies the migrations in the engine's app/ that the database
// lacks, oldest first, the way drizzle-kit migrate would: each statement
// through `internalappsproxy-client sql` as the person (apps can't change
// their own schema, and deployed pods have no DDL), then a row in the
// schema's __drizzle_migrations with the file's sha256 and the journal's
// when. The running app reports what it has (GET /api/schema); an app too
// old to report it is trusted. A migration that fails holds the upload.
func (c *Conductor) migrated(ctx context.Context, st *deployState) error {
	raw, err := c.git(ctx, "show", "HEAD:app/drizzle/meta/_journal.json")
	if err != nil {
		return err
	}
	var journal struct {
		Entries []struct {
			When int64  `json:"when"`
			Tag  string `json:"tag"`
		} `json:"entries"`
	}
	if err := json.Unmarshal([]byte(raw), &journal); err != nil {
		return fmt.Errorf("app/drizzle/meta/_journal.json: %w", err)
	}
	if len(journal.Entries) == 0 {
		return nil
	}
	b, err := c.App.Do(ctx, "GET", "/api/schema", nil)
	var se *StatusError
	if errors.As(err, &se) && se.Status == 404 {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read the app's schema: %w", err)
	}
	var schema struct {
		Latest *int64 `json:"latest"`
	}
	if err := json.Unmarshal(b, &schema); err != nil {
		return fmt.Errorf("read the app's schema: %w", err)
	}
	var latest int64
	if schema.Latest != nil {
		latest = *schema.Latest
	}
	db := ""
	for _, e := range journal.Entries {
		if e.When <= latest {
			continue
		}
		if !migrationTag.MatchString(e.Tag) {
			return fmt.Errorf("migration %q: not a migration name", e.Tag)
		}
		if db == "" {
			if db, err = c.appSchema(ctx); err != nil {
				return err
			}
		}
		if err := c.migrate(ctx, st, db, e.Tag, e.When); err != nil {
			return fmt.Errorf("migration %s: %w; the running app stays until it applies", e.Tag, err)
		}
		fmt.Fprintf(c.Out, "%s applied migration %s\n", stamp(), e.Tag)
	}
	return nil
}

var (
	migrationTag = regexp.MustCompile(`^[0-9]{4}_[a-z0-9_]+$`)
	schemaName   = regexp.MustCompile(`APP_DB_SCHEMA = '([a-z0-9_]+)'`)
	// The statements drizzle-kit writes for MySQL, which are the ones the
	// conductor applies. Anything else (data changes, views) is the
	// person's to apply by hand.
	ddl = regexp.MustCompile(`(?i)^(CREATE|ALTER|DROP|RENAME)\s+TABLE\b|^(CREATE\s+(UNIQUE\s+)?|DROP\s+)INDEX\b`)
	// Where those name a table: the proxy's connection selects no database,
	// so each needs the schema. One this misses fails with "No database
	// selected" and changes nothing.
	tableRef = regexp.MustCompile("(?i)\\b(TABLE(?:\\s+IF(?:\\s+NOT)?\\s+EXISTS)?|REFERENCES|INDEX\\s+`[^`]+`\\s+ON)\\s+`([^`]+)`(\\.)?")
	renamed  = regexp.MustCompile("(?i)(\\bTO\\s+|,\\s*)`([^`]+)`(\\.)?")
)

// appSchema is the app's database schema, as app/lib/app-schema.ts names it.
func (c *Conductor) appSchema(ctx context.Context) (string, error) {
	src, err := c.git(ctx, "show", "HEAD:app/lib/app-schema.ts")
	if err != nil {
		return "", err
	}
	m := schemaName.FindStringSubmatch(src)
	if m == nil {
		return "", errors.New("app/lib/app-schema.ts names no APP_DB_SCHEMA")
	}
	return m[1], nil
}

// migrate runs one migration's statements and records it, going on from
// where an earlier tick stopped.
func (c *Conductor) migrate(ctx context.Context, st *deployState, db, tag string, when int64) error {
	// Read untrimmed: drizzle hashes the file as written.
	file, stderr, err := c.Exec(ctx, nil, "git", "-C", c.Engine, "show", "HEAD:app/drizzle/"+tag+".sql")
	if err != nil {
		return fmt.Errorf("git show: %w: %s", err, strings.TrimSpace(string(stderr)))
	}
	var stmts []string
	for _, stmt := range strings.Split(string(file), "--> statement-breakpoint") {
		if stmt = strings.TrimSpace(stmt); stmt != "" {
			stmts = append(stmts, stmt)
		}
	}
	for i, stmt := range stmts {
		if !ddl.MatchString(stmt) {
			return fmt.Errorf("statement %d isn't one the conductor applies (%s); apply this migration by hand", i+1, clip(firstLine(stmt), 60))
		}
	}
	if st.Migrating == nil || st.Migrating.Tag != tag {
		st.Migrating = &migrating{Tag: tag}
	}
	for i := st.Migrating.Done; i < len(stmts); i++ {
		if err := c.runSQL(ctx, qualify(stmts[i], db)); err != nil {
			return fmt.Errorf("statement %d of %d (%d applied before it): %w", i+1, len(stmts), i, err)
		}
		st.Migrating.Done = i + 1
		if err := c.saveDeploy(*st); err != nil {
			return err
		}
	}
	sum := sha256.Sum256(file)
	if err := c.runSQL(ctx, fmt.Sprintf("INSERT INTO `%s`.`__drizzle_migrations` (hash, created_at) VALUES ('%s', %d)", db, hex.EncodeToString(sum[:]), when)); err != nil {
		return fmt.Errorf("record it (every statement applied): %w", err)
	}
	st.Migrating = nil
	return nil
}

// qualify puts db in front of every table a statement names.
func qualify(stmt, db string) string {
	q := func(re *regexp.Regexp) func(string) string {
		return func(m string) string {
			g := re.FindStringSubmatch(m)
			if g[3] != "" {
				return m // already qualified
			}
			return strings.TrimSuffix(m, "`"+g[2]+"`") + "`" + db + "`.`" + g[2] + "`"
		}
	}
	stmt = tableRef.ReplaceAllStringFunc(stmt, q(tableRef))
	if regexp.MustCompile(`(?i)^RENAME\s+TABLE\b`).MatchString(stmt) {
		stmt = renamed.ReplaceAllStringFunc(stmt, q(renamed))
	}
	return stmt
}

func (c *Conductor) runSQL(ctx context.Context, stmt string) error {
	_, stderr, err := c.Exec(ctx, nil, "internalappsproxy-client", "sql", stmt)
	if err != nil {
		if msg := strings.TrimSpace(string(stderr)); msg != "" {
			return errors.New(strings.TrimPrefix(msg, "error: "))
		}
		return err
	}
	return nil
}

// upload sends the engine's app/ as a new version: its source, a
// description from the commits since the deployed one, and app/catalog.json
// as its catalog entry.
func (c *Conductor) upload(ctx context.Context, appID string, deployed *appVersion, commit string) (*appVersion, error) {
	src, _, err := c.Exec(ctx, nil, "git", "-C", c.Engine, "archive", "--format=tar.gz", "HEAD:app")
	if err != nil {
		return nil, fmt.Errorf("git archive: %w", err)
	}
	catalog, err := c.git(ctx, "show", "HEAD:app/catalog.json")
	if err != nil {
		return nil, err
	}
	// The commits since the deployed one, or the last few when that one is
	// gone from main's history.
	log, err := "", errors.New("nothing deployed")
	if deployed != nil {
		log, err = c.git(ctx, "log", "-n", "20", "--format=%s", deployed.Commit+"..HEAD", "--", "app")
	}
	if err != nil {
		log, _ = c.git(ctx, "log", "-n", "5", "--format=%s", "HEAD", "--", "app")
	}
	desc := "From main " + commit + ": " + strings.Join(strings.Split(log, "\n"), "; ")
	if len(desc) > 1024 {
		desc = desc[:1021] + "..."
	}

	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", `form-data; name="file"; filename="app.tar.gz"`)
	h.Set("Content-Type", "application/gzip")
	part, _ := w.CreatePart(h)
	part.Write(src)
	w.WriteField("description", desc)
	w.WriteField("catalog", catalog)
	w.Close()

	out, err := proxyCall(ctx, c.Exec, body.Bytes(),
		[]string{"--method", "POST", "--header", "Content-Type: " + w.FormDataContentType(), "--timeout", "5m"},
		"internalappsapi", "/apps/"+appID+"/versions")
	if err != nil {
		return nil, err
	}
	var v struct {
		ID      string `json:"internal_app_version_id"`
		Version int    `json:"version"`
	}
	if err := json.Unmarshal(out, &v); err != nil || v.ID == "" {
		return nil, fmt.Errorf("unexpected upload response: %s", firstLine(string(out)))
	}
	return &appVersion{ID: v.ID, Version: v.Version}, nil
}

// callAPI calls internalappsapi and decodes its JSON answer into out.
func (c *Conductor) callAPI(ctx context.Context, method, path string, body []byte, out any) error {
	b, err := Resource("internalappsapi", c.Exec)(ctx, method, path, body)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, out)
}

// git runs git in the engine checkout and returns its trimmed output.
func (c *Conductor) git(ctx context.Context, args ...string) (string, error) {
	out, stderr, err := c.Exec(ctx, nil, "git", append([]string{"-C", c.Engine}, args...)...)
	if err != nil {
		return "", fmt.Errorf("git %s: %w: %s", args[0], err, strings.TrimSpace(string(stderr)))
	}
	return strings.TrimSpace(string(out)), nil
}

func (c *Conductor) loadDeploy() (deployState, error) {
	var st deployState
	b, err := os.ReadFile(filepath.Join(c.State, "deploy.json"))
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	return st, json.Unmarshal(b, &st)
}

func (c *Conductor) saveDeploy(st deployState) error {
	b, _ := json.MarshalIndent(st, "", "  ")
	tmp := filepath.Join(c.State, "deploy.json.tmp")
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(c.State, "deploy.json"))
}

func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	return s
}
