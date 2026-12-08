// SPDX-License-Identifier: MIT
package consent

import "testing"

// b8-owner-30: ZCode's usage tab and 7/30-day views come only from zai.local_history. It must be a
// registered, default-checked local scope that Settings is shown for a detected ZCode, and the one
// scope the ZCode live reader and the history import are admitted by.
func TestZaiLocalHistoryIsAnOfferedLocalScope(t *testing.T) {
	d, ok := Definition(ScopeZaiLocalHistory)
	if !ok || d.Tool != "zai" || d.Class != Local || d.Route != "local_log" || !d.DefaultCheck || d.Keychain {
		t.Fatalf("definition: %+v %v", d, ok)
	}
	a := NewAdmission(Empty(), Automatic)
	found := false
	for _, f := range a.ScopeFacts(map[string]bool{"zai": true}) {
		if f.Scope == ScopeZaiLocalHistory {
			found = f.Detected && !f.Retired && f.Route == "local_log" && f.State == "unset"
		}
	}
	if !found {
		t.Fatal("a detected ZCode is not offered its local-history scope")
	}
	granted := Empty()
	granted.SchemaVersion = 2
	granted.Scopes = map[string]Record{ScopeZaiLocalHistory: {Allowed: true, ConsentTextVersion: TextVersion}}
	if !granted.Allows("zai", Local, Automatic) || !granted.AllowsScope(ScopeZaiLocalHistory, Automatic) {
		t.Fatal("a granted zai.local_history does not admit ZCode's local reader")
	}
}
