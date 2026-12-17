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
	if !first[0] || first[1] {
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

func TestClaimWeeklyPaceWarningsAcrossConditions(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	reset := now.Add(48 * time.Hour)
	scope := "|claude-code||weekly||" + reset.Format(time.RFC3339)
	keys := []string{"window_pace_warning" + scope, "window_near_warning" + scope}
	results := make(chan bool, len(keys))
	for _, key := range keys {
		go func() { results <- ClaimPaceWarning(dir, key, reset, now) }()
	}
	claims := 0
	for range keys {
		if <-results {
			claims++
		}
	}
	if claims != 1 {
		t.Fatalf("concurrent weekly claims = %d, want 1", claims)
	}
	for _, key := range keys {
		if ClaimPaceWarning(dir, key, reset, now) {
			t.Fatalf("second weekly condition claimed the same cycle: %s", key)
		}
	}
}
