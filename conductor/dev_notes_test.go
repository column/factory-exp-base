package conductor

import (
	"encoding/json"
	"testing"
	"time"
)

// A lead_told or lead_stalled note on a run is not progress: it neither
// keeps a stalled run from counting as stalled nor moves when the stall
// began.
func TestDevInterventionsSkipLeadNotes(t *testing.T) {
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	started := now.Add(-48 * time.Hour)
	row := func(seq int, typ string, at time.Time, extra map[string]any) devEvent {
		data := map[string]any{"seq": seq, "type": typ, "time": at}
		for k, v := range extra {
			data[k] = v
		}
		b, _ := json.Marshal(data)
		return devEvent{eventRow: eventRow{RunID: "r1", Seq: seq, Type: typ, Data: b}}
	}
	base := []devEvent{
		row(1, "run_started", started, map[string]any{"recipe": "x", "task": "t", "effort": "p"}),
		row(2, "state_entered", started, map[string]any{"state": "build"}),
	}
	want, _ := deriveInterventions(base, now.Add(-72*time.Hour), now)
	if len(want) != 1 || want[0].Kind != "stalled" {
		t.Fatalf("without notes: %+v", want)
	}
	for _, typ := range []string{leadTold, leadStalled} {
		got, _ := deriveInterventions(append(base[:2:2], row(3, typ, now.Add(-time.Minute), map[string]any{"outcome": "told"})), now.Add(-72*time.Hour), now)
		if len(got) != 1 || got[0].Kind != "stalled" || got[0].At != want[0].At {
			t.Errorf("%s moved the stall: %+v, want %+v", typ, got, want)
		}
	}
}
