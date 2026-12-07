// SPDX-License-Identifier: MIT
package quota

import (
	"testing"
	"time"
)

// Test-only seams for package quota_test (saved_login_history_forget_test.go), which imports the
// history package; history imports quota, so that test cannot live in package quota itself.

var SavedLoginHistoryNow = acctNow

func SavedLoginHistoryFixture(t *testing.T) (cache string, refreshAt func(time.Time)) {
	t.Helper()
	home, _, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache = t.TempDir()
	return cache, func(at time.Time) {
		t.Helper()
		if err := RefreshCodexAccount(t.Context(), cache, bin, at); err != nil {
			t.Fatal(err)
		}
		if s := loadAccount(cache); s == nil || s.Route != "oauth" {
			t.Fatalf("not a saved-sign-in reading: %+v", s)
		}
	}
}

func ApplyCodexAccountForTest(r *Report, cache string, now time.Time) { applyAccount(r, cache, now) }
