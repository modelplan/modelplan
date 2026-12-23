// SPDX-License-Identifier: MIT
package quota

import (
	"fmt"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// D507 step 4 (owner 2026-11-30): one retention policy for the key readers' last good reading, through the
// production report and rows. Per reader: a rejected credential keeps the reading stale with the re-auth
// reason; a window whose reset has passed is not shown; the reading is not shown past the keep ceiling;
// another key (an account switch) never shows the previous account's numbers; revoked consent shows
// nothing; the failure back-off holds the next read. Late results from an earlier consent generation are
// covered by TestManagedRevocationDiscardsInFlightResult and the fenced native publish
// (TestProductionLegacyAdmission). Synthetic fixtures only.
func TestD507RetentionTransitions(t *testing.T) {
	for _, id := range []string{"zai", "minimax", "opencodego"} {
		id := id
		t.Run(id, func(t *testing.T) {
			d := lcLegacyHTTP(id)(t)
			cache := t.TempDir()
			at := func(m time.Duration) time.Time { return d.at.Add(m) }
			observe := func(m time.Duration) lcObserve { return lcObserveAt(lcPaths(cache), id, d.source, at(m)) }
			refresh := func(m time.Duration) { lcElapse(); _ = d.refresh(lcPaths(cache), at(m)) }
			refresh(0)
			good := observe(time.Minute)
			if good.account == nil || len(good.account.Windows) == 0 {
				t.Fatalf("fixture: no reading (%+v)", good.sources)
			}

			// A rejected credential: the reading stays, stale, and the row asks for re-auth.
			d.fault(lcHTTP401)
			refresh(10 * time.Minute)
			o := observe(11 * time.Minute)
			if o.account == nil || !o.account.retained {
				t.Fatalf("rejected credential dropped the reading (%+v)", o.sources)
			}
			// The row shows the retained reading (stale_reading); the account carries the re-auth cause.
			if o.row == nil || o.row.Reason.Code != rows.CodeStaleReading || len(o.row.Accounts) != 1 ||
				o.row.Accounts[0].LastFailure == nil || o.row.Accounts[0].LastFailure.Code != rows.CodeHTTP401 {
				t.Fatalf("row %+v, want a stale reading whose last failure is http_401 (re-auth)", o.row)
			}
			if v := lcCheck(o, true); len(v) != 0 {
				t.Fatalf("after a rejected credential: %v", v)
			}

			// Retry timing: the failure back-off holds the next read, then lets it go.
			if NativeDue(lcPaths(cache), at(12*time.Minute)) {
				t.Fatal("a read is due inside the failure back-off")
			}
			if !NativeDue(lcPaths(cache), at(10*time.Minute+nativeRetryAfter)) {
				t.Fatal("no read due after the failure back-off")
			}

			// A window whose reset has passed is not shown as current.
			for _, w := range o.account.Windows {
				if w.ResetsAt == nil || w.ResetsAt.Sub(at(0)) > nativeKeep {
					continue
				}
				after := w.ResetsAt.Sub(at(0)) + time.Minute
				later := observe(after)
				if later.account != nil {
					for _, lw := range later.account.Windows {
						if lw.ResetsAt != nil && lw.ResetsAt.Equal(*w.ResetsAt) {
							t.Fatalf("a retained window is shown after its reset (%s)", w.ResetsAt)
						}
					}
				}
			}

			expired := observe(nativeKeep + 2*time.Minute)
			if expired.account != nil {
				t.Fatal("a reading past the keep ceiling is shown")
			}
			for _, s := range expired.sources {
				if s.Status == "missing" {
					t.Fatalf("an expired reading reads as never read: %+v", s)
				}
			}

			// Account switch: another key, then a failed read. The previous account's numbers never show.
			t.Setenv(nativeReaders[id].KeyEnv, "synthetic-other-account-key")
			d.fault(lcHTTP5xx)
			refresh(nativeRetryAfter + 20*time.Minute)
			if s := observe(nativeRetryAfter + 21*time.Minute); s.account != nil {
				t.Fatal(fmt.Sprintf("another key shows the previous account's reading (%+v)", s.sources))
			}

			// Consent revoked: nothing is shown.
			productionConsent(t, id, false)
			if s := observe(nativeRetryAfter + 22*time.Minute); s.account != nil {
				t.Fatal("revoked consent still shows the reading")
			}
		})
	}
}

// The same retention through the production report and rows for Claude Code's status line (issue 2582):
// a render without limits keeps the reading, a window goes at its reset and the rest at the ceiling.
func TestD507ClaudeStatusLineRetentionTransitions(t *testing.T) {
	s := newSharedReading(t)
	s.weekly, s.five = now.Add(6*24*time.Hour), now.Add(3*time.Hour)
	s.render("open", 40, 30)
	answered := s.at
	shown := func(step string, at time.Time, windows int) {
		t.Helper()
		o := lcObserveAt(lcPaths(s.cache), "claude", "claude-code", at)
		got := 0
		if o.row != nil {
			for _, a := range o.row.Accounts {
				got += len(a.Windows)
			}
		}
		if o.rowsErr != nil || got != windows || o.account == nil || len(o.account.Windows) != windows {
			t.Fatalf("%s: row shows %d windows (%v), report %+v, want %d", step, got, o.rowsErr, o.account, windows)
		}
	}
	shown("first reading", s.at, 2)
	s.render("open", -1, -1)
	shown("a render without limits", s.at, 2)
	shown("at the five-hour reset", s.five, 1)
	shown("a minute before the ceiling", answered.Add(QuotaWindowKeep-time.Minute), 1)
	shown("at the ceiling", answered.Add(QuotaWindowKeep), 0)
}
