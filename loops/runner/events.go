package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"factory/loops/provider"
)

// Event types in events.jsonl.
const (
	RunStarted   = "run_started"
	StateEntered = "state_entered"
	TurnStarted  = "turn_started" // logged before the provider starts anything
	TurnHandle   = "turn_handle"  // the provider's handle for the started turn
	TurnRetry    = "turn_retry"   // the turn's start failed and is tried again at retry_at
	TurnFinished = "turn_finished"
	LimitSpent   = "limit_spent"
	Waiting      = "waiting"
	Answered     = "answer"
	RunEnded     = "run_ended"
)

// Event is one line of a run's event log. Fields are set by type.
type Event struct {
	Seq  int       `json:"seq"`
	Time time.Time `json:"time"`
	Type string    `json:"type"`

	// run_started
	Task      string              `json:"task,omitempty"`
	Name      string              `json:"name,omitempty"` // the task's short name, unique in its effort
	Recipe    string              `json:"recipe,omitempty"`
	Effort    string              `json:"effort,omitempty"` // a free-text label that groups runs
	Workspace *provider.Workspace `json:"workspace,omitempty"`

	// state_entered, limit_spent, waiting
	State  string `json:"state,omitempty"`
	Reason string `json:"reason,omitempty"`

	// turn_started, turn_handle, turn_finished
	Turn     int              `json:"turn,omitempty"`
	Role     string           `json:"role,omitempty"`
	Provider string           `json:"provider,omitempty"`
	Handle   *provider.Handle `json:"handle,omitempty"`
	Session  string           `json:"session,omitempty"`
	Resumed  bool             `json:"resumed,omitempty"`
	Deadline time.Time        `json:"deadline,omitzero"`
	Command  string           `json:"command,omitempty"` // a script turn's command
	Result   *provider.Result `json:"result,omitempty"`
	// turn_finished: the turn never started, for infrastructure reasons, so
	// the run escalates at once.
	Infra bool `json:"infra,omitempty"`

	// turn_retry: the failed attempt and its error, and when to try again
	Attempt int       `json:"attempt,omitempty"`
	Error   string    `json:"error,omitempty"`
	RetryAt time.Time `json:"retry_at,omitzero"`

	// answer
	Outcome string `json:"outcome,omitempty"`
	Note    string `json:"note,omitempty"`
	By      string `json:"by,omitempty"` // who answered, when not the person who owns the run

	// run_ended
	End string `json:"end,omitempty"`
}

// ErrSeqTaken means the run already has an event with the seq being
// appended: another runner is writing it.
var ErrSeqTaken = errors.New("another runner already wrote that event")

// ErrStarted means Begin found the run already started.
var ErrStarted = errors.New("already started")

// Store keeps one run's event log and turn artifacts. FileStore lets one
// runner at a time open a run with an flock. A remote store can rely on a
// unique (run, seq) instead: a second writer's append fails with ErrSeqTaken,
// and since the runner logs every turn before starting it, the loser starts
// nothing.
type Store interface {
	// Open claims the run for one drive and returns its events so far.
	Open(ctx context.Context) (Log, []Event, error)
	// Events reads the run's events without claiming it.
	Events(ctx context.Context) ([]Event, error)
}

// Log is one drive's claim on a run.
type Log interface {
	// Append records ev, whose Seq is one past the last event's, and fails
	// with ErrSeqTaken if the run already has an event with that Seq. It
	// takes no context: a drive's deadline must not cut an append short.
	Append(ev Event) error
	// SaveTurn keeps one of a turn's artifacts, such as its hand-off.
	SaveTurn(turn int, name string, data []byte) error
	// Close releases the claim.
	Close() error
}

// FileStore is a run's directory: events.jsonl, turns/<n>/ and the lock.
type FileStore struct{ Dir string }

func (s FileStore) Open(context.Context) (Log, []Event, error) {
	lock, err := lockRun(s.Dir)
	if err != nil {
		return nil, nil, err
	}
	l, events, err := openLog(s.Dir)
	if err != nil {
		unlockRun(lock)
		return nil, nil, err
	}
	l.lock = lock
	return l, events, nil
}

func (s FileStore) Events(context.Context) ([]Event, error) {
	events, _, err := readEvents(s.Dir)
	return events, err
}

// readEvents parses events.jsonl. A torn last line, left by a crash in the
// middle of a write, is ignored; good is the length of the intact prefix.
func readEvents(dir string) (events []Event, good int64, err error) {
	data, err := os.ReadFile(filepath.Join(dir, "events.jsonl"))
	if err != nil {
		return nil, 0, err
	}
	for len(data) > 0 {
		i := bytes.IndexByte(data, '\n')
		if i < 0 {
			break // torn: no newline yet
		}
		var ev Event
		if err := json.Unmarshal(data[:i], &ev); err != nil {
			if len(bytes.TrimSpace(data[i+1:])) == 0 {
				break // torn last line
			}
			return nil, 0, fmt.Errorf("events.jsonl line %d: %w", len(events)+1, err)
		}
		events = append(events, ev)
		good += int64(i + 1)
		data = data[i+1:]
	}
	return events, good, nil
}

// fileLog appends to a run's events.jsonl while holding its lock.
type fileLog struct {
	dir  string
	f    *os.File
	lock *os.File
	seq  int
}

func openLog(dir string) (*fileLog, []Event, error) {
	events, good, err := readEvents(dir)
	if err != nil && !os.IsNotExist(err) {
		return nil, nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, "events.jsonl"), os.O_WRONLY|os.O_CREATE, 0o644)
	if err != nil {
		return nil, nil, err
	}
	// Drop a torn tail so the next append starts on a fresh line.
	if err := f.Truncate(good); err != nil {
		f.Close()
		return nil, nil, err
	}
	if _, err := f.Seek(good, 0); err != nil {
		f.Close()
		return nil, nil, err
	}
	return &fileLog{dir: dir, f: f, seq: len(events)}, events, nil
}

func (l *fileLog) Append(ev Event) error {
	if ev.Seq != l.seq+1 {
		return fmt.Errorf("event %d after %d: %w", ev.Seq, l.seq, ErrSeqTaken)
	}
	b, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	if _, err := l.f.Write(append(b, '\n')); err != nil {
		return err
	}
	l.seq = ev.Seq
	return l.f.Sync()
}

func (l *fileLog) SaveTurn(turn int, name string, data []byte) error {
	dir := filepath.Join(l.dir, "turns", strconv.Itoa(turn))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, name), data, 0o644)
}

func (l *fileLog) Close() error {
	err := l.f.Close()
	if l.lock != nil {
		unlockRun(l.lock)
	}
	return err
}

// lockRun takes the run's lock. The kernel drops a flock when its holder
// dies, so a lock left by a killed runner is never stale. The file also
// names the owner's pid for people.
func lockRun(dir string) (*os.File, error) {
	path := filepath.Join(dir, "lock")
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		owner, _ := os.ReadFile(path)
		f.Close()
		return nil, fmt.Errorf("run is owned by another runner (pid %s)", bytes.TrimSpace(owner))
	}
	if err := f.Truncate(0); err != nil {
		f.Close()
		return nil, err
	}
	if _, err := f.WriteAt([]byte(strconv.Itoa(os.Getpid())+"\n"), 0); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func unlockRun(f *os.File) {
	f.Truncate(0)
	f.Close()
}
