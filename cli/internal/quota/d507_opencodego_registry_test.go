// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

// macrevb-1503-6: the OpenCode Go selection in routes.registry.json must describe what the production refresh does.
// The registry's selector is the production source choice (openCodeGoSource, which quota_native.go dispatches on), its
// guards name the tests that cover that choice, and the D230 deviation holds only for the no-store-consent case (D529
// records the supported store source). The synthetic normal-entry refreshes below fix what each case really sends.
func TestD507OpenCodeGoRegistryMatchesTheProductionSelection(t *testing.T) {
	b, err := os.ReadFile("routes.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	var reg struct {
		Selections []struct {
			Provider string   `json:"provider"`
			Order    []string `json:"order"`
			Ours     struct {
				Path, Symbol, Covers string
			} `json:"ours"`
			Guards     []string `json:"guards"`
			Deviations []struct {
				Behaviour, Reason, Decision string
			} `json:"deviations"`
		} `json:"selections"`
	}
	if err := json.Unmarshal(b, &reg); err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, s := range reg.Selections {
		if s.Provider != "opencodego" {
			continue
		}
		found = true
		if !reflect.DeepEqual(s.Order, []string{"opencodego.api_key", "opencodego.opencode_store"}) {
			t.Errorf("order = %v", s.Order)
		}
		if s.Ours.Path != "cli/internal/quota/opencodego_store.go" || s.Ours.Symbol != "openCodeGoSource" {
			t.Errorf("selector = %s %s, want the production source choice", s.Ours.Path, s.Ours.Symbol)
		}
		src, err := os.ReadFile("opencodego_store.go")
		if err != nil || !regexp.MustCompile("(?m)^func openCodeGoSource\\(").Match(src) {
			t.Errorf("openCodeGoSource is not declared in opencodego_store.go")
		}
		native, _ := os.ReadFile("quota_native.go")
		if !strings.Contains(string(native), "openCodeGoSource(p, x.KeyEnv)") {
			t.Errorf("quota_native.go no longer dispatches on openCodeGoSource")
		}
		for _, w := range []string{"entered in Settings", "configured key variable", "store scope", "D529"} {
			if !strings.Contains(s.Ours.Covers, w) {
				t.Errorf("covers does not name %q: %s", w, s.Ours.Covers)
			}
		}
		for _, g := range []string{"TestD529OpenCodeStoreKeyIsReadOnlyWithItsScopeAndLast", "TestD529ConfiguredKeyEnvComesBeforeTheStoredKey", "TestD529StoredKeySources"} {
			if !slicesContain(s.Guards, g) {
				t.Errorf("guards omit %s", g)
			}
		}
		for _, d := range s.Deviations {
			if d.Decision != "D230" {
				continue
			}
			if !strings.Contains(d.Behaviour, "no store consent") || !strings.Contains(d.Reason, "D529") {
				t.Errorf("the D230 deviation is not limited to the no-store-consent case with D529 recorded: %+v", d)
			}
		}
	}
	if !found {
		t.Fatal("no opencodego selection")
	}

	// What a normal refresh really sends, for each credential situation the registry describes.
	for _, c := range []struct {
		name   string
		manual bool
		env    bool
		store  bool // the store scope is granted
		want   []string
	}{
		{"explicit key", true, false, false, []string{"Bearer " + fakeZaiKey}},
		{"environment key", false, true, false, []string{"Bearer " + fakeOtherKey}},
		{"store-only consent, legacy-format store", false, false, true, []string{"Bearer " + fakeGoKey}},
		{"no store consent", false, false, false, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			t.Setenv("OPENCODE_API_KEY", "")
			openCodeSavedLogin(t)
			if c.env {
				t.Setenv("OPENCODE_API_KEY", fakeOtherKey)
			}
			if c.manual {
				if err := SetManualKey(p.Cache, "opencodego", fakeZaiKey, ""); err != nil {
					t.Fatal(err)
				}
			}
			if c.store {
				d529Grant(t, true)
			}
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			_ = RefreshNative(context.Background(), p, time.Now())
			if got := ks.seen(); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("requests = %v, want %v", got, c.want)
			}
		})
	}
}
