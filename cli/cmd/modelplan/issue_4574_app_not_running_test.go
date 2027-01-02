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
		twoDays = 2 * 24 * 60
		never   = -1
	)
	for _, tc := range []struct {
		name string
		// The minutes of the journey at which the app quit and was launched again; never when it did not quit.
		quit, launch int
		turnAt       int
		want         speed.BindingReason
	}{
		{"the app was closed for two days when the turn was made", 5, twoDays - 5, 24 * 60, speed.AppAbsent},
		{"the app ran on and had no reading", never, never, 90, speed.BeforeCutoff},
		{"the screen was locked and the app restarted its engine", never, never, 90, speed.BeforeCutoff},
		// The screen is locked, which stops the engine; the turn ends; the app quits at logout before any unlock.
		{"the turn was made while the screen was locked, before the app quit", 120, twoDays - 5, 90, speed.BeforeCutoff},
		{"the app quit without saying when, as after a crash", never, never, 24 * 60, speed.BeforeCutoff},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(speed.AppClosedEnv, "")
			j := newBindingJourney(t)
			// Two days of journey, on a ledger older than all of it.
			j.start = j.start.Add(-48 * time.Hour)
			j.write(speed.PerfPath(j.st.Dir), fmt.Sprintf(`{"schemaVersion":1,"since":%q,"rows":[]}`, j.start.Add(-2*time.Hour).Format(time.RFC3339)), j.start)
			j.rewriteLogin(0)
			j.verify(0, accountA)
			j.observe(1)
			j.rewriteLogin(2) // Codex renews its sign-in, and no reading follows in time.
			j.turn("away", tc.turnAt)
			if tc.quit != never {
				minute := func(m int) string { return j.start.Add(time.Duration(m) * time.Minute).Format(time.RFC3339) }
				t.Setenv(speed.AppClosedEnv, minute(tc.quit)+","+minute(tc.launch))
			}
			j.restart() // every case ends with another engine than the one that saw the verification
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
