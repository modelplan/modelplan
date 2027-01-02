// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func closedFor(from, to time.Time) string {
	return from.Format(time.RFC3339) + "," + to.Format(time.RFC3339)
}

// toldRun is an engine that started after the app wrote closed.
func toldRun(t *testing.T, cache, closed string) *AppRun {
	t.Helper()
	path := filepath.Join(t.TempDir(), "closed.span")
	if err := os.WriteFile(path, []byte(closed), 0o600); err != nil {
		t.Fatal(err)
	}
	return NewAppRun(cache, path)
}

func TestAppRunsKeepsOnlyTheStretchTheAppTold(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	quit := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	launch := quit.Add(48 * time.Hour)
	note := func(closed string, now time.Time) {
		t.Helper()
		if err := toldRun(t, cache, closed).Note(cache, now); err != nil {
			t.Fatal(err)
		}
	}
	absent := func(at time.Time, want bool) {
		t.Helper()
		if got := appNotRunning(cache, at); got != want {
			t.Fatalf("%v after the quit: not running %v, want %v", at.Sub(quit), got, want)
		}
	}
	// Nothing told, or nothing that can be right, leaves no record.
	for _, closed := range []string{"", "x", closedFor(launch, quit), quit.Format(time.RFC3339), closedFor(quit, launch.Add(time.Hour))} {
		note(closed, launch.Add(time.Second))
		if _, err := os.Stat(AppRunsPath(cache)); !os.IsNotExist(err) {
			t.Fatalf("%q was noted: %v", closed, err)
		}
	}
	note(closedFor(quit, launch), launch.Add(time.Second))
	absent(quit.Add(-time.Second), false)
	absent(quit.Add(time.Second), true)
	absent(launch.Add(-time.Second), true)
	absent(launch.Add(time.Second), false)
	// A later engine of the same launch, as after a locked screen, adds nothing.
	before, _ := os.ReadFile(AppRunsPath(cache))
	note(closedFor(quit, launch), launch.Add(9*time.Hour))
	if after, _ := os.ReadFile(AppRunsPath(cache)); string(after) != string(before) {
		t.Fatalf("written twice: %s", after)
	}
	// The next launch adds its own stretch and keeps the earlier one.
	quit2 := launch.Add(24 * time.Hour)
	launch2 := quit2.Add(time.Hour)
	note(closedFor(quit2, launch2), launch2)
	absent(quit.Add(time.Hour), true)
	absent(quit2.Add(time.Minute), true)
	absent(quit2.Add(-time.Minute), false)
	// Old stretches are dropped.
	much := launch2.Add(appAwayKeep + time.Hour)
	note(closedFor(much, much.Add(time.Hour)), much.Add(time.Hour))
	absent(quit.Add(time.Hour), false)
	// With recording off nothing is noted, and the earlier notes are not held against the time it was off.
	t.Setenv("MODELPLAN_HISTORY", "off")
	note(closedFor(much.Add(2*time.Hour), much.Add(3*time.Hour)), much.Add(3*time.Hour))
	if _, err := os.Stat(AppRunsPath(cache)); !os.IsNotExist(err) {
		t.Fatalf("recording off kept the record: %v", err)
	}
}

func TestAppRunsLeavesARecordItCannotRead(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	at := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	newer := `{"schemaVersion":2,"away":[{"from":"2026-10-01T00:00:00Z","to":"2026-12-01T00:00:00Z"}]}`
	if err := os.MkdirAll(filepath.Dir(AppRunsPath(cache)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(AppRunsPath(cache), []byte(newer), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := toldRun(t, cache, closedFor(at.Add(-time.Hour), at)).Note(cache, at); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(AppRunsPath(cache)); string(got) != newer || appNotRunning(cache, at) {
		t.Fatalf("a newer build's record was used or rewritten: %s", got)
	}
}

// `modelplan reset` erases the record. An engine that started before it writes nothing back: neither a stretch it has
// already noted nor one it has still to note.
func TestAppRunsWritesNothingAfterAReset(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	at := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	for name, noted := range map[string]bool{"already noted": true, "not noted yet": false} {
		t.Run(name, func(t *testing.T) {
			cache := t.TempDir()
			run := toldRun(t, cache, closedFor(at.Add(-time.Hour), at))
			if noted {
				if err := run.Note(cache, at); err != nil {
					t.Fatal(err)
				}
			}
			// What a reset does: it lengthens the lock file and removes the data.
			mark := filepath.Join(cache, "observed", "perf.flock")
			if err := os.MkdirAll(filepath.Dir(mark), 0o700); err != nil {
				t.Fatal(err)
			}
			f, err := os.OpenFile(mark, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := f.WriteString("x"); err != nil || f.Close() != nil {
				t.Fatal(err)
			}
			if err := os.Remove(AppRunsPath(cache)); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			for _, later := range []time.Time{at.Add(time.Hour), at.Add(2 * time.Hour)} {
				if err := run.Note(cache, later); err != nil {
					t.Fatal(err)
				}
			}
			if got, err := os.ReadFile(AppRunsPath(cache)); !os.IsNotExist(err) {
				t.Fatalf("written back after the reset: %s, %v", got, err)
			}
		})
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
