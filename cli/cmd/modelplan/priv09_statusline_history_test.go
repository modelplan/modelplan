// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// macrevb-1583-1 (PRIV-09): the admitted status line records its windows in both quota-history
// ledgers (it already holds the reader lock and runs inside Publish, so a second admission inside it
// must not drop the write), and after the production Forget neither a withdrawn status line nor a
// report read before the Forget puts the rows back.
func TestPRIV09StatuslineRecordsQuotaHistoryAndForgetKeepsItGone(t *testing.T) {
	home := consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	admit := func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil }
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "allow", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeClaudeLocalHistory}}, consent.GrantHooks{Admit: admit}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	input := func(session string, used int) io.Reader {
		return strings.NewReader(`{"session_id":"` + session + `","model":{"id":"claude-fixture"},"effort":{"level":"high"},"rate_limits":{"five_hour":{"used_percentage":` +
			itoa(used) + `,"resets_at":` + itoa(int(now.Add(3*time.Hour).Unix())) + `},"seven_day":{"used_percentage":` + itoa(used+10) + `,"resets_at":` +
			itoa(int(now.Add(90*time.Hour).Unix())) + `}}}`)
	}
	statusRows := func() map[string]int {
		n := map[string]int{}
		for _, path := range []string{history.Path(st.Dir), history.PacePath(st.Dir)} {
			b, err := os.ReadFile(path)
			if os.IsNotExist(err) {
				continue
			} else if err != nil {
				t.Fatal(err)
			}
			var doc struct {
				Cycles []struct {
					Source string   `json:"source"`
					Feeds  []string `json:"feeds"`
				} `json:"cycles"`
			}
			if err := json.Unmarshal(b, &doc); err != nil {
				t.Fatal(err)
			}
			for _, x := range doc.Cycles {
				if x.Source == "claude-code" && len(x.Feeds) == 1 && x.Feeds[0] == "local_history" {
					n[filepath.Base(path)]++
				}
			}
		}
		return n
	}

	if code := run([]string{"statusline", "--record-only", "--offline"}, input("session-a", 20), io.Discard, io.Discard); code != 0 {
		t.Fatal(code)
	}
	if got := statusRows(); got["cycles.json"] == 0 || got["pace.json"] == 0 {
		t.Fatalf("admitted status line recorded no local_history quota rows: %v", got)
	}
	if _, err := os.Stat(filepath.Join(home, "modelplan-cache/observed/claude-code.json")); err != nil {
		t.Fatal("status line saved no snapshot:", err)
	}
	// A report read before the Forget (it carries the status-line account from the snapshot).
	stale := quota.ReadPermitted(quotaPaths(st), time.Now())

	state, err = consent.Load(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "forget", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, Forget: []string{consent.ScopeClaudeLocalHistory}},
		consent.GrantHooks{Admit: admit, Cleanup: func(scope string, forget bool) error { return cleanupScope(st, scope, forget) }})
	if err != nil || len(receipt.CleanupPending) != 0 {
		t.Fatalf("forget: %v %+v", err, receipt)
	}
	if got := statusRows(); len(got) != 0 {
		t.Fatalf("Forget left status-line quota rows: %v", got)
	}

	if code := run([]string{"statusline", "--record-only", "--offline"}, input("session-b", 40), io.Discard, io.Discard); code != 0 {
		t.Fatal(code)
	}
	observeQuotaHistory(st, stale, time.Now())
	if got := statusRows(); len(got) != 0 {
		t.Fatalf("a withdrawn status line or a stale report recreated quota rows: %v", got)
	}
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }
