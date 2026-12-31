// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// #3958: the Remove sheet needs the same answer before and after a stop.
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
	cache := t.TempDir()
	b, err := NewSharedBackend(SharedConfig{
		Detect: func() detect.Report {
			return detect.Run(detect.Fallback(), detect.Env{Home: home, Path: t.TempDir(), OS: "linux"}, "1.0.0", "built-in")
		},
		Paths:   func(a consent.Admission) quota.Paths { return quota.Paths{Cache: cache, Admission: &a} },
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
		t.Fatal("permission alone promised to keep history")
	}
	grant("remove", wire.ConsentGrantParams{StopHistory: []string{history}})
	if kept() {
		t.Error("stopping permission without any recorded usage promised to keep history")
	}
	grant("allow-again", wire.ConsentGrantParams{Allow: []string{history}})
	log := filepath.Join(home, ".codex", "sessions", "rollout-test.jsonl")
	now := time.Now().UTC().Add(time.Minute)
	data := `{"timestamp":"` + now.Format(time.RFC3339) + `","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":100,"output_tokens":10,"total_tokens":110}}}}` + "\n"
	if err := os.WriteFile(log, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	if err := speed.ObserveCodex(cache, []string{log}, func(string) bool { return false }, speed.Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	if !kept() {
		t.Error("recorded usage was missing while allowed")
	}
	grant("stop-with-usage", wire.ConsentGrantParams{StopHistory: []string{history}})
	if consent.Capture().State().AllowsScope(history, consent.Automatic) || !kept() {
		t.Fatal("the stopped scope should retain its recorded usage without read permission")
	}
	grant("forget", wire.ConsentGrantParams{Forget: []string{history}})
	if kept() {
		t.Fatal("forgotten usage was still reported")
	}
}
