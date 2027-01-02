// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"path/filepath"
	"slices"
	"time"
)

// The app stops its engine while the screen is locked or asleep and starts another one afterwards, so a stretch
// without an engine does not show that the app was closed. A different app process does: the stretch between the last
// note of one app process and the first pass of an engine of another is time in which no app ran. The file holds times
// and a process number only: no account, no session, nothing about what ran.

const (
	appSeenEvery  = 2 * time.Minute     // how often a running engine notes that it is there
	appAwayMargin = 5 * time.Minute     // this long after the last note still proves nothing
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
	Seen          time.Time `json:"seen"`
	App           int       `json:"app"` // the process that started the engine which noted last
	Away          []appSpan `json:"away,omitempty"`
}

// AppRunsPath is the record under cache. It stands beside the observation log, outside observed/, so writing it
// builds no view.
func AppRunsPath(cache string) string { return filepath.Join(cache, "diagnostics", "app-runs.json") }

// AppRun is one engine's note that the app is running. The record is read once, at the engine's first note; after that
// it is only written, so an idle engine reads nothing for it. Only the app's engine keeps one: a command run on its own
// says nothing about the app.
type AppRun struct {
	App    int       // the app process that started this engine (its parent)
	since  time.Time // the first pass of this engine
	record appRuns
	read   bool
	keep   bool // a newer build's record: left as it is
}

// Note records that the engine runs at now.
func (a *AppRun) Note(cache string, now time.Time) error {
	now = now.UTC().Truncate(time.Second)
	if a.since.IsZero() {
		a.since = now
	}
	path := AppRunsPath(cache)
	if Off() {
		// With recording off nothing is noted, and what was noted before says nothing about this time.
		*a = AppRun{App: a.App, since: a.since}
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if a.keep || a.read && !now.Before(a.record.Seen) && now.Sub(a.record.Seen) < appSeenEvery {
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
	r := a.record
	if !a.read {
		r = appRuns{}
		if _, err := readLedger(path, maxAppRuns, &r); err != nil {
			r = appRuns{} // nothing is known from it
		} else if r.SchemaVersion > appRunsSchema {
			a.keep = true
			return nil
		}
		// The stretch before this engine, judged once: from the last note of another app process to this first pass.
		if from := r.Seen.Add(appAwayMargin); !r.Seen.IsZero() && r.App != a.App && a.since.After(from) {
			r.Away = append(r.Away, appSpan{From: from, To: a.since})
		}
	}
	r.Away = slices.DeleteFunc(r.Away, func(s appSpan) bool { return now.Sub(s.To) > appAwayKeep })
	r.Away = r.Away[max(0, len(r.Away)-maxAppAway):]
	r.SchemaVersion, r.Seen, r.App = appRunsSchema, now, a.App
	if err := writeLedger(path, r, maxAppRuns); err != nil {
		return err
	}
	a.record, a.read = r, true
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
