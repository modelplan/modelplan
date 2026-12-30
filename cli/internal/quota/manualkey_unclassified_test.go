// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// unclassifiedKeyCases: every provider that shares the key file, with the environment key that used to go out
// in place of the saved one.
var unclassifiedKeyCases = []struct{ provider, keyEnv, host, body, scope string }{
	{"opencodego", "OPENCODE_API_KEY", "opencode.ai", goOKBody, consent.ScopeOpenCodeGoAccountUsageAPIKey},
	{zaiVendor, "Z_AI_API_KEY", "api.z.ai", zaiOKBody, consent.ScopeZaiAccountUsageAPIKey},
	{deepseekVendor, "DEEPSEEK_API_KEY", "api.deepseek.com", `{"is_available":true,"balance_infos":[{"currency":"USD","total_balance":"5.00","granted_balance":"0.00","topped_up_balance":"5.00"}]}`, consent.ScopeDeepSeekAccountUsageAPIKey},
}

const (
	syntheticSavedKey = "synthetic-saved-0001"
	syntheticEnvKey   = "synthetic-environment-0002"
)

// legacyKeyFile writes a key file as an older version left it: no provider index, and counters only if given.
func legacyKeyFile(t *testing.T, cache, counters string, providers ...string) {
	t.Helper()
	entries := map[string]ManualKey{}
	for _, id := range providers {
		k, ok := normalizeManualKey(id, syntheticSavedKey, "")
		if !ok {
			t.Fatal("synthetic entry refused")
		}
		entries[id] = k
	}
	data, err := json.Marshal(manualKeyFile{SchemaVersion: 1, Providers: entries})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ManualKeyPath(cache), data, 0o600); err != nil {
		t.Fatal(err)
	}
	if counters != "" {
		if err := os.WriteFile(manualKeyGenerationPath(cache), []byte(counters), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// connectedProfile is a connection made before the scopes existed: allowed, with every scope undecided.
func connectedProfile(t *testing.T, provider, keyEnv string) Paths {
	t.Helper()
	isolateHome(t)
	for _, name := range []string{"OPENCODE_API_KEY", "Z_AI_API_KEY", "DEEPSEEK_API_KEY"} {
		t.Setenv(name, "")
	}
	t.Setenv(keyEnv, syntheticEnvKey)
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: provider, Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	return p
}

func Test4291UnclassifiedSavedKeyBlocksLowerRoutes(t *testing.T) {
	for _, c := range unclassifiedKeyCases {
		for _, state := range []struct{ name, counters, index string }{
			{name: "no counters"},
			{name: "own counter", counters: `{"` + c.provider + `":1}`},
			{name: "damaged index", index: `{`},
		} {
			t.Run(c.provider+"/"+state.name, func(t *testing.T) {
				p := connectedProfile(t, c.provider, c.keyEnv)
				legacyKeyFile(t, p.Cache, state.counters, c.provider)
				if state.index != "" {
					if err := os.WriteFile(manualKeyProvidersPath(p.Cache), []byte(state.index), 0o600); err != nil {
						t.Fatal(err)
					}
				}
				ks := &keyServer{body: c.body}
				useClient(t, ks.serve(t), c.host)
				now := time.Now()
				_ = RefreshNative(context.Background(), p, now)
				if n := len(ks.seen()); n != 0 {
					t.Fatalf("%d requests while the saved key needs a decision", n)
				}
				for _, a := range Read(p, now).Accounts {
					if a.Source != "" {
						t.Error("a reading is shown while the saved key needs a decision")
					}
				}
				if _, saved, err := p.pastedKey(c.provider); saved || err == nil {
					t.Error("the dispatch guard reads the entry as absent")
				}
				if got := TestStoredManualKey(t.Context(), nil, p.Cache, c.provider, now, nil); got != ManualKeyNotAllowed {
					t.Errorf("stored key test = %s", got)
				}
				ss, err := Selections(p)
				if err != nil || len(ss) != 1 || ss[0].Blocked != "reader-consent-or-privacy" {
					t.Errorf("selection = %+v, %v", ss, err)
				}
				row := diagnosticRow(t, ReaderDiagnostics(p, now), c.provider)
				if row.Admitted != "no" || row.State != "unavailable:consent_required" {
					t.Errorf("doctor = %+v", row)
				}

				// The decision ends the state: the file may be opened, and only the saved key goes out.
				d529Set(t, []string{c.scope}, nil, c.keyEnv)
				if err := RefreshNative(context.Background(), p, now.Add(time.Hour)); err != nil {
					t.Fatal(err)
				}
				if got := ks.seen(); !reflect.DeepEqual(got, []string{"Bearer " + syntheticSavedKey}) {
					t.Errorf("after the decision %d requests went out, want one with the saved key", len(got))
				}
			})
		}
	}
}

func Test4291OpenCodeStoreWaitsForTheDecision(t *testing.T) {
	p := connectedProfile(t, "opencodego", "OPENCODE_API_KEY")
	legacyKeyFile(t, p.Cache, "", "opencodego")
	openCodeSavedLogin(t)
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, nil)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	_ = RefreshNative(context.Background(), p, time.Now())
	if len(ks.seen()) != 0 {
		t.Fatal("the store's key replaced a possible saved key")
	}
	store := OpenCodeGoRouteDiagnostics(p)[1]
	if store.Admitted || store.Reason == "ready" {
		t.Errorf("store route = %+v", store)
	}
}

// The environment key works as before when no key file exists, when the index leaves the provider out, and
// when the decided scope lets the file itself show that it holds another provider's key.
func Test4291EnvironmentKeyStillWorks(t *testing.T) {
	for _, c := range unclassifiedKeyCases {
		other := "opencodego"
		if c.provider == other {
			other = zaiVendor
		}
		for name, prepare := range map[string]func(*testing.T, Paths){
			"clean profile": func(*testing.T, Paths) {},
			"index without the provider": func(t *testing.T, p Paths) {
				if err := SetManualKey(p.Cache, other, syntheticSavedKey, ""); err != nil {
					t.Fatal(err)
				}
			},
			"decided scope": func(t *testing.T, p Paths) {
				legacyKeyFile(t, p.Cache, "", other)
				d529Set(t, []string{c.scope}, nil, c.keyEnv)
			},
		} {
			t.Run(c.provider+"/"+name, func(t *testing.T) {
				p := connectedProfile(t, c.provider, c.keyEnv)
				prepare(t, p)
				ks := &keyServer{body: c.body}
				useClient(t, ks.serve(t), c.host)
				if err := RefreshNative(context.Background(), p, time.Now()); err != nil {
					t.Fatal(err)
				}
				if got := ks.seen(); !reflect.DeepEqual(got, []string{"Bearer " + syntheticEnvKey}) {
					t.Fatalf("%d requests, want one with the environment key", len(got))
				}
			})
		}
	}
}

// The GLM key scope is on by default: the engine may look by itself, and another provider's key holds nothing back.
func Test4291GLMClassifiesTheFileByItself(t *testing.T) {
	p := connectedProfile(t, zaiVendor, "Z_AI_API_KEY")
	legacyKeyFile(t, p.Cache, "", "opencodego")
	ks := &keyServer{body: zaiOKBody}
	useClient(t, ks.serve(t), "api.z.ai")
	if err := RefreshNative(context.Background(), p, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := ks.seen(); !reflect.DeepEqual(got, []string{"Bearer " + syntheticEnvKey}) {
		t.Fatalf("%d requests, want one with the environment key", len(got))
	}
}

// An entry that is there but cannot be used is a saved key, not an absent one. Removing it frees the lower route.
func Test4291UnusableSavedEntryBlocksUntilRemoved(t *testing.T) {
	for _, c := range unclassifiedKeyCases {
		t.Run(c.provider, func(t *testing.T) {
			p := connectedProfile(t, c.provider, c.keyEnv)
			legacyKeyFile(t, p.Cache, "")
			data := `{"schemaVersion":1,"providers":{"` + c.provider + `":{"key":"two words"}}}`
			if err := os.WriteFile(ManualKeyPath(p.Cache), []byte(data), 0o600); err != nil {
				t.Fatal(err)
			}
			d529Set(t, []string{c.scope}, nil, c.keyEnv)
			ks := &keyServer{body: c.body}
			useClient(t, ks.serve(t), c.host)
			now := time.Now()
			_ = RefreshNative(context.Background(), p, now)
			if len(ks.seen()) != 0 {
				t.Fatal("an unusable saved entry let the environment key out")
			}
			if err := RemoveManualKey(p.Cache, c.provider); err != nil {
				t.Fatal(err)
			}
			_ = RefreshNative(context.Background(), p, now.Add(time.Hour))
			if got := ks.seen(); !reflect.DeepEqual(got, []string{"Bearer " + syntheticEnvKey}) {
				t.Fatalf("after the removal %d requests, want one with the environment key", len(got))
			}
		})
	}
}

// Counters of another provider do not show that a GLM key saved before counters existed is absent. The GLM key
// scope is on by default, so the engine looks and sends nothing else.
func Test4291OtherCountersDoNotClassifyTheFile(t *testing.T) {
	for _, c := range unclassifiedKeyCases[:2] {
		t.Run(c.provider, func(t *testing.T) {
			p := connectedProfile(t, c.provider, c.keyEnv)
			legacyKeyFile(t, p.Cache, `{"deepseek":1}`, c.provider, deepseekVendor)
			ks := &keyServer{body: c.body}
			useClient(t, ks.serve(t), c.host)
			_ = RefreshNative(context.Background(), p, time.Now())
			if len(ks.seen()) != 0 {
				t.Fatal("another provider's counter let the environment key out")
			}
		})
	}
}

func Test4291DoctorReasonIsNotVerifiedWhilePresenceIsUnknown(t *testing.T) {
	check := func(t *testing.T, p Paths, provider, route string) {
		t.Helper()
		for _, fact := range diagnosticRow(t, ReaderDiagnostics(p, time.Now()), provider).Routes {
			if fact.Route == route {
				if fact.Presence != "unknown" || fact.Reason != "not_verified" {
					t.Errorf("route = %+v, want presence unknown and reason not_verified", fact)
				}
				return
			}
		}
		t.Fatalf("no %s route", route)
	}
	t.Run("store", func(t *testing.T) {
		p := connectedProfile(t, "opencodego", "OPENCODE_API_KEY")
		t.Setenv("OPENCODE_API_KEY", "")
		openCodeSavedLogin(t)
		d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, nil)
		check(t, p, "opencodego", "stored-key")
	})
	t.Run("store beside an unclassified key", func(t *testing.T) {
		p := connectedProfile(t, "opencodego", "OPENCODE_API_KEY")
		t.Setenv("OPENCODE_API_KEY", "")
		legacyKeyFile(t, p.Cache, "", "opencodego")
		openCodeSavedLogin(t)
		d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, nil)
		check(t, p, "opencodego", "stored-key")
	})
	for provider, route := range map[string]string{"opencodego": "api-key", zaiVendor: "pasted-key"} {
		t.Run(route, func(t *testing.T) {
			p := connectedProfile(t, provider, "OPENCODE_API_KEY")
			t.Setenv("OPENCODE_API_KEY", "")
			legacyKeyFile(t, p.Cache, "", provider)
			d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeZaiAccountUsageAPIKey}, nil)
			check(t, p, provider, route)
			if row := diagnosticRow(t, ReaderDiagnostics(p, time.Now()), "opencodego"); provider == "opencodego" && row.State == "unavailable:no_key" {
				t.Errorf("an unread saved key is called missing: %+v", row)
			}
		})
	}
}
