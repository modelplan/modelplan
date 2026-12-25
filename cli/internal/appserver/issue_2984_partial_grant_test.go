// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"reflect"
	"slices"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// #2984: first-run Done with one tool the engine cannot admit. The others are saved, the receipt
// names the refused one, and its Keychain item is not asked for.
func TestPartialGrantReadsNothingForTheRefusedTool(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("MODELPLAN_READERS", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	tool := func(id, status string) detect.Tool {
		return detect.Tool{Entry: detect.Entry{ProviderID: id, Preferred: "native", ReaderID: "native:" + id}, Detected: true, Status: status}
	}
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report {
		return detect.Report{Tools: []detect.Tool{tool("claude", "update-required"), tool("zai", "")}}
	}, Paths: func(a consent.Admission) quota.Paths {
		return quota.ProductionPathsWithAdmission(t.TempDir(), "1.0.0", a)
	}, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(b.Capabilities(), CapabilityPartialGrantV1) {
		t.Fatal("the engine does not advertise partial grants")
	}
	const claude, zai = consent.ScopeClaudeAccountUsageSavedLogin, consent.ScopeZaiAccountUsageSavedLogin
	grant := func(id string, partial bool, allow ...string) (GrantResult, error) {
		state := consent.Capture().State()
		p := wire.ConsentGrantParams{RequestID: id, ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
			TextVersion: consent.TextVersion, Allow: allow, Deny: []string{}, Keychain: map[string]wire.KeychainChoice{}, Partial: partial}
		for _, scope := range allow {
			p.Keychain[scope] = wire.KeychainAllow
		}
		return b.Grant(context.Background(), p)
	}
	want := []wire.ConsentRefusal{{Tool: "claude", Reason: "reader_unavailable"}}

	if _, err := grant("whole", false, claude, zai); errorCode(err) != wire.CodeConsentRejected {
		t.Fatalf("a grant that did not ask for a partial save: %v", err)
	}
	before := consent.Capture()
	alone, err := grant("alone", true, claude)
	if err != nil || alone.Receipt.Committed || alone.Receipt.Code != wire.ReceiptRejected || !reflect.DeepEqual(alone.Receipt.Refused, want) || len(alone.Credentials) != 0 {
		t.Fatalf("only the refused tool: %+v, %v", alone, err)
	}
	if alone.Stamp != stampOf(before.Fence()) || consent.Capture().Fence() != before.Fence() {
		t.Fatalf("nothing was saved, yet the stamp is %+v", alone.Stamp)
	}

	done, err := grant("done", true, claude, zai)
	if err != nil || !done.Receipt.Committed || !reflect.DeepEqual(done.Receipt.Refused, want) {
		t.Fatalf("receipt %+v, %v", done.Receipt, err)
	}
	if want := []CredentialNeed{{Provider: "zai", Scope: zai, Interactive: true}}; !reflect.DeepEqual(done.Credentials, want) {
		t.Fatalf("credentials %+v, want %+v", done.Credentials, want)
	}
	after := consent.Capture()
	if !after.State().Scopes[zai].Allowed || after.ScopeKeychainStatus(claude) == "allowed" {
		t.Fatalf("saved %+v", after.State().Scopes)
	}
	if _, decided := after.State().Scopes[claude]; decided {
		t.Fatal("the refused choice was recorded")
	}
}
