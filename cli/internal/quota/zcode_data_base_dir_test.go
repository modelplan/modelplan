// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #3346: ZCODE_DATA_BASE_DIR replaces the home directory as ZCode's data base, as in Token
// Monitor (zcodeDiscovery.js:218-231). A sign-in or provider file kept under that directory is
// found under the same consent as the default directory.
func TestZCodeDataBaseDirPaths(t *testing.T) {
	home, base := t.TempDir(), t.TempDir()
	t.Setenv("ZCODE_DATA_BASE_DIR", "")
	if got := ZCodeLoginDir(home); got != filepath.Join(home, ".zcode", "v2") {
		t.Fatalf("default login dir %q", got)
	}
	if got := ZCodeProviderConfig(home); got != filepath.Join(home, ".zcode", "v2", "provider_config.json") {
		t.Fatalf("default provider config %q", got)
	}
	t.Setenv("ZCODE_DATA_BASE_DIR", base)
	if got := ZCodeLoginDir(home); got != filepath.Join(base, ".zcode", "v2") {
		t.Fatalf("env login dir %q", got)
	}
	if got := ZCodeProviderConfig(home); got != filepath.Join(base, ".zcode", "v2", "provider_config.json") {
		t.Fatalf("env provider config %q", got)
	}
	t.Setenv("ZCODE_DATA_BASE_DIR", "relative/dir")
	if got := ZCodeLoginDir(home); got != filepath.Join(home, ".zcode", "v2") {
		t.Fatalf("relative value honoured: %q", got)
	}
}

// The sign-in under ZCODE_DATA_BASE_DIR is read under the saved-login scope, the same consent
// the default directory needs.
func TestZCodeSignInUnderDataBaseDir(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	base := t.TempDir()
	writeZCodeLogin(t, base, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true, jwt: zcodeTestJWT(time.Now().Add(time.Hour))})
	t.Setenv("ZCODE_DATA_BASE_DIR", base)
	z := newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
	grantZCodeKeychain(t, "allow")
	at := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if g, ok := p.ReaderAccessGrant("zai"); !ok || g.ConfigSource == nil || g.ConfigSource.Tool != zcodeLoginTool {
		t.Fatalf("sign-in under ZCODE_DATA_BASE_DIR not admitted: %+v", g.ConfigSource)
	}
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, at); err != nil {
		t.Fatalf("refresh: %v", err)
	}
	if z.calls.Load() != 1 {
		t.Fatalf("calls = %d", z.calls.Load())
	}
	r, s, diags := zcodeReport(t, cache, at)
	a := zcodeAccount(r)
	if a == nil || len(a.Windows) == 0 || a.Windows[0].UsedPercent == nil || *a.Windows[0].UsedPercent != 40 {
		t.Fatalf("no quota row: account=%+v source=%+v", a, s)
	}
	assertNoZCodeSecret(t, cache, r, diags)
}

// The provider file under ZCODE_DATA_BASE_DIR is read by the default Coding Plan key route.
func TestZCodeProviderConfigUnderDataBaseDir(t *testing.T) {
	isolateHome(t)
	base := t.TempDir()
	writeZCodeProviders(t, base, zcodeTemplateProvider)
	t.Setenv("ZCODE_DATA_BASE_DIR", base)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Host != "api.z.ai" || r.URL.Path != "/api/monitor/usage/quota/limit" || r.Header.Get("Authorization") != "zcode-key-canary" {
			t.Errorf("unexpected request host=%s path=%s", r.Host, r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":25,"nextResetTime":1792152000000}]}}`))
	}))
	defer server.Close()
	oldClient := nativeClient
	t.Cleanup(func() { nativeClient = oldClient })
	nativeClient = readerFixtureClient(t, server, "api.z.ai", "open.bigmodel.cn")
	cache := t.TempDir()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if g, ok := p.ReaderAccessGrant("zai"); !ok || g.ConfigSource == nil || g.ConfigSource.Tool != "zcode" {
		t.Fatal("provider file under ZCODE_DATA_BASE_DIR not admitted")
	}
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, now); err != nil {
		t.Fatalf("refresh: %v", err)
	}
	if calls.Load() != 1 {
		t.Fatalf("quota endpoint calls = %d", calls.Load())
	}
	if _, err := os.Stat(filepath.Join(base, ".zcode", "v2", "provider_config.json")); err != nil {
		t.Fatal(err)
	}
}
