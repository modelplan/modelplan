// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Each Codex route is authorised by its own grants: the saved sign-in needs both scopes, the
// app-server the runtime scope alone, and no other scope starts a read.
func TestCodexScopeRefreshAuthorisesTheSelectedRoute(t *testing.T) {
	runtimeScope, loginScope := consent.ScopeCodexRuntimeUsage, consent.ScopeCodexAccountUsageSavedLogin
	for _, tc := range []struct {
		name, mode string
		granted    []string
		route      string
	}{
		{"both", consent.Automatic, []string{runtimeScope, loginScope}, routeCodexOAuth},
		{"runtime only", consent.Automatic, []string{runtimeScope}, routeCodexAppServer},
		{"saved sign-in only", consent.Automatic, []string{loginScope}, ""},
		{"none", consent.Automatic, nil, ""},
		{"both, passive", consent.Passive, []string{runtimeScope, loginScope}, routeCodexAppServer},
		{"both, off", consent.Off, []string{runtimeScope, loginScope}, ""},
	} {
		state := consent.Empty()
		state.RequireConsent = true
		for _, scope := range tc.granted {
			state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		admission := consent.NewAdmission(state, tc.mode)
		p := Paths{Cache: t.TempDir(), Admission: &admission}
		if got := (codexAdapter{}).SelectedRoute(p); got != tc.route {
			t.Errorf("%s: selected route %q, want %q", tc.name, got, tc.route)
		}
		for _, asked := range []string{runtimeScope, loginScope} {
			want := asked == runtimeScope && tc.route != ""
			if got := adapterAllowsScopeRefresh(p, toolid.Codex, asked, admission.State(), tc.mode); got != want {
				t.Errorf("%s: %s refresh = %v, want %v", tc.name, asked, got, want)
			}
		}
	}
	if nativeReaders[toolid.Codex] != nil {
		t.Error("Codex keeps its own snapshot and has no nativeReaders entry")
	}
}

// The scope refresh reaches Codex's collector through the adapter: with the saved sign-in refused
// nothing is sent with it, with the grant it is read first.
func TestCodexScopeRefreshDispatchesTheSelectedRoute(t *testing.T) {
	for _, granted := range []bool{false, true} {
		home, srv, bin, calls := codexOAuthFixture(t)
		if !granted {
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				s.Scopes[consent.ScopeCodexAccountUsageSavedLogin] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		}
		t.Setenv("MODELPLAN_CODEX", bin)
		writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
		cache := t.TempDir()
		if err := ExecuteScopeRefresh(context.Background(), lcPaths(cache), consent.ScopeCodexAccountUsageSavedLogin, acctNow); err == nil || srv.count() != 0 || loadAccount(cache) != nil {
			t.Fatalf("granted=%v: the extension scope alone started a read (%v)", granted, err)
		}
		if err := ExecuteScopeRefresh(context.Background(), lcPaths(cache), consent.ScopeCodexRuntimeUsage, acctNow); err != nil {
			t.Fatal(err)
		}
		s := loadAccount(cache)
		asked, _ := os.ReadFile(calls)
		quotaAsked := strings.Contains(string(asked), "account/rateLimits/read")
		if granted && (s.Route != "oauth" || srv.count() != 2 || quotaAsked) || !granted && (s.Route != "app-server" || srv.count() != 0 || !quotaAsked) {
			t.Fatalf("granted=%v: route %q, %d requests, runtime calls %q", granted, s.Route, srv.count(), asked)
		}
	}
}

// ParseWindows loses nothing the live read keeps: every pool, the plan, the balance and the cards.
func TestCodexAdapterParsesTheLiveReadingLossless(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	live := loadAccount(cache)
	body, err := os.ReadFile(filepath.Join("testdata", "codex-oauth", "wham-usage.json"))
	if err != nil {
		t.Fatal(err)
	}
	got := (codexAdapter{}).ParseWindows(body, acctNow)
	if got.Status != "ok" || got.Plan != live.Plan || len(got.Windows) != 4 || !reflect.DeepEqual(got.Windows, live.Windows) || got.Balance == nil || !reflect.DeepEqual(got.Balance, live.Usage) {
		t.Fatalf("the adapter reads %+v, the live reading is %+v", got, live)
	}

	rpc := `{"rateLimitsByLimitId":{
 "codex":{"limitId":"codex","planType":"pro","primary":{"usedPercent":4,"windowDurationMins":300},"credits":{"hasCredits":true,"balance":"88"}},
 "spark":{"limitId":"spark","limitName":"Spark","primary":{"usedPercent":20,"windowDurationMins":300}}},
 "rateLimitResetCredits":{"availableCount":2,"credits":[]}}`
	got = (codexAdapter{}).ParseWindows(json.RawMessage(rpc), acctNow)
	if got.Status != "ok" || got.Plan != "pro" || len(got.Windows) != 2 || got.Windows[0].Limit == got.Windows[1].Limit ||
		got.Balance == nil || got.Balance.Balance == nil || *got.Balance.Balance != 88 || len(got.Cards) != 1 || got.Cards[0].Count == nil || *got.Cards[0].Count != 2 {
		t.Fatalf("the app-server answer lost a fact: %+v", got)
	}
	for _, bad := range []string{`{}`, `[]`, `{"rate_limit":{}}`} {
		if e := (codexAdapter{}).ParseWindows(json.RawMessage(bad), acctNow); e.Status != "error" || e.ErrorCode != "schema_changed" {
			t.Errorf("%s: %+v", bad, e)
		}
	}
}
