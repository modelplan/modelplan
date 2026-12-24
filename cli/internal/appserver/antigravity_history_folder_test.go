// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// #2893 through the engine's own entry points: with only a conversation folder the history
// permission is offered, and granting it leaves the quota permission closed.
func TestAntigravityHistoryGrantFromConversationFolderOpensNoQuota(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(home, ".config/orca/agy-sessions"), 0o700); err != nil {
		t.Fatal(err)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	ledger := detect.NewSeenLedger(filepath.Join(t.TempDir(), "detected-tools.json"), false)
	b, err := NewSharedBackend(SharedConfig{
		Detect: func() detect.Report {
			return detect.Run(detect.Fallback(), detect.Env{Home: home, Path: bin, OS: "linux"}, "1.0.0", "built-in")
		},
		LaterInstalled: ledger.Observe,
		Paths:          func(a consent.Admission) quota.Paths { return quota.Paths{Admission: &a} },
		Cleanup:        func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	view, err := b.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	offered := map[string]bool{}
	for _, s := range view.Consent.Scopes {
		if s.Tool == "antigravity" {
			offered[s.Scope] = s.Detected
		}
	}
	if !offered[consent.ScopeAntigravityLocalHistory] || offered[consent.ScopeAntigravityRuntimeUsage] {
		t.Fatalf("offered %v", offered)
	}
	if _, err := b.Grant(context.Background(), wire.ConsentGrantParams{RequestID: "history-only", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: []string{consent.ScopeAntigravityLocalHistory}}); err != nil {
		t.Fatal(err)
	}
	after := consent.Capture().State()
	if !after.AllowsScope(consent.ScopeAntigravityLocalHistory, consent.Automatic) || after.AllowsScope(consent.ScopeAntigravityRuntimeUsage, consent.Automatic) {
		t.Fatalf("scopes %+v", after.Scopes)
	}
}

// #2991: the row the Settings page reads says that the usage records wait for their own permission.
func TestRowsCarryTheLocalUsageState(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	b, err := NewSharedBackend(SharedConfig{
		Detect: func() detect.Report {
			tool := func(id string) detect.Tool {
				return detect.Tool{Entry: detect.Entry{ProviderID: id, ReaderID: "native:" + id, Preferred: "native"}, Detected: true}
			}
			return detect.Report{Tools: []detect.Tool{tool("antigravity"), tool("kiro"), tool("codex")}}
		},
		Paths:   func(a consent.Admission) quota.Paths { return quota.Paths{Admission: &a, Cache: cache} },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	view, err := b.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, row := range view.Projection.Rows {
		got[row.ID] = row.LocalUsage
	}
	if len(got) < 3 || got["antigravity"] != "consent_required" || got["kiro"] != "not_offered" || got["codex"] != "" {
		t.Fatalf("local usage states: %v", got)
	}
}
