// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// D628 (owner 2026-12-08, b10-owner-122): an Antigravity user whose quota scope was granted before
// antigravity.local_history existed has the tool record but no decision for the history scope, so the history
// reader is consented in the doctor yet never admitted. The pre-ticked scope is recorded explicitly.
func antigravityHistoryBackend(t *testing.T) *SharedBackend {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	ledger := detect.NewSeenLedger(filepath.Join(t.TempDir(), "detected-tools.json"), false)
	b, err := NewSharedBackend(SharedConfig{
		Detect: func() detect.Report {
			return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "antigravity", Preferred: "native", ReaderID: "native:antigravity"}, Detected: true}}}
		},
		LaterInstalled: ledger.Observe,
		Paths:          func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) },
		Cleanup:        func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func grantAntigravity(t *testing.T, b *SharedBackend, id string, allow, deny []string) {
	t.Helper()
	state := consent.Capture().State()
	if _, err := b.Grant(context.Background(), wire.ConsentGrantParams{RequestID: id, ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: allow, Deny: deny}); err != nil {
		t.Fatal(err)
	}
}

func TestD628QuotaOnlyAntigravityGrantGetsAnExplicitHistoryDecision(t *testing.T) {
	b := antigravityHistoryBackend(t)
	grantAntigravity(t, b, "quota-only", []string{consent.ScopeAntigravityRuntimeUsage}, nil)
	if s := consent.Capture().State(); s.ScopeDecided("antigravity", consent.Local) || !s.Tools["antigravity"].Allowed {
		t.Fatalf("setup: %+v", s.Scopes)
	}
	if _, err := b.Get(context.Background()); err != nil {
		t.Fatal(err)
	}
	s := consent.Capture().State()
	if r, ok := s.Scopes[consent.ScopeAntigravityLocalHistory]; !ok || !r.Allowed {
		t.Fatalf("history scope not recorded: %+v", s.Scopes)
	}
	if r := s.Scopes[consent.ScopeAntigravityRuntimeUsage]; !r.Allowed {
		t.Fatalf("the quota scope was changed: %+v", r)
	}
	gen := s.Generation
	if _, err := b.Get(context.Background()); err != nil || consent.Capture().State().Generation != gen {
		t.Fatalf("a second view must write nothing: %v", err)
	}
}

func TestD628AnExplicitHistoryRefusalIsKept(t *testing.T) {
	b := antigravityHistoryBackend(t)
	grantAntigravity(t, b, "quota-only", []string{consent.ScopeAntigravityRuntimeUsage}, []string{consent.ScopeAntigravityLocalHistory})
	if _, err := b.Get(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r := consent.Capture().State().Scopes[consent.ScopeAntigravityLocalHistory]; r.Allowed {
		t.Fatalf("a recorded refusal was overridden: %+v", r)
	}
}

func TestD628ReadOnlyViewRecordsNothing(t *testing.T) {
	b := antigravityHistoryBackend(t)
	grantAntigravity(t, b, "quota-only", []string{consent.ScopeAntigravityRuntimeUsage}, nil)
	b.config.ReadOnly = true
	if _, err := b.Get(context.Background()); err != nil {
		t.Fatal(err)
	}
	if consent.Capture().State().ScopeDecided("antigravity", consent.Local) {
		t.Fatal("a read-only view wrote a decision")
	}
}
