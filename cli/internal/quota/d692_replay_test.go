// SPDX-License-Identifier: MIT
package quota_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/connections"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func replayCard(t *testing.T, cache, tool string, now time.Time) (rows.Row, connections.Level, quota.Report) {
	t.Helper()
	admission := consent.Capture()
	paths := quota.ProductionPathsWithAdmission(cache, "1.0.0", admission)
	report := quota.ReadPermitted(paths, now)
	in := admission.RowsInput(now)
	in.Catalogue = []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}}
	in.ZaiSubscriptionEstablished, in.Established = report.ZaiSubscriptionEstablished, report.Established
	quota.AppendManagedRows(&in, paths)
	quota.AppendReportRows(&in, report, false)
	projection := rows.Build(in)
	if err := rows.Validate(in, projection); err != nil {
		t.Fatal(err)
	}
	id := tool
	if tool == "zai" {
		id = "native:zai"
	}
	var level connections.Level
	for _, conn := range connections.DiagnoseWithAdmission(connections.Env{Paths: &paths}, report, admission) {
		if conn.ID == id {
			level = conn.Quota
			break
		}
	}
	for _, row := range projection.Rows {
		if row.ID == tool {
			return row, level, report
		}
	}
	t.Fatalf("%s: no projected row", tool)
	return rows.Row{}, level, report
}

func replayScope(t *testing.T, cache, scope string, at time.Time, manual bool) error {
	t.Helper()
	ctx := context.Background()
	if manual {
		ctx = quota.WithManualRefresh(ctx)
	}
	p := quota.ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	return quota.ExecuteScopeRefresh(ctx, p, scope, at)
}

func replayZCodeReading(first, second time.Time, used int) string {
	return fmt.Sprintf(`{"code":200,"success":true,"data":{"limits":[
		{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":%d,"nextResetTime":%d},
		{"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":100,"nextResetTime":%d}]}}`,
		used, first.UnixMilli(), second.UnixMilli())
}

func TestD692ZCodeRefreshToCardReplay(t *testing.T) {
	start := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	firstReset, weekReset := start.Add(40*time.Minute), start.Add(7*24*time.Hour)
	for _, tc := range []struct {
		name  string
		saved bool
	}{
		{"saved sign-in", true},
		{"pasted key", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := t.TempDir()
			scope, authorization := quota.D692ReplayZCode(t, cache, tc.saved, start)
			var count atomic.Int32
			var response atomic.Value
			response.Store("")
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
				if request.Method != http.MethodGet || request.Host != "api.z.ai" ||
					request.URL.Path != "/api/monitor/usage/quota/limit" || request.URL.RawQuery != "" || request.Header.Get("Authorization") != authorization {
					t.Errorf("unexpected ZCode request %s %s%s", request.Method, request.Host, request.URL.RequestURI())
				}
				count.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(response.Load().(string)))
			}))
			quota.D692ReplayHTTP(t, server, "api.z.ai")
			failedAt := start.Add(quota.NativeEvery)
			const empty = `{"code":200,"success":true,"data":{"limits":[]}}`
			for _, step := range []struct {
				name     string
				at       time.Time
				body     string
				manual   bool
				calls    int32
				lastGood time.Time
				state    rows.ValueState
				left     float64
			}{
				{"valid", start, replayZCodeReading(firstReset, weekReset, 0), false, 1, start, rows.ValueStateCurrent, 100},
				{"empty automatic", failedAt, empty, false, 2, start, rows.ValueStateRetained, 100},
				{"too soon", failedAt.Add(29 * time.Second), empty, true, 2, start, rows.ValueStateRetained, 100},
				{"manual recovery", failedAt.Add(30 * time.Second), replayZCodeReading(firstReset, weekReset, 25), true, 3, failedAt.Add(30 * time.Second), rows.ValueStateCurrent, 75},
			} {
				t.Run(step.name, func(t *testing.T) {
					response.Store(step.body)
					if err := replayScope(t, cache, scope, step.at, step.manual); err != nil {
						t.Fatal(err)
					}
					if got := count.Load(); got != step.calls {
						t.Fatalf("requests = %d, want %d", got, step.calls)
					}
					row, diagnosis, _ := replayCard(t, cache, "zai", step.at)
					if diagnosis.Status != "yes" || diagnosis.At == nil || !diagnosis.At.Equal(step.lastGood) {
						t.Fatalf("connection quota = %+v, want last good at %s", diagnosis, step.lastGood)
					}
					if len(row.Accounts) != 1 {
						t.Fatalf("expected one quota card: %+v", row.Accounts)
					}
					account := row.Accounts[0]
					// D632: the QR sign-in card has a local reference too, as the pasted key's does.
					if account.Route != rows.RouteAPIKeyAPI || account.SubscriptionRef == nil || *account.SubscriptionRef == "" ||
						account.ValueState != step.state || account.ObservedAt == nil || !account.ObservedAt.Equal(step.lastGood) || len(account.Windows) != 2 {
						t.Fatalf("card = %+v, want state %s and two windows from %s", account, step.state, step.lastGood)
					}
					for _, window := range account.Windows {
						want := 0.0
						if window.Role == rows.RoleSession {
							want = step.left
						}
						if window.RemainingPercent == nil || *window.RemainingPercent != want {
							t.Fatalf("%s remaining = %v, want %g", window.Role, window.RemainingPercent, want)
						}
					}
				})
			}

			// A read that crosses the reset may drop just the window whose cycle ended.
			response.Store(empty)
			if err := replayScope(t, cache, scope, firstReset, false); err != nil {
				t.Fatal(err)
			}
			row, _, _ := replayCard(t, cache, "zai", firstReset)
			if count.Load() != 4 || len(row.Accounts) != 1 || len(row.Accounts[0].Windows) != 1 ||
				row.Accounts[0].Windows[0].Role != rows.RoleWeekly || row.Accounts[0].ValueState != rows.ValueStateRetained ||
				row.Accounts[0].ObservedAt == nil || !row.Accounts[0].ObservedAt.Equal(failedAt.Add(30*time.Second)) {
				t.Fatalf("reset crossing, requests = %d, card = %+v", count.Load(), row)
			}

			if os.Geteuid() == 0 {
				return // The permission fixture requires an unprivileged reader.
			}
			path := filepath.Join(cache, "observed", "native.json")
			previous, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			quota.D692ReplayColdStart(cache)
			if err := os.Chmod(path, 0200); err != nil {
				t.Fatal(err)
			}
			_ = replayScope(t, cache, scope, firstReset.Add(quota.NativeEvery), false)
			if err := os.Chmod(path, 0600); err != nil {
				t.Fatal(err)
			}
			got, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(previous, got) || count.Load() != 4 {
				t.Fatalf("cold, unreadable snapshot was overwritten or dispatched: %d requests, read error %v", count.Load(), err)
			}
		})
	}
}

func replayCodexRateLimits(at time.Time) string {
	return fmt.Sprintf(`{"rateLimitsByLimitId":{
		"codex":{"limitId":"codex","planType":"plus","secondary":{"usedPercent":100,"windowDurationMins":10080,"resetsAt":%d}},
		"base_model_inference":{"limitId":"base_model_inference","limitName":"gpt-reserve","secondary":{"usedPercent":25,"windowDurationMins":10080,"resetsAt":%d}}
	}}`, at.Add(5*24*time.Hour).Unix(), at.Add(6*24*time.Hour).Unix())
}

func TestD692CodexPoolAndExhaustedWeeklyReplay(t *testing.T) {
	home, first := quota.D692ReplayCodexHome(t, true)
	t.Setenv("CODEX_HOME", home)
	t.Setenv("MODELPLAN_HISTORY", "")
	bin, calls := quota.D692ReplayCodexRuntime(t, replayCodexRateLimits(first))
	cache := t.TempDir()
	for _, step := range []struct {
		name string
		at   time.Time
		pool string
	}{
		{"main active", first, ""},
		{"reserve active", first.Add(quota.AccountEvery), "reserve"},
	} {
		t.Run(step.name, func(t *testing.T) {
			if step.pool == "reserve" {
				quota.D692ReplayUseCodexReserve(t, home, step.at.Add(-time.Second))
			}
			if err := quota.RefreshCodexAccount(context.Background(), cache, bin, step.at); err != nil {
				t.Fatal(err)
			}
			row, level, report := replayCard(t, cache, "codex", step.at)
			if level.Status != "yes" || level.At == nil || !level.At.Equal(step.at) || len(row.Accounts) != 1 || len(row.Accounts[0].Windows) != 2 {
				t.Fatalf("codex card = %+v, diagnosis = %+v", row, level)
			}
			foundWeekly, foundReserve := false, false
			for _, w := range row.Accounts[0].Windows {
				switch w.LimitKey {
				case "main":
					foundWeekly = w.Role == rows.RoleWeekly && w.PoolKey == "main" && w.ModelScope == nil &&
						w.RemainingPercent != nil && *w.RemainingPercent == 0
				case "reserve":
					foundReserve = w.RemainingPercent != nil && *w.RemainingPercent == 75
				}
			}
			if !foundWeekly || !foundReserve || len(report.Accounts) != 1 || report.Accounts[0].Pool != step.pool {
				t.Fatalf("weekly/reserve/active pool mismatch: windows %+v accounts %+v", row.Accounts[0].Windows, report.Accounts)
			}
		})
	}
	methods, err := os.ReadFile(calls)
	if err != nil || strings.Count(string(methods), "account/rateLimits/read") != 2 {
		t.Fatalf("runtime methods = %s (%v)", methods, err)
	}
}

func TestD692CodexDropsLateSavedSignInBeforePublishing(t *testing.T) {
	_, at := quota.D692ReplayCodexHome(t, true)
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, cache := t.TempDir(), t.TempDir()
	t.Setenv("CODEX_HOME", home)
	quota.D692ReplayCodexLogin(t, home, "account-a", at)
	started := make(chan struct{})
	release := make(chan struct{})
	var unblock sync.Once
	defer unblock.Do(func() { close(release) })
	var count atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		if request.Host != "chatgpt.com" || request.Method != http.MethodGet {
			t.Errorf("unexpected Codex request %s %s", request.Method, request.Host)
		}
		switch request.URL.Path {
		case "/backend-api/wham/usage":
			count.Add(1)
			used := 100
			if request.Header.Get("ChatGPT-Account-Id") == "account-a" {
				close(started)
				<-release
				used = 15
			}
			fmt.Fprintf(w, `{"plan_type":"plus","rate_limit":{"secondary_window":{"used_percent":%d,"limit_window_seconds":604800,"reset_at":%d}}}`,
				used, at.Add(5*24*time.Hour).Unix())
		case "/backend-api/wham/rate-limit-reset-credits":
			_, _ = w.Write([]byte(`{"available_count":0,"credits":[]}`))
		default:
			t.Errorf("unexpected Codex endpoint %s", request.URL.Path)
			http.NotFound(w, request)
		}
	}))
	quota.D692ReplayHTTP(t, server, "chatgpt.com")
	done := make(chan error, 1)
	go func() { done <- quota.RefreshCodexAccount(context.Background(), cache, "", at) }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("saved sign-in never began: %v", err)
	case <-time.After(4 * time.Second):
		t.Fatal("old account read never reached the network")
	}
	quota.D692ReplayCodexLogin(t, home, "account-b", at)
	unblock.Do(func() { close(release) })
	select {
	case err := <-done:
		if err == nil {
			t.Error("old account's late result was accepted")
		}
	case <-time.After(4 * time.Second):
		t.Fatal("old account read did not finish")
	}
	if _, err := os.Stat(filepath.Join(cache, "observed", "codex-account.json")); !os.IsNotExist(err) {
		t.Fatalf("the late response published a snapshot: %v", err)
	}
	newAt := at.Add(time.Minute)
	if err := quota.RefreshCodexAccount(context.Background(), cache, "", newAt); err != nil {
		t.Fatal(err)
	}
	card, level, _ := replayCard(t, cache, "codex", newAt)
	if count.Load() != 2 || level.At == nil || !level.At.Equal(newAt) || len(card.Accounts) != 1 ||
		card.Accounts[0].SubscriptionRef == nil || len(card.Accounts[0].Windows) != 1 ||
		card.Accounts[0].Windows[0].RemainingPercent == nil || *card.Accounts[0].Windows[0].RemainingPercent != 0 {
		t.Fatalf("new account card = %+v, diagnosis = %+v, usage requests = %d", card, level, count.Load())
	}
}

const zcodeCardRef, zcodeSwitchedRef = "0123456789abcdef", "fedcba9876543210"

// captureZCodeCard projects the current cache the way the app server does and returns the cockpit
// wire. Only the random opaque identity is replaced, by ref, so the public fixture is reproducible;
// the real one is returned for identity assertions ("" when the card names no subscription).
func captureZCodeCard(t *testing.T, cache string, at time.Time, ref string) (wire.CockpitData, string) {
	t.Helper()
	_, _, report := replayCard(t, cache, "zai", at)
	admission := consent.Capture()
	paths := quota.ProductionPathsWithAdmission(cache, "1.0.0", admission)
	in := admission.RowsInput(at)
	in.Catalogue = []rows.CatalogueEntry{{ToolID: "zai", Detected: true, ReaderExists: true}}
	for _, record := range in.Consents {
		if record.ToolID == "zai" {
			in.Consents = []rows.ConsentRecord{record}
			break
		}
	}
	in.ZaiSubscriptionEstablished, in.Established = report.ZaiSubscriptionEstablished, report.Established
	quota.AppendManagedRows(&in, paths)
	quota.AppendReportRows(&in, report, false)
	projection := rows.Build(in)
	if len(projection.Rows) != 1 || len(projection.Rows[0].Accounts) > 1 {
		t.Fatalf("unexpected login projection: %+v", projection.Rows)
	}
	real := ""
	if len(projection.Rows[0].Accounts) == 1 {
		account := &projection.Rows[0].Accounts[0]
		if account.SubscriptionRef != nil {
			real = *account.SubscriptionRef
			replacement := ref
			account.SubscriptionRef = &replacement
		}
		account.AccountLocator = nil
	}
	projected := wire.ProjectWithEvents(projection, nil, false, false, false, false, false, false, false, true, true, true)
	data := wire.CockpitData{CalculatedOn: at.Format(time.DateOnly), Projection: projected, Subscriptions: []wire.CockpitSubscription{}}
	if real != "" {
		data.Subscriptions = append(data.Subscriptions, wire.CockpitSubscription{SubscriptionRef: ref, Accounts: []wire.CockpitAccount{{Tool: "zai", Account: projected.Rows[0].Accounts[0]}}})
	}
	return data, real
}

// zcodeContract is one synthetic ZCode installation: a QR sign-in with both saved-login choices
// allowed, and an upstream that records which credential each request carried.
type zcodeContract struct {
	cache, loginKey string
	body            atomic.Value
	status          atomic.Int32
	mu              sync.Mutex
	sent            []string
}

func newZCodeContract(t *testing.T, at time.Time, hosts ...string) *zcodeContract {
	t.Helper()
	z := &zcodeContract{cache: t.TempDir()}
	_, z.loginKey = quota.D692ReplayZCode(t, z.cache, true, at)
	z.status.Store(http.StatusOK)
	z.body.Store(replayZCodeReading(at.Add(3*time.Hour), at.Add(7*24*time.Hour), 40))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		z.mu.Lock()
		z.sent = append(z.sent, r.Header.Get("Authorization"))
		z.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(int(z.status.Load()))
		_, _ = w.Write([]byte(z.body.Load().(string)))
	}))
	quota.D692ReplayHTTP(t, server, hosts...)
	return z
}

func (z *zcodeContract) requests(t *testing.T, want ...string) {
	t.Helper()
	z.mu.Lock()
	defer z.mu.Unlock()
	if !slices.Equal(z.sent, want) {
		t.Fatalf("credentials sent = %q, want %q", z.sent, want)
	}
}

// zcodeCardFacts is the public part of a card the route cases promise.
func zcodeCardFacts(data wire.CockpitData) (facts string) {
	row := data.Projection.Rows[0]
	facts = fmt.Sprintf("%s/%s accounts=%d", row.State, row.Reason.Code, len(row.Accounts))
	for _, account := range row.Accounts {
		observed := "never"
		if account.ObservedAt != nil {
			observed = account.ObservedAt.Format("15:04")
		}
		facts += fmt.Sprintf(" %s at=%s", account.ValueState, observed)
		for _, window := range account.Windows {
			if window.RemainingPercent == nil {
				facts += " ?"
				continue
			}
			facts += fmt.Sprintf(" %g:%t", *window.RemainingPercent, window.Current)
		}
	}
	return facts
}

func wantZCodeCard(t *testing.T, data wire.CockpitData, want string) {
	t.Helper()
	if got := zcodeCardFacts(data); got != want {
		t.Fatalf("card = %q, want %q", got, want)
	}
}

// #2151: the four sign-in route cases, from ZCode's files to the cockpit wire.
var zcodeRouteCases = []struct {
	name string
	run  func(*testing.T, time.Time, map[string]wire.CockpitData)
}{
	{"selected key", func(t *testing.T, start time.Time, captures map[string]wire.CockpitData) {
		z := newZCodeContract(t, start, "api.z.ai")
		key := quota.D692ReplayZCodeSelectedKey(t)
		// The sign-in was allowed too; the key ZCode has selected still wins.
		if err := replayScope(t, z.cache, consent.ScopeZaiAccountUsageAPIKey, start, false); err != nil {
			t.Fatal(err)
		}
		_ = replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, start.Add(time.Second), false)
		z.requests(t, key)
		data, _ := captureZCodeCard(t, z.cache, start, zcodeCardRef)
		wantZCodeCard(t, data, "fresh/ok accounts=1 current at=12:00 60:true 0:true")
		captures["selected-key"] = data
	}},
	{"keyless leftover config", func(t *testing.T, start time.Time, captures map[string]wire.CockpitData) {
		z := newZCodeContract(t, start, "api.z.ai")
		quota.D692ReplayZCodeKeylessLeftover(t)
		// The first key read finds nothing selected and sends nothing; the next admission must offer the sign-in.
		_ = replayScope(t, z.cache, consent.ScopeZaiAccountUsageAPIKey, start, false)
		z.requests(t)
		if err := replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, start, false); err != nil {
			t.Fatal(err)
		}
		z.requests(t, z.loginKey)
		data, _ := captureZCodeCard(t, z.cache, start, zcodeCardRef)
		wantZCodeCard(t, data, "fresh/ok accounts=1 current at=12:00 60:true 0:true")
		captures["keyless-leftover"] = data
	}},
	{"expired sign-in never read", func(t *testing.T, start time.Time, captures map[string]wire.CockpitData) {
		z := newZCodeContract(t, start, "zcode.z.ai")
		quota.D692ReplayZCodeStartPlan(t, start.Add(-time.Minute))
		_ = replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, start, false)
		z.requests(t)
		data, _ := captureZCodeCard(t, z.cache, start, zcodeCardRef)
		wantZCodeCard(t, data, "needs_action/login_expired accounts=0")
		if next := data.Projection.Rows[0].NextStep; next == nil || next.Action != rows.ActionOpenTool {
			t.Fatalf("an expired sign-in does not send the user to ZCode: %+v", next)
		}
		captures["expired"] = data
	}},
	{"sign-in expires after a reading", func(t *testing.T, start time.Time, captures map[string]wire.CockpitData) {
		z := newZCodeContract(t, start, "api.z.ai")
		if err := replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, start, false); err != nil {
			t.Fatal(err)
		}
		z.status.Store(http.StatusUnauthorized)
		z.body.Store(`{"code":401,"msg":"token expired or incorrect"}`)
		at := start.Add(quota.NativeEvery)
		_ = replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, at, false)
		z.requests(t, z.loginKey, z.loginKey)
		data, _ := captureZCodeCard(t, z.cache, at, zcodeCardRef)
		// The numbers stay, marked old; the failure names the ended sign-in.
		wantZCodeCard(t, data, "stale/stale_reading accounts=1 retained at=12:00 60:false 0:false")
		if failure := data.Projection.Rows[0].Accounts[0].LastFailure; failure == nil || failure.Code != rows.CodeLoginExpired {
			t.Fatalf("retained reading lost its cause: %+v", failure)
		}
		captures["expired-after-reading"] = data
	}},
	{"account switch", func(t *testing.T, start time.Time, captures map[string]wire.CockpitData) {
		z := newZCodeContract(t, start, "api.z.ai")
		if err := replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, start, false); err != nil {
			t.Fatal(err)
		}
		_, first := captureZCodeCard(t, z.cache, start, zcodeCardRef)
		bound := func(at time.Time) string { return quota.ZCodeSubscription(z.cache, consent.Capture(), at) }
		if first == "" || bound(start) != first {
			t.Fatalf("fixture: A's sessions are not bound: card %q, binding %q", first, bound(start))
		}
		second := quota.D692ReplayZCodeSwitchAccount(t, "account-b")
		at := start.Add(time.Minute)
		// Before B is read: none of A's numbers, and B's sessions do not bind to A.
		data, _ := captureZCodeCard(t, z.cache, at, zcodeCardRef)
		if facts := zcodeCardFacts(data); !strings.HasSuffix(facts, " accounts=1 none at=never") || bound(at) != "" {
			t.Fatalf("A survived the switch: card %q, binding %q", facts, bound(at))
		}
		captures["switched-unread"] = data
		// B's first read fails: that does not bring A back.
		z.status.Store(http.StatusServiceUnavailable)
		_ = replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, at, false)
		data, failed := captureZCodeCard(t, z.cache, at, zcodeSwitchedRef)
		wantZCodeCard(t, data, "failed/http_5xx accounts=1 none at=never")
		if failed != "" || bound(at) != "" {
			t.Fatalf("a failed read restored an identity: card %q, binding %q", failed, bound(at))
		}
		retry := at.Add(2 * time.Hour) // past the failure backoff
		z.status.Store(http.StatusOK)
		z.body.Store(replayZCodeReading(retry.Add(3*time.Hour), retry.Add(7*24*time.Hour), 20))
		quota.D692ReplayElapse()
		if err := replayScope(t, z.cache, consent.ScopeZaiAccountUsageSavedLogin, retry, false); err != nil {
			t.Fatal(err)
		}
		z.requests(t, z.loginKey, second, second)
		data, next := captureZCodeCard(t, z.cache, retry, zcodeSwitchedRef)
		wantZCodeCard(t, data, "fresh/ok accounts=1 current at=14:01 80:true 0:true")
		if next == "" || next == first || bound(retry) != next {
			t.Fatalf("identity did not follow the account: %q then %q, binding %q", first, next, bound(retry))
		}
		captures["switched"] = data
	}},
}

// The provider contract replays the saved-login route through the real reader and
// keeps both the fresh card and the last good reading after an empty response.
func TestProviderSurfaceZCodeLogin(t *testing.T) {
	start := time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	scope, authorization := quota.D692ReplayZCode(t, cache, true, start)
	var response atomic.Value
	response.Store(replayZCodeReading(start.Add(3*time.Hour), start.Add(7*24*time.Hour), 40))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/monitor/usage/quota/limit" || r.Header.Get("Authorization") != authorization {
			t.Error("saved-login request did not use its selected route")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(response.Load().(string)))
	}))
	quota.D692ReplayHTTP(t, server, "api.z.ai")
	captures := map[string]wire.CockpitData{}
	for _, step := range []struct {
		id    string
		at    time.Time
		state rows.ValueState
	}{{"fresh", start, rows.ValueStateCurrent}, {"retained", start.Add(quota.NativeEvery), rows.ValueStateRetained}} {
		if step.id == "retained" {
			response.Store(`{"code":200,"success":true,"data":{"limits":[]}}`)
		}
		if err := replayScope(t, cache, scope, step.at, false); err != nil {
			t.Fatal(err)
		}
		row, level, _ := replayCard(t, cache, "zai", step.at)
		if level.At == nil || !level.At.Equal(start) || len(row.Accounts) != 1 || row.Accounts[0].ValueState != step.state || row.Accounts[0].ObservedAt == nil || !row.Accounts[0].ObservedAt.Equal(start) {
			t.Fatalf("%s discarded or relabelled the last good reading: %+v", step.id, row)
		}
		captures[step.id], _ = captureZCodeCard(t, cache, step.at, zcodeCardRef)
		if captures[step.id].Subscriptions == nil || len(captures[step.id].Subscriptions) != 1 {
			t.Fatal("verified login binding missing")
		}
	}
	for _, tc := range zcodeRouteCases {
		t.Run(tc.name, func(t *testing.T) { tc.run(t, start, captures) })
	}
	if t.Failed() {
		return
	}
	body, err := json.MarshalIndent(captures, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	body = append(body, '\n')
	const path = "../../../desktop/tests/shared/provider-zcode-login.json"
	if os.Getenv("MODELPLAN_UPDATE_PROVIDER_SURFACES") == "1" {
		if err := os.WriteFile(path, body, 0644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, body) {
		t.Fatal("provider-zcode-login.json is stale; regenerate with MODELPLAN_UPDATE_PROVIDER_SURFACES=1 go test ./internal/quota -run '^TestProviderSurfaceZCodeLogin$'")
	}
}

// Issue 2582: two open Claude Code sessions, from the status line to the card.
func TestD692ClaudeStatusLineToCardReplay(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "off")
	cache := t.TempDir()
	start := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "claude", true, "native:claude", "native", start)
	}); err != nil {
		t.Fatal(err)
	}
	render := func(session string, used int, at time.Time) {
		t.Helper()
		var in quota.StatuslineInput
		raw := fmt.Sprintf(`{"session_id":%q,"model":{"id":"synthetic"},"rate_limits":{"seven_day":{"used_percentage":%d,"resets_at":%d}}}`,
			session, used, start.Add(6*24*time.Hour).Unix())
		if err := json.Unmarshal([]byte(raw), &in); err != nil {
			t.Fatal(err)
		}
		if err := quota.RecordClaudeCode(cache, in, at); err != nil {
			t.Fatal(err)
		}
	}
	card := func(at time.Time, want float64) {
		t.Helper()
		row, _, _ := replayCard(t, cache, "claude", at)
		var got []float64
		for _, a := range row.Accounts {
			for _, w := range a.Windows {
				if w.RemainingPercent != nil {
					got = append(got, *w.RemainingPercent)
				}
			}
		}
		if want < 0 && len(got) != 0 || want >= 0 && !slices.Equal(got, []float64{want}) {
			t.Fatalf("at %s: card has %v left, want %v", at, got, want)
		}
	}
	render("current", 92, start)
	render("idle", 55, start.Add(time.Minute))
	card(start.Add(2*time.Minute), 8)
	render("current", 92, start.Add(23*time.Hour))
	card(start.Add(23*time.Hour), 8)
	render("current", 92, start.Add(24*time.Hour))
	card(start.Add(24*time.Hour), -1)
}
