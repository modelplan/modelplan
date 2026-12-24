// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/quick"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestD692ProviderFileManualRefreshAdmission(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	t.Cleanup(lcRestart)
	cache := t.TempDir()
	start := time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour)
	var calls atomic.Int32
	var limited atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if limited.Load() {
			w.Header().Set("Retry-After", "120")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = w.Write([]byte(emptyLimitsShapes["empty array"]))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")

	for _, step := range []struct {
		name    string
		elapsed time.Duration
		manual  bool
		limited bool
		calls   int32
	}{
		{"automatic empty", 0, false, false, 1},
		{"manual inside spacing", 29 * time.Second, true, false, 1},
		{"manual skips collector backoff", 30 * time.Second, true, true, 2},
		{"manual honors Retry-After", time.Minute, true, false, 2},
		{"manual at Retry-After", 150 * time.Second, true, false, 3},
	} {
		t.Run(step.name, func(t *testing.T) {
			limited.Store(step.limited)
			ctx := context.Background()
			if step.manual {
				ctx = WithManualRefresh(ctx)
			}
			lcElapse()
			p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			if err := ExecuteScopeRefresh(ctx, p, consent.ScopeZaiAccountUsageAPIKey, start.Add(step.elapsed)); err != nil {
				t.Fatal(err)
			}
			if got := calls.Load(); got != step.calls {
				t.Fatalf("HTTP requests = %d, want %d", got, step.calls)
			}
		})
	}
}

func TestD692PastedKeyFailureKeepsUnexpiredWindow(t *testing.T) {
	h := newB121(t)
	h.refresh(context.Background(), h.t0)
	readAt := h.t0.Add(NativeEvery)
	h.fail.Store(true)
	h.refresh(WithManualRefresh(context.Background()), readAt)
	for _, elapsed := range []time.Duration{NativeEvery + time.Minute, 12 * time.Hour, 24*time.Hour - time.Second} {
		at := h.t0.Add(elapsed)
		a := h.account(at)
		if a == nil || len(a.Windows) != 1 || !a.ObservedAt.Equal(h.t0) || !a.retained {
			t.Fatalf("at %s: account %+v, want the unexpired last good reading from %s", at, a, h.t0)
		}
	}
	if a := h.account(h.t0.Add(24 * time.Hour)); a != nil && len(a.Windows) != 0 {
		t.Fatal("the retained ZCode window outlived the retention ceiling")
	}
}

func TestD692FailuresPreserveWindowsUntilTheirOwnReset(t *testing.T) {
	start := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	firstReset, secondReset := start.Add(5*time.Hour), start.Add(7*24*time.Hour)
	unused, exhausted := 0.0, 100.0
	windows := []Window{
		{Kind: "five_hour", UsedPercent: &unused, ObservedAt: start, ResetsAt: &firstReset},
		{Kind: "weekly", UsedPercent: &exhausted, ObservedAt: start, ResetsAt: &secondReset},
	}
	initial := decideDisplay(displayReading{}, displayAttempt{
		ok: true, windows: windows, observedAt: start,
	}, start, displayBoundary{})
	if err := quick.Check(func(sequence []bool) bool {
		got := initial
		for i, empty := range sequence {
			at := start.Add(time.Duration(i+1) * time.Minute)
			attempt := displayAttempt{ok: empty, code: "other", observedAt: at}
			got = decideDisplay(got, attempt, at, displayBoundary{})
			if len(got.windows) != len(windows) || !got.stale || !got.lastGoodAt.Equal(start) {
				return false
			}
		}
		return len(got.windows) == len(windows)
	}, nil); err != nil {
		t.Fatal(err)
	}

	attempt := displayAttempt{code: "http_5xx", observedAt: firstReset}
	got := decideDisplay(initial, attempt, firstReset, displayBoundary{})
	if len(got.windows) != 1 || got.windows[0].Kind != "weekly" ||
		!got.lastGoodAt.Equal(start) || !got.stale || got.reason != attempt.code {
		t.Fatalf("after the five-hour reset: %+v", got)
	}
	for _, boundary := range []displayBoundary{{accountChanged: true}, {consentRevoked: true}} {
		if got := decideDisplay(initial, attempt, firstReset, boundary); len(got.windows) != 0 {
			t.Fatalf("after %+v: %+v", boundary, got)
		}
	}
}

func TestD692ColdStartPreservesUnreadableNativeSnapshot(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("file permissions do not prevent reads by root")
	}
	h := newB121(t)
	path := h.nativePath()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	prior := []byte(`{"schemaVersion":1,"providers":[{"provider":"zai","status":"ok"}]}`)
	if err := os.WriteFile(path, prior, 0200); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0200); err != nil {
		t.Fatal(err)
	}
	h.fail.Store(true)
	h.refresh(context.Background(), h.t0)
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != string(prior) {
		t.Fatalf("cold refresh replaced the unreadable snapshot: %s (%v)", got, err)
	}
}

func TestD692CodexBalanceOnlyDoesNotRefreshTheWindowClock(t *testing.T) {
	home, server, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(24*time.Hour)))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	server.mu.Lock()
	server.body = []byte(`{"plan_type":"pro","rate_limit":null,"credits":{"has_credits":true,"unlimited":false,"balance":"42"}}`)
	server.mu.Unlock()
	balanceAt := acctNow.Add(AccountEvery)
	if err := RefreshCodexAccount(context.Background(), cache, bin, balanceAt); err != nil {
		t.Fatal(err)
	}
	check := func(at time.Time) {
		t.Helper()
		var report Report
		applyAccount(&report, cache, at)
		if len(report.Accounts) != 1 {
			t.Fatalf("at %s: accounts %+v", at, report.Accounts)
		}
		a := report.Accounts[0]
		if len(a.Windows) == 0 || !a.ObservedAt.Equal(acctNow) || !a.retained || a.Credits == nil ||
			a.Credits.Balance == nil || *a.Credits.Balance != 42 || !a.Credits.ObservedAt.Equal(balanceAt) {
			t.Fatalf("at %s: windows and balance have different observation times: %+v", at, a)
		}
	}
	check(balanceAt)
	server.mu.Lock()
	server.status = http.StatusServiceUnavailable
	server.mu.Unlock()
	failedAt := balanceAt.Add(accountRetryAfter)
	if err := RefreshCodexAccount(context.Background(), cache, bin, failedAt); err == nil {
		t.Fatal("the failed read reported success")
	}
	check(failedAt)
}

func TestD692CodexFailedReadKeepsWindowMissingFromLocalFallback(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	goodAccount(t, cache, acctNow)
	at := acctNow.Add(10 * time.Minute)
	if err := RefreshCodexAccount(context.Background(), cache, failingCodex(t), at); err == nil {
		t.Fatal("the failed read reported success")
	}
	used := 5.0
	report := Report{Accounts: []Account{{
		Source: "codex", ObservedAt: at, Windows: []Window{{Kind: "five_hour", UsedPercent: &used, ObservedAt: at}},
	}}}
	applyAccount(&report, cache, at)
	if len(report.Accounts) != 1 || !report.Accounts[0].retained || len(report.Accounts[0].Windows) != 2 ||
		report.Accounts[0].Windows[1].Kind != "weekly" {
		t.Fatalf("a log that lacks the weekly window displaced the retained account: %+v", report.Accounts)
	}
}

func TestD692CodexIdentityOffDoesNotMergeWindowsAcrossAccounts(t *testing.T) {
	home, server, bin, _ := codexOAuthFixture(t)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	cache := t.TempDir()
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(24*time.Hour)))
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if previous := loadAccount(cache); previous == nil || len(previous.Windows) < 2 || previous.SubscriptionRef != "" {
		t.Fatalf("fixture needs an unbound account with multiple windows: %+v", previous)
	}

	at := acctNow.Add(AccountEvery)
	login := codexSignedIn(t, acctNow.Add(24*time.Hour))
	tokens := login["tokens"].(map[string]any)
	tokens["account_id"] = "second-synthetic-account"
	tokens["id_token"] = codexTestJWT(t, map[string]any{"email": "another@example.test"})
	writeCodexAuth(t, home, login)
	server.mu.Lock()
	server.body = []byte(fmt.Sprintf(`{"plan_type":"pro","rate_limit":{"primary_window":{"used_percent":15,"limit_window_seconds":18000,"reset_at":%d}}}`, at.Add(time.Hour).Unix()))
	server.mu.Unlock()
	if err := RefreshCodexAccount(context.Background(), cache, bin, at); err != nil {
		t.Fatal(err)
	}
	var report Report
	applyAccount(&report, cache, at)
	if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 || report.Accounts[0].Windows[0].Kind != "five_hour" {
		t.Fatalf("new unbound account inherited windows: %+v", report.Accounts)
	}
}

func TestD692CodexLoginGenerationControlsRetention(t *testing.T) {
	for _, tc := range []struct {
		name        string
		switchLogin bool
		status      int
		body        string
	}{
		{"new login empty", true, http.StatusOK, `{"plan_type":"pro","rate_limit":{}}`},
		{"new login error", true, http.StatusServiceUnavailable, ``},
		{"new login balance only", true, http.StatusOK, `{"plan_type":"pro","credits":{"has_credits":true,"balance":"42.00"}}`},
		{"same login empty", false, http.StatusOK, `{"plan_type":"pro","rate_limit":{}}`},
		{"same login error", false, http.StatusServiceUnavailable, ``},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home, server, bin, _ := codexOAuthFixture(t)
			t.Setenv("MODELPLAN_IDENTITY", "off")
			cache := t.TempDir()
			login := codexSignedIn(t, acctNow.Add(24*time.Hour))
			writeCodexAuth(t, home, login)
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			if previous := loadAccount(cache); previous == nil || len(previous.Windows) < 2 || previous.SubscriptionRef != "" {
				t.Fatal("fixture needs multiple windows and no identity reference")
			}
			at := acctNow.Add(AccountEvery)
			admission := consent.Capture()
			assertWaiting := func() {
				t.Helper()
				// The old login's local history is still present and unexpired.
				used := 23.0
				report := Report{Accounts: []Account{{Source: "codex", ObservedAt: acctNow, Windows: []Window{{
					Kind: "weekly", UsedPercent: &used, ObservedAt: acctNow,
				}}}}}
				applyAccount(&report, cache, at, admission)
				if _, count := codexProjectedCard(report, admission, at); count != 0 {
					t.Fatalf("new login published %d windows from the old login", count)
				}
				in := admission.RowsInput(at)
				in.Catalogue = []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}}
				AppendReportRows(&in, report, false)
				for _, row := range rows.Build(in).Rows {
					if row.ID == "codex" {
						if row.State != rows.StatePending || row.Reason.Code != rows.CodeNotReadYet {
							t.Fatalf("new login should wait for its first window, got %s (%s)", row.State, row.Reason.Code)
						}
						return
					}
				}
				t.Fatal("new login has no Codex row")
			}
			if tc.switchLogin {
				tokens := login["tokens"].(map[string]any)
				tokens["account_id"] = "second-synthetic-account"
				tokens["id_token"] = codexTestJWT(t, map[string]any{"email": "another@example.test"})
				writeCodexAuth(t, home, login)
				assertWaiting()
			}
			server.mu.Lock()
			server.body, server.status = []byte(tc.body), tc.status
			server.mu.Unlock()
			_ = RefreshCodexAccount(context.Background(), cache, bin, at)
			if got := len(server.usage()); got != 2 {
				t.Fatalf("want two OAuth usage reads, got %d", got)
			}
			if tc.switchLogin {
				assertWaiting()
				if s := loadAccount(cache); s == nil || s.Good != nil || len(s.Windows) != 0 {
					t.Fatal("the new login persisted the old windows")
				}
				return
			}
			var report Report
			applyAccount(&report, cache, at, admission)
			if len(report.Accounts) != 1 || !report.Accounts[0].retained || len(report.Accounts[0].Windows) < 2 || !report.Accounts[0].ObservedAt.Equal(acctNow) {
				t.Fatal("same login lost the last good windows or changed their observation time")
			}
		})
	}
}

// Issue 2582: Claude Code's sessions go through the same decision, per window, from what each render
// is evidence of.
func TestD692ClaudeSessionEvidenceDecidesPerWindow(t *testing.T) {
	start := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	reset := start.Add(72 * time.Hour)
	window := func(kind string, used float64, at time.Time) Window {
		return Window{Kind: kind, UsedPercent: &used, ResetsAt: &reset, ObservedAt: at}
	}
	shared := displayReading{
		windows: []Window{window("five_hour", 60, start), window("weekly", 90, start)},
		backing: map[string]ccEvidence{"five_hour": {Since: start}, "weekly": {Since: start}},
	}
	at := start.Add(time.Minute)
	decide := func(previous displayReading, endpoint string, said map[string]windowSaid, since time.Time, boundary displayBoundary, ws ...Window) displayReading {
		report := ccSessionReading{Key: "session", ObservedAt: at, Since: since}
		for _, w := range ws {
			report.Windows = append(report.Windows, reportedUsage(w))
		}
		return decideDisplay(previous, displayAttempt{ok: true, windows: ws, observedAt: at, endpoint: endpoint,
			sessions: &sessionEvidence{said: said, report: report}}, at, boundary)
	}
	both := func(said windowSaid) map[string]windowSaid {
		return map[string]windowSaid{"five_hour": said, "weekly": said}
	}
	lower := []Window{window("five_hour", 10, at), window("weekly", 20, at)}
	for _, tc := range []struct {
		name                string
		got                 displayReading
		five, weekly        float64
		observed            time.Time
		disputed, unordered bool
	}{
		{"a response lowers", decide(shared, "", both(saidResponse), at, displayBoundary{}, lower...), 10, 20, at, false, false},
		{"a repeat keeps the age", decide(shared, "", both(saidRepeat), start.Add(-time.Hour), displayBoundary{}, lower...), 60, 90, start, true, false},
		{"an unordered first sight is refused", decide(shared, "", both(saidFirstSight), at, displayBoundary{}, lower...), 60, 90, start, true, true},
		{"one window each", decide(shared, "", map[string]windowSaid{"five_hour": saidOmitted, "weekly": saidResponse}, at, displayBoundary{}, lower[1]), -1, 20, at, false, false},
		{"another account", decide(shared, "", both(saidFirstSight), at, displayBoundary{accountChanged: true}, lower...), 10, 20, at, false, false},
		{"another endpoint", decide(shared, "https://gateway.example", both(saidFirstSight), at, displayBoundary{}, lower...), 10, 20, at, false, false},
		{"consent revoked", decide(shared, "", both(saidResponse), at, displayBoundary{consentRevoked: true}, lower...), -1, -1, at, false, false},
	} {
		for kind, want := range map[string]float64{"five_hour": tc.five, "weekly": tc.weekly} {
			w := windowOf(tc.got.windows, kind)
			if want < 0 && w != nil || want >= 0 && (w == nil || *w.UsedPercent != want || !w.ObservedAt.Equal(tc.observed)) {
				t.Errorf("%s: %s = %+v, want %v observed %s", tc.name, kind, w, want, tc.observed)
			}
		}
		if tc.got.disputed != tc.disputed || tc.got.unordered != tc.unordered {
			t.Errorf("%s: disputed %v unordered %v", tc.name, tc.got.disputed, tc.got.unordered)
		}
	}
	// The omission is remembered: what was reported before it does not come back.
	omitted := decide(shared, "", map[string]windowSaid{"five_hour": saidOmitted, "weekly": saidResponse}, at, displayBoundary{}, lower[1])
	again := decide(omitted, "", both(saidRepeat), start, displayBoundary{}, window("five_hour", 60, at), lower[1])
	if windowOf(again.windows, "five_hour") != nil || !again.backing["five_hour"].Dropped {
		t.Errorf("a repeat brought an omitted window back: %+v", again.windows)
	}
}
