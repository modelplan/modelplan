// SPDX-License-Identifier: MIT
package quota_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// AUD-01 (2026-12-07 audit): Forget of codex.account_usage.saved_login also erases what the
// saved sign-in's readings left in the derived quota-history ledgers (cycles.json, pace.json),
// while other accounts' rows stay.

func forgetSavedLogin(t *testing.T, cache string) {
	t.Helper()
	withdrawSavedLogin(t, cache, true)
}

func withdrawSavedLogin(t *testing.T, cache string, forget bool) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request := consent.Grant{RequestID: "aud01-revoke", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion,
		Deny: []string{consent.ScopeCodexAccountUsageSavedLogin}}
	if forget {
		request.RequestID = "aud01-forget"
		request.Deny, request.Forget = nil, request.Deny
	}
	hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error {
		return quota.EraseScope(quota.Paths{Cache: cache}, scope, forget)
	}}
	receipt, err := consent.ApplyGrant(consent.Path(), request, hooks)
	if err != nil || len(receipt.CleanupPending) != 0 {
		t.Fatalf("forget: %v %+v", err, receipt)
	}
}

func otherAccounts(at time.Time) quota.Report {
	used, reserve := 31.0, 7.0
	reset := at.Add(72 * time.Hour)
	return quota.Report{Accounts: []quota.Account{
		{Source: "claude-code", Plan: "max", Windows: []quota.Window{{Kind: "weekly", UsedPercent: &used, WindowMinutes: 10080, ResetsAt: &reset, ObservedAt: at}}},
		{Source: "codex", Plan: "plus", Windows: []quota.Window{{Kind: "weekly", Limit: "reserve", UsedPercent: &reserve, WindowMinutes: 10080, ResetsAt: &reset, ObservedAt: at, Origin: "local_history"}}},
	}}
}

type ledgerRow struct {
	Kind   string `json:"kind"`
	Source string `json:"source"`
	Plan   string `json:"plan"`
	Limit  string `json:"limit"`
}

func ledgerRows(t *testing.T, path string) []ledgerRow {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Cycles []ledgerRow `json:"cycles"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	return doc.Cycles
}

// recordSavedLoginHistory records a real saved-sign-in Codex reading twice into both ledgers,
// beside a Claude row and a session-log Codex row.
func recordSavedLoginHistory(t *testing.T) (cache string, isSaved func(ledgerRow) bool, now time.Time) {
	t.Helper()
	t.Setenv("MODELPLAN_HISTORY", "")
	cache, refresh := quota.SavedLoginHistoryFixture(t)
	now = quota.SavedLoginHistoryNow
	if err := history.Observe(cache, otherAccounts(now.Add(-time.Hour)), now.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	refresh(now)
	r := quota.Report{}
	quota.ApplyCodexAccountForTest(&r, cache, now)
	var saved []quota.Account
	for _, a := range r.Accounts {
		if a.Source == "codex" && a.Via == "codex-account" {
			saved = append(saved, a)
		}
	}
	if len(saved) != 1 || len(saved[0].Windows) == 0 {
		t.Fatalf("no saved-sign-in Codex account: %+v", r.Accounts)
	}
	if err := history.Observe(cache, r, now); err != nil {
		t.Fatal(err)
	}
	// A later reading that moves the meter adds to the same cycles.
	refresh(now.Add(10 * time.Minute))
	r = quota.Report{}
	quota.ApplyCodexAccountForTest(&r, cache, now.Add(10*time.Minute))
	if err := history.Observe(cache, r, now.Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	isSaved = func(x ledgerRow) bool { return x.Source == "codex" && x.Plan == saved[0].Plan && x.Limit != "reserve" }
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		n := 0
		for _, x := range ledgerRows(t, path) {
			if isSaved(x) {
				n++
			}
		}
		if n == 0 {
			t.Fatalf("%s: the saved-sign-in reading was not recorded, the test proves nothing", filepath.Base(path))
		}
	}

	return cache, isSaved, now
}

func TestForgetSavedLoginErasesDerivedQuotaHistory(t *testing.T) {
	cache, isSaved, now := recordSavedLoginHistory(t)
	forgetSavedLogin(t, cache)

	assertOnlySavedLoginRowsErased(t, cache, isSaved, now)
}

func assertOnlySavedLoginRowsErased(t *testing.T, cache string, isSaved func(ledgerRow) bool, now time.Time) {
	t.Helper()
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		var claude, reserve bool
		for _, x := range ledgerRows(t, path) {
			if isSaved(x) {
				t.Fatalf("%s: Forget left a saved-sign-in quota row: %+v", filepath.Base(path), x)
			}
			claude = claude || x.Source == "claude-code"
			reserve = reserve || x.Source == "codex" && x.Limit == "reserve"
		}
		if !claude || !reserve {
			t.Fatalf("%s: Forget erased other accounts' rows (claude %v, codex local %v)", filepath.Base(path), claude, reserve)
		}
	}
	for _, g := range (history.PaceView{Ledger: mustPace(t, cache), OK: true, Recording: true, Now: now}).Groups() {
		if g.Source == "codex" && g.Limit != "reserve" {
			t.Fatalf("derived pace still shows the saved-sign-in cycle: %+v", g)
		}
	}
}

func mustPace(t *testing.T, cache string) history.PaceLedger {
	t.Helper()
	l, ok := history.LoadPace(cache)
	if !ok {
		t.Fatal("pace ledger unreadable after Forget")
	}
	return l
}

// Rows written before the ledgers carried provenance cannot be told apart. A Codex row last
// written once a saved-sign-in reader could exist is erased; older Codex rows and other tools'
// rows stay.
func TestForgetSavedLoginErasesUntrackedCodexRowsFromTheSavedLoginEra(t *testing.T) {
	cache, _ := quota.SavedLoginHistoryFixture(t)
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0o700); err != nil {
		t.Fatal(err)
	}
	before, after := "2026-11-20T10:00:00Z", "2026-12-06T10:00:00Z"
	cycles := `{"schemaVersion":1,"cycles":[
 {"source":"codex","plan":"pro","limit":"old","kind":"weekly","resetsAt":"2026-11-25T00:00:00Z","firstAt":"` + before + `","firstUsed":1,"lastAt":"` + before + `","lastUsed":2},
 {"source":"codex","plan":"pro","limit":"new","kind":"weekly","resetsAt":"2026-12-10T00:00:00Z","firstAt":"` + after + `","firstUsed":1,"lastAt":"` + after + `","lastUsed":2},
 {"source":"claude-code","plan":"max","kind":"weekly","resetsAt":"2026-12-10T00:00:00Z","firstAt":"` + after + `","firstUsed":1,"lastAt":"` + after + `","lastUsed":2}]}`
	pace := `{"schemaVersion":1,"since":"2026-11-01T00:00:00Z","cycles":[
 {"source":"codex","plan":"pro","limit":"old","kind":"weekly","resetsAt":"2026-11-25T00:00:00Z","firstObservedAt":"` + before + `","lastObservedAt":"` + before + `","readings":1},
 {"source":"codex","plan":"pro","limit":"new","kind":"weekly","resetsAt":"2026-12-10T00:00:00Z","firstObservedAt":"` + after + `","lastObservedAt":"` + after + `","readings":1},
 {"source":"claude-code","plan":"max","kind":"weekly","resetsAt":"2026-12-10T00:00:00Z","firstObservedAt":"` + after + `","lastObservedAt":"` + after + `","readings":1}]}`
	for name, body := range map[string]string{"cycles.json": cycles, "pace.json": pace} {
		if err := os.WriteFile(filepath.Join(observed, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	forgetSavedLogin(t, cache)
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		got := map[string]bool{}
		for _, x := range ledgerRows(t, path) {
			got[x.Source+"/"+x.Limit] = true
		}
		if got["codex/new"] || !got["codex/old"] || !got["claude-code/"] || len(got) != 2 {
			t.Fatalf("%s: rows after Forget = %v", filepath.Base(path), got)
		}
	}
}

// macrevb-1569-1: a ledger that cannot be read right now (permission, I/O) may be a valid one with
// other tools' history. Forget keeps it byte for byte and leaves the cleanup owed; once it reads
// again, the retry removes only the saved-sign-in rows.
func TestForgetSavedLoginKeepsLedgerOnRecoverableReadError(t *testing.T) {
	for _, failing := range []string{"cycles.json", "pace.json"} {
		t.Run(failing, func(t *testing.T) {
			cache, isSaved, now := recordSavedLoginHistory(t)
			paths := []string{history.Path(cache), history.PacePath(cache)}
			before := map[string][]byte{}
			for _, path := range paths {
				b, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				before[path] = b
			}
			unreadable := true
			quota.FailQuotaHistoryReadsForTest(t, func(path string) bool { return unreadable && filepath.Base(path) == failing })

			s, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			erase := func(scope string, forget bool, guard consent.EraseGuard) error {
				return quota.EraseScopeGuarded(quota.Paths{Cache: cache}, scope, forget, guard)
			}
			receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "aud01-forget-unreadable", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
				ConsentTextVersion: consent.TextVersion, Forget: []string{consent.ScopeCodexAccountUsageSavedLogin}},
				consent.GrantHooks{Cleanup: func(scope string, forget bool) error {
					return quota.EraseScope(quota.Paths{Cache: cache}, scope, forget)
				}})
			if err != nil || len(receipt.CleanupPending) != 1 || receipt.CleanupPending[0] != consent.ScopeCodexAccountUsageSavedLogin {
				t.Fatalf("an unreadable ledger must leave the cleanup owed: %v %+v", err, receipt)
			}
			if !consent.Capture().CleanupPending(consent.ScopeCodexAccountUsageSavedLogin) {
				t.Fatal("cleanup not recorded as owed")
			}
			got, err := os.ReadFile(filepath.Join(cache, "observed", failing))
			if err != nil {
				t.Fatalf("Forget removed the unreadable %s: %v", failing, err)
			}
			if string(got) != string(before[filepath.Join(cache, "observed", failing)]) {
				t.Fatalf("Forget changed the unreadable %s", failing)
			}

			// A retry while it still fails keeps it and keeps the obligation.
			if err := consent.RetryCleanup(consent.Path(), erase); err != nil {
				t.Fatal(err)
			}
			if !consent.Capture().CleanupPending(consent.ScopeCodexAccountUsageSavedLogin) {
				t.Fatal("a failed retry cleared the obligation")
			}
			if got, _ := os.ReadFile(filepath.Join(cache, "observed", failing)); string(got) != string(before[filepath.Join(cache, "observed", failing)]) {
				t.Fatalf("a failed retry changed %s", failing)
			}

			unreadable = false
			if err := consent.RetryCleanup(consent.Path(), erase); err != nil {
				t.Fatal(err)
			}
			if consent.Capture().CleanupPending(consent.ScopeCodexAccountUsageSavedLogin) {
				t.Fatal("cleanup still owed after a retry that could read the ledger")
			}
			assertOnlySavedLoginRowsErased(t, cache, isSaved, now)
		})
	}
}
