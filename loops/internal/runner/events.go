package runner

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"agentloops/internal/provider"
)

// Event types in events.jsonl.
const (
	RunStarted   = "run_started"
	StateEntered = "state_entered"
	TurnStarted  = "turn_started" // logged before the provider starts anything
	TurnHandle   = "turn_handle"  // the provider's handle for the started turn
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
	Recipe    string              `json:"recipe,omitempty"`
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
	Result   *provider.Result `json:"result,omitempty"`

	// answer
	Outcome string `json:"outcome,omitempty"`
	Note    string `json:"note,omitempty"`

	// run_ended
	End string `json:"end,omitempty"`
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

// eventLog appends to a run's events.jsonl. Only the lock holder writes.
type eventLog struct {
	f   *os.File
	seq int
}

func openLog(dir string) (*eventLog, []Event, error) {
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
	return &eventLog{f: f, seq: len(events)}, events, nil
}

func (l *eventLog) append(ev *Event) error {
	l.seq++
	ev.Seq = l.seq
	ev.Time = time.Now().UTC()
	b, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	if _, err := l.f.Write(append(b, '\n')); err != nil {
		return err
	}
	return l.f.Sync()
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
