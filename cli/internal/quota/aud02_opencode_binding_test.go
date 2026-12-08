// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// AUD-02 acceptance tests (design I1, I7; Sol r1/r2): a store-route OpenCode Go reading is shown only while the
// store still holds its key, proven by its per-reading proof, under the view's own admission.

func aud02Setup(t *testing.T) (Paths, *keyServer, time.Time) {
	t.Helper()
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	openCodeSavedLogin(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	d529Grant(t, true)
	openCodeGoStoreMemoClear()
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now)) {
		t.Fatal("no OpenCode Go reading with the stored key")
	}
	return p, ks, now
}

func aud02Entry(t *testing.T, p Paths) (codexbarEntry, bool) {
	t.Helper()
	s := loadNative(p.Cache)
	if s == nil {
		return codexbarEntry{}, false
	}
	for _, e := range s.Providers {
		if e.Provider == "opencodego" {
			return e, true
		}
	}
	return codexbarEntry{}, false
}

func aud02SwitchKeyAt(t *testing.T, path, key string) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("UPDATE credential SET value = '{\"type\":\"key\",\"key\":\"" + key + "\"}' WHERE integration_id = 'opencode-go'"); err != nil {
		t.Fatal(err)
	}
}

func aud02Frozen(p Paths) Paths {
	frozen := consent.Capture()
	p.Admission = &frozen
	return p
}

func TestD529StoreKeySwitchWithdrawsTheOldReading(t *testing.T) {
	p, _, now := aud02Setup(t)
	d529SwitchStoreKey(t, "fake-opencode-key-switched")
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("the previous key's reading is still shown after the key switch")
	}
	if err := RefreshNative(context.Background(), p, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now.Add(time.Hour))) {
		t.Fatal("no reading after a read with the new key")
	}
}

func TestD529KeySwitchIdentityOffWithdraws(t *testing.T) {
	t.Setenv("MODELPLAN_IDENTITY", "off")
	p, _, now := aud02Setup(t)
	d529SwitchStoreKey(t, "fake-opencode-key-switched")
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("the previous key's reading is still shown with identity off")
	}
}

func TestD529IdentityOffCreatesNoReference(t *testing.T) {
	t.Setenv("MODELPLAN_IDENTITY", "off")
	p, _, now := aud02Setup(t)
	if _, err := os.Stat(subscriptionsPath(p.Cache)); err == nil {
		t.Fatal("identity off created a subscription reference file")
	}
	if e, _ := aud02Entry(t, p); e.SubscriptionRef != "" || e.StoreProof == "" {
		t.Fatalf("entry: ref=%q proof=%v", e.SubscriptionRef, e.StoreProof != "")
	}
	if !hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("the same key's reading is withdrawn with identity off")
	}
}

func TestD529KeySwitchIdentityOnToOffWithdraws(t *testing.T) {
	p, _, now := aud02Setup(t)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	if !hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("control: the same key's reading is withdrawn after identity was turned off")
	}
	d529SwitchStoreKey(t, "fake-opencode-key-switched")
	if hasOpenCodeGoAccount(Read(p, now.Add(2*time.Minute))) {
		t.Fatal("the previous key's reading is shown after identity off and a key switch")
	}
}

func TestD529KeySwitchIdentityOffToOnWithdraws(t *testing.T) {
	t.Setenv("MODELPLAN_IDENTITY", "off")
	p, _, now := aud02Setup(t)
	t.Setenv("MODELPLAN_IDENTITY", "")
	if !hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("control: the same key's reading is withdrawn after identity was turned on")
	}
	d529SwitchStoreKey(t, "fake-opencode-key-switched")
	if hasOpenCodeGoAccount(Read(p, now.Add(2*time.Minute))) {
		t.Fatal("the previous key's reading is shown after identity on and a key switch")
	}
}

func TestD529LegacyEntryWithoutProofWithdrawn(t *testing.T) {
	p, _, now := aud02Setup(t)
	s := loadNative(p.Cache)
	for i := range s.Providers {
		s.Providers[i].StoreNonce, s.Providers[i].StoreProof = "", ""
	}
	b, _ := json.Marshal(s)
	if err := writeAtomic(nativePath(p.Cache), b); err != nil {
		t.Fatal(err)
	}
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("a store reading without a proof (an upgrade) is shown")
	}
}

func TestD529FailedReadWithNewKeyRetainsNothing(t *testing.T) {
	p, ks, now := aud02Setup(t)
	ks.code = 500
	// Control: the same key failing keeps its reading.
	if err := RefreshNative(context.Background(), p, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now.Add(time.Hour))) {
		t.Fatal("control: the same key's failure dropped its reading")
	}
	d529SwitchStoreKey(t, "fake-opencode-key-switched")
	if err := RefreshNative(context.Background(), p, now.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if e, _ := aud02Entry(t, p); len(e.Windows) != 0 || e.StoreProof != "" {
		t.Fatalf("a failed read with the new key kept the old key's reading: windows=%d", len(e.Windows))
	}
}

func aud02CountOpens(t *testing.T) func() int64 {
	t.Helper()
	openCodeGoStoreMemoClear()
	start := openCodeGoStoreOpens.Load()
	reads := 0
	old := readOpenCodeGoStoredKey
	readOpenCodeGoStoredKey = func() string { reads++; return old() }
	t.Cleanup(func() { readOpenCodeGoStoredKey = old })
	return func() int64 { return openCodeGoStoreOpens.Load() - start + int64(reads) }
}

func TestD529FrozenViewAfterRevokeZeroStoreOpens(t *testing.T) {
	p, _, now := aud02Setup(t)
	frozen := aud02Frozen(p)
	opens := aud02CountOpens(t)
	d529Grant(t, false)
	if hasOpenCodeGoAccount(Read(frozen, now.Add(time.Minute))) || opens() != 0 {
		t.Fatalf("after the refusal: shown or %d store opens", opens())
	}
}

func TestD529FrozenViewAfterRevokeRegrantZeroStoreOpens(t *testing.T) {
	p, _, now := aud02Setup(t)
	frozen := aud02Frozen(p)
	opens := aud02CountOpens(t)
	d529Grant(t, false)
	d529Grant(t, true)
	if hasOpenCodeGoAccount(Read(frozen, now.Add(time.Minute))) || opens() != 0 {
		t.Fatalf("after revoke and regrant: shown or %d store opens", opens())
	}
}

func TestD529DoctorFrozenAdmissionZeroStoreOpens(t *testing.T) {
	p, _, _ := aud02Setup(t)
	frozen := aud02Frozen(p)
	e, ok := aud02Entry(t, p)
	if !ok {
		t.Fatal("no entry")
	}
	opens := aud02CountOpens(t)
	d529Grant(t, false)
	d529Grant(t, true)
	if readingLost(frozen, "opencodego", e) || opens() != 0 {
		t.Fatalf("doctor: lost=%v opens=%d", readingLost(frozen, "opencodego", e), opens())
	}
}

func TestD529WarmMemoFrozenRevokeRegrantFromSecondProcessWithdraws(t *testing.T) {
	p, _, now := aud02Setup(t)
	frozen := aud02Frozen(p)
	opens := aud02CountOpens(t)
	if !hasOpenCodeGoAccount(Read(frozen, now.Add(time.Minute))) {
		t.Fatal("warm-up read withdrawn")
	}
	warm := opens()
	// Another process commits a revoke and a regrant: only the consent file changes.
	d529Grant(t, false)
	d529Grant(t, true)
	if hasOpenCodeGoAccount(Read(frozen, now.Add(2*time.Minute))) || opens() != warm {
		t.Fatalf("warm memo revived a revoked view: opens %d -> %d", warm, opens())
	}
}

func TestD529AlternateDBWalRotationWithdrawsWarmMemo(t *testing.T) {
	for _, flip := range []string{"on-to-off", "off-to-on"} {
		t.Run(flip, func(t *testing.T) {
			if flip == "off-to-on" {
				t.Setenv("MODELPLAN_IDENTITY", "off")
			}
			isolateHome(t)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			t.Setenv("OPENCODE_API_KEY", "")
			openCodeSavedLogin(t)
			alt := filepath.Join(t.TempDir(), "alt.db")
			b, err := os.ReadFile(filepath.Join(openCodeGoDataDir(), "opencode.db"))
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(alt, b, 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("OPENCODE_DB", alt)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			d529Grant(t, true)
			openCodeGoStoreMemoClear()
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			if !hasOpenCodeGoAccount(Read(p, now)) || !hasOpenCodeGoAccount(Read(p, now)) { // second read hits the memo
				t.Fatal("no reading from the alternate database")
			}
			if flip == "off-to-on" {
				t.Setenv("MODELPLAN_IDENTITY", "")
			} else {
				t.Setenv("MODELPLAN_IDENTITY", "off")
			}
			aud02SwitchKeyAt(t, alt, "fake-opencode-key-switched")
			if hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
				t.Fatal("a warm memo kept the previous key's reading after the alternate database changed")
			}
			e, _ := aud02Entry(t, p)
			if readingLost(p, "opencodego", e) {
				t.Fatal("doctor counts the withdrawn reading as lost")
			}
		})
	}
}

func TestD529RevokeRegrantRetainedCopyCarriesNothing(t *testing.T) {
	p, ks, now := aud02Setup(t)
	d529Grant(t, false)
	d529Grant(t, true)
	ks.code = 500
	if err := RefreshNative(context.Background(), p, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if e, _ := aud02Entry(t, p); len(e.Windows) != 0 {
		t.Fatal("a failed read after revoke and regrant kept the pre-revoke reading")
	}
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Hour))) {
		t.Fatal("pre-revoke reading shown")
	}
}

func TestD529StoreForgetErasesProofAndMemo(t *testing.T) {
	p, _, now := aud02Setup(t)
	_ = Read(p, now) // warm the memo
	openCodeGoStoreMemo.Lock()
	warm := len(openCodeGoStoreMemo.m)
	openCodeGoStoreMemo.Unlock()
	if warm == 0 {
		t.Fatal("memo not warmed")
	}
	if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(nativePath(p.Cache)); strings.Contains(string(b), "storeProof") {
		t.Fatal("Forget left the store proof")
	}
	openCodeGoStoreMemo.Lock()
	left := len(openCodeGoStoreMemo.m)
	openCodeGoStoreMemo.Unlock()
	if left != 0 {
		t.Fatal("Forget left the memo")
	}
}
