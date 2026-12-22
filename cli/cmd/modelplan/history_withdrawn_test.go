// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/contracttest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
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

// A withdrawal another process commits while `history` runs reaches that same output, in every
// format: no Claude cycle, measured row or suggestion is printed, and Codex's own rows stay.
func TestHistoryPrintsUnderTheConsentReadLast(t *testing.T) {
	deny := func(t *testing.T) {
		if err := consent.Change(consent.Path(), func(s *consent.State) error {
			return consent.Set(s, "claude", false, "", "", time.Now())
		}); err != nil {
			t.Fatal(err)
		}
	}
	forget := func(t *testing.T) {
		state, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "forget-during-history", ExpectStoreEpoch: state.StoreEpoch,
			ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Forget: []string{consent.ScopeClaudeLocalHistory}},
			consent.GrantHooks{Cleanup: func(string, bool) error { return consent.ErrBusy }})
		if err != nil || len(receipt.CleanupPending) != 1 {
			t.Fatalf("expected one owed erase: %+v %v", receipt, err)
		}
	}
	formats := []struct {
		name, claude, codex string
		args                []string
	}{
		{"json", `"source": "claude-code"`, `"source": "codex"`, []string{"--json"}},
		{"text-en", "▲ Claude Code", "▲ Codex", []string{"--lang", "en"}},
		{"text-zh", "▲ Claude Code", "▲ Codex", []string{"--lang", "zh"}},
	}
	// The legacy store is migrated by the first consent read of the run itself.
	stores := map[string]string{"no-store": "", "legacy-store": `{"schemaVersion":1,"generation":3,"privacy":"automatic","tools":{"claude":{"allowed":true,"consentTextVersion":` +
		itoa(consent.TextVersion) + `,"backend":"native"}}}`}
	for storeName, legacy := range stores {
		for _, change := range []struct {
			name string
			fn   func(*testing.T)
		}{{"none", nil}, {"forget", forget}, {"deny", deny}} {
			for _, moment := range []string{"before", "while-observing", "after-reading", "after-every-reading"} {
				if change.fn == nil && moment != "before" {
					continue
				}
				for _, f := range formats {
					t.Run(strings.Join([]string{storeName, change.name, moment, f.name}, "/"), func(t *testing.T) {
						now := time.Now()
						st, _ := claudeEffortFixture(t, now)
						t.Setenv("MODELPLAN_READERS", "")
						// The Claude cycles carry no provenance, as builds before it was kept wrote them.
						l := contracttest.EffortLedger(now, "medium", false, 33)
						l.Cycles[0].Feeds = []string{"local_history"}
						l.Cycles = append(l.Cycles, history.Load(st.Dir).Cycles...)
						writeFixture(t, history.Path(st.Dir), publicationJSON(t, l))
						writeFixture(t, speed.Path(st.Dir), publicationJSON(t, speed.Ledger{SchemaVersion: 1, Rows: []speed.Row{
							{Day: now.Format("2006-01-02"), Source: "claude-code", Model: "claude-measured", Requests: 1, OutputTokens: 100, GenMs: 1000, Turns: 1},
							{Day: now.Format("2006-01-02"), Source: "codex", Model: "codex-measured", Requests: 1, OutputTokens: 100, GenMs: 1000, Turns: 1}}}))
						home, err := os.UserHomeDir()
						if err != nil {
							t.Fatal(err)
						}
						writeFixture(t, filepath.Join(home, ".codex", "sessions", "2026", "01", "01", "rollout-2026-01-01T00-00-00-synthetic.jsonl"), []byte("{}\n"))
						t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
						if legacy != "" {
							writeFixture(t, consent.Path(), []byte(legacy))
						}
						fired := 0
						fire := func() {
							if fired++; fired == 1 {
								change.fn(t)
							} else if moment == "after-every-reading" {
								deny(t)
							}
						}
						switch {
						case change.fn == nil:
						case moment == "before":
							fire()
						case moment == "while-observing":
							observeCommitHook = func(string) { fire() }
							t.Cleanup(func() { observeCommitHook = nil })
						default:
							historyBuiltHook = fire
							t.Cleanup(func() { historyBuiltHook = nil })
						}
						var out, stderr bytes.Buffer
						if code := run(append([]string{"history", "--offline"}, f.args...), nil, &out, &stderr); code != 0 {
							t.Fatal(code, stderr.String())
						}
						if change.fn != nil && fired == 0 {
							t.Fatal("the consent change never ran")
						}
						text := out.String()
						for _, claude := range []string{f.claude, "claude-measured"} {
							if strings.Contains(text, claude) != (change.fn == nil) {
								t.Errorf("%q printed = %v:\n%s", claude, change.fn != nil, text)
							}
						}
						notice := strings.Contains(text, "claude-code / ")
						if want := change.fn == nil && f.name != "json"; notice != want {
							t.Errorf("Claude suggestion printed = %v, want %v:\n%s", notice, want, text)
						}
						if !strings.Contains(text, f.codex) {
							t.Errorf("Codex's own history is missing:\n%s", text)
						}
						// Measured rows have no scope-free form, so a view that never settles withholds them.
						if measured := strings.Contains(text, "codex-measured"); measured != (moment != "after-every-reading") {
							t.Errorf("Codex measured rows printed = %v:\n%s", measured, text)
						}
					})
				}
			}
		}
	}
}

func writeFixture(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
}
