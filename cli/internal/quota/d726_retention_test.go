// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func TestD726_CopilotSwitchErasesRetainedGeneration(t *testing.T) {
	isolateHome(t)
	bin, _ := fakeCopilot(t)
	t.Setenv("MODELPLAN_COPILOT", bin)
	cache := t.TempDir()
	first := WithCopilotAccess(context.Background(), CopilotAccess{Allowed: true, LoginGeneration: strings.Repeat("a", 64)})
	second := WithCopilotAccess(context.Background(), CopilotAccess{Allowed: true, LoginGeneration: strings.Repeat("b", 64)})
	if got := collectCopilot(first, nil, cache, now); got.Status != "ok" {
		t.Fatal(got)
	}
	testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_MESSAGE", "synthetic failure")
	at := now.Add(NativeEvery)
	if got := collectCopilot(second, nil, cache, at); len(got.Windows) != 0 {
		t.Fatalf("new generation borrowed the previous reading: %+v", got)
	}
	if state := loadCopilotState(cache); state.Good != nil || state.GoodGeneration != "" {
		t.Fatalf("the previous generation survived a failed read: %+v", state)
	}
	if got := ReadCopilotCache(first, cache, at); got.Reading != nil {
		t.Fatalf("old generation was readable after the switch: %+v", got)
	}
}

func TestD726_D721_DisplayExpiryFollowsEachWindowsOwnClock(t *testing.T) {
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	previous := displayReading{lastGoodAt: now.Add(-time.Hour), windows: []Window{
		{Kind: "weekly", Limit: "one day old", UsedPercent: ptr(float64(10)), ObservedAt: now.Add(-24 * time.Hour), ResetsAt: readerTime(now.Add(72 * time.Hour))},
		{Kind: "weekly", Limit: "still live", UsedPercent: ptr(float64(20)), ObservedAt: now.Add(-23 * time.Hour), ResetsAt: readerTime(now.Add(time.Minute))},
		{Kind: "five_hour", UsedPercent: ptr(float64(30)), ObservedAt: now.Add(-time.Hour), ResetsAt: readerTime(now)},
	}}
	if count := diagnosticWindows(previous.windows, previous.lastGoodAt, now); count != 1 {
		t.Errorf("doctor counted %d windows, want 1", count)
	}
	got := decideDisplay(previous, displayAttempt{}, now, displayBoundary{})
	if len(got.windows) != 1 || got.windows[0].Limit != "still live" || !got.stale {
		t.Fatalf("want only the unreset window observed less than 24 h ago, got %+v", got.windows)
	}
}

func TestD721NativeAndCodexShareTheRetentionCeiling(t *testing.T) {
	t.Run("native", func(t *testing.T) {
		d := lcKiro(t)
		p := lcPaths(t.TempDir())
		if err := d.refresh(p, d.at); err != nil {
			t.Fatal(err)
		}
		for _, elapsed := range []time.Duration{7 * time.Hour, 24 * time.Hour} {
			report := ReadPermitted(p, d.at.Add(elapsed))
			a := replayAccount(report, d.source)
			if elapsed == 24*time.Hour {
				var got string
				for _, s := range report.Sources {
					if s.Source == d.source {
						got = s.Reason
					}
				}
				if got != "last reading older than 24 hours" {
					t.Errorf("stale reason = %q, want the shared 24-hour ceiling", got)
				}
			}
			if elapsed < 24*time.Hour && (a == nil || !a.Stale || len(a.Windows) != 2) || elapsed == 24*time.Hour && a != nil {
				t.Errorf("wrong native retention after %s: %+v", elapsed, a)
			}
		}
	})
	t.Run("codex", func(t *testing.T) {
		isolateHome(t)
		cache := t.TempDir()
		goodAccount(t, cache, acctNow)
		_ = RefreshCodexAccount(context.Background(), cache, failingCodex(t), acctNow.Add(10*time.Minute))
		for _, elapsed := range []time.Duration{7 * time.Hour, 24 * time.Hour} {
			var r Report
			applyAccount(&r, cache, acctNow.Add(elapsed))
			if elapsed < 24*time.Hour && (len(r.Accounts) != 1 || len(r.Accounts[0].Windows) != 1 || r.Accounts[0].Windows[0].Kind != "weekly") || elapsed == 24*time.Hour && len(r.Accounts) != 0 {
				t.Errorf("wrong Codex retention after %s: %d accounts", elapsed, len(r.Accounts))
			}
		}
	})
}

func TestD721PartialRefreshDoesNotRenewLegacyWindow(t *testing.T) {
	firstAt := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	refreshAt := firstAt.Add(23 * time.Hour)
	before := displayReading{lastGoodAt: firstAt, windows: []Window{
		{Kind: "weekly", UsedPercent: ptr(float64(10))},
	}}
	refresh := displayAttempt{ok: true, observedAt: refreshAt, windows: []Window{
		{Kind: "five_hour", UsedPercent: ptr(float64(20)), ObservedAt: refreshAt},
	}}
	after := decideDisplay(before, refresh, refreshAt, displayBoundary{})
	got := decideDisplay(after, displayAttempt{}, firstAt.Add(24*time.Hour), displayBoundary{})
	if len(got.windows) != 1 || got.windows[0].Kind != "five_hour" {
		t.Fatalf("a partial refresh renewed the legacy weekly window: %d windows", len(got.windows))
	}
}

func TestD726CodexWalletSurvivesIndependentWindowExpiry(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	windowAt := acctNow
	walletAt := windowAt.Add(23 * time.Hour)
	goodAccount(t, cache, windowAt)
	good := loadAccount(cache)
	wallet := creditsFrom(true, false, json.RawMessage(`"37.5"`), walletAt)
	attempt := &accountSnap{
		SchemaVersion: 1,
		ObservedAt:    walletAt,
		Status:        "error",
		ErrorCode:     "rpc_error",
		Good:          good,
		Usage:         wallet,
		UsageRead:     true,
	}
	if err := save(cache, attempt); err != nil {
		t.Fatal(err)
	}

	var report Report
	applyAccount(&report, cache, windowAt.Add(24*time.Hour))
	if len(report.Accounts) != 1 {
		t.Fatalf("fresh wallet was dropped after the quota window expired: %+v", report)
	}
	got := report.Accounts[0]
	if len(got.Windows) != 0 {
		t.Fatalf("expired quota window remained visible: %+v", got.Windows)
	}
	if got.Credits == nil || got.Credits.Balance == nil || *got.Credits.Balance != 37.5 || !got.Credits.ObservedAt.Equal(walletAt) {
		t.Fatalf("new wallet reading lost its value or observation time: %+v", got.Credits)
	}
}

// A real failed refresh after the quota window ages out must carry forward a
// newer wallet fact on its own observation clock.
func TestD726CodexFailedRefreshKeepsFreshWalletAfterWindowExpiry(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	walletAt := acctNow.Add(23 * time.Hour)
	good, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	balanceOnly := `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"37.5"}}}}`
	balanceRead, _ := fakeCodex(t, balanceOnly)
	if err := RefreshCodexAccount(context.Background(), cache, balanceRead, walletAt); err != nil {
		t.Fatalf("balance-only reading should complete: %v", err)
	}
	if prior := loadAccount(cache); prior.Status != "error" || prior.Good == nil || prior.Good.Usage == nil || !prior.Good.Usage.ObservedAt.Equal(walletAt) {
		t.Fatalf("balance-only response was not retained beside the old window: %+v", prior)
	}
	failedAt := acctNow.Add(24 * time.Hour)
	if err := RefreshCodexAccount(context.Background(), cache, failingCodex(t), failedAt); err == nil {
		t.Fatal("a failing Codex reported success")
	}
	failed := loadAccount(cache)
	var report Report
	applyAccount(&report, cache, failedAt)
	if len(report.Accounts) != 1 {
		t.Fatalf("fresh wallet should keep the Codex account visible: %+v", report)
	}
	a := report.Accounts[0]
	if len(a.Windows) != 0 {
		t.Fatalf("expired quota windows remained visible: %+v", a.Windows)
	}
	if a.Credits == nil || a.Credits.Balance == nil || *a.Credits.Balance != 37.5 || !a.Credits.ObservedAt.Equal(walletAt) {
		t.Fatalf("wallet value or original observation time lost after failed refresh: %+v (snapshot %+v)", a.Credits, failed)
	}
}

func TestD726CodexWalletFallbackDoesNotBindToSessionLog(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	walletAt := acctNow.Add(23 * time.Hour)
	good, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	balanceOnly := `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"37.5"}}}}`
	balanceRead, _ := fakeCodex(t, balanceOnly)
	if err := RefreshCodexAccount(context.Background(), cache, balanceRead, walletAt); err != nil {
		t.Fatalf("balance-only reading should complete: %v", err)
	}
	failedAt := acctNow.Add(24 * time.Hour)
	if err := RefreshCodexAccount(context.Background(), cache, failingCodex(t), failedAt); err == nil {
		t.Fatal("a failing Codex reported success")
	}
	logAt := failedAt.Add(time.Minute)
	logAccount := Account{Source: "codex", Plan: "session-log plan", ObservedAt: logAt, Windows: []Window{{Kind: "weekly", ObservedAt: logAt}}}
	report := Report{Accounts: []Account{logAccount}}
	applyAccount(&report, cache, logAt)
	if len(report.Accounts) != 2 {
		t.Fatalf("expected separate log and wallet facts: %+v", report.Accounts)
	}
	var sawLog, sawWallet bool
	for _, a := range report.Accounts {
		switch {
		case a.Plan == "session-log plan":
			sawLog = len(a.Windows) == 1 && a.Credits == nil && a.Subscription == nil
		case a.Credits != nil:
			sawWallet = a.Subscription == nil && len(a.Windows) == 0 && a.Credits.Balance != nil && *a.Credits.Balance == 37.5 && a.Credits.ObservedAt.Equal(walletAt)
		}
	}
	if !sawLog || !sawWallet {
		t.Fatalf("session log and wallet were not kept separate: %+v", report.Accounts)
	}
}

func TestD726CodexMissingRuntimeKeepsFreshWalletAfterWindowExpiry(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	good, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	walletAt := acctNow.Add(23 * time.Hour)
	balanceOnly := `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"37.5"}}}}`
	balanceRead, _ := fakeCodex(t, balanceOnly)
	if err := RefreshCodexAccount(context.Background(), cache, balanceRead, walletAt); err != nil {
		t.Fatal(err)
	}
	failedAt := acctNow.Add(24 * time.Hour)
	_ = RefreshCodexAccount(context.Background(), cache, "", failedAt)
	if failed := loadAccount(cache); failed == nil || failed.Status == "ok" || failed.ErrorCode != "not_found" {
		t.Fatalf("expected a recorded missing-runtime failure, got %+v", failed)
	}
	var report Report
	applyAccount(&report, cache, failedAt)
	if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 0 {
		t.Fatalf("expected wallet only after missing runtime, got %+v", report.Accounts)
	}
	credits := report.Accounts[0].Credits
	if credits == nil || credits.Balance == nil || *credits.Balance != 37.5 || !credits.ObservedAt.Equal(walletAt) {
		t.Fatalf("missing runtime dropped the fresh wallet: %+v", credits)
	}
}

func TestD726CodexLoginSwitchDoesNotCarryWallet(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	writeLogin := func(token string) {
		t.Helper()
		if err := os.MkdirAll(CodexHome(), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(CodexHome(), "auth.json"), []byte(`{"access_token":"`+token+`"}`), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeLogin("account-a")
	good, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	walletAt := acctNow.Add(23 * time.Hour)
	balanceOnly := `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"37.5"}}}}`
	balanceRead, _ := fakeCodex(t, balanceOnly)
	if err := RefreshCodexAccount(context.Background(), cache, balanceRead, walletAt); err != nil {
		t.Fatal(err)
	}
	partialAt := acctNow.Add(23*time.Hour + 30*time.Minute)
	sameLogin, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, sameLogin, partialAt); err != nil {
		t.Fatal(err)
	}
	partial := loadAccount(cache)
	if partial.Usage == nil || !partial.Usage.ObservedAt.Equal(walletAt) {
		t.Fatalf("same-login partial refresh dropped the wallet or rebound its clock: %+v", partial)
	}
	writeLogin("account-b")
	accountB, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, accountB, acctNow.Add(24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	s := loadAccount(cache)
	if s == nil || s.Status != "ok" || len(s.Windows) == 0 || s.Usage != nil || s.UsageRead {
		t.Fatalf("account B inherited account A's wallet: %+v", s)
	}
	var report Report
	applyAccount(&report, cache, acctNow.Add(24*time.Hour))
	for _, a := range report.Accounts {
		if a.Credits != nil {
			t.Fatalf("account B report inherited account A's wallet: %+v", report.Accounts)
		}
	}
}

func TestD726CodexAbsentAuthStillFencesWalletByVerifiedSubscription(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	testenv.SetToolFixture(t, "MODELPLAN_TEST_CODEX_EMAIL", "account-a@example.com")
	good, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	walletAt := acctNow.Add(23 * time.Hour)
	balanceOnly := `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"37.5"}}}}`
	balanceRead, _ := fakeCodex(t, balanceOnly)
	if err := RefreshCodexAccount(context.Background(), cache, balanceRead, walletAt); err != nil {
		t.Fatal(err)
	}
	if saved := loadAccount(cache); saved.LoginGeneration != codexLoginAbsent || saved.Usage == nil {
		t.Fatalf("fixture did not exercise an unbound local login generation: %+v", saved)
	}
	testenv.SetToolFixture(t, "MODELPLAN_TEST_CODEX_EMAIL", "account-b@example.com")
	accountB, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, accountB, acctNow.Add(24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	s := loadAccount(cache)
	if s == nil || s.Status != "ok" || s.SubscriptionRef == "" || s.Usage != nil || s.UsageRead {
		t.Fatalf("account B inherited account A's wallet without an auth.json generation: %+v", s)
	}
	var report Report
	applyAccount(&report, cache, acctNow.Add(24*time.Hour))
	for _, a := range report.Accounts {
		if a.Credits != nil {
			t.Fatalf("account B report inherited account A's wallet: %+v", report.Accounts)
		}
	}
}

func TestD726CodexWalletSurvivesMissingRuntimeReturning(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	good, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	walletAt := acctNow.Add(23 * time.Hour)
	balanceOnly := `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"37.5"}}}}`
	balanceRead, _ := fakeCodex(t, balanceOnly)
	if err := RefreshCodexAccount(context.Background(), cache, balanceRead, walletAt); err != nil {
		t.Fatal(err)
	}
	missingAt := acctNow.Add(24 * time.Hour)
	_ = RefreshCodexAccount(context.Background(), cache, "", missingAt)
	missing := loadAccount(cache)
	if missing.Usage == nil || !missing.Usage.ObservedAt.Equal(walletAt) {
		t.Fatalf("missing-runtime snapshot lost the wallet: %+v", missing)
	}
	returnedAt := missingAt.Add(accountRetryAfter)
	returned, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, returned, returnedAt); err != nil {
		t.Fatal(err)
	}
	s := loadAccount(cache)
	if s.Usage == nil || s.Usage.Balance == nil || *s.Usage.Balance != 37.5 || !s.Usage.ObservedAt.Equal(walletAt) {
		t.Fatalf("returning same-login runtime lost or rebound the wallet clock: %+v", s)
	}
	var report Report
	applyAccount(&report, cache, returnedAt)
	if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) == 0 || report.Accounts[0].Credits == nil ||
		report.Accounts[0].Credits.Balance == nil || *report.Accounts[0].Credits.Balance != 37.5 ||
		!report.Accounts[0].Credits.ObservedAt.Equal(walletAt) {
		t.Fatalf("returning runtime report lost the wallet or old window state: snapshot=%+v report=%+v", s, report.Accounts)
	}
}

func TestD726CodexSavedLoginWalletIsNotRelabeledInPassiveMode(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if saved := loadAccount(cache); saved.Route != "oauth" || saved.Usage == nil || saved.Admission == nil ||
		saved.Admission.Scope != consent.ScopeCodexAccountUsageSavedLogin {
		t.Fatalf("OAuth wallet fixture lacks saved-login provenance: %+v", saved)
	}
	t.Setenv("MODELPLAN_READERS", "passive")
	_ = RefreshCodexAccount(context.Background(), cache, "", acctNow.Add(10*time.Minute))
	failed := loadAccount(cache)
	if failed.Status == "ok" || failed.Usage == nil {
		t.Fatalf("expected the no-binary refresh to exercise retained wallet handling: %+v", failed)
	}
	var persisted map[string]any
	b, err := os.ReadFile(accountPath(cache))
	if err != nil || json.Unmarshal(b, &persisted) != nil {
		t.Fatalf("read persisted wallet provenance: %v", err)
	}
	usageAdmission, _ := persisted["usageAdmission"].(map[string]any)
	if usageAdmission["scope"] != consent.ScopeCodexAccountUsageSavedLogin {
		t.Fatalf("saved-login wallet was relabeled by runtime-only failure: %+v", persisted)
	}
	var report Report
	applyAccount(&report, cache, acctNow.Add(10*time.Minute))
	for _, a := range report.Accounts {
		if a.Credits != nil {
			t.Fatalf("passive mode displayed a saved-login wallet: %+v", report.Accounts)
		}
	}
}

// A successful partial response may add and update facts without restarting
// the clock on a fact it did not observe.
func TestD726_RetentionKeepsFactsUntilTheirOwnDeadline(t *testing.T) {
	start := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	requests := int64(4)
	before := displayReading{lastGoodAt: start, windows: []Window{
		{Kind: "spend", Limit: "Monthly spend", UsedUSD: ptr(0), ObservedAt: start},
		{Kind: "monthly", Limit: "Unlimited", Requests: &RequestUsage{Unlimited: true}, ObservedAt: start},
		{Kind: "weekly", Limit: "Requests", Requests: &RequestUsage{Used: &requests}, ObservedAt: start, ResetsAt: readerTime(start.Add(7 * time.Hour))},
	}}
	now := start.Add(6 * time.Hour)
	atSix := decideDisplay(before, displayAttempt{ok: true, windows: []Window{
		{Kind: "five_hour", UsedPercent: ptr(44), ObservedAt: now},
	}, observedAt: now}, now, displayBoundary{})
	if len(atSix.windows) != 4 {
		t.Fatalf("six hours: got %d facts, want 4", len(atSix.windows))
	}
	for i := 0; i < 3; i++ {
		if atSix.windows[i].Limit != before.windows[i].Limit || !atSix.windows[i].ObservedAt.Equal(start) {
			t.Fatalf("partial refresh rebound fact %d: %+v", i, atSix.windows[i])
		}
	}

	atReset := decideDisplay(atSix, displayAttempt{}, start.Add(7*time.Hour), displayBoundary{})
	if len(atReset.windows) != 3 || atReset.windows[0].Limit != "Monthly spend" || atReset.windows[1].Limit != "Unlimited" {
		t.Fatalf("wrong facts at the count's reset: %+v", atReset.windows)
	}
	atCeiling := decideDisplay(atReset, displayAttempt{}, start.Add(24*time.Hour), displayBoundary{})
	if len(atCeiling.windows) != 1 || atCeiling.windows[0].Kind != "five_hour" {
		t.Fatalf("the two unreset facts expire on their own 24-hour clock: %+v", atCeiling.windows)
	}
}

func TestD726KiroSwitchDoesNotBorrowPreviousAccount(t *testing.T) {
	isolateHome(t)
	pro, _ := fakeKiro(t, `{"success":true,"data":{"planName":"KIRO PRO","billingCycleReset":"2026-12-20","usageBreakdowns":[{"resourceType":"CREDIT","displayName":"Credits","used":250,"limit":1000,"hasLimit":true},{"resourceType":"AGENTIC_REQUEST","displayName":"Agentic requests","percentage":40,"limit":500}]}}`)
	free, _ := fakeKiro(t, `{"success":true,"data":{"planName":"KIRO FREE","billingCycleReset":"2026-12-20","usageBreakdowns":[{"resourceType":"AGENTIC_REQUEST","displayName":"Agentic requests","percentage":10,"limit":50}]}}`)
	t.Setenv("MODELPLAN_KIRO", pro)
	productionConsent(t, "kiro", true)
	a := verifyRuntimeReplacement(t, "kiro", func() { t.Setenv("MODELPLAN_KIRO", free) })
	if a.Plan != "KIRO FREE" {
		t.Fatalf("replacement card has old plan %q", a.Plan)
	}
}

func TestD726CopilotSwitchDoesNotBorrowPreviousAccount(t *testing.T) {
	_ = lcCopilot(t)
	verifyRuntimeReplacement(t, "copilot", func() {
		testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_QUOTA", `{"quotaSnapshots":{"chat":{"entitlementRequests":-1}}}`)
	})
}

func TestD726AntigravitySwitchDoesNotBorrowPreviousAccount(t *testing.T) {
	isolateHome(t)
	var response atomic.Value
	response.Store(antigravityFixture)
	server, _ := antigravityTestServer(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, response.Load().(string))
	})
	old := antigravityCommand
	t.Cleanup(func() { antigravityCommand = old })
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) {
		return []byte(fmt.Sprintf("%d %d language_server /app/language_server --app_data_dir antigravity --csrf_token %s --extension_server_port %d\n", server.PID, os.Getuid(), server.CSRF, server.Port)), nil
	}
	productionConsent(t, "antigravity", true)
	verifyRuntimeReplacement(t, "antigravity", func() {
		response.Store(`{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[{"modelOrAlias":{"model":"MODEL_GEMINI"},"quotaInfo":{"remainingFraction":0.75}}]}}}`)
	})
}

func verifyRuntimeReplacement(t *testing.T, tool string, switchAccount func()) *Account {
	t.Helper()
	p := lcPaths(t.TempDir())
	read := func(at time.Time, count int) *Account {
		t.Helper()
		if err := RefreshNative(context.Background(), p, at); err != nil {
			t.Fatal(err)
		}
		account := replayAccount(ReadPermitted(p, at), "native:"+tool)
		if account == nil || len(account.Windows) != count {
			t.Fatalf("reading at %s: got %+v, want %d windows", at, account, count)
		}
		for _, window := range account.Windows {
			if !window.ObservedAt.Equal(at) {
				t.Fatalf("account borrowed an earlier window: %+v", window)
			}
		}
		return account
	}
	read(now, 2)
	switchAccount()
	return read(now.Add(NativeEvery), 1)
}

func TestD726ClaudeWindowlessSuccessIsNotAFailure(t *testing.T) {
	p := claudeTestPaths(t)
	status, paths := http.StatusOK, []string{}
	claudeTestServer(t, &status, &paths)
	if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	base := nativeClient
	client := *base
	client.Transport = readerFixtureRoundTripper(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/api/oauth/usage" {
			return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header),
				Body: io.NopCloser(strings.NewReader(`{"five_hour":null,"seven_day":null}`)), Request: req}, nil
		}
		return base.Transport.RoundTrip(req)
	})
	nativeClient = &client
	at := claudeTestNow.Add(5 * time.Minute)
	if err := RefreshNative(context.Background(), p, at); err != nil {
		t.Fatal(err)
	}
	state, err := loadReaderState(p.Cache, "claude")
	if err != nil || len(state.Entries) != 1 {
		t.Fatalf("Claude cache: %+v, %v", state, err)
	}
	entry := state.Entries[0]
	if entry.Status != "ok" || entry.LastFailure != nil || state.Failures != 0 {
		t.Fatalf("windowless success recorded as a failure: %+v", entry)
	}
	report := Report{}
	applyManaged(&report, p, "claude", at)
	if len(report.Accounts) != 1 || !report.Accounts[0].retained || !report.Accounts[0].ObservedAt.Equal(claudeTestNow) {
		t.Fatalf("windowless reply renewed the retained account: %+v", report.Accounts)
	}

	expired := claudeTestNow.Add(QuotaWindowKeep)
	if err := RefreshNative(context.Background(), p, expired); err != nil {
		t.Fatal(err)
	}
	state, err = loadReaderState(p.Cache, "claude")
	if err != nil || len(state.Entries) != 1 {
		t.Fatalf("Claude cache after expiry: %+v, %v", state, err)
	}
	entry = state.Entries[0]
	if entry.Account == nil || len(entry.Account.Windows) != 0 || !entry.Account.ObservedAt.Equal(expired) {
		t.Fatalf("successful windowless response lost its observation clock after expiry: %+v", entry)
	}
}

// Q1 ("last read"): a failed or partial refresh never renews an old window's ceiling; sleeping past it,
// a revoked grant or a changed account leaves no old value.
func TestQ1_D726_PartialOrFailedRefreshNeverRenewsAWindowsCeiling(t *testing.T) {
	start := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	weeklyObserved := start.Add(-20 * time.Hour)
	previous := displayReading{lastGoodAt: start.Add(-time.Hour), windows: []Window{
		{Kind: "five_hour", UsedPercent: ptr(60), ObservedAt: start.Add(-time.Hour), ResetsAt: readerTime(start.Add(2 * time.Hour))},
		{Kind: "weekly", UsedPercent: ptr(30), ObservedAt: weeklyObserved, ResetsAt: readerTime(start.Add(120 * time.Hour))},
	}}
	ceiling := func(r displayReading, kind string) *time.Time {
		for _, w := range r.windows {
			if w.Kind == kind {
				return retentionCeiling(quotaWindowObservedAt(w, r.lastGoodAt))
			}
		}
		return nil
	}
	want := weeklyObserved.Add(QuotaWindowKeep)
	partial := decideDisplay(previous, displayAttempt{ok: true, observedAt: start, windows: []Window{
		{Kind: "five_hour", UsedPercent: ptr(65), ObservedAt: start, ResetsAt: readerTime(start.Add(2 * time.Hour))},
	}}, start, displayBoundary{})
	if got := ceiling(partial, "weekly"); got == nil || !got.Equal(want) {
		t.Fatalf("partial refresh moved the weekly ceiling to %v, want %v", got, want)
	}
	failed := decideDisplay(partial, displayAttempt{code: "network"}, start.Add(30*time.Minute), displayBoundary{})
	if got := ceiling(failed, "weekly"); got == nil || !got.Equal(want) {
		t.Fatalf("failed refresh moved the weekly ceiling to %v, want %v", got, want)
	}
	if got := decideDisplay(failed, displayAttempt{code: "network"}, want, displayBoundary{}); ceiling(got, "weekly") != nil {
		t.Fatalf("weekly window outlived its ceiling: %+v", got.windows)
	}
	if got := decideDisplay(failed, displayAttempt{code: "network"}, start.Add(25*time.Hour), displayBoundary{}); len(got.windows) != 0 {
		t.Fatalf("waking past 24 h kept %+v", got.windows)
	}
	for name, boundary := range map[string]displayBoundary{"revoked": {consentRevoked: true}, "signed out": {signedOut: true}, "account changed": {accountChanged: true}} {
		if got := decideDisplay(failed, displayAttempt{code: "network"}, start.Add(time.Hour), boundary); len(got.windows) != 0 {
			t.Errorf("%s kept %+v", name, got.windows)
		}
	}
}

// Q1 replay: the same synthetic report, projected by the production path on a fixed clock, as a new
// client (windowDeadlinesV1) and an old one reads it. Each value leaves at its own deadline; the old
// reader never sees the additive fields; the whole message stays under 1 MiB.
func TestQ1_D726_DisplayDeadlinesReplayForNewAndOldReaders(t *testing.T) {
	start := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	shortObserved, weeklyObserved, walletObserved := start.Add(-time.Hour), start.Add(-20*time.Hour), start.Add(-23*time.Hour)
	report := func(clock time.Time) Report {
		a := Account{Source: "native:kimi", Via: "native", Plan: "pro", ObservedAt: shortObserved,
			Credits: &Credits{Balance: ptr(12), Unit: "credits", ObservedAt: walletObserved},
			Windows: []Window{
				{Kind: "five_hour", WindowMinutes: 300, UsedPercent: ptr(60), ObservedAt: shortObserved, ResetsAt: readerTime(start.Add(2 * time.Hour))},
				{Kind: "weekly", WindowMinutes: 10080, UsedPercent: ptr(30), ObservedAt: weeklyObserved, ResetsAt: readerTime(start.Add(120 * time.Hour))},
			}}
		a.Windows = visibleQuotaWindows(a.Windows, a.ObservedAt, clock)
		Evaluate(&a, clock)
		return Report{EvaluatedAt: clock, Accounts: []Account{a}, Sources: []SourceStatus{{Source: "native:kimi", Status: "ok"}}}
	}
	project := func(clock time.Time, negotiated bool) (rows.Account, []byte) {
		t.Helper()
		in := rows.Input{Now: clock, ConsentGeneration: 7,
			Catalogue: []rows.CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}},
			Consents:  []rows.ConsentRecord{{ToolID: "kimi", State: rows.ConsentAllowed, Generation: 7}}}
		AppendReportRows(&in, report(clock), false)
		p := rows.Build(in)
		if err := rows.Validate(in, p); err != nil {
			t.Fatalf("at %s: %v", clock.Format(time.RFC3339), err)
		}
		message := wire.Success[wire.RowsSnapshot]{JSONRPC: wire.JSONRPC, ID: json.RawMessage("1"), Result: wire.Envelope[wire.RowsSnapshot]{SessionID: "s", StoreEpoch: "e", ConsentGeneration: 7,
			Data: wire.RowsSnapshot{Sequence: 1, Projection: wire.ProjectWithEvents(p, nil, false, false, false, false, false, false, false, false, negotiated)}}}
		b, err := json.Marshal(message)
		if err != nil || len(b) > 1<<20 {
			t.Fatalf("message %d bytes, %v", len(b), err)
		}
		var decoded wire.Success[wire.RowsSnapshot]
		if err := json.Unmarshal(b, &decoded); err != nil {
			t.Fatal(err)
		}
		for _, row := range decoded.Result.Data.Projection.Rows {
			if row.ID == "kimi" && len(row.Accounts) == 1 {
				return row.Accounts[0], b
			}
		}
		t.Fatalf("no kimi account at %s", clock.Format(time.RFC3339))
		return rows.Account{}, nil
	}
	shown := func(a rows.Account, role rows.Role) bool {
		for _, w := range a.Windows {
			if w.Role == role {
				return w.RemainingPercent != nil
			}
		}
		return false
	}
	a, _ := project(start, true)
	for _, w := range a.Windows {
		switch w.Role {
		case rows.RoleSession:
			if w.DisplayUntil == nil || !w.DisplayUntil.Equal(start.Add(2*time.Hour)) || w.DisplayEnds != rows.DisplayEndReset {
				t.Errorf("short window: %v %q, want its reset", w.DisplayUntil, w.DisplayEnds)
			}
		case rows.RoleWeekly:
			if w.DisplayUntil == nil || !w.DisplayUntil.Equal(weeklyObserved.Add(QuotaWindowKeep)) || w.DisplayEnds != rows.DisplayEndRetention {
				t.Errorf("weekly window: %v %q, want its own 24 h ceiling", w.DisplayUntil, w.DisplayEnds)
			}
		}
	}
	if a.Credits == nil || a.Credits.DisplayUntil == nil || !a.Credits.DisplayUntil.Equal(walletObserved.Add(QuotaWindowKeep)) {
		t.Errorf("wallet: %+v, want its own ceiling", a.Credits)
	}
	if a.NextChangeAt == nil || !a.NextChangeAt.After(start) {
		t.Errorf("next change = %v", a.NextChangeAt)
	}
	for _, step := range []struct {
		after                 time.Duration
		wallet, short, weekly bool
	}{
		{0, true, true, true},
		{time.Hour, false, true, true},
		{2 * time.Hour, false, false, true},
		{4 * time.Hour, false, false, false},
	} {
		clock := start.Add(step.after)
		for _, negotiated := range []bool{true, false} {
			a, b := project(clock, negotiated)
			if (a.Credits != nil) != step.wallet || shown(a, rows.RoleSession) != step.short || shown(a, rows.RoleWeekly) != step.weekly {
				t.Errorf("+%s negotiated=%v: wallet=%v short=%v weekly=%v, want %v %v %v", step.after, negotiated, a.Credits != nil, shown(a, rows.RoleSession), shown(a, rows.RoleWeekly), step.wallet, step.short, step.weekly)
			}
			for _, key := range []string{"displayUntil", "displayEnds", "nextChangeAt"} {
				// An old reader never sees the additive keys; a new one sees all of them while values remain.
				if has := strings.Contains(string(b), "\""+key+"\""); !negotiated && has || negotiated && step.after == 0 && !has {
					t.Errorf("+%s negotiated=%v: %q present=%v", step.after, negotiated, key, has)
				}
			}
		}
	}
}

// Issue 2582: Claude Code's status-line reading has the retention of every other source. A window goes
// at its own reset or 24 hours after the response that reported it, whichever is first, however often
// an open session repeats it, and repeating it afterwards does not bring it back.
func TestD726ClaudeRepeatedWindowsGoAtTheirResetOrTheCeiling(t *testing.T) {
	s := newSharedReading(t)
	s.weekly, s.five = now.Add(6*24*time.Hour), now.Add(3*time.Hour)
	s.render("open", 40, 30)
	answered := s.at
	repeat := func(at time.Time) {
		t.Helper()
		s.at = at.Add(-time.Minute)
		s.render("open", 40, 30)
	}
	everywhere := func(step, want string) {
		t.Helper()
		s.wantEverywhere(step, "open", want)
		line := Account{Source: "claude-code", Harness: &Harness{}, ObservedAt: s.at, Windows: []Window{}}
		AttachRecent(s.cache, &line)
		if n := len(strings.Fields(want)); len(line.Windows) != n {
			t.Fatalf("%s: status line shows %+v, want %d windows", step, line.Windows, n)
		}
	}
	repeat(s.five.Add(-time.Minute))
	everywhere("before the five-hour reset", "five_hour=30/0 weekly=40/0")
	repeat(s.five)
	everywhere("at the five-hour reset", "weekly=40/0")
	repeat(answered.Add(QuotaWindowKeep - time.Minute))
	everywhere("a minute before the ceiling", "weekly=40/0")

	as, _ := readClaudeCode(s.cache, "open", s.at)
	Evaluate(&as[0], s.at)
	ceiling := answered.Add(QuotaWindowKeep)
	if !slices.ContainsFunc(Boundaries(&as[0]), ceiling.Equal) {
		t.Fatalf("the report does not say it changes at %s", ceiling)
	}
	in := rows.Input{Now: s.at, Catalogue: []rows.CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}}}
	AppendReportRows(&in, Report{EvaluatedAt: s.at, Accounts: as}, false)
	if len(in.Accounts) != 1 || len(in.Accounts[0].Windows) != 1 || in.Accounts[0].Windows[0].KeepUntil == nil || !in.Accounts[0].Windows[0].KeepUntil.Equal(ceiling) {
		t.Fatalf("row deadline: %+v, want %s", in.Accounts, ceiling)
	}

	repeat(ceiling)
	everywhere("at the ceiling", "")
	if python, err := exec.LookPath("python3"); err == nil {
		root, _ := filepath.Abs("../../../skills/model-plan/scripts/quota.py")
		raw, err := exec.Command(python, "-B", "-c", `import importlib.util, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
accounts, status = q.read_claude_code(sys.argv[2], "open", q.parse_time(sys.argv[3]))
print(accounts[0]["observedAt"] == q.parse_time(sys.argv[4]), status["reason"])`, root, s.cache, s.at.Format(time.RFC3339), answered.Format(time.RFC3339)).CombinedOutput()
		if err != nil || !strings.HasPrefix(string(raw), "True ") || !strings.Contains(string(raw), "24 hours") {
			t.Fatalf("skill reader at the ceiling: %s %v", raw, err)
		}
	}
	as, st := readClaudeCode(s.cache, "open", s.at)
	if !as[0].expiredQuotaReading || len(as[0].RevisionWindows) != 2 || !strings.Contains(st.Reason, "24 hours") || !as[0].ObservedAt.Equal(answered) {
		t.Fatalf("a withdrawn reading must not read as never reported: %+v, %q", as[0], st.Reason)
	}
	// Neither the same session, one that copied it, nor one never seen renews the numbers' age.
	for _, session := range []string{"open", "cleared", "unseen"} {
		s.render(session, 40, 30)
		everywhere("repeated by "+session+" after the ceiling", "")
	}
	s.render("open", 41, 30)
	if w := s.windowFor("open", "weekly"); w == nil || *w.UsedPercent != 41 || !w.ObservedAt.Equal(s.at) {
		t.Fatalf("the next response: %+v", w)
	}
}

// A window that returns through a repeat carries the age of the numbers, not of the render.
func TestD726ClaudeForgottenEndpointDoesNotRenewItsNumbers(t *testing.T) {
	s := newSharedReading(t)
	s.weekly = now.Add(6 * 24 * time.Hour)
	s.endpoint = "https://gateway.example/v1"
	s.render("gateway", 7, -1)
	// Its pool is lost, as after more endpoints than are kept; the session's reading stays.
	raw, err := os.ReadFile(snapshotPath(s.cache))
	var snap ccSnapshot
	if err != nil || json.Unmarshal(raw, &snap) != nil {
		t.Fatal(err)
	}
	snap.Harness.Endpoint, snap.Windows, snap.Evidence, snap.Recent = "", nil, nil, nil
	if err := os.WriteFile(snapshotPath(s.cache), marshal(snap), 0o600); err != nil {
		t.Fatal(err)
	}
	first := s.at
	s.at = first.Add(QuotaWindowKeep - 2*time.Minute)
	s.render("gateway", 7, -1)
	if w := s.windowFor("gateway", "weekly"); w == nil || !w.ObservedAt.Equal(first) {
		t.Fatalf("the repeat renewed the reading: %+v", w)
	}
}
