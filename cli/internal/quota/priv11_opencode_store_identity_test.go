// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func storeEntryRef(t *testing.T, cache string) string {
	t.Helper()
	b, err := os.ReadFile(nativePath(cache))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Providers []codexbarEntry `json:"providers"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	for _, e := range doc.Providers {
		if e.Provider == "opencodego" && e.Admission != nil && e.Admission.Scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore {
			return e.SubscriptionRef
		}
	}
	t.Fatalf("no store-scope opencodego reading in %s", b)
	return ""
}

func subscriptionItems(t *testing.T, cache string) map[string]subscriptionItem {
	t.Helper()
	m, ok := readSubscriptionMap(cache)
	if !ok {
		t.Fatal("subscriptions.json unreadable")
	}
	return m.Refs
}

func hasRef(items map[string]subscriptionItem, ref string) bool {
	for _, it := range items {
		if it.Ref == ref {
			return true
		}
	}
	return false
}

// PRIV-11: Forget of the OpenCode store scope erases the reference (and its last-seen time) made for the key
// it read, so a later grant for the same key cannot recover it; references owned by the key scope and by
// other providers stay.
func TestPRIV11StoreForgetErasesCredentialDerivedReference(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	openCodeSavedLogin(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	d529Grant(t, true)
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	ref := storeEntryRef(t, p.Cache)
	if ref == "" {
		t.Fatal("store reading has no subscription reference")
	}
	if got := lookupSubscription(p.Cache, openCodeStoreIdentityBasis, fakeGoKey); got != ref {
		t.Fatalf("store reference %q not under the store scope's own basis (lookup %q)", ref, got)
	}
	// The same key under the key scope, and another provider's key, own their own references.
	keyScopeRef := assignSubscription(p.Cache, nativeIdentityBasis(Selection{Provider: "opencodego"}), fakeGoKey, now)
	otherRef := assignSubscription(p.Cache, "api-key:minimax:global", "fake-minimax-key", now)
	if keyScopeRef == "" || otherRef == "" || keyScopeRef == ref {
		t.Fatalf("refs: store %q key-scope %q other %q", ref, keyScopeRef, otherRef)
	}
	if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
		t.Fatal(err)
	}
	items := subscriptionItems(t, p.Cache)
	if hasRef(items, ref) {
		t.Fatalf("store reference %q survived Forget", ref)
	}
	for _, it := range items {
		if it.Basis == openCodeStoreIdentityBasis {
			t.Fatalf("store-basis item survived Forget: %+v", it)
		}
	}
	if !hasRef(items, otherRef) {
		t.Fatalf("Forget of the store scope removed another tool's reference: %+v", items)
	}
	// Option B: keyScopeRef is carried by no current API-key reading, so it goes too
	// (TestPRIV11StoreForgetErasesOrphanedSharedReferences covers the one a reading carries).
	if hasRef(items, keyScopeRef) {
		t.Fatalf("idle shared-basis reference %q survived store Forget", keyScopeRef)
	}
	// A later grant for the same key gets a fresh reference: nothing links across the Forget.
	d529Grant(t, true)
	if err := RefreshNative(context.Background(), p, now.Add(2*NativeEvery)); err != nil {
		t.Fatal(err)
	}
	if again := storeEntryRef(t, p.Cache); again == "" || again == ref {
		t.Fatalf("after re-grant: reference %q, want a new one (was %q)", again, ref)
	}
}

// PRIV-11: a reference made for the store key before the store scope had its own basis (shared
// "api-key:opencodego") is erased while the store reading that carries it is still kept.
func TestPRIV11StoreForgetErasesLegacySharedBasisReference(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	openCodeSavedLogin(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	d529Grant(t, true)
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	// Rewrite the reading as an older build left it: its reference under the shared key basis.
	legacy := assignSubscription(p.Cache, nativeIdentityBasis(Selection{Provider: "opencodego"}), fakeGoKey, now)
	b, _ := os.ReadFile(nativePath(p.Cache))
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var entries []map[string]any
	if err := json.Unmarshal(doc["providers"], &entries); err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e["provider"] == "opencodego" {
			e["subscriptionRef"] = legacy
		}
	}
	doc["providers"], _ = json.Marshal(entries)
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(nativePath(p.Cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
		t.Fatal(err)
	}
	if hasRef(subscriptionItems(t, p.Cache), legacy) {
		t.Fatalf("legacy store reference %q survived Forget", legacy)
	}
}

func priv11SeedLegacy(t *testing.T, p Paths, now time.Time) string {
	t.Helper()
	legacy := assignSubscription(p.Cache, nativeIdentityBasis(Selection{Provider: "opencodego"}), fakeGoKey, now)
	b, _ := os.ReadFile(nativePath(p.Cache))
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var entries []map[string]any
	if err := json.Unmarshal(doc["providers"], &entries); err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e["provider"] == "opencodego" {
			e["subscriptionRef"] = legacy
		}
	}
	doc["providers"], _ = json.Marshal(entries)
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(nativePath(p.Cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	return legacy
}

// macrev2-1581-1: a store reference an older build made under the shared basis is erased by Forget even
// after the upgraded reader replaced the cached reading (refresh, then Forget) or a revoke dropped it
// (revoke, then Forget). References owned by another key and another tool stay, and the cleanup never
// reads OpenCode's store.
func TestPRIV11LegacyStoreReferenceSurvivesNeitherRefreshNorRevoke(t *testing.T) {
	for _, sequence := range []string{"refresh", "revoke"} {
		t.Run(sequence, func(t *testing.T) {
			isolateHome(t)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			t.Setenv("OPENCODE_API_KEY", "")
			t.Setenv("MODELPLAN_IDENTITY", "")
			openCodeSavedLogin(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			d529Grant(t, true)
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			legacy := priv11SeedLegacy(t, p, now)
			keyRef := assignSubscription(p.Cache, nativeIdentityBasis(Selection{Provider: "opencodego"}), "fake-other-go-key", now)
			otherRef := assignSubscription(p.Cache, "api-key:minimax:global", "fake-minimax-key", now)
			switch sequence {
			case "refresh":
				if err := RefreshNative(context.Background(), p, now.Add(2*NativeEvery)); err != nil {
					t.Fatal(err)
				}
				if got := storeEntryRef(t, p.Cache); got == "" || got == legacy {
					t.Fatalf("refresh kept reference %q; the test proves nothing", got)
				}
			case "revoke":
				if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, false); err != nil {
					t.Fatal(err)
				}
				if refs := openCodeStoreStampedRefs(p.Cache); len(refs) != 0 {
					t.Fatalf("revoke kept store readings %v; the test proves nothing", refs)
				}
			}
			if !hasRef(subscriptionItems(t, p.Cache), legacy) {
				t.Fatal("legacy reference gone before Forget; the test proves nothing")
			}
			// Forget reads no credential: OpenCode's store is gone by now.
			t.Setenv("XDG_DATA_HOME", t.TempDir())
			if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
				t.Fatal(err)
			}
			items := subscriptionItems(t, p.Cache)
			if hasRef(items, legacy) {
				t.Fatalf("legacy store reference and last-seen item survived Forget (%s first)", sequence)
			}
			if !hasRef(items, otherRef) {
				t.Fatalf("Forget removed another tool's reference: %+v", items)
			}
			if hasRef(items, keyRef) {
				t.Fatalf("idle shared-basis reference %q survived store Forget (option B)", keyRef)
			}
		})
	}
}

// Owner decision (coordinator, option B, macrev2-1581-1): a shared-basis reference an older build made for the
// store key whose reading was already gone before this build ran cannot be told apart without reading the key.
// Store Forget erases every unmarked shared-basis OpenCode Go reference that the current API-key reading does
// not carry; that reference and other tools' references stay. An idle API-key reference is re-keyed on its
// next read.
func TestPRIV11StoreForgetErasesOrphanedSharedReferences(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	openCodeSavedLogin(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	d529Grant(t, true)
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	shared := nativeIdentityBasis(Selection{Provider: "opencodego"})
	orphan := assignSubscription(p.Cache, shared, "fake-orphan-go-key", now)
	owned := assignSubscription(p.Cache, shared, "fake-key-scope-go-key", now)
	otherRef := assignSubscription(p.Cache, "api-key:minimax:global", "fake-minimax-key", now)
	// The cached OpenCode Go reading is now the API-key scope's, carrying its own reference.
	b, _ := os.ReadFile(nativePath(p.Cache))
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var entries []map[string]any
	if err := json.Unmarshal(doc["providers"], &entries); err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e["provider"] == "opencodego" {
			e["subscriptionRef"] = owned
			e["admission"] = map[string]any{"scope": consent.ScopeOpenCodeGoAccountUsageAPIKey}
		}
	}
	doc["providers"], _ = json.Marshal(entries)
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(nativePath(p.Cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XDG_DATA_HOME", t.TempDir()) // Forget reads no credential
	if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
		t.Fatal(err)
	}
	items := subscriptionItems(t, p.Cache)
	if hasRef(items, orphan) {
		t.Fatalf("orphaned shared-basis reference %q survived store Forget", orphan)
	}
	if !hasRef(items, owned) || !hasRef(items, otherRef) {
		t.Fatalf("store Forget removed the API-key reading's or another tool's reference: %+v", items)
	}
}
