// SPDX-License-Identifier: MIT
package main

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/speed"
)

// #4574: work left out of an account because it is older than the verification says so when it was done while the app
// was not running. Only the published reason differs; the account it is counted to and the stored reason do not.
func TestCodexSessionRecordedWhileTheAppWasNotRunning(t *testing.T) {
	const (
		runsOn     = iota // the same engine throughout
		newEngine         // the app stopped and started its engine, as for a locked screen
		appStarted        // the app was closed and opened again
		twoDays    = 2 * 24 * 60
	)
	for _, tc := range []struct {
		name   string
		engine int
		turnAt int
		want   speed.BindingReason
	}{
		{"the app was closed for two days when the turn was made", appStarted, 24 * 60, speed.AppAbsent},
		{"the app ran on and had no reading", runsOn, 90, speed.BeforeCutoff},
		{"the app stayed open and restarted its engine", newEngine, 90, speed.BeforeCutoff},
		// The app noted itself at minute 1; a start soon after proves no absence.
		{"the turn was within the margin of the last note", appStarted, 4, speed.BeforeCutoff},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := newBindingJourney(t)
			// Two days of journey, on a ledger older than all of it.
			j.start = j.start.Add(-48 * time.Hour)
			j.write(speed.PerfPath(j.st.Dir), fmt.Sprintf(`{"schemaVersion":1,"since":%q,"rows":[]}`, j.start.Add(-2*time.Hour).Format(time.RFC3339)), j.start)
			j.rewriteLogin(0)
			j.verify(0, accountA)
			j.observe(1)
			j.rewriteLogin(2) // Codex renews its sign-in, and no reading follows in time.
			j.turn("away", tc.turnAt)
			switch tc.engine {
			case newEngine:
				j.restart()
			case appStarted:
				process := appProcess
				t.Cleanup(func() { appProcess = process })
				appProcess = func() int { return process() + 1 }
				j.restart()
			}
			ref := j.verify(twoDays, accountA)
			j.observe(twoDays + 1)
			got := j.usage(ref)
			if len(got.accounts) != 0 || got.reasons[tc.want] != got.total {
				t.Fatalf("accounts %v, reasons %v; want all %d tokens without an account as %q", got.accounts, got.reasons, got.total, tc.want)
			}
			stored, err := os.ReadFile(speed.PerfPath(j.st.Dir))
			if err != nil {
				t.Fatal(err)
			}
			// Older builds know before_cutoff only, so that stays the stored reason.
			if !strings.Contains(string(stored), `"bindingReason":"before_cutoff"`) || strings.Contains(string(stored), string(speed.AppAbsent)) {
				t.Fatalf("stored reason: %s", stored)
			}
			// Later passes and another restart keep what was decided.
			j.restart()
			j.observe(twoDays + 100)
			if again := j.usage(ref); again.reasons[tc.want] != again.total {
				t.Fatalf("after another start: %v", again.reasons)
			}
		})
	}
}
