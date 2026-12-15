// SPDX-License-Identifier: MIT
package quota

import (
	"fmt"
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

// FailQuotaHistoryReadsForTest makes the Forget cleanup's ledger reads report "unreadable" while
// fail(path) is true, as a permission or I/O error would.
func FailQuotaHistoryReadsForTest(t *testing.T, fail func(path string) bool) {
	t.Helper()
	prev := readHistoryLedger
	readHistoryLedger = func(path string, limit int64) ([]byte, string) {
		if fail(path) {
			return nil, "unreadable"
		}
		return prev(path, limit)
	}
	t.Cleanup(func() { readHistoryLedger = prev })
}

// SavedLoginWindowForTest marks w as a saved-sign-in reading, as the Codex account reader does.
func SavedLoginWindowForTest(w Window) Window { w.savedLogin = true; return w }

func ApplyCodexAccountForTest(r *Report, cache string, now time.Time) { applyAccount(r, cache, now) }

// CodexScopeReplayForTest uses the real account reader with a saved-login
// response and a synthetic runtime whose successful fallback has one window.
func CodexScopeReplayForTest(t *testing.T, at time.Time) (cache string, read func(time.Time), reject func()) {
	t.Helper()
	home, srv, _, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, at.Add(72*time.Hour)))
	week, hour := at.Add(7*24*time.Hour), at.Add(5*time.Hour)
	srv.body = []byte(fmt.Sprintf(`{"plan_type":"pro","rate_limit":{"secondary_window":{"used_percent":43,"limit_window_seconds":604800,"reset_at":%d}}}`, week.Unix()))
	bin, _ := fakeCodex(t, fmt.Sprintf(`{"rateLimits":{"planType":"pro","primary":{"usedPercent":12,"windowDurationMins":300,"resetsAt":%d}}}`, hour.Unix()))
	cache = t.TempDir()
	read = func(now time.Time) {
		t.Helper()
		if err := RefreshCodexAccount(t.Context(), cache, bin, now); err != nil {
			t.Fatal(err)
		}
	}
	reject = func() {
		srv.mu.Lock()
		srv.status = 401
		srv.mu.Unlock()
	}
	return cache, read, reject
}
