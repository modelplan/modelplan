// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestProviderSurfaceReaderQuotas supplies the existing provider-surface generator
// with actual parsed provider replies, using synthetic source records. It shares
// the clock and opaque subscription identity with the cockpit query fixture.
func TestProviderSurfaceReaderQuotas(t *testing.T) {
	isolateHome(t)
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)
	at := now.Add(-5 * time.Minute)
	reset := now.Add(3 * time.Hour)
	week := now.Add(3 * 24 * time.Hour)
	accounts := map[string]Account{}
	readJSON := func(raw string, out any) {
		t.Helper()
		if err := json.Unmarshal([]byte(raw), out); err != nil {
			t.Fatal(err)
		}
	}
	save := func(id string, account Account) {
		t.Helper()
		account.Subscription = &Binding{Ref: "0123456789abcdef", Status: "verified", ObservedAt: at}
		Evaluate(&account, now)
		if id == "deepseek" {
			if account.Credits == nil || account.Credits.Balance == nil || *account.Credits.Balance != 60 {
				t.Fatalf("%s lost wallet: %+v", id, account)
			}
		} else {
			found := false
			for _, w := range account.Windows {
				if w.RemainingPercent != nil && math.Abs(*w.RemainingPercent-60) < 0.001 {
					found = true
				}
			}
			if !found {
				t.Fatalf("%s lost the provider's 60%% remainder: %+v", id, account.Windows)
			}
		}
		accounts[id] = account
	}
	entry := func(id string, e nativeCacheEntry, credits *Credits) {
		t.Helper()
		if e.Status != "ok" {
			t.Fatalf("%s: %s", id, e.Error)
		}
		save(id, Account{Source: "native:" + id, Plan: e.Plan, Via: "native", ObservedAt: at, Windows: e.Windows, Credits: credits})
	}
	var zai zaiResponse
	readJSON(fmt.Sprintf(`{"code":200,"success":true,"data":{"level":"pro","limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":40,"nextResetTime":%d}]}}`, reset.UnixMilli()), &zai)
	entry("zai", parseZai(zai, at), nil)
	entry("claude", (claudeAdapter{}).ParseWindows(json.RawMessage(fmt.Sprintf(`{"five_hour":{"utilization":40,"resets_at":%q}}`, reset.Format(time.RFC3339))), at), nil)
	entry("kimi", parseKimi([]byte(`{"limits":[{"window":{"duration":5,"timeUnit":"TIME_UNIT_HOUR"},"detail":{"used":40,"limit":100}}]}`), at), nil)
	cursorPaths := nativePaths(t)
	cursorDB(t, syntheticCursorToken("synthetic-cursor-account", week), false)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/dashboard/get-plan-info":
			fmt.Fprintf(w, `{"isMerged":false,"planInfo":{"planName":"pro","includedUsagePeriod":"INCLUDED_USAGE_PERIOD_MONTHLY","includedUsageResetsAt":%d}}`, week.UnixMilli())
		case "/aiserver.v1.DashboardService/GetCurrentPeriodUsage":
			fmt.Fprint(w, `{"planUsage":{"totalPercentUsed":40}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	client := readerFixtureClient(t, server, "cursor.com", "api2.cursor.sh")
	outcome := collectCursorAccount(context.Background(), client, readerContext{
		Paths: cursorPaths, Profile: cursorProfiles()[0], Now: at,
	})
	if outcome.Entry.Status != "ok" || outcome.Entry.Account == nil {
		t.Fatalf("Cursor reader returned no account: %+v", outcome.Entry)
	}
	save("cursor", *outcome.Entry.Account)
	entry("copilot", parseCopilot(json.RawMessage(`{"quotaSnapshots":{"premium_interactions":{"usedRequests":40,"entitlementRequests":100}}}`), at), nil)
	entry("kiro", parseKiro(json.RawMessage(`{"success":true,"data":{"planName":"KIRO PRO+","billingCycleReset":"2026-12-01","usageBreakdowns":[{"resourceType":"CREDIT","displayName":"Credits","used":400,"limit":1000,"hasLimit":true}]}}`), at), nil)
	minimax, _ := parseMiniMax([]byte(fmt.Sprintf(`{"base_resp":{"status_code":0},"data":{"model_remains":[{"model_name":"general","current_interval_status":1,"current_interval_remaining_percent":60,"start_time":%d,"end_time":%d}]}}`, reset.Add(-5*time.Hour).UnixMilli(), reset.UnixMilli())), at)
	entry("minimax", minimax, nil)
	var open map[string]any
	readJSON(`{"usage":{"rolling":{"usagePercent":40,"resetInSec":10800}}}`, &open)
	entry("opencodego", parseOpenCodeGo(open, at), nil)
	var gemini geminiQuota
	readJSON(fmt.Sprintf(`{"buckets":[{"modelId":"gemini-pro","remainingFraction":0.6,"resetTime":%q}]}`, reset.Format(time.RFC3339)), &gemini)
	ws, ok := parseGeminiQuota(gemini, at)
	if !ok {
		t.Fatal("Gemini reader rejected fixture")
	}
	save("gemini", Account{Source: "native:gemini", ObservedAt: at, Via: "native", Windows: ws})
	entry("antigravity", parseAntigravitySummary([]byte(fmt.Sprintf(`{"response":{"groups":[{"displayName":"Gemini Models","buckets":[{"bucketId":"gemini-5h","displayName":"Five Hour Limit","remainingFraction":0.6,"resetTime":%q}]}]}}`, reset.Format(time.RFC3339))), at), nil)
	var grok grokBilling
	readJSON(fmt.Sprintf(`{"config":{"creditUsagePercent":40,"currentPeriod":{"type":"USAGE_PERIOD_TYPE_WEEKLY","start":%q,"end":%q}}}`, week.Add(-7*24*time.Hour).Format(time.RFC3339), week.Format(time.RFC3339)), &grok)
	ga, ok := parseGrokBilling(grok, at)
	if !ok {
		t.Fatal("Grok reader rejected fixture")
	}
	save("grok", *ga)
	var deepseek deepseekReply
	readJSON(`{"is_available":true,"balance_infos":[{"currency":"USD","total_balance":"60","granted_balance":"0","topped_up_balance":"60"}]}`, &deepseek)
	ds, credits := parseDeepSeek(deepseek, at)
	entry("deepseek", ds, credits)
	home := t.TempDir()
	dir := filepath.Join(home, "sessions", "2026", "11", "04")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	log := fmt.Sprintf(`{"timestamp":%q,"type":"session_meta","payload":{"id":"fixture","source":"cli"}}`+"\n", at.Format(time.RFC3339)) + tokenCount(at, "codex", "null", 40, 300, reset) + "\n"
	if err := os.WriteFile(filepath.Join(dir, "rollout-2026-11-04T11-55-00-fixture.jsonl"), []byte(log), 0600); err != nil {
		t.Fatal(err)
	}
	codex, _ := readCodex(home, "")
	if len(codex) != 1 {
		t.Fatalf("Codex quota reader returned %d accounts", len(codex))
	}
	save("codex", codex[0])
	for _, selection := range loadRouteRegistry(t).Selections {
		if _, ok := accounts[selection.Provider]; !ok {
			t.Errorf("new quota provider %s needs a production-path parser fixture", selection.Provider)
		}
	}
	if t.Failed() {
		return
	}
	body, err := json.MarshalIndent(accounts, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	body = append(body, '\n')
	const path = "../../../desktop/tests/shared/provider-reader-quotas.json"
	if os.Getenv("MODELPLAN_UPDATE_PROVIDER_SURFACES") == "1" {
		if err := os.WriteFile(path, body, 0644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, body) {
		t.Fatal("provider-reader-quotas.json is stale; regenerate with MODELPLAN_UPDATE_PROVIDER_SURFACES=1 go test ./internal/quota -run '^TestProviderSurfaceReaderQuotas$'")
	}
}

// TestProviderSurfaceReaderDiagnostics records the failing diagnostic assertions in
// the same known-bug list as the production surface audit. A change to the observed
// state (including a fix) requires reviewing and removing the corresponding entry.
func TestProviderSurfaceReaderDiagnostics(t *testing.T) {
	data, err := os.ReadFile("../../../desktop/tests/cockpit/audit/known-bugs.json")
	if err != nil {
		t.Fatal(err)
	}
	var known []struct{ ID, Harness, Scenario, Actual, Expected, Ref string }
	if err := json.Unmarshal(data, &known); err != nil {
		t.Fatal(err)
	}
	cases := map[string]struct {
		want   string
		replay func(*testing.T) string
	}{
		"claude-expired-keychain": {"unavailable:login_expired", func(t *testing.T) string {
			p := claudeTestPaths(t)
			t.Setenv("CLAUDE_CONFIG_DIR", "")
			root := filepath.Join(os.Getenv("HOME"), ".claude")
			if err := os.MkdirAll(root, 0700); err != nil {
				t.Fatal(err)
			}
			g := p.ReaderAccess.Grants["claude"]
			g.Profiles = []ReaderProfile{{Root: root}}
			g.Keychain = true
			p.ReaderAccess.Grants["claude"] = g
			status, paths := 200, []string{}
			claudeTestServer(t, &status, &paths)
			expires := claudeTestNow.Add(-30 * 24 * time.Hour)
			bound, release := WithClaudeCredential(p, "ok", "synthetic-expired-token", &expires)
			defer release()
			if err := RefreshNative(context.Background(), bound, claudeTestNow); err != nil {
				t.Fatal(err)
			}
			if len(paths) != 0 {
				t.Fatal("expired credential dispatched a request")
			}
			row := diagnosticRow(t, ReaderDiagnostics(bound, claudeTestNow), "claude")
			if row.Windows != 0 {
				t.Fatal("expired credential produced quota")
			}
			return row.State
		}},
		"kiro-expired-subscription": {"unavailable:reader_error:no_plan", func(t *testing.T) string {
			isolateHome(t)
			bin, _ := fakeKiro(t, `{"success":false,"message":"Subscription expired"}`)
			t.Setenv("MODELPLAN_KIRO", bin)
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kiro", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
				t.Fatal(err)
			}
			row := diagnosticRow(t, ReaderDiagnostics(p, claudeTestNow), "kiro")
			if row.Windows != 0 {
				t.Fatal("expired subscription produced quota")
			}
			return row.State
		}},
	}
	bugs := map[string]struct{ ID, Harness, Scenario, Actual, Expected, Ref string }{}
	for _, bug := range known {
		if bug.Harness != "reader" {
			continue
		}
		tc, ok := cases[bug.Scenario]
		if !ok || tc.want != bug.Expected {
			t.Fatalf("invalid reader known failure %s", bug.ID)
		}
		if _, duplicate := bugs[bug.Scenario]; duplicate {
			t.Fatalf("duplicate reader known failure for %s", bug.Scenario)
		}
		bugs[bug.Scenario] = bug
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			got := tc.replay(t)
			bug, marked := bugs[name]
			if !marked {
				if got != tc.want {
					t.Fatalf("got %q, want %q", got, tc.want)
				}
				return
			}
			if got == tc.want {
				t.Fatalf("%s fixed; remove known failure %s", bug.Ref, bug.ID)
			}
			if got != bug.Actual {
				t.Fatalf("%s: got %q, known failure was %q, want %q", bug.Ref, got, bug.Actual, tc.want)
			}
			t.Logf("known failure %s: got %q, want %q", bug.Ref, got, tc.want)
		})
	}
}
