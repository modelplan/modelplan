// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// A Codex account must not inherit Claude Code's recent readings, even when the window kind
// matches and the reset time falls inside sameCycle's tolerance (or both are unknown).
func TestAttachRecentSkipsOtherProvider(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	at := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	reset := at.Add(4 * 24 * time.Hour).Unix()
	cache := t.TempDir()
	var claude Account
	for _, reading := range []struct {
		at   time.Time
		used float64
	}{{at.Add(-24 * time.Hour), 20}, {at, 60}} {
		var in StatuslineInput
		raw := fmt.Sprintf(`{"model":{"id":"synthetic-model"},"rate_limits":{"seven_day":{"used_percentage":%g,"resets_at":%d}}}`, reading.used, reset)
		if err := json.Unmarshal([]byte(raw), &in); err != nil {
			t.Fatal(err)
		}
		if err := RecordClaudeCode(cache, in, reading.at); err != nil {
			t.Fatal(err)
		}
		claude = in.Account(reading.at)
	}
	// Control: the Claude account itself does get its history.
	own := claude
	own.Windows = append([]Window(nil), claude.Windows...)
	AttachRecent(cache, &own)
	if len(own.Windows) == 0 || len(own.Windows[0].recent) == 0 {
		t.Fatalf("claude account got no history: %+v", own.Windows)
	}
	for _, withReset := range []bool{true, false} {
		codex := Account{Source: "codex", ObservedAt: at}
		for _, w := range claude.Windows {
			w.recent = nil
			if !withReset {
				w.ResetsAt = nil
			}
			codex.Windows = append(codex.Windows, w)
		}
		AttachRecent(cache, &codex)
		for _, w := range codex.Windows {
			if len(w.recent) != 0 {
				t.Fatalf("codex window %s (reset known=%v) inherited claude samples: %+v", w.Kind, withReset, w.recent)
			}
		}
	}
}
