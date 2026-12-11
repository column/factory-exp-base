package conductor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/textproto"
	"os"
	"path/filepath"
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
// A migration the new app/ needs and the database lacks holds the upload:
// apps can't change their own schema, so the person runs it.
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
	if err := c.migrated(ctx); err != nil {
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

// migrated is nil when the database has every migration in the engine's
// app/, which the running app reports from its own migrations table. An app
// too old to report one is trusted.
func (c *Conductor) migrated(ctx context.Context) error {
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
	newest := journal.Entries[len(journal.Entries)-1]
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
	if schema.Latest == nil || *schema.Latest < newest.When {
		return fmt.Errorf("migration %s isn't applied yet; run `npm run db:migrate` in app/, and the next tick deploys it", newest.Tag)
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
