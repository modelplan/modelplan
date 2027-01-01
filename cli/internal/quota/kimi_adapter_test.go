// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestKimiDiagnosticRoute(t *testing.T) {
	for _, tc := range []struct {
		name, route string
	}{
		{"saved login granted", "saved-login"},
		{"environment key", "detected-key"},
		{"no credential", "none"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, token := kimiLoginTestPaths(t)
			const key = "synthetic-kimi-environment-key"
			wantAuth := "Bearer " + token
			if tc.route != "saved-login" {
				p.ReaderAccess = nil
				if tc.route == "detected-key" {
					t.Setenv(kimiKeyName, key)
					wantAuth = "Bearer " + key
				}
				if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: toolid.Kimi, Backend: BackendNative, Enabled: true, Region: "china"}); err != nil {
					t.Fatal(err)
				}
			}
			if err := blackbox.Enable(p.Cache); err != nil {
				t.Fatal(err)
			}
			hits := 0
			recordRequests(t, readerFixtureRoundTripper(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("Authorization") != wantAuth {
					t.Error("unexpected credential")
				}
				body := "{}"
				if r.URL.Path == "/coding/v1/usages" {
					hits++
					body = string(kimiFixture(t, "ratios"))
				}
				return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
			}))
			err := RefreshNative(context.Background(), p, kimiNow)
			if tc.route == "none" {
				if err == nil || hits != 0 || len(blackbox.Records(p.Cache, time.Now())) != 0 {
					t.Fatal("missing credential should block the read")
				}
				if got := nativeBlackboxRoute(p, Selection{Provider: toolid.Kimi}); got != "none" {
					t.Fatalf("missing credential route = %q", got)
				}
			} else if err != nil || hits != 1 {
				t.Fatalf("usage requests = %d, err = %v", hits, err)
			} else if got := lastRecord(t, p.Cache); got.Provider != toolid.Kimi || got.Route != tc.route {
				t.Fatalf("unexpected diagnostic route for %s", tc.name)
			}
			_, preview, err := blackbox.Preview(p.Cache, time.Now())
			if err != nil {
				t.Fatal(err)
			}
			for _, secret := range []string{key, token, "synthetic-kimi-refresh-never-use", "synthetic-device-001"} {
				if strings.Contains(string(preview), secret) {
					t.Fatal("credential data in diagnostic preview")
				}
			}
		})
	}
}

func TestKimiKeyAppearsAfterFirstRun(t *testing.T) {
	fixture, token := kimiLoginTestPaths(t)
	login, key := consent.ScopeKimiAccountUsageSavedLogin, consent.ScopeKimiAccountUsageAPIKey
	store, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{RequestID: "first-run", ExpectStoreEpoch: store.StoreEpoch, ExpectGeneration: store.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{login, key}}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{Backend: BackendNative, ReaderID: "native:kimi"}, nil
	}}
	if _, err := consent.ApplyGrant(consent.Path(), grant, hooks); err != nil {
		t.Fatal(err)
	}
	mode, hits := "ok", 0
	kimiLoginServer(t, token, &mode, &hits)
	paths := func() Paths { return ProductionPaths(fixture.Cache, "1.0.0") }
	if got := SelectedRefreshScope(paths(), toolid.Kimi); got != login {
		t.Fatalf("first run selected %q", got)
	}
	if err := ExecuteScopeRefresh(context.Background(), paths(), login, kimiNow); err != nil {
		t.Fatal(err)
	}
	if hits != 1 {
		t.Fatalf("first run made %d saved-login usage requests", hits)
	}
	server := &keyServer{body: string(kimiFixture(t, "ratios"))}
	useClient(t, server.serve(t), "api.kimi.com")
	t.Setenv("KIMI_CODE_API_KEY", "synthetic-late-key")
	p := paths()
	at := kimiNow.Add(10 * time.Minute)
	if plan, err := PlanScopeRefresh(p, key, at); err != nil || !plan.Admitted || plan.At.After(at) {
		t.Fatalf("automatic key plan: %+v, %v", plan, err)
	}
	if got := SelectedRefreshScope(p, toolid.Kimi); got != key {
		t.Fatalf("after key appeared selected %q", got)
	}
	if err := ExecuteScopeRefresh(context.Background(), p, login, at); err == nil {
		t.Fatal("accepted queued login after route changed")
	}
	if err := ExecuteScopeRefresh(context.Background(), p, key, at); err != nil {
		t.Fatal(err)
	}
	if got := server.seen(); len(got) != 1 || got[0] != "Bearer synthetic-late-key" {
		t.Fatalf("wrong credential sequence, %d requests", len(got))
	}
	if row := diagnosticRow(t, ReaderDiagnostics(p, at), toolid.Kimi); row.State != "ok" || row.Last != "0s" || row.Windows == 0 {
		t.Fatalf("key reading: %+v", row)
	}
}

func TestKimiScopeRefreshAuthorisesTheSelectedRoute(t *testing.T) {
	key, login := consent.ScopeKimiAccountUsageAPIKey, consent.ScopeKimiAccountUsageSavedLogin
	for _, tc := range []struct {
		route, scope string
		access       *ReaderAccess
	}{
		{"kimi.api_key", key, nil},
		{"kimi.saved_login", login, &ReaderAccess{Grants: map[string]ReaderGrant{
			toolid.Kimi: {SavedLogin: true, Generation: "synthetic-grant"},
		}}},
	} {
		t.Run(tc.route, func(t *testing.T) {
			p := Paths{Cache: t.TempDir(), ReaderAccess: tc.access}
			for _, granted := range []string{key, login, ""} {
				state := consent.Empty()
				state.RequireConsent = true
				if granted != "" {
					state.Scopes[granted] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				}
				for _, asked := range []string{key, login} {
					want := granted == tc.scope && asked == tc.scope
					if got := adapterAllowsScopeRefresh(p, toolid.Kimi, asked, state, consent.Automatic); got != want {
						t.Errorf("refresh %s with grant %q = %v, want %v", asked, granted, got, want)
					}
				}
			}
		})
	}
}
