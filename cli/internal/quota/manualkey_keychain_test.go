// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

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

func moveKey(t *testing.T, dir, provider string) {
	t.Helper()
	k, ok := loadManualKey(dir, provider)
	if !ok || k.Keychain {
		t.Fatal("no file key to move")
	}
	if err := DropMovedManualKey(dir, provider, k.Digest()); err != nil {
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
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := FileManualKey(p.Cache, "zai"); ok {
		t.Fatal("no consent choice covers this key yet: it stays in the file")
	}
	grant := consent.Grant{RequestID: "deny", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{}, Deny: []string{consent.ScopeZaiAccountUsageAPIKey}}
	if _, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{}); err != nil {
		t.Fatal(err)
	}
	if k, ok, _ := FileManualKey(p.Cache, "zai"); !ok || k.Region != "china" {
		t.Fatal("a refused read still has a key to protect")
	}
	moveKey(t, p.Cache, "zai")
	if _, ok, _ := FileManualKey(p.Cache, "zai"); ok {
		t.Fatal("a moved key is not in the file")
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

func TestKeychainFailuresSendNothingAndKeepTheEntry(t *testing.T) {
	for status, want := range map[string]string{"denied": "keychain_not_found", "canceled": "keychain_not_found", "not_found": "keychain_not_found",
		"interaction_required": "keychain_not_found", "timeout": "timeout", "error": "timeout", "app_required": "timeout", "ok": "keychain_not_found"} {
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

func nativeEntry(t *testing.T, dir, provider string) codexbarEntry {
	t.Helper()
	if s := loadNative(dir); s != nil {
		for _, e := range s.Providers {
			if e.Provider == provider {
				return e
			}
		}
	}
	return codexbarEntry{}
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
	if got := TestStoredManualKey(context.Background(), nil, dir, "zai", time.Now()); got != ManualKeyFailed {
		t.Fatalf("test of a key the engine does not hold = %s", got)
	}
}
