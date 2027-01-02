// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/profile"
)

// The app stops its engine while the screen is locked or asleep and can quit before it starts another one, so an engine
// cannot tell when the app was closed. The app can: it keeps the time of a normal quit, and at its next launch writes
// that time and the launch time to AppClosedPath. A run that ends any other way leaves no time, and nothing is claimed
// for it. An engine notes that stretch in its own record, so that earlier ones are kept.
// The record holds times only: no account, no session, nothing about what ran.

const (
	appAwayKeep   = 45 * 24 * time.Hour // longer than any view of sessions looks back
	maxAppAway    = 64
	appRunsSchema = 1
	maxAppRuns    = 64 << 10
)

type appSpan struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

type appRuns struct {
	SchemaVersion int       `json:"schemaVersion"`
	Away          []appSpan `json:"away,omitempty"`
}

// AppRunsPath is the record under cache. It stands beside the observation log, outside observed/, so writing it
// builds no view.
func AppRunsPath(cache string) string { return filepath.Join(cache, "diagnostics", "app-runs.json") }

// AppClosedPath is where the app writes "<quit>,<launch>" in RFC 3339 (UncleanQuitMarker.swift). There is no such
// file outside the Mac app.
func AppClosedPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(profile.AppSupportDir(home), "closed.span")
}

// AppRun is the stretch one engine was told the app was closed, until it is written down. After that the engine neither
// reads nor writes the record again. Only the app's engine has one: a command run on its own says nothing about the app.
type AppRun struct {
	closed appSpan
	resets int64 // ledgerResets when the engine started
	done   bool
}

// NewAppRun reads what the app wrote at path. It is made when the engine starts, so that a reset from then on leaves
// the stretch unwritten.
func NewAppRun(cache, path string) *AppRun {
	a := &AppRun{resets: ledgerResets(cache)}
	closed, _ := os.ReadFile(path)
	from, to, _ := strings.Cut(string(closed), ",")
	f, fromErr := time.Parse(time.RFC3339, from)
	t, toErr := time.Parse(time.RFC3339, to)
	if fromErr == nil && toErr == nil && f.Before(t) {
		a.closed = appSpan{From: f.UTC(), To: t.UTC()}
	}
	return a
}

// Note writes the stretch down, on the first pass that can.
func (a *AppRun) Note(cache string, now time.Time) error {
	if a.done {
		return nil
	}
	path := AppRunsPath(cache)
	if Off() {
		// With recording off nothing is noted, and what was noted before goes.
		a.done = true
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if a.closed.To.IsZero() || a.closed.To.After(now) { // nothing told, or a clock that cannot be right
		a.done = true
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		return nil // the next pass notes it
	}
	defer unlock()
	if ledgerResets(cache) != a.resets {
		a.done = true // the stretch belongs to the erased profile
		return nil
	}
	var r appRuns
	if _, err := readLedger(path, maxAppRuns, &r); err != nil {
		r = appRuns{} // nothing is known from it
	} else if r.SchemaVersion > appRunsSchema {
		a.done = true // a newer build's record is left as it is
		return nil
	}
	// A later engine of the same launch is told the same stretch.
	if !slices.ContainsFunc(r.Away, func(s appSpan) bool { return s.From.Equal(a.closed.From) }) {
		r.Away = append(r.Away, a.closed)
		r.Away = slices.DeleteFunc(r.Away, func(s appSpan) bool { return now.Sub(s.To) > appAwayKeep })
		r.Away = r.Away[max(0, len(r.Away)-maxAppAway):]
		r.SchemaVersion = appRunsSchema
		if err := writeLedger(path, r, maxAppRuns); err != nil {
			return err
		}
	}
	a.done = true
	return nil
}

// appNotRunning: the app is known not to have been running at at. Unknown reads as running.
func appNotRunning(cache string, at time.Time) bool {
	var r appRuns
	if missing, err := readLedger(AppRunsPath(cache), maxAppRuns, &r); missing || err != nil || r.SchemaVersion != appRunsSchema {
		return false
	}
	return slices.ContainsFunc(r.Away, func(s appSpan) bool { return at.After(s.From) && at.Before(s.To) })
}
