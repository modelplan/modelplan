// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestAppRunsKnowsOnlyTheStretchBetweenTwoEngines(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	t0 := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	engines := map[time.Time]*AppRun{}
	app := 100
	note := func(since, now time.Time) { // one pass of the engine whose first pass was at since
		t.Helper()
		if engines[since] == nil {
			engines[since] = &AppRun{App: app}
		}
		if err := engines[since].Note(cache, now); err != nil {
			t.Fatal(err)
		}
	}
	absent := func(at time.Time, want bool) {
		t.Helper()
		if got := appNotRunning(cache, at); got != want {
			t.Fatalf("%v after the first note: not running %v, want %v", at.Sub(t0), got, want)
		}
	}
	absent(t0, false) // nothing noted yet
	note(t0, t0)
	absent(t0.Add(-time.Hour), false) // before the first engine is unknown
	// The same engine, however long its passes are apart, leaves no stretch.
	note(t0, t0.Add(30*time.Second))
	note(t0, t0.Add(3*time.Hour))
	absent(t0.Add(time.Hour), false)
	// Nor does a new engine of the same app process, which the app starts after a locked or sleeping screen.
	unlocked := t0.Add(9 * time.Hour)
	note(unlocked, unlocked)
	absent(t0.Add(6*time.Hour), false)
	// A new app process soon after leaves none either.
	soon := unlocked.Add(4 * time.Minute)
	app++
	note(soon, soon)
	absent(soon.Add(-time.Minute), false)
	// One that starts much later does, from the margin after the last note to its start.
	late := soon.Add(48 * time.Hour)
	app++
	note(late, late)
	note(late, late.Add(time.Hour))
	absent(soon.Add(4*time.Minute), false)
	absent(soon.Add(6*time.Minute), true)
	absent(late.Add(-time.Second), true)
	absent(late.Add(time.Second), false)
	// A clock set back proves nothing.
	back := late.Add(-time.Hour)
	app++
	note(back, back)
	absent(late.Add(30*time.Minute), false)
	// Old stretches are dropped.
	much := late.Add(appAwayKeep + time.Hour)
	app++
	note(much, much)
	absent(soon.Add(time.Hour), false)
	// With recording off nothing is noted, and the earlier notes are not held against the time it was off.
	t.Setenv("MODELPLAN_HISTORY", "off")
	note(much, much.Add(time.Hour))
	if _, err := os.Stat(AppRunsPath(cache)); !os.IsNotExist(err) {
		t.Fatalf("recording off kept the record: %v", err)
	}
}

func TestAppRunsLeavesARecordItCannotRead(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	at := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	if err := (&AppRun{}).Note(cache, at); err != nil {
		t.Fatal(err)
	}
	newer := `{"schemaVersion":2,"seen":"2026-11-01T09:00:00Z","away":[{"from":"2026-10-01T00:00:00Z","to":"2026-12-01T00:00:00Z"}]}`
	if err := os.WriteFile(AppRunsPath(cache), []byte(newer), 0o600); err != nil {
		t.Fatal(err)
	}
	var run AppRun
	for _, later := range []time.Time{at.Add(time.Hour), at.Add(2 * time.Hour)} {
		if err := run.Note(cache, later); err != nil {
			t.Fatal(err)
		}
	}
	if got, _ := os.ReadFile(AppRunsPath(cache)); string(got) != newer || appNotRunning(cache, at) {
		t.Fatalf("a newer build's record was used or rewritten: %s", got)
	}
}

// An engine reads the record once: later passes write what it holds.
func TestAppRunsReadsTheRecordOnce(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	at := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	var run AppRun
	if err := run.Note(cache, at); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(AppRunsPath(cache), []byte("not a record"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := run.Note(cache, at.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(AppRunsPath(cache)); string(got) != "not a record" {
		t.Fatalf("written again within %v: %s", appSeenEvery, got)
	}
	if err := run.Note(cache, at.Add(appSeenEvery)); err != nil {
		t.Fatal(err)
	}
	var r appRuns
	if _, err := readLedger(AppRunsPath(cache), maxAppRuns, &r); err != nil || !r.Seen.Equal(at.Add(appSeenEvery)) {
		t.Fatalf("seen %v, %v", r.Seen, err)
	}
}

// The stored reason stays one every build knows; the flag beside it changes only what is published for it.
func TestPublishedBindingReasonAcrossStoredShapes(t *testing.T) {
	for stored, want := range map[string]BindingReason{
		`{"bindingReason":"before_cutoff"}`:                        BeforeCutoff,
		`{"bindingReason":"before_cutoff","appNotRunning":true}`:   AppAbsent,
		`{"bindingReason":"two_accounts","appNotRunning":true}`:    TwoAccounts,
		`{"appNotRunning":true}`:                                   SignedOutAtRead,
		`{"bindingReason":"a_later_reason","appNotRunning":false}`: "a_later_reason",
	} {
		var s PerfSession
		if err := json.Unmarshal([]byte(stored), &s); err != nil {
			t.Fatal(err)
		}
		if got := s.PublishedBindingReason(); got != want {
			t.Fatalf("%s: published %q, want %q", stored, got, want)
		}
	}
	// A build without the field reads the reason it always had.
	var older struct {
		BindingReason BindingReason `json:"bindingReason"`
	}
	raw, err := json.Marshal(PerfSession{BindingReason: BeforeCutoff, AppNotRunning: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &older); err != nil || older.BindingReason != BeforeCutoff {
		t.Fatalf("older read %q, %v", older.BindingReason, err)
	}
}
