// SPDX-License-Identifier: MIT
package consent

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func retainedStore(t *testing.T) (func() State, func(func(*State) error) State) {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "")
	if _, err := EnsureStore(Path()); err != nil {
		t.Fatal(err)
	}
	load := func() State {
		t.Helper()
		s, err := Load(Path())
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	return load, func(change func(*State) error) State {
		t.Helper()
		if err := Change(Path(), change); err != nil {
			t.Fatal(err)
		}
		return load()
	}
}

func decide(tool string, allowed bool, edit func(*Record)) func(*State) error {
	return func(s *State) error {
		if edit != nil {
			r := s.Tools[tool]
			edit(&r)
			s.Tools[tool] = r
		}
		return Set(s, tool, allowed, "native:"+tool, "native", time.Now())
	}
}

// #3191: the readers' retained key stays while permissions are only added.
func TestRetainedReadingKeyStaysWhilePermissionIsOnlyAdded(t *testing.T) {
	load, change := retainedStore(t)
	// A store at generation 0: the first grant must not move the key.
	key := load().RetainedReadingKey()
	for _, c := range []struct {
		name   string
		change func(*State) error
		same   bool
	}{
		{"first tool", decide("antigravity", true, nil), true},
		{"another tool", decide("claude", true, nil), true},
		{"the same again, only its time", decide("antigravity", true, nil), true},
		{"a Keychain allow", func(s *State) error {
			r := s.Scopes[ScopeClaudeAccountUsageSavedLogin]
			SetKeychain(&r, "allow")
			s.Scopes[ScopeClaudeAccountUsageSavedLogin] = r
			return nil
		}, true},
		{"another route", decide("antigravity", true, func(r *Record) { r.Region = "cn" }), false},
		{"refused", decide("claude", false, nil), false},
		{"allowed after a refusal", decide("claude", true, nil), true},
		{"privacy mode", func(s *State) error { s.Privacy = Passive; return nil }, false},
	} {
		before := load()
		after := change(c.change)
		if after.Fence() == before.Fence() {
			t.Fatal(c.name, "commit did not move the write fence")
		}
		if got := after.RetainedReadingKey(); (got == key) != c.same {
			t.Fatalf("%s: key kept = %v, want %v", c.name, got == key, c.same)
		} else {
			key = got
		}
		if NewAdmission(after, Automatic).State().RetainedReadingKey() != key {
			t.Fatal(c.name, "the admission copy lost the retained key")
		}
	}
	// A Keychain Deny moves it, also when only the tool records it.
	change(decide("claude", true, nil))
	change(func(s *State) error { delete(s.Scopes, ScopeClaudeAccountUsageSavedLogin); return nil })
	before := load().RetainedReadingKey()
	if err := Deny(Path(), "claude", "keychain"); err != nil {
		t.Fatal(err)
	}
	if load().RetainedReadingKey() == before {
		t.Fatal("a Keychain Deny kept the key")
	}
}

// A store written before #3191 has no retained generation: readings keep the key they were read
// under, through the first grant after the upgrade too. An older CLI that drops the field only
// moves the key forward, it never brings an earlier one back.
func TestRetainedReadingKeyAcrossTheUpgrade(t *testing.T) {
	load, change := retainedStore(t)
	change(decide("antigravity", true, nil))
	drop := func() State {
		t.Helper()
		b, err := os.ReadFile(Path())
		if err != nil {
			t.Fatal(err)
		}
		var raw map[string]any
		if err := json.Unmarshal(b, &raw); err != nil {
			t.Fatal(err)
		}
		delete(raw, "retainedGeneration")
		b, _ = json.Marshal(raw)
		if err := os.WriteFile(Path(), b, 0o600); err != nil {
			t.Fatal(err)
		}
		return load()
	}
	old := drop()
	before := old.ReadingKey()
	if old.RetainedReadingKey() != before {
		t.Fatal("an upgraded store moved the reading key")
	}
	if change(decide("claude", true, nil)).RetainedReadingKey() != before {
		t.Fatal("the first grant after the upgrade blanked the reading")
	}
	refused := change(decide("antigravity", false, nil)).RetainedReadingKey()
	if refused == before {
		t.Fatal("a refusal kept the reading key")
	}
	if drop().RetainedReadingKey() == before {
		t.Fatal("an older writer brought the refused reading's key back")
	}
}
