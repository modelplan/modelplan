// SPDX-License-Identifier: MIT
package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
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
