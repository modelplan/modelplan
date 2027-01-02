// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// ManualKeyInKeychain and ManualKeyRegion name one fact of the saved entry in the tests of this package.
func ManualKeyInKeychain(dir, provider string) bool {
	return ReadManualKeyRecord(dir, provider).InKeychain
}

func ManualKeyRegion(dir, provider string) string { return ReadManualKeyRecord(dir, provider).Region }

// appKeychain stands in for the app's side of the read: an in-memory item and one outcome word.
type appKeychain struct {
	key, status string
	asked       int
	during      func()
}

func (a *appKeychain) read(context.Context, string) (string, string) {
	a.asked++
	if a.during != nil {
		a.during()
	}
	if a.status != "ok" {
		return "", a.status
	}
	return a.key, "ok"
}

func keyFileText(t *testing.T, dir string) string {
	t.Helper()
	b, err := os.ReadFile(ManualKeyPath(dir))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return string(b)
}

// moveKey makes the file as a finished move leaves it; the consent rule has its own tests.
func moveKey(t *testing.T, dir, provider string) {
	t.Helper()
	k, ok := loadManualKey(dir, provider)
	if !ok || k.Keychain {
		t.Fatal("no file key to move")
	}
	if err := dropMovedManualKey(dir, provider, k.Digest()); err != nil {
		t.Fatal(err)
	}
}

func TestMovedKeyLeavesTheFileButNotItsEntry(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "support")
	for provider, key := range map[string]string{"zai": fakeZaiKey, "opencodego": fakeGoKey} {
		if err := SetManualKey(dir, provider, key, map[string]string{"zai": "china"}[provider]); err != nil {
			t.Fatal(err)
		}
	}
	before := manualKeyGenerations(dir)["zai"]
	moveKey(t, dir, "zai")
	if text := keyFileText(t, dir); strings.Contains(text, fakeZaiKey) || !strings.Contains(text, fakeGoKey) {
		t.Fatal("only the moved key leaves the file")
	}
	if !ManualKeyPresent(dir, "zai") || !ManualKeyInKeychain(dir, "zai") || ManualKeyRegion(dir, "zai") != "china" || ManualKeyInKeychain(dir, "opencodego") {
		t.Fatal("the entry keeps presence and region")
	}
	if manualKeyGenerations(dir)["zai"] != before {
		t.Fatal("moving the same key is not a key change")
	}
	if fi, err := os.Stat(ManualKeyPath(dir)); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v %v", fi, err)
	}
	// Removing the last entries removes the file.
	for _, provider := range []string{"zai", "opencodego"} {
		if err := RemoveManualKey(dir, provider); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(ManualKeyPath(dir)); !os.IsNotExist(err) {
		t.Fatal("an empty set leaves no file")
	}
}

func TestOnlyTheKeyThatWasHandedOutIsDropped(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	decideZaiKeyScope(t, true)
	dir := t.TempDir()
	if err := SetManualKey(dir, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	entry, _ := loadManualKey(dir, "zai")
	moved := entry.Digest()
	if err := SetManualKey(dir, "zai", fakeOtherKey, "global"); err != nil {
		t.Fatal(err)
	}
	if err := DropMovedManualKey(dir, "zai", moved); err == nil || !strings.Contains(keyFileText(t, dir), fakeOtherKey) {
		t.Fatal("a key replaced during the move must stay in the file")
	}
	if err := RemoveManualKey(dir, "zai"); err != nil {
		t.Fatal(err)
	}
	if err := DropMovedManualKey(dir, "zai", moved); err == nil || ManualKeyPresent(dir, "zai") {
		t.Fatal("a removed key must not come back as an entry")
	}
	// An unsafe file is neither handed out nor rewritten.
	if err := SetManualKey(dir, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(ManualKeyPath(dir), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := FileManualKey(dir, "zai"); ok || err != ErrManualKeyFileUnsafe {
		t.Fatal("an unsafe file is not read")
	}
	if err := DropMovedManualKey(dir, "zai", moved); err != ErrManualKeyFileUnsafe {
		t.Fatalf("err = %v", err)
	}
}

func TestFileKeyIsHandedOutOnlyWhileTheFileHoldsItAndConsentIsDecided(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	t.Setenv("MODELPLAN_READERS", "") // the consent choices alone decide
	if _, ok, err := FileManualKey(p.Cache, "zai"); ok || err != nil {
		t.Fatal("no key")
	}
	if err := SetManualKey(p.Cache, "zai", fakeZaiKey, "china"); err != nil {
		t.Fatal(err)
	}
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := FileManualKey(p.Cache, "zai"); ok {
		t.Fatal("no consent choice covers this key yet: it stays in the file")
	}
	decideZaiKeyScope(t, false)
	if k, ok, _ := FileManualKey(p.Cache, "zai"); ok || k != (ManualKey{}) {
		t.Fatal("a denied scope hands out no key")
	}
	decideZaiKeyScope(t, true)
	if k, ok, _ := FileManualKey(p.Cache, "zai"); !ok || k.Region != "china" {
		t.Fatal("an allowed scope hands the key out")
	}
	moveKey(t, p.Cache, "zai")
	if _, ok, _ := FileManualKey(p.Cache, "zai"); ok {
		t.Fatal("a moved key is not in the file")
	}
}

// decideZaiKeyScope records the user's choice for the GLM key scope in the isolated consent store.
func decideZaiKeyScope(t *testing.T, allow bool) {
	t.Helper()
	decideZaiKeyScopeCleanup(t, allow, nil)
}

// decideZaiKeyScopeCleanup is decideZaiKeyScope with the result of the erasure a denial owes.
func decideZaiKeyScopeCleanup(t *testing.T, allow bool, cleanup error) {
	t.Helper()
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	scopes := []string{consent.ScopeZaiAccountUsageAPIKey}
	grant := consent.Grant{RequestID: fmt.Sprintf("decide-%d", state.Generation), ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{}, Deny: scopes}
	if allow {
		grant.Allow, grant.Deny = scopes, []string{}
	}
	if _, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{Backend: "native"}, nil
	}, Cleanup: func(string, bool) error { return cleanup }}); err != nil {
		t.Fatal(err)
	}
}

// The scope is checked before the key file is looked at: with a denied scope even an unsafe file is not reported.
func TestADeniedScopeIsCheckedBeforeTheKeyFile(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	dir := t.TempDir()
	if err := SetManualKey(dir, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(ManualKeyPath(dir), 0o644); err != nil {
		t.Fatal(err)
	}
	decideZaiKeyScope(t, false)
	if _, ok, err := FileManualKey(dir, "zai"); ok || err != nil {
		t.Fatalf("the file was inspected under a denied scope: %v %v", ok, err)
	}
}

// A scope allowed again while the erasure of its denial is still owed is not readable, so no key moves yet.
func TestAnOwedCleanupHoldsTheMigration(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	dir := t.TempDir()
	if err := SetManualKey(dir, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	decideZaiKeyScopeCleanup(t, false, errors.New("busy"))
	decideZaiKeyScopeCleanup(t, true, errors.New("busy"))
	if _, ok, _ := FileManualKey(dir, "zai"); ok {
		t.Fatal("handed out while the cleanup is owed")
	}
}

// Readers turned off stop the migration too, and a revocation between the handoff and the drop keeps the file's key.
func TestARevokedScopeDropsNoFileKey(t *testing.T) {
	for name, revoke := range map[string]func(*testing.T){
		"denied":      func(t *testing.T) { decideZaiKeyScope(t, false) },
		"readers off": func(t *testing.T) { t.Setenv("MODELPLAN_READERS", "off") },
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			dir := t.TempDir()
			if err := SetManualKey(dir, "zai", fakeZaiKey, "global"); err != nil {
				t.Fatal(err)
			}
			decideZaiKeyScope(t, true)
			k, ok, err := FileManualKey(dir, "zai")
			if !ok || err != nil {
				t.Fatalf("allowed: %v %v", ok, err)
			}
			revoke(t)
			if _, ok, _ := FileManualKey(dir, "zai"); ok {
				t.Error("handed out after the revocation")
			}
			if err := DropMovedManualKey(dir, "zai", k.Digest()); err == nil || !strings.Contains(keyFileText(t, dir), fakeZaiKey) {
				t.Error("the file's key was dropped after the revocation")
			}
		})
	}
}

func TestKeychainHeldKeyIsReadThroughTheAppForOneRequest(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: zaiOKBody}
	useClient(t, ks.serve(t), "api.z.ai", "open.bigmodel.cn")
	p := nativePaths(t)
	t.Setenv("Z_AI_API_KEY", fakeOtherKey)
	if err := SetManualKey(p.Cache, "zai", fakeZaiKey, "china"); err != nil {
		t.Fatal(err)
	}
	moveKey(t, p.Cache, "zai")
	app := &appKeychain{key: fakeZaiKey, status: "ok"}
	p.ManualKeychain = app.read
	_, out := refreshWith(t, p, "zai")
	if a := ks.seen(); len(a) != 1 || a[0] != "Bearer "+fakeZaiKey || app.asked != 1 {
		t.Fatalf("one read, one request: %d %d", len(a), app.asked)
	}
	if strings.Contains(out, fakeZaiKey) || strings.Contains(keyFileText(t, p.Cache), fakeZaiKey) {
		t.Fatal("the key reached a file")
	}
	if !ManualKeyOtherKeyFound(p.Cache, "zai") {
		t.Fatal("the detected key differs from the entered one")
	}
}

// After the move the engine's file has no key: a test of the saved key and a refresh both take the app's item, for the
// host of the recorded region only. The key's own scope is the only choice that was made.
func TestAMigratedKeyIsTestedAndRefreshedForEachProviderAndRegion(t *testing.T) {
	for _, c := range []struct{ name, provider, region, scope, host, body string }{
		{"GLM global", "zai", "global", consent.ScopeZaiAccountUsageAPIKey, "api.z.ai", zaiOKBody},
		{"GLM China", "zai", "china", consent.ScopeZaiAccountUsageAPIKey, "open.bigmodel.cn", zaiOKBody},
		{"OpenCode Go", "opencodego", "", consent.ScopeOpenCodeGoAccountUsageAPIKey, "opencode.ai", goOKBody},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("Z_AI_API_KEY", "")
			t.Setenv("OPENCODE_API_KEY", "")
			ks := &keyServer{body: c.body}
			useClient(t, ks.serve(t), c.host)
			p := nativePaths(t)
			if err := SetManualKey(p.Cache, c.provider, fakeZaiKey, c.region); err != nil {
				t.Fatal(err)
			}
			state, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "migrated-key", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
				ConsentTextVersion: consent.TextVersion, Allow: []string{c.scope}}, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
				return consent.Record{Backend: BackendNative}, nil
			}}); err != nil {
				t.Fatal(err)
			}
			held, ok, err := FileManualKey(p.Cache, c.provider)
			if !ok || err != nil {
				t.Fatalf("handoff: %v %v", ok, err)
			}
			if err := DropMovedManualKey(p.Cache, c.provider, held.Digest()); err != nil {
				t.Fatal(err)
			}
			app := &appKeychain{key: fakeZaiKey, status: "ok"}
			if got := TestStoredManualKey(context.Background(), nil, p.Cache, c.provider, time.Now(), app.read); got != ManualKeyOK {
				t.Fatalf("test = %s", got)
			}
			p.ManualKeychain = app.read
			refreshWith(t, p, c.provider)
			if a := ks.seen(); len(a) != 2 || a[0] != "Bearer "+fakeZaiKey || a[1] != a[0] || app.asked != 2 {
				t.Fatalf("one test and one refresh: %d requests, %d reads", len(a), app.asked)
			}
			if !ManualKeyInKeychain(p.Cache, c.provider) || strings.Contains(keyFileText(t, p.Cache), fakeZaiKey) {
				t.Fatal("the key came back into the file")
			}
		})
	}
}

func TestKeychainFailuresSendNothingAndKeepTheEntry(t *testing.T) {
	for status, want := range map[string]string{"denied": "keychain_not_found", "canceled": "keychain_not_found", "not_found": "keychain_not_found",
		"interaction_required": "keychain_not_found", "save_unconfirmed": "key_save_unconfirmed", "removal_unfinished": "key_removal_unfinished", "timeout": "timeout", "error": "timeout", "app_required": "timeout", "temporarily_unavailable": "timeout", "ok": "keychain_not_found"} {
		t.Run(status, func(t *testing.T) {
			isolateHome(t)
			ks := &keyServer{body: zaiOKBody}
			useClient(t, ks.serve(t), "api.z.ai", "open.bigmodel.cn")
			p := nativePaths(t)
			t.Setenv("Z_AI_API_KEY", fakeOtherKey)
			if err := KeepManualKeyInKeychain(p.Cache, "zai", "global"); err != nil {
				t.Fatal(err)
			}
			p.ManualKeychain = (&appKeychain{key: "not a key", status: status}).read // "ok" with unusable text
			r, _ := refreshWith(t, p, "zai")
			if a := ks.seen(); len(a) != 0 {
				t.Fatal("no request without the pasted key, and no other key instead")
			}
			found := false
			for _, s := range r.Sources {
				found = found || s.Source == "native:zai" && s.ErrorCode == want
			}
			if !found || !ManualKeyInKeychain(p.Cache, "zai") {
				t.Fatalf("want %s: %+v", want, r.Sources)
			}
		})
	}
}

// P2-54: the command line alone neither reads the key nor touches the app's reading or its budget.
// #4292: while the app cannot tell which of two keys counts, neither is sent, the row names that instead of the
// Keychain, and the wait counts as no failed read.
func TestAnUnconfirmedSaveHasItsOwnReason(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: zaiOKBody}
	useClient(t, ks.serve(t), "api.z.ai", "open.bigmodel.cn")
	p := nativePaths(t)
	if err := KeepManualKeyInKeychain(p.Cache, "zai", "global"); err != nil {
		t.Fatal(err)
	}
	app := &appKeychain{status: "save_unconfirmed"}
	p.ManualKeychain = app.read
	for range 6 {
		refreshWith(t, p, "zai")
	}
	if record := loadFirstRead(p.Cache, "zai"); record.Failures != 0 || record.Read {
		t.Fatalf("first read record = %+v", record)
	}
	if got := TestStoredManualKey(context.Background(), nil, p.Cache, "zai", time.Now(), app.read); got != ManualKeyKeychain {
		t.Fatalf("test = %s", got)
	}
	outcome, known := rows.MapSignal(rows.SignalError, manualKeyUnconfirmedCode)
	if !known || outcome.Code != rows.CodeKeySaveUnconfirmed || outcome.State != rows.StateNeedsAction || outcome.Class != rows.ClassUserMustAct ||
		outcome.Action != rows.ActionOpenSettingsConsent || strings.Contains(outcome.Text.EN, "Keychain") {
		t.Fatalf("outcome = %+v", outcome)
	}
	if len(ks.seen()) != 0 || !ManualKeyInKeychain(p.Cache, "zai") {
		t.Fatal("a key was sent or its entry was dropped")
	}
}

func TestCommandLineAloneLeavesAKeychainKeyToTheApp(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: zaiOKBody}
	useClient(t, ks.serve(t), "api.z.ai", "open.bigmodel.cn")
	p := nativePaths(t)
	if err := SetManualKey(p.Cache, "zai", fakeZaiKey, "china"); err != nil {
		t.Fatal(err)
	}
	moveKey(t, p.Cache, "zai")
	withApp := p
	withApp.ManualKeychain = (&appKeychain{key: fakeZaiKey, status: "ok"}).read
	refreshWith(t, withApp, "zai")
	before, err := os.ReadFile(nativePath(p.Cache))
	if err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(2 * time.Hour)
	if NativeDue(p, later) {
		t.Fatal("nothing is due for the command line alone")
	}
	err = RefreshNative(context.Background(), p, later)
	if err == nil || err.Error() != ManualKeyNeedsAppText("zai", "en") || !strings.Contains(err.Error(), "Z_AI_API_KEY") {
		t.Fatalf("err = %v", err)
	}
	after, _ := os.ReadFile(nativePath(p.Cache))
	if string(after) != string(before) || len(ks.seen()) != 1 {
		t.Fatal("the app's reading changed")
	}
	// Another provider's refresh carries that reading over.
	ks2 := &keyServer{body: goOKBody}
	useClient(t, ks2.serve(t), "opencode.ai")
	if err := SetManualKey(p.Cache, "opencodego", fakeGoKey, ""); err != nil {
		t.Fatal(err)
	}
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if err := RefreshNative(context.Background(), p, later); err != nil {
		t.Fatal(err)
	}
	if e := nativeEntry(t, p.Cache, "zai"); e.Status != "ok" || len(e.Windows) == 0 {
		t.Fatalf("carried = %+v", e)
	}
	if e := nativeEntry(t, p.Cache, "opencodego"); e.Status != "ok" {
		t.Fatalf("opencodego = %+v", e)
	}
}

func nativeEntry(t *testing.T, dir, provider string) nativeCacheEntry {
	t.Helper()
	if s := loadNative(dir); s != nil {
		for _, e := range s.Providers {
			if e.Provider == provider {
				return e
			}
		}
	}
	return nativeCacheEntry{}
}

// A new key saved while the app's answer is in flight: the reading of the old one is not published.
func TestKeychainKeyReplacedDuringAReadDropsTheReading(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	if err := KeepManualKeyInKeychain(p.Cache, "opencodego", ""); err != nil {
		t.Fatal(err)
	}
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	p.ManualKeychain = (&appKeychain{key: fakeGoKey, status: "ok", during: func() {
		if err := KeepManualKeyInKeychain(p.Cache, "opencodego", ""); err != nil {
			t.Error(err)
		}
	}}).read
	if err := RefreshNative(context.Background(), p, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if e := nativeEntry(t, p.Cache, "opencodego"); e.Provider != "" {
		t.Fatalf("the old key's reading was published: %+v", e)
	}
}

// The app takes back the item it wrote when the engine refuses to record it, so a refusal must leave the
// earlier entry, or its absence, as it was: otherwise the engine names a Keychain key that exists nowhere.
func TestARefusedKeychainRecordKeepsTheEarlierEntry(t *testing.T) {
	for name, earlier := range map[string]func(string) error{
		"no entry":       func(string) error { return nil },
		"file key":       func(dir string) error { return SetManualKey(dir, "opencodego", fakeGoKey, "") },
		"keychain entry": func(dir string) error { return KeepManualKeyInKeychain(dir, "opencodego", "") },
		"other provider": func(dir string) error { return SetManualKey(dir, "zai", fakeZaiKey, "china") },
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			dir := t.TempDir()
			if err := earlier(dir); err != nil {
				t.Fatal(err)
			}
			before, inKeychain := keyFileText(t, dir), ManualKeyInKeychain(dir, "opencodego")
			// A directory in the place of the generation file makes its write fail, for any user.
			if err := os.RemoveAll(manualKeyGenerationPath(dir)); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(filepath.Join(manualKeyGenerationPath(dir), "blocker"), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := KeepManualKeyInKeychain(dir, "opencodego", ""); err == nil {
				t.Fatal("the invalidation failure was not exercised")
			}
			if keyFileText(t, dir) != before || ManualKeyInKeychain(dir, "opencodego") != inKeychain {
				t.Fatal("a refused record changed the stored entry")
			}
			if err := os.RemoveAll(manualKeyGenerationPath(dir)); err != nil {
				t.Fatal(err)
			}
			if err := KeepManualKeyInKeychain(dir, "opencodego", ""); err != nil || !ManualKeyInKeychain(dir, "opencodego") {
				t.Fatalf("the next attempt is recorded: %v", err)
			}
		})
	}
}

// The app compares this count when the reply to a save was lost (#4292). It changes with every save the file
// recorded, also of the same region, and with nothing else: the counter beside it moves before the file is written.
func TestSavedGenerationChangesExactlyWithARecordedSave(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	generation := func() uint64 {
		t.Helper()
		record := ReadManualKeyRecord(dir, "zai")
		if record.Generation == nil {
			t.Fatal("a readable record has no count")
		}
		return *record.Generation
	}
	save := func(region string) error { return KeepManualKeyInKeychain(dir, "zai", region) }
	// A directory in the place of a file makes its write fail, for any user.
	block := func(path string) (unblock func()) {
		t.Helper()
		kept, err := os.ReadFile(path)
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		if os.RemoveAll(path) != nil || os.MkdirAll(filepath.Join(path, "blocker"), 0o700) != nil {
			t.Fatal("not blocked")
		}
		return func() {
			if os.RemoveAll(path) != nil || kept != nil && os.WriteFile(path, kept, 0o600) != nil {
				t.Fatal("not unblocked")
			}
		}
	}
	if generation() != 0 {
		t.Fatal("no entry has no count")
	}
	seen := map[uint64]bool{0: true}
	for step, region := range []string{"global", "global", "china", "china"} {
		if err := save(region); err != nil {
			t.Fatal(err)
		}
		if now := generation(); seen[now] {
			t.Fatalf("save %d repeats the count %d", step, now)
		} else {
			seen[now] = true
		}
	}

	before, counter := generation(), manualKeyGenerations(dir)["zai"]
	unblock := block(manualKeyProvidersPath(dir))
	if save("china") == nil {
		t.Fatal("the write failure was not exercised")
	}
	if manualKeyGenerations(dir)["zai"] == counter {
		t.Fatal("the counter did not move, so this proves nothing")
	}
	if generation() != before {
		t.Fatal("a save the file did not record changed its count")
	}
	unblock()

	// The entry is written, and only the count of failed first reads could not be reset.
	unblock = block(firstReadPath(dir, "zai"))
	if save("china") == nil {
		t.Fatal("the failure after the write was not exercised")
	}
	if generation() == before {
		t.Fatal("a recorded save kept the count because its answer was a failure")
	}
	unblock()

	// Without its counter file the next save still differs from the one before.
	for range 2 {
		before = generation()
		if err := os.Remove(manualKeyGenerationPath(dir)); err != nil {
			t.Fatal(err)
		}
		if err := save("china"); err != nil {
			t.Fatal(err)
		}
		if generation() == before {
			t.Fatal("the count repeats after the counter was lost")
		}
	}

	if err := os.Chmod(ManualKeyPath(dir), 0o644); err != nil {
		t.Fatal(err)
	}
	if record := ReadManualKeyRecord(dir, "zai"); record.Generation != nil {
		t.Fatal("an unreadable record has a count")
	}
}

// An entry that nobody can use (#4291) was still saved once. Its count is known, so the app can tell whether the save
// that replaces it was recorded, also when the counter file was lost.
func TestSavedGenerationOfAnUnusableEntryIsKnown(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	entry := `{"schemaVersion":1,"providers":{"zai":{"key":"two words","generation":5}}}`
	if err := os.WriteFile(ManualKeyPath(dir), []byte(entry), 0o600); err != nil {
		t.Fatal(err)
	}
	if record := ReadManualKeyRecord(dir, "zai"); record.Generation == nil || *record.Generation != 5 {
		t.Fatalf("record = %+v", record)
	}
	if err := KeepManualKeyInKeychain(dir, "zai", "global"); err != nil {
		t.Fatal(err)
	}
	if record := ReadManualKeyRecord(dir, "zai"); record.Generation == nil || *record.Generation <= 5 {
		t.Fatalf("the replacing save repeats a count: %+v", record)
	}
}

// A move is no new save, and a save of another provider changes nothing here.
func TestSavedGenerationStaysWithAMoveAndAnotherProvider(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	if err := SetManualKey(dir, "zai", fakeZaiKey, "china"); err != nil {
		t.Fatal(err)
	}
	before := *ReadManualKeyRecord(dir, "zai").Generation
	moveKey(t, dir, "zai")
	if err := KeepManualKeyInKeychain(dir, "opencodego", ""); err != nil {
		t.Fatal(err)
	}
	if after := ReadManualKeyRecord(dir, "zai"); before == 0 || !after.InKeychain || *after.Generation != before {
		t.Fatalf("count %d became %+v", before, after)
	}
}

// A status right after a lost reply can arrive while the save still runs. It answers for the state after it.
func TestTheRecordWaitsForASaveInProgress(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	if err := KeepManualKeyInKeychain(dir, "zai", "global"); err != nil {
		t.Fatal(err)
	}
	before := *ReadManualKeyRecord(dir, "zai").Generation
	answer := make(chan ManualKeyRecord, 1)
	manualKeyChangeHook = func() {
		started := make(chan struct{})
		go func() { close(started); answer <- ReadManualKeyRecord(dir, "zai") }()
		<-started
		time.Sleep(50 * time.Millisecond) // the reader is at the lock, or has wrongly answered already
	}
	t.Cleanup(func() { manualKeyChangeHook = nil })
	if err := KeepManualKeyInKeychain(dir, "zai", "global"); err != nil {
		t.Fatal(err)
	}
	if after := <-answer; after.Generation == nil || *after.Generation == before {
		t.Fatal("the record of a save in progress was read as unchanged")
	}
}

// Moving the same key while a read is in flight keeps that reading.
func TestMovingAKeyDuringAReadKeepsTheReading(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	if err := SetManualKey(dir, "zai", fakeZaiKey, "china"); err != nil {
		t.Fatal(err)
	}
	before, _ := loadManualKey(dir, "zai")
	generation := manualKeyGenerations(dir)["zai"]
	moveKey(t, dir, "zai")
	after, _ := loadManualKey(dir, "zai")
	if manualKeyChanged(dir, "zai", before, after, generation) {
		t.Fatal("the same key moved")
	}
	if err := KeepManualKeyInKeychain(dir, "zai", "china"); err != nil {
		t.Fatal(err)
	}
	if !manualKeyChanged(dir, "zai", after, after, generation) {
		t.Fatal("a newly pasted key is another key")
	}
}

// The app stopped after it replaced the item and before the engine heard of it. A failed read with
// the new key must not keep the reading of the old one.
func TestKeyReplacedBehindTheEngineNeverShowsTheOldAccount(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: zaiOKBody, bodyFor: map[string]string{"Bearer " + fakeOtherKey: "not json"}}
	useClient(t, ks.serve(t), "api.z.ai", "open.bigmodel.cn")
	p := nativePaths(t)
	if err := KeepManualKeyInKeychain(p.Cache, "zai", "china"); err != nil {
		t.Fatal(err)
	}
	app := &appKeychain{key: fakeZaiKey, status: "ok"}
	p.ManualKeychain = app.read
	refreshWith(t, p, "zai")
	if e := nativeEntry(t, p.Cache, "zai"); len(e.Windows) == 0 {
		t.Fatalf("first reading = %+v", e)
	}
	app.key = fakeOtherKey
	if err := RefreshNative(context.Background(), p, time.Now().Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if e := nativeEntry(t, p.Cache, "zai"); e.Status == "ok" || len(e.Windows) != 0 {
		t.Fatalf("the old account's reading stayed: %+v", e)
	}
}

func TestKeychainEntryHasNoKeyFieldAndABadRegionIsRefused(t *testing.T) {
	dir := t.TempDir()
	if KeepManualKeyInKeychain(dir, "zai", "moon") == nil || KeepManualKeyInKeychain(dir, "cursor", "") == nil {
		t.Fatal("unknown region or provider")
	}
	if err := KeepManualKeyInKeychain(dir, "zai", "china"); err != nil {
		t.Fatal(err)
	}
	var f struct {
		Providers map[string]map[string]any `json:"providers"`
	}
	if err := json.Unmarshal([]byte(keyFileText(t, dir)), &f); err != nil {
		t.Fatal(err)
	}
	if _, has := f.Providers["zai"]["key"]; has || f.Providers["zai"]["keychain"] != true {
		t.Fatalf("entry fields = %d", len(f.Providers["zai"]))
	}
	if got := TestStoredManualKey(context.Background(), nil, dir, "zai", time.Now(), nil); got != ManualKeyFailed {
		t.Fatalf("test of a key the engine does not hold = %s", got)
	}
}
