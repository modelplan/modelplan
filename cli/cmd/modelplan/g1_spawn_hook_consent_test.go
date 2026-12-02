// SPDX-License-Identifier: MIT
package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// Audit B02 (G1), through the spawn hook: with codex.local_history refused (or readers off) a
// Codex spawn exits 0, says nothing and never lists or opens a rollout under the Codex home.
func TestSpendHookCodexRefusalOpensNoRollout(t *testing.T) {
	for _, readers := range []string{"", "off"} {
		t.Run("readers="+readers, func(t *testing.T) {
			h := newQuotaHookTest(t, "codex", "en")
			t.Setenv("MODELPLAN_READERS", "")
			codexHome := t.TempDir()
			t.Setenv("CODEX_HOME", codexHome)
			s, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			hooks := consent.GrantHooks{
				Admit: func(consent.ScopeDefinition) (consent.Record, error) {
					return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
				},
				Cleanup: func(string, bool) error { return nil },
			}
			if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "deny", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexLocalHistory}}, hooks); err != nil {
				t.Fatal(err)
			}
			t.Setenv("MODELPLAN_READERS", readers)
			now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
			thread := "019a0000-0000-7000-8000-00000000b02b"
			day := filepath.Join(codexHome, "sessions", "2026", "11", "30")
			if err := os.MkdirAll(day, 0o700); err != nil {
				t.Fatal(err)
			}
			meta := `{"type":"session_meta","payload":{"id":"` + thread + `","source":{"subagent":"review"}}}` + "\n"
			if err := os.WriteFile(filepath.Join(day, "rollout-2026-11-30T11-59-00-"+thread+".jsonl"), []byte(meta), 0o600); err != nil {
				t.Fatal(err)
			}
			before := idlework.Snapshot()
			if u, m := h.spawn(thread, "", "", now); u != "" || m != "" { // spawn fails the test on a non-zero exit
				t.Fatalf("refused Codex history still produced output: %q %q", u, m)
			}
			if d := idlework.Snapshot().Since(before); d.Opens != 0 || d.Entries != 0 || d.Decodes != 0 {
				t.Fatalf("refused Codex history was listed or opened: %+v", d)
			}
		})
	}
}

// macrevb-1408-3: with Codex local history refused but the runtime scope still allowed and a
// current, consent-stamped low runtime reading cached, a Codex spawn still says nothing: only the
// history tells a subagent from the user's own thread.
func TestSpendHookCodexRefusalSilentWithRuntimeReading(t *testing.T) {
	h := newQuotaHookTest(t, "codex", "en")
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "")
	codexHome := t.TempDir()
	t.Setenv("CODEX_HOME", codexHome)
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	hooks := consent.GrantHooks{
		Admit: func(consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
		},
		Cleanup: func(string, bool) error { return nil },
	}
	grant := consent.Grant{RequestID: "allow", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCodexLocalHistory, consent.ScopeCodexRuntimeUsage}}
	if _, err := consent.ApplyGrant(consent.Path(), grant, hooks); err != nil {
		t.Fatal(err)
	}
	s, _ = consent.Load(consent.Path())
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	used, reset := 92.0, now.Add(3*time.Hour)
	reading := map[string]any{"schemaVersion": 1, "status": "ok", "observedAt": now, "windows": []quota.Window{{Kind: "weekly", ObservedAt: now, UsedPercent: &used, ResetsAt: &reset}},
		"admission": map[string]any{"storeEpoch": s.StoreEpoch, "generation": s.Generation, "scope": consent.ScopeCodexRuntimeUsage}}
	p := filepath.Join(h.st.Dir, "observed", "codex-account.json")
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, publicationJSON(t, reading), 0o600); err != nil {
		t.Fatal(err)
	}
	if u, _ := h.spawn("019a0000-0000-7000-8000-0000000000ab", "", "", now); u == "" {
		t.Fatal("control: a low runtime reading with history allowed did not warn")
	}
	grant = consent.Grant{RequestID: "deny", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexLocalHistory}}
	if _, err := consent.ApplyGrant(consent.Path(), grant, hooks); err != nil {
		t.Fatal(err)
	}
	before := idlework.Snapshot()
	if u, m := h.spawn("019a0000-0000-7000-8000-0000000000ac", "", "", now); u != "" || m != "" {
		t.Fatalf("spawn warned after local history was refused: %q %q", u, m)
	}
	if d := idlework.Snapshot().Since(before); d.Opens != 0 {
		t.Fatalf("refused Codex history was opened: %+v", d)
	}
}
