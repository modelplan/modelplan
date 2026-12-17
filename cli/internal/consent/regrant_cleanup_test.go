// SPDX-License-Identifier: MIT
package consent

import (
	"testing"
	"time"
)

// A disconnect's erasure is retired by finishing it, never by a grant: not by a whole-tool grant,
// not by a scoped one. Until then the tool is not admitted, while the recorded decision, and every
// other tool, stay as they are.
func TestGrantNeverRetiresADisconnectsErasure(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "automatic")
	file := Path()
	if _, err := EnsureStore(file); err != nil {
		t.Fatal(err)
	}
	set := func(tool string, allowed bool, at time.Time) {
		t.Helper()
		if err := Change(file, func(s *State) error {
			if err := Set(s, tool, allowed, "native:"+tool, "native", at); err != nil {
				return err
			}
			if !allowed {
				s.QueueDisconnectCleanup(tool)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	first := time.Now().UTC().Add(-time.Hour)
	set("claude", true, first.Add(-time.Hour))
	set("copilot", true, first.Add(-time.Hour))
	set("claude", false, first)
	set("claude", true, first.Add(time.Minute))

	check := func(label string, boundary time.Time) {
		t.Helper()
		s, err := Load(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, view := range []State{s, NewAdmission(s, Automatic).State()} {
			if view.Allows("claude", Local, Automatic) || view.Allows("claude", Credential, Automatic) ||
				view.AllowsScope(ScopeClaudeLocalHistory, Automatic) || view.AllowsScope(ScopeClaudeAccountUsageSavedLogin, Automatic) {
				t.Errorf("%s: claude admitted while it owes erasure", label)
			}
			if !view.Allows("copilot", Local, Automatic) || !view.AllowsScope(ScopeCopilotRuntimeUsage, Automatic) {
				t.Errorf("%s: another tool's erasure held copilot back", label)
			}
		}
		if !s.Tools["claude"].Allowed || s.KeychainStatus("claude", Automatic) != "allowed" {
			t.Errorf("%s: the recorded decision changed: %+v", label, s.Tools["claude"])
		}
		if !NewAdmission(s, Automatic).CleanupPending("claude") {
			t.Errorf("%s: the erasure is no longer owed", label)
		}
		if got := HistoryBoundary("claude", time.Now()); !got.Equal(boundary) {
			t.Errorf("%s: history boundary %v, want the disconnect at %v", label, got, boundary)
		}
	}
	check("whole-tool grant", first)

	s, _ := Load(file)
	if r, err := ApplyGrant(file, Grant{RequestID: "regrant", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: TextVersion, Allow: []string{ScopeClaudeAccountUsageSavedLogin}},
		GrantHooks{Admit: func(ScopeDefinition) (Record, error) {
			return Record{ReaderID: "native:claude", Backend: "native"}, nil
		}}); err != nil || !r.Committed {
		t.Fatal(r, err)
	}
	check("scoped grant", first)

	// A second disconnect owes everything up to itself.
	second := time.Now().UTC().Add(-time.Minute)
	set("claude", false, second)
	set("claude", true, second.Add(time.Second))
	check("second disconnect", second)

	// The retry keeps its authority over a grant made before the erasure, then retires it.
	if err := RetryCleanup(file, func(scope string, _ bool, guard EraseGuard) error {
		if scope != "claude" {
			t.Errorf("unexpected erasure of %s", scope)
		}
		set("claude", true, time.Now())
		return guard.Check()
	}); err != nil {
		t.Fatal(err)
	}
	if !Capture().CleanupPending("claude") {
		t.Fatal("a pass that a commit overtook must leave the erasure owed")
	}
	if err := RetryCleanup(file, func(_ string, _ bool, guard EraseGuard) error { return guard.Check() }); err != nil {
		t.Fatal(err)
	}
	s, _ = Load(file)
	if NewAdmission(s, Automatic).AnyCleanupPending() || !s.Allows("claude", Local, Automatic) || len(s.Requests) != 1 {
		t.Fatalf("finished erasure still holds the grant back: %+v", s.Requests)
	}
	now := time.Now()
	if got := HistoryBoundary("claude", now); !got.Equal(now) {
		t.Fatalf("a met obligation still sets the boundary: %v", got)
	}
}
