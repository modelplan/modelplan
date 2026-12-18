// SPDX-License-Identifier: MIT
package history

import (
	"testing"
	"time"
)

func TestClaimPaceWarningsClaimsTheGroupInOneStep(t *testing.T) {
	dir, now := t.TempDir(), time.Now().UTC()
	reset := now.Add(48 * time.Hour)
	at := reset.Format(time.RFC3339)
	keys := []string{"window_pace_warning|claude-code||weekly||" + at, "window_near_warning|claude-code||weekly||" + at}
	first := ClaimPaceWarnings(dir, keys, []time.Time{reset, reset}, now)
	if !first[0] || !first[1] {
		t.Fatal(first)
	}
	again := ClaimPaceWarnings(dir, keys, []time.Time{reset, reset}, now)
	if again[0] || again[1] {
		t.Fatal("same cycle claimed twice", again)
	}
	if !ClaimPaceWarnings(dir, keys[:1], []time.Time{reset.Add(7 * 24 * time.Hour)}, now)[0] {
		t.Fatal("next cycle must claim again")
	}
}
