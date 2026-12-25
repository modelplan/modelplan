// SPDX-License-Identifier: MIT
package consent

import (
	"errors"
	"os"
	"reflect"
	"testing"
)

type partialRig struct {
	t      *testing.T
	refuse map[string]string
	asked  []string
}

func newPartialRig(t *testing.T, refuse map[string]string) *partialRig {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "")
	return &partialRig{t: t, refuse: refuse}
}

func (r *partialRig) state() State {
	r.t.Helper()
	s, err := EnsureStore(Path())
	if err != nil {
		r.t.Fatal(err)
	}
	return s
}

func (r *partialRig) apply(g Grant) (GrantReceipt, error) {
	r.t.Helper()
	s := r.state()
	g.ExpectStoreEpoch, g.ExpectGeneration, g.ConsentTextVersion = s.StoreEpoch, s.Generation, TextVersion
	return ApplyGrant(Path(), g, GrantHooks{Admit: func(d ScopeDefinition) (Record, error) {
		r.asked = append(r.asked, d.ID)
		if reason := r.refuse[d.ID]; reason != "" {
			return Record{}, errors.New(reason)
		}
		return Record{ReaderID: "native:" + d.Tool, Backend: "native"}, nil
	}})
}

// #2984: one tool that cannot be admitted does not lose the other choices, and the receipt names it.
func TestPartialGrantSavesTheOthersAndNamesTheRefusedTool(t *testing.T) {
	r := newPartialRig(t, map[string]string{ScopeCodexRuntimeUsage: "reader_unavailable"})
	receipt, err := r.apply(Grant{RequestID: "done", Partial: true, Deny: []string{ScopeCursorAccountUsageSavedLogin},
		Allow: []string{ScopeCodexLocalHistory, ScopeCodexRuntimeUsage, ScopeGeminiAccountUsageSavedLogin, ScopeGeminiLocalHistory}})
	if err != nil || !receipt.Committed {
		t.Fatalf("receipt %+v, %v", receipt, err)
	}
	if want := []RefusedTool{{Tool: "codex", Reason: "reader_unavailable"}}; !reflect.DeepEqual(receipt.Refused, want) {
		t.Fatalf("refused %+v, want %+v", receipt.Refused, want)
	}
	s := r.state()
	for _, id := range []string{ScopeGeminiAccountUsageSavedLogin, ScopeGeminiLocalHistory} {
		if !s.Scopes[id].Allowed {
			t.Fatalf("%s was lost", id)
		}
	}
	if record, decided := s.Scopes[ScopeCursorAccountUsageSavedLogin]; !decided || record.Allowed {
		t.Fatal("the refusal by the user was lost")
	}
	// The refused tool is left exactly as it was: no scope and no tool record, which alone would
	// admit its undecided default readers.
	for _, id := range []string{ScopeCodexLocalHistory, ScopeCodexRuntimeUsage} {
		if _, decided := s.Scopes[id]; decided {
			t.Fatalf("%s was recorded", id)
		}
	}
	if _, recorded := s.Tools["codex"]; recorded {
		t.Fatal("a tool record was written for the refused tool")
	}
	// A replay gives the same answer.
	again, err := ApplyGrant(Path(), Grant{RequestID: "done", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation - 1, ConsentTextVersion: TextVersion,
		Partial: true, Deny: []string{ScopeCursorAccountUsageSavedLogin},
		Allow: []string{ScopeCodexLocalHistory, ScopeCodexRuntimeUsage, ScopeGeminiAccountUsageSavedLogin, ScopeGeminiLocalHistory}}, GrantHooks{})
	if err != nil || !again.Replayed || !reflect.DeepEqual(again.Refused, receipt.Refused) {
		t.Fatalf("replay %+v, %v", again, err)
	}
}

// A user's earlier refusal stands when a later Allow of that tool cannot be admitted.
func TestPartialGrantLeavesARevokedConsentRevoked(t *testing.T) {
	r := newPartialRig(t, nil)
	for _, step := range []Grant{{RequestID: "on", Allow: []string{ScopeKimiAccountUsageSavedLogin}}, {RequestID: "off", Deny: []string{ScopeKimiAccountUsageSavedLogin}}} {
		if _, err := r.apply(step); err != nil {
			t.Fatal(err)
		}
	}
	before := r.state()
	r.refuse = map[string]string{ScopeKimiAccountUsageSavedLogin: "reader_unavailable"}
	receipt, err := r.apply(Grant{RequestID: "again", Partial: true, Allow: []string{ScopeKimiAccountUsageSavedLogin, ScopeGrokLocalHistory}})
	if err != nil || !receipt.Committed || len(receipt.Refused) != 1 {
		t.Fatalf("receipt %+v, %v", receipt, err)
	}
	after := r.state()
	if after.AllowsScope(ScopeKimiAccountUsageSavedLogin, Automatic) || !reflect.DeepEqual(after.Scopes[ScopeKimiAccountUsageSavedLogin], before.Scopes[ScopeKimiAccountUsageSavedLogin]) {
		t.Fatal("the revoked consent changed")
	}
	if !after.AllowsScope(ScopeGrokLocalHistory, Automatic) {
		t.Fatal("the other choice was lost")
	}
}

// With nothing left to save, the store is not written at all.
func TestPartialGrantWithEveryToolRefusedWritesNothing(t *testing.T) {
	r := newPartialRig(t, map[string]string{ScopeKimiAccountUsageSavedLogin: "policy_pending", ScopeClaudeAccountUsageSavedLogin: "unknown_tool"})
	r.state()
	before, _ := os.ReadFile(Path())
	receipt, err := r.apply(Grant{RequestID: "done", Partial: true, Allow: []string{ScopeKimiAccountUsageSavedLogin, ScopeClaudeAccountUsageSavedLogin},
		Keychain: map[string]string{ScopeClaudeAccountUsageSavedLogin: "allow"}})
	want := []RefusedTool{{Tool: "claude", Reason: "unknown_tool"}, {Tool: "kimi", Reason: "policy_pending"}}
	if err != nil || receipt.Committed || receipt.CommittedGeneration != nil || receipt.Code != "rejected" || !reflect.DeepEqual(receipt.Refused, want) {
		t.Fatalf("receipt %+v, %v", receipt, err)
	}
	if after, _ := os.ReadFile(Path()); string(after) != string(before) {
		t.Fatal("the store was written")
	}
}

// Only a refusal about one tool is set aside. A grant that does not ask for it, a failure of the
// store or the request, and an extension named in a bulk allow still refuse everything.
func TestOnlyAToolRefusalIsPartial(t *testing.T) {
	for name, c := range map[string]struct {
		grant  Grant
		reason string
		want   string
		off    bool
	}{
		"not asked for":     {Grant{Allow: []string{ScopeKimiAccountUsageSavedLogin, ScopeGrokLocalHistory}}, "reader_unavailable", "reader_unavailable", false},
		"other failure":     {Grant{Partial: true, Allow: []string{ScopeKimiAccountUsageSavedLogin, ScopeGrokLocalHistory}}, "disk", "disk", false},
		"readers off":       {Grant{Partial: true, Allow: []string{ScopeGrokLocalHistory}}, "", "readers_off", true},
		"bulk extension":    {Grant{Partial: true, Allow: []string{ScopeGeminiAccountUsageTokenRefresh, ScopeGrokLocalHistory}}, "", "invalid_request", false},
		"keychain no allow": {Grant{Partial: true, Allow: []string{ScopeGrokLocalHistory}, Deny: []string{ScopeClaudeAccountUsageSavedLogin}, Keychain: map[string]string{ScopeClaudeAccountUsageSavedLogin: "allow"}}, "", "invalid_request", false},
	} {
		t.Run(name, func(t *testing.T) {
			r := newPartialRig(t, map[string]string{ScopeKimiAccountUsageSavedLogin: c.reason})
			if c.off {
				t.Setenv("MODELPLAN_READERS", "off")
			}
			c.grant.RequestID = "r"
			if receipt, err := r.apply(c.grant); err == nil || err.Error() != c.want || receipt.Committed {
				t.Fatalf("receipt %+v, error %v, want %s", receipt, err, c.want)
			}
			if s := r.state(); len(s.Scopes) != 0 {
				t.Fatalf("recorded %v", s.Scopes)
			}
		})
	}
}
