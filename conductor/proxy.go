package conductor

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

// Exec runs a command with stdin and returns its stdout and stderr.
type Exec func(ctx context.Context, stdin []byte, name string, args ...string) (stdout, stderr []byte, err error)

// RunCommand is the real Exec.
func RunCommand(ctx context.Context, stdin []byte, name string, args ...string) ([]byte, []byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdin = bytes.NewReader(stdin)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	return out, stderr.Bytes(), err
}

// The client exits 1 on any status of 300 or more and names the status only
// in this line of its stderr. 401, 403 and 404 get other wording, and come
// back as plain errors.
var proxyStatus = regexp.MustCompile(`returned HTTP (\d{3})`)

// Proxy calls the app through internalappsproxy-client, which exists only in
// a JPow session and acts as the session's requestor: the app sees the
// person who owns the conductor's schedule in X-Column-User.
func Proxy(app string, run Exec) Do {
	return func(ctx context.Context, method, path string, body []byte) ([]byte, error) {
		args := []string{"--app", app, "--method", method}
		if body != nil {
			args = append(args, "--data", "@-")
		}
		out, stderr, err := run(ctx, body, "internalappsproxy-client", append(args, path)...)
		if err == nil {
			return out, nil
		}
		msg := strings.TrimSpace(string(stderr))
		if m := proxyStatus.FindStringSubmatch(msg); m != nil {
			status, _ := strconv.Atoi(m[1])
			return nil, &StatusError{Status: status, Body: msg}
		}
		if msg != "" {
			err = fmt.Errorf("%w: %s", err, msg)
		}
		return nil, fmt.Errorf("internalappsproxy-client: %w", err)
	}
}
