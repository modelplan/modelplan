// SPDX-License-Identifier: MIT
package snapshot

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestLedgerSourceMapsAccountNamesToLedgerNames(t *testing.T) {
	for in, want := range map[string]string{"native:zai": "zcode", "native:opencodego": "opencode", "codex": "codex", "claude-code": "claude-code", "native:kimi": "native:kimi", "": ""} {
		if got := LedgerSource(in); got != want {
			t.Errorf("LedgerSource(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSourceBindingsKeyZCodeAndOpenCodeByLedgerSource(t *testing.T) {
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	bind := func(ref string) *quota.Binding { return &quota.Binding{Ref: ref, Status: "verified", ObservedAt: now} }
	got := SourceBindings([]quota.Account{
		{Source: "native:zai", Subscription: bind("0123456789abcdef")},
		{Source: "native:opencodego", Subscription: bind("fedcba9876543210")},
		{Source: "codex", Subscription: bind("aaaaaaaaaaaaaaaa")},
	}, now)
	if got["zcode"] != "0123456789abcdef" || got["opencode"] != "fedcba9876543210" || got["codex"] != "aaaaaaaaaaaaaaaa" || len(got) != 3 {
		t.Fatalf("bindings: %#v", got)
	}
}
