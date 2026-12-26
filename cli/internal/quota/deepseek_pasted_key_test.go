// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// #3135: a DeepSeek key pasted in Settings goes the way of the GLM key. Every key here is synthetic.
const (
	fakeDeepSeekKey      = "sk-synthetic-pasted-0001"
	fakeDeepSeekOtherKey = "sk-synthetic-environment-0002"
)

// deepseekPastedSetup: production consent allowed, no variable set, a balance server.
func deepseekPastedSetup(t *testing.T) (*keyServer, func() Paths) {
	t.Helper()
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	t.Setenv("DEEPSEEK_API_KEY", "")
	ks := &keyServer{body: deepseekReplyCNY}
	useClient(t, ks.serve(t), "api.deepseek.com")
	cache := t.TempDir()
	productionConsent(t, "deepseek", true)
	return ks, func() Paths { return ProductionPaths(cache, "1.0.0") }
}

func deepseekStatus(r Report) SourceStatus {
	for _, s := range r.Sources {
		if s.Source == "native:deepseek" {
			return s
		}
	}
	return SourceStatus{}
}

// deepseekRead refreshes at the time and returns the report and every byte it could leave behind.
func deepseekRead(t *testing.T, p Paths, at time.Time) (Report, string) {
	t.Helper()
	if err := RefreshNative(context.Background(), p, at); err != nil {
		t.Fatal(err)
	}
	r := ReadPermitted(p, at.Add(time.Minute))
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	return r, string(b)
}

// filesHolding lists the files under root, other than the key file itself, whose bytes contain text.
func filesHolding(t *testing.T, root, text string) []string {
	t.Helper()
	var found []string
	if err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || path == ManualKeyPath(root) {
			return err
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if strings.Contains(string(b), text) {
			found = append(found, path)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return found
}

func TestDeepSeekPastedKeyIsTestedSavedReadAndRemoved(t *testing.T) {
	ks, paths := deepseekPastedSetup(t)
	cache := paths().Cache
	if got := TestManualKey(context.Background(), nil, "deepseek", " "+fakeDeepSeekKey+"\n", "", deepseekNow); got != ManualKeyOK {
		t.Fatalf("test = %s", got)
	}
	if ManualKeyPresent(cache, "deepseek") {
		t.Fatal("testing a key stored it")
	}
	if err := SetManualKey(cache, "deepseek", fakeDeepSeekKey, ""); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(ManualKeyPath(cache)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("key file mode: %v %v", info, err)
	}
	r, out := deepseekRead(t, paths(), deepseekNow)
	a := deepseekAccount(r)
	if a == nil || a.Credits == nil || *a.Credits.Balance != 110 || len(a.Windows) != 0 || a.Credits.Peak == nil || *a.Credits.Peak != 110 {
		t.Fatalf("balance not shown: %+v %+v", a, r.Sources)
	}
	for _, auth := range ks.seen() {
		if auth != "Bearer "+fakeDeepSeekKey {
			t.Fatal("another key was sent")
		}
	}
	diagnostics, err := json.Marshal(ReaderDiagnostics(paths(), deepseekNow.Add(time.Minute)))
	if err != nil {
		t.Fatal(err)
	}
	selections, err := Selections(paths())
	if err != nil {
		t.Fatal(err)
	}
	described, err := json.Marshal(selections)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out+string(diagnostics)+string(described), fakeDeepSeekKey) {
		t.Fatal("the key is in a report, the diagnostics or the selection")
	}
	// Caches, snapshots, black-box and diagnostics files: only the key file holds the key.
	if found := filesHolding(t, cache, fakeDeepSeekKey); len(found) != 0 {
		t.Fatal("the key is also in", found)
	}

	if err := RemoveManualKey(cache, "deepseek"); err != nil {
		t.Fatal(err)
	}
	if ManualKeyPresent(cache, "deepseek") || deepseekResidue(t, cache) != "" {
		t.Fatal("Remove left the key or its balance")
	}
	if a := deepseekAccount(ReadPermitted(paths(), deepseekNow.Add(2*time.Minute))); a != nil {
		t.Fatalf("the removed key's balance is still shown: %+v", a.Credits)
	}
}

func TestDeepSeekForgetWithAPastedKeyErasesBalanceAndPeak(t *testing.T) {
	_, paths := deepseekPastedSetup(t)
	cache := paths().Cache
	if err := SetManualKey(cache, "deepseek", fakeDeepSeekKey, ""); err != nil {
		t.Fatal(err)
	}
	deepseekRead(t, paths(), deepseekNow)
	if deepseekResidue(t, cache) == "" {
		t.Fatal("fixture: nothing recorded")
	}
	productionConsent(t, "deepseek", false)
	if err := ForgetTool(paths(), "deepseek"); err != nil {
		t.Fatal(err)
	}
	if left := deepseekResidue(t, cache); left != "" {
		t.Fatal("Forget left the DeepSeek", left, "on disk")
	}
}

func TestDeepSeekPastedKeyWinsOverTheVariable(t *testing.T) {
	ks, paths := deepseekPastedSetup(t)
	t.Setenv("DEEPSEEK_API_KEY", fakeDeepSeekOtherKey)
	if err := SetManualKey(paths().Cache, "deepseek", fakeDeepSeekKey, ""); err != nil {
		t.Fatal(err)
	}
	r, _ := deepseekRead(t, paths(), deepseekNow)
	if a := deepseekAccount(r); a == nil || a.Credits == nil || *a.Credits.Balance != 110 {
		t.Fatalf("not shown: %+v", r.Sources)
	}
	if seen := ks.seen(); len(seen) != 1 || seen[0] != "Bearer "+fakeDeepSeekKey {
		t.Fatalf("want the pasted key alone, %d requests", len(seen))
	}
	// Removing the pasted key: its balance is not the variable's account, and the variable is read again.
	if err := RemoveManualKey(paths().Cache, "deepseek"); err != nil {
		t.Fatal(err)
	}
	if a := deepseekAccount(ReadPermitted(paths(), deepseekNow.Add(2*time.Minute))); a != nil {
		t.Fatalf("the pasted key's balance shown for the variable: %+v", a.Credits)
	}
	r, _ = deepseekRead(t, paths(), deepseekNow.Add(NativeEvery+time.Minute))
	if seen := ks.seen(); len(seen) != 2 || seen[1] != "Bearer "+fakeDeepSeekOtherKey || deepseekAccount(r) == nil {
		t.Fatalf("the variable was not read after Remove: %d requests", len(seen))
	}
}

// The reading of a pasted key is bound by its generation, as for GLM, so it needs no identity reference.
func TestDeepSeekPastedKeyShowsWithIdentityOff(t *testing.T) {
	_, paths := deepseekPastedSetup(t)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	if err := SetManualKey(paths().Cache, "deepseek", fakeDeepSeekKey, ""); err != nil {
		t.Fatal(err)
	}
	r, _ := deepseekRead(t, paths(), deepseekNow)
	if a := deepseekAccount(r); a == nil || a.Credits == nil || *a.Credits.Balance != 110 || a.Credits.Peak != nil {
		t.Fatalf("not shown, or a peak without a key binding: %+v", r.Sources)
	}
}

func TestDeepSeekRefusedPastedKeySaysSo(t *testing.T) {
	ks, paths := deepseekPastedSetup(t)
	ks.code = 401
	cache := paths().Cache
	if got := TestManualKey(context.Background(), nil, "deepseek", fakeDeepSeekKey, "", deepseekNow); got != ManualKeyRefused {
		t.Fatalf("test = %s", got)
	}
	if err := SetManualKey(cache, "deepseek", fakeDeepSeekKey, ""); err != nil {
		t.Fatal(err)
	}
	r, out := deepseekRead(t, paths(), deepseekNow)
	if s := deepseekStatus(r); s.ErrorCode != savedKeyRefusedCode || deepseekAccount(r) != nil {
		t.Fatalf("refused row: %+v", s)
	}
	if !ManualKeyRefusedNow(cache, "deepseek") {
		t.Fatal("Settings does not learn the saved key was refused")
	}
	if strings.Contains(out, fakeDeepSeekKey) || len(filesHolding(t, cache, fakeDeepSeekKey)) != 0 {
		t.Fatal("a refused key leaked")
	}
	// A replaced key has its own answer.
	if err := SetManualKey(cache, "deepseek", fakeDeepSeekOtherKey, ""); err != nil {
		t.Fatal(err)
	}
	if ManualKeyRefusedNow(cache, "deepseek") {
		t.Fatal("the old refusal stuck to the new key")
	}
	// A prepaid account has no plan that could lapse.
	ks.code = 403
	if got := TestManualKey(context.Background(), nil, "deepseek", fakeDeepSeekKey, "", deepseekNow); got != ManualKeyFailed {
		t.Fatalf("403 = %s", got)
	}
}

func TestDeepSeekRefusedConsentNeverSendsThePastedKey(t *testing.T) {
	ks, paths := deepseekPastedSetup(t)
	cache := paths().Cache
	if err := SetManualKey(cache, "deepseek", fakeDeepSeekKey, ""); err != nil {
		t.Fatal(err)
	}
	productionConsent(t, "deepseek", false)
	_ = RefreshNative(context.Background(), paths(), deepseekNow)
	if got := TestStoredManualKey(context.Background(), nil, cache, "deepseek", deepseekNow, nil); got != ManualKeyNotAllowed {
		t.Fatalf("stored test = %s", got)
	}
	if len(ks.seen()) != 0 {
		t.Fatalf("a refused key was sent: %d requests", len(ks.seen()))
	}
}

// A key in the app's Keychain that cannot be given just now is no failed read and loses nothing: the balance and
// its since-top-up peak of the same key stay, marked retained.
func TestDeepSeekLockedKeychainKeepsBalanceAndPeak(t *testing.T) {
	ks, paths := deepseekPastedSetup(t)
	cache := paths().Cache
	if err := KeepManualKeyInKeychain(cache, "deepseek", ""); err != nil {
		t.Fatal(err)
	}
	app := &appKeychain{key: fakeDeepSeekKey, status: "ok"}
	held := func() Paths {
		p := paths()
		p.ManualKeychain = app.read
		return p
	}
	r, _ := deepseekRead(t, held(), deepseekNow)
	if a := deepseekAccount(r); a == nil || a.Credits == nil || *a.Credits.Balance != 110 {
		t.Fatalf("not read: %+v", r.Sources)
	}
	app.status = "temporarily_unavailable"
	later := deepseekNow.Add(NativeEvery + time.Minute)
	r, _ = deepseekRead(t, held(), later)
	a := deepseekAccount(r)
	if a == nil || a.Credits == nil || *a.Credits.Balance != 110 || a.Credits.Peak == nil || *a.Credits.Peak != 110 || !a.retained {
		t.Fatalf("the balance was lost to a locked Keychain: %+v %+v", a, r.Sources)
	}
	if len(ks.seen()) != 1 {
		t.Fatalf("a request was made without the key: %d", len(ks.seen()))
	}
	if found := filesHolding(t, cache, fakeDeepSeekKey); len(found) != 0 {
		t.Fatal("the key is in", found)
	}
}
