// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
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
	entry := func(id string, e codexbarEntry, credits *Credits) {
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
	entry("cursor", parseCursor([]byte(fmt.Sprintf(`{"membershipType":"pro","billingCycleEnd":%q,"individualUsage":{"plan":{"used":400,"limit":1000,"totalPercentUsed":40},"onDemand":{"used":0}}}`, week.Format(time.RFC3339))), []byte(`{"isMerged":false,"planInfo":{"includedUsagePeriod":"INCLUDED_USAGE_PERIOD_MONTHLY"}}`), nil, nil, at), nil)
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
