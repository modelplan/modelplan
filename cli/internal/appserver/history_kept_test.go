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

// #3621: the facts the Remove sheet reads say that a stopped history path still has its saved usage.
func TestConsentFactsSayThatStoppedHistoryIsKept(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_HISTORY", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	// Codex is on this machine with local sessions, so its history path can be allowed.
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, ".codex", "sessions"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
	b, err := NewSharedBackend(SharedConfig{
		Detect: func() detect.Report {
			return detect.Run(detect.Fallback(), detect.Env{Home: home, Path: t.TempDir(), OS: "linux"}, "1.0.0", "built-in")
		},
		Paths:   func(a consent.Admission) quota.Paths { return quota.Paths{Admission: &a} },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	history := consent.ScopeCodexLocalHistory
	grant := func(id string, p wire.ConsentGrantParams) {
		t.Helper()
		state := consent.Capture().State()
		p.RequestID, p.ExpectStoreEpoch, p.ExpectGeneration, p.TextVersion = id, state.StoreEpoch, state.Generation, consent.TextVersion
		if _, err := b.Grant(context.Background(), p); err != nil {
			t.Fatal(err)
		}
	}
	kept := func() bool {
		t.Helper()
		view, err := b.Get(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range view.Consent.Scopes {
			if s.Scope == history {
				return s.HistoryKept
			}
		}
		t.Fatal("no history fact")
		return false
	}
	grant("allow", wire.ConsentGrantParams{Allow: []string{history}})
	if kept() {
		t.Fatal("a history path that is read is not a stopped one")
	}
	grant("remove", wire.ConsentGrantParams{StopHistory: []string{history}})
	if !kept() {
		t.Fatal("the stop keeps the saved usage and the facts do not say so")
	}
}
