// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// A committed Forget hides the revoked rows at once, also while its erase is still owed.
func TestHistoryJSONHidesForgottenClaudeCyclesWhileCleanupPending(t *testing.T) {
	consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	now := time.Now().UTC()
	reset, used := now.Add(time.Hour), 20.0
	// Claude's row comes through the real status line; Codex's is the neighbour that must stay.
	input := strings.NewReader(`{"session_id":"s","model":{"id":"claude-fixture"},"rate_limits":{"five_hour":{"used_percentage":20,"resets_at":` + itoa(int(reset.Unix())) + `}}}`)
	if code := run([]string{"statusline", "--record-only", "--offline"}, input, io.Discard, io.Discard); code != 0 {
		t.Fatal(code)
	}
	if err := history.Observe(st.Dir, quota.Report{Accounts: []quota.Account{{Source: "codex", Windows: []quota.Window{
		{Kind: "weekly", UsedPercent: &used, ObservedAt: now, ResetsAt: &reset, Origin: "local_history"}}}}}, now); err != nil {
		t.Fatal(err)
	}
	sources := func() []string {
		var out bytes.Buffer
		if code := run([]string{"history", "--json", "--offline"}, nil, &out, io.Discard); code != 0 {
			t.Fatal(code)
		}
		var doc struct {
			Cycles []struct {
				Source string `json:"source"`
			} `json:"cycles"`
		}
		if err := json.Unmarshal(out.Bytes(), &doc); err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, c := range doc.Cycles {
			names = append(names, c.Source)
		}
		slices.Sort(names)
		return names
	}
	if got := sources(); !slices.Equal(got, []string{"claude-code", "codex"}) {
		t.Fatalf("recorded cycles = %v", got)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "forget-pending", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Forget: []string{consent.ScopeClaudeLocalHistory}},
		consent.GrantHooks{Cleanup: func(string, bool) error { return consent.ErrBusy }})
	if err != nil || len(receipt.CleanupPending) != 1 {
		t.Fatalf("expected one owed erase: %+v %v", receipt, err)
	}
	if got := sources(); !slices.Equal(got, []string{"codex"}) {
		t.Fatalf("cycles after Forget = %v", got)
	}
	if pace, ok := history.LoadPace(st.Dir); !ok || len(pace.Cycles) != 1 || pace.Cycles[0].Source != "codex" {
		t.Fatalf("pace after Forget = %+v %v", pace.Cycles, ok)
	}
}
