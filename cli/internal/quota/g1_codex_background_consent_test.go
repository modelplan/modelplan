// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
)

// g1CodexConsent records an explicit allow or refusal of codex.local_history in a fresh store.
func g1CodexConsent(t *testing.T, allow bool) {
	t.Helper()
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
	g := consent.Grant{RequestID: map[bool]string{true: "g1-allow", false: "g1-deny"}[allow], ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion}
	if allow {
		g.Allow = []string{consent.ScopeCodexLocalHistory}
	} else {
		g.Deny = []string{consent.ScopeCodexLocalHistory}
	}
	if _, err := consent.ApplyGrant(consent.Path(), g, hooks); err != nil {
		t.Fatal(err)
	}
}

// g1SubagentRollout writes one rollout whose first line says Codex started the thread itself.
func g1SubagentRollout(t *testing.T, home, thread string) {
	t.Helper()
	day := filepath.Join(home, "sessions", "2026", "11", "30")
	if err := os.MkdirAll(day, 0o700); err != nil {
		t.Fatal(err)
	}
	meta := `{"type":"session_meta","payload":{"id":"` + thread + `","source":{"subagent":"review"}}}` + "\n"
	if err := os.WriteFile(filepath.Join(day, "rollout-2026-11-30T11-59-00-"+thread+".jsonl"), []byte(meta), 0o600); err != nil {
		t.Fatal(err)
	}
}

// Audit B02 (G1): the spawn hook's background-thread lookup reads Codex local history, so it is
// fenced by the effective codex Local consent and readers-off: a refusal or MODELPLAN_READERS=off
// lists and opens nothing under the Codex home; with consent it still classifies the thread.
func TestCodexBackgroundThreadHonoursConsent(t *testing.T) {
	const thread = "019a0000-0000-7000-8000-00000000b02a"
	for _, c := range []struct {
		name    string
		allow   bool
		readers string
		want    bool
	}{
		{"allowed", true, "", true},
		{"denied", false, "", false},
		{"readers-off", true, "off", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			t.Setenv("MODELPLAN_READERS", "")
			codexHome := t.TempDir()
			t.Setenv("CODEX_HOME", codexHome)
			g1CodexConsent(t, c.allow)
			g1SubagentRollout(t, codexHome, thread)
			t.Setenv("MODELPLAN_READERS", c.readers)
			before := idlework.Snapshot()
			got := CodexBackgroundThread(codexHome, thread)
			if got != c.want {
				t.Fatalf("background = %v, want %v", got, c.want)
			}
			d := idlework.Snapshot().Since(before)
			if !c.want && (d.Opens != 0 || d.Entries != 0 || d.Decodes != 0) {
				t.Fatalf("refused lookup touched Codex history: %+v", d)
			}
			if c.want && d.Opens == 0 {
				t.Fatalf("allowed lookup did not read the rollout: %+v", d)
			}
		})
	}
}

// macrevb-1408-2: a refusal that commits between discovery and the open wins: the rollout is
// not opened and the thread is not classified as background.
func TestCodexBackgroundThreadRefusalDuringDiscovery(t *testing.T) {
	const thread = "019a0000-0000-7000-8000-00000000b02c"
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "")
	codexHome := t.TempDir()
	t.Setenv("CODEX_HOME", codexHome)
	g1CodexConsent(t, true)
	g1SubagentRollout(t, codexHome, thread)
	var opensAfterDeny int64
	var mark idlework.Counts
	codexBackgroundBeforeOpen = func() {
		g1CodexConsent(t, false)
		mark = idlework.Snapshot()
	}
	t.Cleanup(func() { codexBackgroundBeforeOpen = nil })
	got := CodexBackgroundThread(codexHome, thread)
	opensAfterDeny = idlework.Snapshot().Since(mark).Opens
	if got || opensAfterDeny != 0 {
		t.Fatalf("after committed denial: background=%v rollout opens=%d", got, opensAfterDeny)
	}
}
