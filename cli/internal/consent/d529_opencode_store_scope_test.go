// SPDX-License-Identifier: MIT
package consent

import "testing"

// D529 (owner 2026-12-01): reading the OpenCode Go key from OpenCode's own store is its own credential
// scope: off by default, never inherited from the key scope or an old tool grant, never in Passive
// mode, deniable and withdrawable on its own.
func TestD529OpenCodeStoreScopeIsAnOptInCredentialPath(t *testing.T) {
	d, ok := Definition(ScopeOpenCodeGoAccountUsageOpenCodeStore)
	if !ok || d.Tool != "opencodego" || d.Class != Credential || d.Route != "saved_login_api" || d.DefaultCheck || d.Keychain || d.Requires != "" {
		t.Fatalf("definition: %+v %v", d, ok)
	}
	// Undecided: not read, even with the key scope and the tool allowed.
	s := Empty()
	s.SchemaVersion = 2
	s.Scopes = map[string]Record{ScopeOpenCodeGoAccountUsageAPIKey: {Allowed: true, ConsentTextVersion: TextVersion}}
	s.Tools = map[string]Record{"opencodego": {Allowed: true, ConsentTextVersion: TextVersion, Backend: "native"}}
	if s.AllowsScope(ScopeOpenCodeGoAccountUsageOpenCodeStore, Automatic) {
		t.Fatal("the key scope or the tool grant admitted the OpenCode store")
	}
	if got := AutoLaterClosedScopes(s, []string{ScopeOpenCodeGoLocalHistory}); len(got) != 0 {
		for _, id := range got {
			if id == ScopeOpenCodeGoAccountUsageOpenCodeStore {
				t.Fatal("the D240 grant touched the OpenCode store scope")
			}
		}
	}
	// The schema-one tool grant never covers it.
	for _, id := range schemaOneScopes("opencodego", Record{Allowed: true, Backend: "native", ReaderID: "native:opencodego"}) {
		if id == ScopeOpenCodeGoAccountUsageOpenCodeStore {
			t.Fatal("a legacy tool grant covers the OpenCode store")
		}
	}
	// Allowed: read in Automatic, not in Passive.
	s.Scopes[ScopeOpenCodeGoAccountUsageOpenCodeStore] = Record{Allowed: true, ConsentTextVersion: TextVersion}
	if !s.AllowsScope(ScopeOpenCodeGoAccountUsageOpenCodeStore, Automatic) || s.AllowsScope(ScopeOpenCodeGoAccountUsageOpenCodeStore, Passive) {
		t.Fatal("an allowed OpenCode store path is Automatic-only")
	}
	// Denied: remembered as a refusal.
	s.Scopes[ScopeOpenCodeGoAccountUsageOpenCodeStore] = Record{Allowed: false, ConsentTextVersion: TextVersion}
	if s.AllowsScope(ScopeOpenCodeGoAccountUsageOpenCodeStore, Automatic) || !s.ScopeDenied(ScopeOpenCodeGoAccountUsageOpenCodeStore) {
		t.Fatal("a refused OpenCode store path is not remembered")
	}
}

// The fact is emitted for a detected OpenCode and narrowed to not-detected when the store has no entry.
func TestD529OpenCodeStoreFactFollowsStoreEvidence(t *testing.T) {
	a := NewAdmission(Empty(), Automatic)
	for _, c := range []struct {
		name     string
		detected map[string]bool
		want     bool
	}{
		{"store entry", map[string]bool{"opencodego": true}, true},
		{"no store entry", map[string]bool{"opencodego": true, ScopeOpenCodeGoAccountUsageOpenCodeStore: false}, false},
	} {
		found := false
		for _, f := range a.ScopeFacts(c.detected) {
			if f.Scope == ScopeOpenCodeGoAccountUsageOpenCodeStore {
				found = true
				if f.Detected != c.want || f.State != "unset" || f.DefaultCheck || f.Route != "saved_login_api" {
					t.Fatalf("%s: %+v", c.name, f)
				}
			}
		}
		if !found {
			t.Fatalf("%s: no fact", c.name)
		}
	}
}
