// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func Test3427RemovedKeyBeforeDispatch(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	if err := KeepManualKeyInKeychain(p.Cache, "opencodego", ""); err != nil {
		t.Fatal(err)
	}
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	p.ManualKeychain = func(context.Context, string) (string, string) {
		if err := RemoveManualKey(p.Cache, "opencodego"); err != nil {
			t.Fatal(err)
		}
		return fakeGoKey, "ok"
	}
	if err := RefreshNative(context.Background(), p, time.Now()); err != nil {
		t.Fatal(err)
	}
	if ManualKeyPresent(p.Cache, "opencodego") {
		t.Fatal("the key was not removed")
	}
	if len(ks.seen()) != 0 {
		t.Fatal("sent the removed key")
	}
}

func Test3427StoredTestAnswersAfterReplacement(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	arrived, release := make(chan struct{}), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(arrived)
		<-release
		w.Write([]byte(goOKBody))
	}))
	t.Cleanup(srv.Close)
	useClient(t, srv, "opencode.ai")

	if err := SetManualKey(p.Cache, "opencodego", fakeGoKey, ""); err != nil {
		t.Fatal(err)
	}
	done := make(chan string, 1)
	go func() {
		done <- TestStoredManualKey(context.Background(), nil, p.Cache, "opencodego", time.Now(), nil)
	}()
	select {
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("no test request")
	case <-arrived:
	}
	err := SetManualKey(p.Cache, "opencodego", fakeOtherKey, "")
	close(release)
	if err != nil {
		t.Fatal(err)
	}
	if got := <-done; got != ManualKeyFailed {
		t.Fatalf("test of the previous key returned %s", got)
	}
}

func Test3427RemovedDeepSeekBalanceDuringOtherRefresh(t *testing.T) {
	_, paths := deepseekPastedSetup(t)
	cache := paths().Cache
	if err := SetManualKey(cache, "deepseek", fakeDeepSeekKey, ""); err != nil {
		t.Fatal(err)
	}
	deepseekRead(t, paths(), deepseekNow)
	if s := loadNative(cache); s.Balances["deepseek"] == nil || s.BalanceMarks["deepseek"] == nil {
		t.Fatal("missing initial balance or peak")
	}
	productionConsent(t, "opencodego", true)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	if err := KeepManualKeyInKeychain(cache, "opencodego", ""); err != nil {
		t.Fatal(err)
	}
	p := paths()
	p.ManualKeychain = func(context.Context, string) (string, string) {
		if err := RemoveManualKey(cache, "deepseek"); err != nil {
			t.Fatal(err)
		}
		return fakeGoKey, "ok"
	}
	if err := RefreshNativeProviders(context.Background(), p, deepseekNow.Add(time.Hour), []string{"opencodego"}); err != nil {
		t.Fatal(err)
	}
	if len(ks.seen()) != 1 || ManualKeyPresent(cache, "deepseek") {
		t.Fatal("other refresh did not run through removal")
	}
	s := loadNative(cache)
	if s.Balances["deepseek"] != nil || s.BalanceMarks["deepseek"] != nil {
		t.Fatal("restored the removed balance or its peak")
	}
}

func openCodeChangeFixture(t *testing.T, route string) (Paths, *keyServer) {
	t.Helper()
	isolateHome(t)
	t.Setenv("OPENCODE_API_KEY", "")
	p := nativePaths(t)
	if route == openCodeGoFromEnv {
		t.Setenv("OPENCODE_API_KEY", fakeGoKey)
	} else {
		d529Grant(t, true)
		openCodeSavedLogin(t)
		if err := os.Remove(filepath.Join(openCodeGoDataDir(), "auth.json")); err != nil {
			t.Fatal(err)
		}
	}
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	old := readOpenCodeGoStoredKey
	t.Cleanup(func() { readOpenCodeGoStoredKey = old })
	return p, ks
}

func Test3835OpenCodeLinkedDatabaseBlocksLegacyKey(t *testing.T) {
	p, ks := openCodeChangeFixture(t, openCodeGoFromStore)
	dir := openCodeGoDataDir()
	db := filepath.Join(dir, "opencode.db")
	if err := os.WriteFile(filepath.Join(dir, "auth.json"), []byte(`{"opencode-go":{"type":"api","key":"`+fakeGoKey+`"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if len(ks.seen()) != 1 || !hasOpenCodeGoAccount(ReadPermitted(p, now)) {
		t.Fatal("missing initial reading")
	}
	if err := os.Rename(db, db+".target"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(db+".target", db); err != nil {
		t.Fatal(err)
	}
	if hasOpenCodeGoAccount(ReadPermitted(p, now)) {
		t.Error("matched the cached reading against the legacy key behind a link")
	}
	if openCodeGoStoredKey() != "" {
		t.Error("resolved the legacy key behind a link")
	}
	// A blocked selection can leave no native provider to refresh.
	_ = RefreshNative(context.Background(), p, now.Add(time.Hour))
	if len(ks.seen()) != 1 {
		t.Fatal("sent a request behind a linked database")
	}
}

func Test3835OpenCodeHiddenSnapshots(t *testing.T) {
	for _, tc := range []struct{ file, identity string }{
		{"opencode.db", "on"},
		{"auth.json", "on"},
		{"auth.json", "off"},
	} {
		t.Run(tc.file+"/"+tc.identity, func(t *testing.T) {
			p, _ := openCodeChangeFixture(t, openCodeGoFromStore)
			t.Setenv("MODELPLAN_IDENTITY", tc.identity)
			file := tc.file
			dir := openCodeGoDataDir()
			if file == "auth.json" {
				if err := os.Remove(filepath.Join(dir, "opencode.db")); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(dir, file), []byte(`{"opencode-go":{"type":"api","key":"`+fakeGoKey+`"}}`), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			ref := nativeEntry(t, p.Cache, "opencodego").SubscriptionRef
			if tc.identity == "off" {
				ref = toolid.OpenCodeGo + "#" + string(rows.RouteAPIKeyAPI)
			}
			if ref == "" || !hasOpenCodeGoAccount(ReadPermitted(p, now)) {
				t.Fatal("missing initial account")
			}
			hidden := true
			p.ProjectionHidden = func(id string) bool { return hidden && id == ref }
			reads := 0
			readOpenCodeGoStoredKey = func() string {
				reads++
				return openCodeGoStoredKey()
			}
			t.Log("hidden snapshots")
			for i := 0; i < 3; i++ {
				if !hasOpenCodeGoAccount(ReadPermitted(p, now)) {
					t.Fatal("lost the hidden account")
				}
				OpenCodeGoRouteDiagnostics(p)
				if !p.DetectionEnv().OpenCodeGoStorePresent() {
					t.Fatal("lost the hidden store evidence")
				}
			}
			if reads != 0 {
				t.Errorf("hidden snapshots read the key %d times", reads)
			}
			path := filepath.Join(dir, file)
			if err := os.Rename(path, path+".saved"); err != nil {
				t.Fatal(err)
			}
			if !hasOpenCodeGoAccount(ReadPermitted(p, now)) {
				t.Error("hidden projection probed store presence")
			}
			if got := OpenCodeGoRouteDiagnostics(p)[1].Presence; got != "present" {
				t.Errorf("hidden diagnostics changed store presence to %s", got)
			}
			if !p.DetectionEnv().OpenCodeGoStorePresent() {
				t.Fatal("hidden detection probed the store")
			}
			t.Log("shown again")
			hidden = false
			if p.DetectionEnv().OpenCodeGoStorePresent() {
				t.Fatal("detection did not resume when shown")
			}
			if file == "opencode.db" {
				if err := os.Rename(path+".saved", path); err != nil {
					t.Fatal(err)
				}
				replaceOpenCodeStoreKey(t)
			} else if err := os.WriteFile(path, []byte(`{"opencode-go":{"type":"api","key":"`+fakeOtherKey+`"}}`), 0o600); err != nil {
				t.Fatal(err)
			}
			if hasOpenCodeGoAccount(ReadPermitted(p, now)) {
				t.Error("showing the account kept the previous key's reading")
			}
			if reads != 1 {
				t.Errorf("key reads after showing the account = %d, want 1", reads)
			}
		})
	}
}

func Test3427OpenCodeHiddenKeyChangesBetweenReads(t *testing.T) {
	p, ks := openCodeChangeFixture(t, openCodeGoFromStore)
	now := time.Now()
	ref := assignSubscription(p.Cache, openCodeStoreIdentityBasis, fakeOtherKey, now)
	key := fakeGoKey
	readOpenCodeGoStoredKey = func() string {
		held := key
		key = fakeOtherKey
		return held
	}
	if ref == "" {
		t.Fatal("missing hidden reference")
	}
	if err := RefreshNative(hiding(p.Cache, ref), p, now); err != nil {
		t.Fatal(err)
	}
	if got := ks.seen(); len(got) != 1 || got[0] != "Bearer "+fakeGoKey {
		t.Fatal("the request did not use the visible key checked for this read")
	}
	if err := RefreshNative(hiding(p.Cache, ref), p, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if len(ks.seen()) != 1 || !nativeEntry(t, p.Cache, "opencodego").Withheld {
		t.Fatal("the hidden account was not withheld on the next refresh")
	}
}

func Test3427OpenCodePreviousKeyAfterRestart(t *testing.T) {
	p, _ := openCodeChangeFixture(t, openCodeGoFromStore)
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now)) {
		t.Fatal("initial account missing")
	}
	replaceOpenCodeStoreKey(t)
	p = Paths{Cache: p.Cache, ConnectionsFile: p.ConnectionsFile, CLIVersion: p.CLIVersion}
	if hasOpenCodeGoAccount(ReadPermitted(p, now.Add(time.Minute))) {
		t.Fatal("showed the previous account after a store key change")
	}
}

func removeOpenCodeGoEntry(t *testing.T) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(openCodeGoDataDir(), "opencode.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`DELETE FROM credential WHERE integration_id = 'opencode-go'`); err != nil {
		t.Fatal(err)
	}
}

func Test3433OpenCodeRemovedKey(t *testing.T) {
	for _, route := range []string{openCodeGoFromEnv, openCodeGoFromStore} {
		t.Run(route, func(t *testing.T) {
			p, _ := openCodeChangeFixture(t, route)
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			if !hasOpenCodeGoAccount(Read(p, now)) {
				t.Fatal("initial account missing")
			}
			if route == openCodeGoFromEnv {
				if err := os.Unsetenv("OPENCODE_API_KEY"); err != nil {
					t.Fatal(err)
				}
			} else {
				removeOpenCodeGoEntry(t)
			}
			p = Paths{Cache: p.Cache, ConnectionsFile: p.ConnectionsFile, CLIVersion: p.CLIVersion}
			r := ReadPermitted(p, now.Add(time.Minute))
			if hasOpenCodeGoAccount(r) {
				t.Error("showed the removed key's reading")
			}
			for _, source := range r.Sources {
				if source.Source == "native:opencodego" && source.ErrorCode == "no_key" {
					return
				}
			}
			t.Fatal("expected no_key")
		})
	}
}

func Test3433OpenCodeShownWithIdentityOff(t *testing.T) {
	for _, route := range []string{openCodeGoFromEnv, openCodeGoFromStore} {
		t.Run(route, func(t *testing.T) {
			p, _ := openCodeChangeFixture(t, route)
			t.Setenv("MODELPLAN_IDENTITY", "off")
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			if entry := nativeEntry(t, p.Cache, "opencodego"); entry.Status != "ok" || entry.SubscriptionRef != "" {
				t.Fatal("expected a successful reading without a subscription reference")
			}
			if _, err := os.Stat(subscriptionsPath(p.Cache)); !os.IsNotExist(err) {
				t.Fatal("identity storage should be absent")
			}
			for _, account := range Read(p, now).Accounts {
				if account.Source == "native:opencodego" && account.Subscription == nil &&
					len(account.Windows) == 2 && *account.Windows[1].UsedPercent == 40 {
					return
				}
			}
			t.Fatal("missing unreferenced reading")
		})
	}
}

func replaceOpenCodeStoreKey(t *testing.T) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(openCodeGoDataDir(), "opencode.db"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE credential SET value = ? WHERE integration_id = 'opencode-go'`, `{"type":"key","key":"`+fakeOtherKey+`"}`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	if openCodeGoStoredKey() != fakeOtherKey {
		t.Fatal("store did not switch accounts")
	}
}

func Test3597OpenCodeKeyChangedWithIdentityOff(t *testing.T) {
	for _, route := range []string{openCodeGoFromEnv, openCodeGoFromStore} {
		t.Run(route, func(t *testing.T) {
			p, ks := openCodeChangeFixture(t, route)
			t.Setenv("MODELPLAN_IDENTITY", "off")
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			p = Paths{Cache: p.Cache, ConnectionsFile: p.ConnectionsFile, CLIVersion: p.CLIVersion}
			if !hasOpenCodeGoAccount(ReadPermitted(p, now.Add(time.Minute))) {
				t.Fatal("missing reading for the original key after restart")
			}
			if route == openCodeGoFromEnv {
				t.Setenv("OPENCODE_API_KEY", fakeOtherKey)
			} else {
				replaceOpenCodeStoreKey(t)
			}
			report := ReadPermitted(p, now.Add(2*time.Minute))
			if hasOpenCodeGoAccount(report) {
				t.Error("showed the original key's reading after replacement")
			}
			for _, source := range report.Sources {
				if source.Source == "native:opencodego" && source.Status == "ok" {
					t.Error("reported the previous reading as current")
				}
			}
			if err := RefreshNative(context.Background(), p, now.Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
			if got := ks.seen(); len(got) != 2 || got[1] != "Bearer "+fakeOtherKey {
				t.Fatal("refresh did not use the replacement key")
			}
			if !hasOpenCodeGoAccount(ReadPermitted(p, now.Add(time.Hour))) {
				t.Fatal("missing reading for the replacement key")
			}
			if route == openCodeGoFromStore {
				if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
					t.Fatal(err)
				}
			} else if err := ForgetTool(p, "opencodego"); err != nil {
				t.Fatal(err)
			}
			if snapshot := loadNative(p.Cache); snapshot != nil && snapshot.OpenCodeKeyCheck != nil {
				t.Fatal("key check survived erasure of the reading")
			}
		})
	}
}

func Test3836EnvironmentKeyChangedWithIdentityOff(t *testing.T) {
	for _, tc := range []struct {
		provider, env, region string
	}{
		{"kimi", "KIMI_CODE_API_KEY", "china"},
		{"zai", "Z_AI_API_KEY", ""},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_IDENTITY", "off")
			t.Setenv(tc.env, "test-key")
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: tc.provider, Backend: BackendNative, Enabled: true, Region: tc.region}); err != nil {
				t.Fatal(err)
			}
			now := time.Now()
			if tc.provider == "kimi" {
				now = kimiNow
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Write(kimiFixture(t, "ratios"))
				}))
				t.Cleanup(srv.Close)
				useClient(t, srv, "api.kimi.com")
			} else {
				_, done := zaiServer(t)
				t.Cleanup(done)
			}
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			restarted := Paths{Cache: p.Cache, ConnectionsFile: p.ConnectionsFile, CLIVersion: p.CLIVersion}
			var original Report
			applyNative(&original, restarted, now)
			if len(original.Accounts) != 1 || len(original.Accounts[0].Windows) == 0 {
				t.Fatal("missing original quota")
			}
			if !IdentityOff() || original.Accounts[0].Subscription != nil {
				t.Fatal("expected a reading without an identity")
			}
			t.Setenv(tc.env, "replacement-key")
			var offline Report
			applyNative(&offline, restarted, now.Add(time.Minute))
			if len(offline.Accounts) != 0 {
				t.Error("showed quota for the previous key after restart")
			}
			for _, source := range offline.Sources {
				if source.Source == "native:"+tc.provider && source.Status == "ok" {
					t.Error("reported the previous quota as current")
				}
			}
		})
	}
}

func Test3597OpenCodeUnverifiedReadingWithIdentityOff(t *testing.T) {
	p, _ := openCodeChangeFixture(t, openCodeGoFromEnv)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	// Simulate a cache written before identity-off readings carried a key check.
	snapshot := loadNative(p.Cache)
	snapshot.OpenCodeKeyCheck = nil
	data, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(nativePath(p.Cache), data, 0o600); err != nil {
		t.Fatal(err)
	}
	if hasOpenCodeGoAccount(ReadPermitted(p, now.Add(time.Minute))) {
		t.Fatal("showed an unverified reading")
	}
}

func Test3597OpenCodeKeptReadingWithIdentityOff(t *testing.T) {
	for _, tc := range []struct {
		name       string
		selected   map[string]bool
		diagnostic bool
	}{
		{name: "carried", selected: map[string]bool{"zai": true}},
		{name: "not due"},
		{name: "diagnostic busy", diagnostic: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.diagnostic && os.Geteuid() == 0 {
				t.Skip("file modes do not stop root")
			}
			p, ks := openCodeChangeFixture(t, openCodeGoFromEnv)
			t.Setenv("MODELPLAN_IDENTITY", "off")
			ctx := context.Background()
			now := time.Now()
			if err := RefreshNative(ctx, p, now); err != nil {
				t.Fatal(err)
			}
			if tc.selected != nil {
				t.Setenv("Z_AI_API_KEY", "test-key")
				_, done := zaiServer(t)
				defer done()
				if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true}); err != nil {
					t.Fatal(err)
				}
			}
			at := now.Add(time.Minute)
			if tc.diagnostic {
				// Let the dispatcher read the deadline but prevent the next reservation.
				at = now.Add(NativeEvery)
				dir := filepath.Dir(readerAttemptPath(p.Cache, "opencodego"))
				if err := os.Chmod(dir, 0o500); err != nil {
					t.Fatal(err)
				}
				defer os.Chmod(dir, 0o700)
			}
			err := refreshNativeSelected(ctx, p, at, tc.diagnostic, tc.selected)
			if tc.diagnostic && err == nil {
				t.Fatal("expected the reservation to fail")
			}
			if !tc.diagnostic && err != nil {
				t.Fatal(err)
			}
			if len(ks.seen()) != 1 {
				t.Fatal("expected only the initial request")
			}
			if !hasOpenCodeGoAccount(ReadPermitted(p, at)) {
				t.Error("lost the reading for the same key")
			}
			t.Setenv("OPENCODE_API_KEY", fakeOtherKey)
			if hasOpenCodeGoAccount(ReadPermitted(p, at)) {
				t.Error("showed the kept reading for another key")
			}
		})
	}
}
