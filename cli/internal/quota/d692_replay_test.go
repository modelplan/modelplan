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
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/connections"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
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
		row, level, report := replayCard(t, cache, "zai", step.at)
		if level.At == nil || !level.At.Equal(start) || len(row.Accounts) != 1 || row.Accounts[0].ValueState != step.state || row.Accounts[0].ObservedAt == nil || !row.Accounts[0].ObservedAt.Equal(start) {
			t.Fatalf("%s discarded or relabelled the last good reading: %+v", step.id, row)
		}
		admission := consent.Capture()
		paths := quota.ProductionPathsWithAdmission(cache, "1.0.0", admission)
		in := admission.RowsInput(step.at)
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
		if len(projection.Rows) != 1 || len(projection.Rows[0].Accounts) != 1 {
			t.Fatal("unexpected login projection")
		}
		// Only random opaque identities are replaced for reproducible public fixtures.
		ref := "0123456789abcdef"
		account := &projection.Rows[0].Accounts[0]
		if account.SubscriptionRef == nil {
			t.Fatal("verified login binding missing")
		}
		account.SubscriptionRef = &ref
		account.AccountLocator = nil
		projected := wire.ProjectWithEvents(projection, nil, false, false, false, false, false, false, false, true, true, true)
		captures[step.id] = wire.CockpitData{CalculatedOn: step.at.Format(time.DateOnly), Projection: projected, Subscriptions: []wire.CockpitSubscription{{SubscriptionRef: ref, Accounts: []wire.CockpitAccount{{Tool: "zai", Account: projected.Rows[0].Accounts[0]}}}}}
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
