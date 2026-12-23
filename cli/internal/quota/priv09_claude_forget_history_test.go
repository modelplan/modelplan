// SPDX-License-Identifier: MIT
package quota_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// PRIV-09 (2026-12-07 weekly privacy audit): Forget of claude.local_history also erases what the Claude
// Code status line left in the derived quota-history ledgers (cycles.json, pace.json). Claude rows fed only
// by another scope (the saved-login reader) and other tools' rows stay.

func forgetClaudeLocal(t *testing.T, cache string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request := consent.Grant{RequestID: "priv09-forget", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion,
		Forget: []string{consent.ScopeClaudeLocalHistory}}
	hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error {
		return quota.EraseScope(quota.Paths{Cache: cache}, scope, forget)
	}}
	receipt, err := consent.ApplyGrant(consent.Path(), request, hooks)
	if err != nil || len(receipt.CleanupPending) != 0 {
		t.Fatalf("forget: %v %+v", err, receipt)
	}
}

func statusLineAccount(t *testing.T, fiveHour, weekly float64, reset5, reset7, at time.Time) quota.Account {
	t.Helper()
	var in quota.StatuslineInput
	raw := fmt.Sprintf(`{"model":{"id":"claude-opus-5-5"},"effort":{"level":"high"},"rate_limits":{"five_hour":{"used_percentage":%g,"resets_at":%d},"seven_day":{"used_percentage":%g,"resets_at":%d}}}`,
		fiveHour, reset5.Unix(), weekly, reset7.Unix())
	if err := json.Unmarshal([]byte(raw), &in); err != nil {
		t.Fatal(err)
	}
	return in.Account(at)
}

type priv09Row struct {
	Source string   `json:"source"`
	Plan   string   `json:"plan"`
	Kind   string   `json:"kind"`
	Limit  string   `json:"limit"`
	Feeds  []string `json:"feeds"`
}

func priv09Rows(t *testing.T, path string) []priv09Row {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Cycles []priv09Row `json:"cycles"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	return doc.Cycles
}

func TestPRIV09ForgetClaudeLocalHistoryErasesStatusLineQuotaHistory(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	ts := func(d time.Duration) string { return now.Add(d).Format(time.RFC3339) }
	// Rows an earlier build wrote, before the ledgers kept provenance: the Claude one may hold status-line
	// readings and goes; the Codex one is not this scope's and stays.
	legacyCycles := `{"schemaVersion":1,"cycles":[
 {"source":"claude-code","plan":"legacy","kind":"weekly","resetsAt":"` + ts(48*time.Hour) + `","firstAt":"` + ts(-48*time.Hour) + `","firstUsed":1,"lastAt":"` + ts(-47*time.Hour) + `","lastUsed":2},
 {"source":"codex","plan":"pro","limit":"legacy","kind":"weekly","resetsAt":"` + ts(48*time.Hour) + `","firstAt":"` + ts(-48*time.Hour) + `","firstUsed":1,"lastAt":"` + ts(-47*time.Hour) + `","lastUsed":2}]}`
	legacyPace := `{"schemaVersion":1,"since":"` + ts(-72*time.Hour) + `","cycles":[
 {"source":"claude-code","plan":"legacy","kind":"weekly","resetsAt":"` + ts(48*time.Hour) + `","firstObservedAt":"` + ts(-48*time.Hour) + `","lastObservedAt":"` + ts(-47*time.Hour) + `","readings":1},
 {"source":"codex","plan":"pro","limit":"legacy","kind":"weekly","resetsAt":"` + ts(48*time.Hour) + `","firstObservedAt":"` + ts(-48*time.Hour) + `","lastObservedAt":"` + ts(-47*time.Hour) + `","readings":1}]}`
	for name, body := range map[string]string{"cycles.json": legacyCycles, "pace.json": legacyPace} {
		if err := os.WriteFile(filepath.Join(observed, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	reset5, reset7 := now.Add(3*time.Hour), now.Add(96*time.Hour)
	at1, at2 := now.Add(-20*time.Minute), now.Add(-5*time.Minute)
	// Claude's saved-login reader (another scope) and Codex's session logs feed their own rows.
	nativeUsed, codexUsed := 40.0, 9.0
	nativeReset, codexReset := now.Add(120*time.Hour), now.Add(100*time.Hour)
	others := quota.Report{Accounts: []quota.Account{
		{Source: "claude-code", Plan: "max", Via: "native", Windows: []quota.Window{{Kind: "weekly", UsedPercent: &nativeUsed, WindowMinutes: 10080, ResetsAt: &nativeReset, ObservedAt: at1}}},
		{Source: "codex", Plan: "plus", Windows: []quota.Window{{Kind: "weekly", UsedPercent: &codexUsed, WindowMinutes: 10080, ResetsAt: &codexReset, ObservedAt: at1, Origin: "local_history"}}},
	}}
	if err := history.Observe(cache, others, at1); err != nil {
		t.Fatal(err)
	}
	for i, at := range []time.Time{at1, at2} {
		a := statusLineAccount(t, 10+float64(i)*5, 30+float64(i)*5, reset5, reset7, at)
		if err := history.Observe(cache, quota.Report{Accounts: []quota.Account{a}}, at); err != nil {
			t.Fatal(err)
		}
	}
	statusLine := func(x priv09Row) bool { return x.Source == "claude-code" && x.Plan == "" }
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		n := 0
		for _, x := range priv09Rows(t, path) {
			if statusLine(x) {
				n++
				if len(x.Feeds) != 1 || x.Feeds[0] != "local_history" {
					t.Fatalf("%s: status-line row feeds = %v, want [local_history]", filepath.Base(path), x.Feeds)
				}
			}
		}
		if n != 2 {
			t.Fatalf("%s: %d status-line rows recorded, want 2 (five_hour, weekly); the test proves nothing", filepath.Base(path), n)
		}
	}

	forgetClaudeLocal(t, cache)

	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		got := map[string]bool{}
		for _, x := range priv09Rows(t, path) {
			if statusLine(x) {
				t.Fatalf("%s: Forget left a status-line quota row: %+v", filepath.Base(path), x)
			}
			got[x.Source+"/"+x.Plan+"/"+x.Limit] = true
		}
		want := map[string]bool{"claude-code/max/": true, "codex/plus/": true, "codex/pro/legacy": true}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("%s: rows after Forget = %v, want %v", filepath.Base(path), got, want)
		}
	}
	if _, ok := history.LoadPace(cache); !ok {
		t.Fatal("pace ledger unusable after Forget")
	}
}

// A ledger no build can read may hold status-line rows that cannot be told apart: it goes.
func TestPRIV09ForgetClaudeLocalHistoryRemovesUnreadableLedger(t *testing.T) {
	testenv.IsolateHome(t)
	cache := t.TempDir()
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(observed, "cycles.json"), []byte(`{"schemaVersion":1,"cycles":[`), 0o600); err != nil {
		t.Fatal(err)
	}
	forgetClaudeLocal(t, cache)
	if _, err := os.Stat(history.Path(cache)); !os.IsNotExist(err) {
		t.Fatalf("unreadable cycles.json kept after Forget (%v)", err)
	}
}

// The erase waits for a ledger writer and then reports busy, so the cleanup obligation is retried
// instead of acknowledged with the rows still there.
func TestPRIV09ForgetClaudeLocalHistoryBusyLedgerIsRetried(t *testing.T) {
	testenv.IsolateHome(t)
	cache := t.TempDir()
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0o700); err != nil {
		t.Fatal(err)
	}
	body := `{"schemaVersion":1,"cycles":[{"source":"claude-code","kind":"weekly","feeds":["local_history"]}]}`
	if err := os.WriteFile(filepath.Join(observed, "cycles.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	unlock, ok := consent.TryCacheLock(filepath.Join(observed, "cycles.lock"))
	if !ok {
		t.Fatal("could not hold the cycle ledger lock")
	}
	defer unlock()
	if err := quota.EraseScope(quota.Paths{Cache: cache}, consent.ScopeClaudeLocalHistory, true); err == nil {
		t.Fatal("Forget reported success while the cycle ledger was held")
	}
	if b, _ := os.ReadFile(filepath.Join(observed, "cycles.json")); string(b) != body {
		t.Fatalf("cycles.json changed while held: %s", b)
	}
}
