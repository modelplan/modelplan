// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type stalledQuotaOutput struct {
	bytes.Buffer
	started chan struct{}
	resume  chan struct{}
}

func (w *stalledQuotaOutput) Write(p []byte) (int, error) {
	if w.Len() == 0 {
		close(w.started)
		<-w.resume
	}
	return w.Buffer.Write(p)
}

func TestAgentQuotaBlockedOutputAllowsWithdrawal(t *testing.T) {
	const helper = "MODELPLAN_TEST_AGENT_QUOTA_WITHDRAW"
	if os.Getenv(helper) == "1" {
		s, err := consent.Load(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		if !s.AllowsScope(consent.ScopeCodexLocalHistory, consent.Passive) {
			t.Fatal("expected an active permission before withdrawal")
		}
		_, err = consent.ApplyGrant(consent.Path(), consent.Grant{
			RequestID: "withdraw", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
			ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexLocalHistory},
		}, consent.GrantHooks{})
		if err != nil {
			t.Fatal(err)
		}
		return
	}

	isolateHome(t)
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "codex", true, "", "", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	out := &stalledQuotaOutput{started: make(chan struct{}), resume: make(chan struct{})}
	done := make(chan int, 1)
	go func() { done <- agentQuotaCmd(out) }()
	select {
	case <-out.started:
	case <-time.After(10 * time.Second):
		close(out.resume)
		t.Fatal("agent-quota never started writing")
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestAgentQuotaBlockedOutputAllowsWithdrawal$")
	cmd.Env = append(os.Environ(), helper+"=1")
	log, err := cmd.CombinedOutput()
	close(out.resume)
	code := <-done
	if err != nil {
		t.Fatalf("withdrawal while output blocked: %v: %s", err, log)
	}
	s, err := consent.Load(consent.Path())
	if err != nil || !s.ScopeDenied(consent.ScopeCodexLocalHistory) {
		t.Fatalf("withdrawal not stored: %v", err)
	}
	if json.Valid(out.Bytes()) {
		t.Fatal("agent-quota delivered a complete JSON document after withdrawal")
	}
	// The indented body already ends in a newline before the closing brace.
	if code == 0 || bytes.HasSuffix(out.Bytes(), []byte("}\n")) {
		t.Fatal("agent-quota completed the old response after withdrawal")
	}
}

func TestAgentQuotaPreservesEngineFacts(t *testing.T) {
	now := time.Date(2026, 10, 14, 10, 0, 0, 0, time.UTC)
	freshAt, staleAt, reset := now.Add(-5*time.Minute), now.Add(-2*time.Hour), now.Add(time.Hour)
	remaining, retained := 28.0, 12.0
	duration := int64(18000)
	in := rows.Input{Now: now, ConsentGeneration: 7}
	for _, id := range []string{"codex", "claude", "cursor"} {
		in.Catalogue = append(in.Catalogue, rows.CatalogueEntry{ToolID: id, Detected: true, ReaderExists: true})
		in.Consents = append(in.Consents, rows.ConsentRecord{ToolID: id, Generation: 7, State: rows.ConsentAllowed})
	}
	in.Profiles = []rows.ProfileState{
		{ToolID: "codex", ProfileKey: "current", LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &freshAt, WithinFreshness: true, FreshUntil: &reset},
		{ToolID: "claude", ProfileKey: "old", LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &staleAt},
		{ToolID: "cursor", ProfileKey: "failed", LatestAttempt: rows.AttemptResultFailed, LastFailure: &rows.FailureInput{Code: "parse_error", At: &now}},
	}
	in.Accounts = []rows.AccountInput{
		{ToolID: "codex", ProfileKey: "current", Source: "codex", Route: rows.RouteLocalLog, PlanID: "plus", Windows: []rows.WindowInput{{Kind: "five_hour", DurationSeconds: &duration, RemainingPercent: &remaining, ResetsAt: &reset, ObservedAt: &freshAt}}},
		{ToolID: "claude", ProfileKey: "old", Source: "claude-code", Route: rows.RouteStatusLine, PlanID: "pro", Windows: []rows.WindowInput{{Kind: "five_hour", DurationSeconds: &duration, RemainingPercent: &retained, ResetsAt: &reset, ObservedAt: &staleAt}}},
	}
	projection := rows.Build(in)
	summary := projectAgentQuota(appserver.View{Projection: projection, QuotaReport: quota.Report{EvaluatedAt: now}})
	if summary.Status != "ok" || len(summary.Rows) != 3 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	states := map[string]rows.State{"codex": rows.StateFresh, "claude": rows.StateStale, "cursor": rows.StateFailed}
	for i, row := range summary.Rows {
		if row.State != states[row.ID] {
			t.Fatalf("fixture row %s: %s", row.ID, row.State)
		}
		original := projection.Rows[i]
		if row.ID != original.ID || !reflect.DeepEqual(row.Reason, original.Reason) || len(row.Accounts) != len(original.Accounts) {
			t.Fatalf("changed row facts: %+v", row)
		}
		for j, account := range row.Accounts {
			want := original.Accounts[j]
			if account.ValueState != want.ValueState || account.Route != want.Route || !reflect.DeepEqual(account.Windows, want.Windows) || !reflect.DeepEqual(account.QuotaDisplay, want.QuotaDisplay) {
				t.Fatalf("changed account facts: %+v", account)
			}
		}
	}
	// No quota data is emitted for an unavailable engine.
	raw, err := json.Marshal(unavailableAgentQuota())
	if err != nil || string(raw) != `{"schemaVersion":1,"status":"unavailable","reason":"engine_unavailable","rows":[]}` {
		t.Fatalf("unavailable: %s, %v", raw, err)
	}
}

func TestAgentQuotaZCodeAccountSwitchLeavesStateUnchanged(t *testing.T) {
	home, cache, put := b11RouteHome(t, "zcode.signin", "global", time.Now().UTC())
	if _, err := os.Stat(consent.Path() + ".lock"); err != nil {
		t.Fatal(err)
	}
	stamp := filepath.Join(cache, "observed", "zcode-login.json")
	if _, err := os.Stat(stamp); err != nil {
		t.Fatal(err)
	}
	// Switch accounts after the writable projection saved the first stamp.
	secret := os.Getenv("ZCODE_CREDENTIAL_SECRET")
	store, err := json.Marshal(map[string]string{
		"oauth:zai:user_info": b11Seal(t, `{"user_id":"second-user"}`, secret),
		"account-provider:coding-plan:account:zai-individual-coding-plan:account:second-user:api-key": b11Seal(t, "synthetic-canary", secret),
	})
	if err != nil {
		t.Fatal(err)
	}
	put(filepath.Join(quota.ZCodeLoginDir(home), "credentials.json"), string(store))
	before := tree(t, home)
	code, out, _ := consentRun([]string{"agent-quota", "--json"}, "")
	var summary agentQuotaSummary
	if code != 0 || json.Unmarshal([]byte(out), &summary) != nil || summary.Status != "ok" {
		t.Fatalf("summary unavailable: %s", out)
	}
	after := tree(t, home)
	if before[stamp] != after[stamp] {
		t.Error("agent-quota changed observed/zcode-login.json")
	}
	if !reflect.DeepEqual(before, after) {
		t.Error("agent-quota changed the state tree")
	}
	for _, row := range summary.Rows {
		if row.ID == "zai" {
			for _, account := range row.Accounts {
				if len(account.Windows) != 0 {
					t.Error("agent-quota returned the previous account's quota")
				}
			}
		}
	}
	// The next writable projection must still notice and persist the account change.
	quota.ProductionPathsWithAdmission(cache, version, consent.Capture())
	if tree(t, home)[stamp] == before[stamp] {
		t.Error("writable projection did not save the new stamp")
	}
}

func TestAgentQuotaCommandUsesAdmittedEngine(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	fixture := map[string]any{"timestamp": now, "type": "event_msg", "payload": map[string]any{"type": "token_count", "rate_limits": map[string]any{
		"limit_id": "codex", "plan_type": "plus", "primary": map[string]any{"used_percent": 28, "window_minutes": 300, "resets_at": now.Add(time.Hour).Unix()},
	}}}
	raw, err := json.Marshal(fixture)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(quota.CodexHome(), "sessions", "2026", "10", "14", "rollout-synthetic.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(raw, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	code, out, _ := consentRun([]string{"agent-quota", "--json"}, "")
	var summary agentQuotaSummary
	if code != 0 || json.Unmarshal([]byte(out), &summary) != nil || summary.Status != "ok" {
		t.Fatalf("summary unavailable: %s", out)
	}
	found := false
	for _, row := range summary.Rows {
		if row.ID != "codex" {
			continue
		}
		for _, account := range row.Accounts {
			for _, window := range account.Windows {
				if row.State == rows.StateFresh && window.Current && window.RemainingPercent != nil && *window.RemainingPercent == 72 {
					found = true
				}
			}
		}
	}
	if !found {
		t.Fatalf("admitted synthetic quota missing: %s", out)
	}
	t.Setenv("MODELPLAN_READERS", "off")
	code, out, _ = consentRun([]string{"agent-quota", "--json"}, "")
	if code != 0 || json.Unmarshal([]byte(out), &summary) != nil {
		t.Fatal("disabled summary failed")
	}
	for _, row := range summary.Rows {
		if row.ID == "codex" && len(row.Accounts) != 0 {
			t.Fatal("reader-off summary exposed an account")
		}
	}
}
