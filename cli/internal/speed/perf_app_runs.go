// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"path/filepath"
	"slices"
	"time"
)

// The app's engine runs only while the app does. The stretch between the last time any engine noted itself and the
// first pass of the next one is therefore time in which the app is known not to have run. The file holds times only:
// no account, no session, nothing about what ran.

const (
	appSeenEvery  = time.Minute         // how often a running engine notes that it is there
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
	Away          []appSpan `json:"away,omitempty"`
}

// AppRunsPath is the record under cache. It stands beside the observation log, outside observed/, so writing it
// builds no view.
func AppRunsPath(cache string) string { return filepath.Join(cache, "diagnostics", "app-runs.json") }

// NoteAppRunning records that the app's engine is running at now; since is the time of its first pass. Only the app's
// engine calls it: a command run on its own says nothing about the app.
func NoteAppRunning(cache string, since, now time.Time) error {
	path := AppRunsPath(cache)
	if Off() {
		// With recording off nothing is noted, and what was noted before says nothing about this time.
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	unlock, ok := lock(cache, "app-runs.lock")
	if !ok {
		return nil // the next pass notes it
	}
	defer unlock()
	var r appRuns
	if _, err := readLedger(path, maxAppRuns, &r); err != nil {
		r = appRuns{} // nothing is known from it
	} else if r.SchemaVersion > appRunsSchema {
		return nil // a newer build's
	}
	since, now = since.UTC().Truncate(time.Second), now.UTC().Truncate(time.Second)
	// Not yet noted by this engine or a later one: the stretch before it is judged once.
	first := !r.Seen.IsZero() && r.Seen.Before(since)
	if !first && !now.Before(r.Seen) && now.Sub(r.Seen) < appSeenEvery {
		return nil
	}
	if from := r.Seen.Add(appAwayMargin); first && since.After(from) {
		r.Away = append(r.Away, appSpan{From: from, To: since})
	}
	r.Away = slices.DeleteFunc(r.Away, func(s appSpan) bool { return now.Sub(s.To) > appAwayKeep })
	r.Away = r.Away[max(0, len(r.Away)-maxAppAway):]
	r.SchemaVersion, r.Seen = appRunsSchema, now
	return writeLedger(path, r, maxAppRuns)
}

// appNotRunning: the app is known not to have been running at at. Unknown reads as running.
func appNotRunning(cache string, at time.Time) bool {
	var r appRuns
	if missing, err := readLedger(AppRunsPath(cache), maxAppRuns, &r); missing || err != nil || r.SchemaVersion != appRunsSchema {
		return false
	}
	return slices.ContainsFunc(r.Away, func(s appSpan) bool { return at.After(s.From) && at.Before(s.To) })
}
