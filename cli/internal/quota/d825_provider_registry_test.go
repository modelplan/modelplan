// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
)

type synthProvider struct {
	vendor string
	routes []contract.Route
}

func (s synthProvider) Vendor() string           { return s.vendor }
func (s synthProvider) Routes() []contract.Route { return s.routes }

func synthRoute(id, scope string, priority int) contract.Route {
	return contract.Route{ID: id, Owner: strings.SplitN(id, ".", 2)[0], Permission: scope, Priority: priority, BudgetGroup: "synthetic." + strings.SplitN(id, ".", 2)[0]}
}

// A fresh registry over the production declarations, so a test never touches the compiled one.
// Synthetic vendors are not in routes.registry.json, so each test lists the synthetic routes it registers as declared by
// the vendor, exactly as a registry row would (adapter = vendor); the registry itself stays authoritative.
func freshProviderRegistry(synthetic ...synthProvider) *providerRegistry {
	extra := map[string]routeDecl{}
	for _, p := range synthetic {
		for _, route := range p.routes {
			if _, production := declaredRoutes(route.ID); production {
				continue // the compiled registry row stays authoritative
			}
			if _, seen := extra[route.ID]; seen {
				continue
			}
			scope, _ := consent.Definition(route.Permission)
			extra[route.ID] = routeDecl{ID: route.ID, Reader: scope.Tool, Adapter: p.vendor, Scope: route.Permission, ConfigSource: route.ConfigSource}
		}
	}
	return newProviderRegistry(func(id string) (routeDecl, bool) {
		if d, ok := extra[id]; ok {
			return d, true
		}
		return declaredRoutes(id)
	})
}

func TestD825_P1_SameVendorRoutesWithSameOrDifferentPermissionRegister(t *testing.T) {
	same := synthProvider{"synthone", []contract.Route{
		synthRoute("synthone.first", consent.ScopeCopilotRuntimeUsage, 1),
		synthRoute("synthone.second", consent.ScopeCopilotRuntimeUsage, 2),
	}}
	different := synthProvider{"synthtwo", []contract.Route{
		synthRoute("synthtwo.live", consent.ScopeCopilotRuntimeUsage, 1),
		synthRoute("synthtwo.history", consent.ScopeCopilotLocalHistory, 2),
	}}
	r := freshProviderRegistry(same, different)
	for _, p := range []synthProvider{same, different} {
		if err := r.Register(p); err != nil {
			t.Fatalf("%s: %v", p.vendor, err)
		}
	}
	if got := r.Routes("synthtwo"); len(got) != 2 || got[0].ID != "synthtwo.live" || got[1].ID != "synthtwo.history" {
		t.Fatalf("routes not returned in priority order: %+v", got)
	}
	if owner, ok := r.Owner("synthone.second"); !ok || owner != "synthone" {
		t.Fatalf("owner of synthone.second = %q %v", owner, ok)
	}
}

func TestD825_P1_RegistryRejectsDuplicateUnknownConsentAndSourceMismatchWithoutIO(t *testing.T) {
	one := synthProvider{"synthone", []contract.Route{synthRoute("synthone.first", consent.ScopeCopilotRuntimeUsage, 1)}}
	cases := map[string]synthProvider{
		"another vendor claiming a registered route id": {"synththree", []contract.Route{synthRoute("synthone.first", consent.ScopeCopilotRuntimeUsage, 1)}},
		"second registration of vendor":                 {"synthone", []contract.Route{synthRoute("synthone.other", consent.ScopeCopilotRuntimeUsage, 1)}},
		"unknown consent":                               {"synthfour", []contract.Route{synthRoute("synthfour.a", "synthfour.no_such_scope", 1)}},
		"route without permission":                      {"synthfive", []contract.Route{synthRoute("synthfive.a", "", 1)}},
		"permission differs from registry":              {"claude", []contract.Route{synthRoute("claude.saved_login", consent.ScopeCopilotRuntimeUsage, 1)}},
		"config source differs from registry":           {"zcode", []contract.Route{{Owner: "zcode", ID: "zcode.signin", Permission: consent.ScopeZaiAccountUsageSavedLogin, ConfigSource: "zcode", BudgetGroup: "zai.account", Priority: 1}}},
	}
	declared := []synthProvider{one}
	for _, p := range cases {
		declared = append(declared, p)
	}
	r := freshProviderRegistry(declared...)
	if err := r.Register(one); err != nil {
		t.Fatal(err)
	}
	before := len(r.vendors)
	for name, p := range cases {
		if err := r.Register(p); err == nil {
			t.Errorf("%s: registered", name)
		}
	}
	if len(r.vendors) != before {
		t.Fatalf("a rejected provider changed the registry: %d vendors, want %d", len(r.vendors), before)
	}
}

func TestD825_P1_RegistrationDoesNoIO(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Chdir(t.TempDir()) // declarations are compiled in; registration must not read routes.registry.json from disk
	one := synthProvider{"synthone", []contract.Route{synthRoute("synthone.first", consent.ScopeCopilotRuntimeUsage, 1)}}
	bad := synthProvider{"synthtwo", []contract.Route{synthRoute("synthtwo.first", "synthtwo.no_such_scope", 1)}}
	r := freshProviderRegistry(one, bad)
	if err := r.Register(one); err != nil {
		t.Fatal(err)
	}
	if err := r.Register(bad); err == nil {
		t.Fatal("unknown consent registered")
	}
	entries, err := os.ReadDir(".")
	if err != nil || len(entries) != 0 {
		t.Fatalf("registration left files behind: %v %v", entries, err)
	}
}

// Both ways against routes.registry.json: every route a compiled adapter declares is a registry route with the same
// reader, scope and config source, and every registry route that names an adapter is declared by it.
func TestD825_P1_CompiledProvidersAgreeWithTheRegistryBothWays(t *testing.T) {
	reg := loadRouteRegistry(t)
	declared := map[string]registryRoute{}
	for _, route := range reg.Routes {
		declared[route.ID] = route
	}
	provided := map[string]contract.Route{}
	for vendor := range readerAdapters {
		for _, route := range providers.Routes(vendor) {
			provided[route.ID] = route
			d, ok := declared[route.ID]
			if !ok {
				t.Errorf("%s is declared by %s but absent from routes.registry.json", route.ID, vendor)
				continue
			}
			if d.Reader != vendor || d.Adapter != vendor || d.Scope != route.Permission || d.ConfigSource != route.ConfigSource {
				t.Errorf("%s: registry (%s, %s, %s) differs from the declaration (%s, %s, %s)", route.ID, d.Reader, d.Scope, d.ConfigSource, vendor, route.Permission, route.ConfigSource)
			}
		}
	}
	for id, d := range declared {
		if d.Adapter == "" {
			continue
		}
		if _, ok := provided[id]; !ok {
			t.Errorf("%s names adapter %q but no compiled provider declares it", id, d.Adapter)
		}
	}
	for id := range provided {
		if declared[id].Adapter == "" {
			t.Errorf("%s has no declared adapter", id)
		}
	}
}

func TestD825_P1_AdapterRoutesCarryTheRegistrySelectionOrder(t *testing.T) {
	reg := loadRouteRegistry(t)
	for _, sel := range reg.Selections {
		if readerAdapters[sel.Provider] == nil {
			continue
		}
		var got []string
		for _, route := range providers.Routes(sel.Provider) {
			got = append(got, route.ID)
		}
		var want []string
		for _, id := range sel.Order {
			if _, ok := providers.Owner(id); ok {
				want = append(want, id)
			}
		}
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("%s: route priority order %v, selection order %v", sel.Provider, got, want)
		}
		for _, route := range providers.Routes(sel.Provider) {
			if strings.Join(route.FallbackOn, ",") != strings.Join(sel.FallbackOn, ",") {
				t.Errorf("%s: fallback %v, selection %v", route.ID, route.FallbackOn, sel.FallbackOn)
			}
		}
	}
}

func TestD825_P1_HostConvertsAReadingToTheCacheEntry(t *testing.T) {
	used := 42.0
	reset := time.Date(2026, 12, 14, 18, 0, 0, 0, time.UTC)
	now := reset.Add(-time.Hour)
	entry := entryFromReading("claude", contract.Reading{
		Windows:    []contract.Window{{Kind: "five_hour", UsedPercent: &used, WindowMinutes: 300, ResetsAt: &reset}},
		ObservedAt: now,
	})
	if entry.Provider != "claude" || entry.Status != "ok" || entry.ErrorCode != "" || !entry.ObservedAt.Equal(now) || len(entry.Windows) != 1 {
		t.Fatalf("unexpected entry: %+v", entry)
	}
	w := entry.Windows[0]
	if w.Kind != "five_hour" || w.UsedPercent == nil || *w.UsedPercent != 42 || w.WindowMinutes != 300 || w.ResetsAt == nil || !w.ResetsAt.Equal(reset) || !w.ObservedAt.Equal(now) {
		t.Fatalf("unexpected window: %+v", w)
	}
	failed := entryFromReading("claude", contract.Reading{Code: "schema_changed", ObservedAt: now})
	if failed.Status != "error" || failed.ErrorCode != "schema_changed" || len(failed.Windows) != 0 {
		t.Fatalf("a coded reading must convert to an error entry: %+v", failed)
	}
}

// macrevb-1801-1: a route registers only when routes.registry.json lists it under this vendor (adapter), with the same
// permission, reader and source. Neither an unlisted id nor another owner's listed route (the host-owned local history,
// a route whose registry row names no adapter) may ride along, and a rejection leaves nothing behind.
func TestD825_P1_RegistryAcceptsOnlyAdapterOwnedRegistryRoutes(t *testing.T) {
	hub := contract.Route{Owner: "antigravity", ID: "antigravity.hub", Permission: consent.ScopeAntigravityRuntimeUsage, Priority: 1, BudgetGroup: "antigravity.runtime"}
	cases := map[string]contract.Route{
		"unlisted id":             {Owner: "antigravity", ID: "antigravity.unlisted", Permission: consent.ScopeAntigravityRuntimeUsage, Priority: 2, BudgetGroup: "antigravity.runtime"},
		"host-owned listed route": {Owner: "antigravity", ID: "antigravity.local_history", Permission: consent.ScopeAntigravityLocalHistory, Priority: 2, BudgetGroup: "antigravity.local"},
	}
	for name, extra := range cases {
		r := newProviderRegistry(declaredRoutes)
		if err := r.Register(synthProvider{"antigravity", []contract.Route{hub, extra}}); err == nil {
			t.Errorf("%s: registered", name)
		}
		if got := r.Routes("antigravity"); len(got) != 0 {
			t.Errorf("%s: rejected provider left routes %+v", name, got)
		}
		for _, id := range []string{hub.ID, extra.ID} {
			if _, ok := r.Owner(id); ok {
				t.Errorf("%s: %s has an owner after a rejected registration", name, id)
			}
		}
	}
	r := newProviderRegistry(declaredRoutes)
	if err := r.Register(synthProvider{"antigravity", []contract.Route{hub}}); err != nil {
		t.Fatalf("the valid adapter route must register: %v", err)
	}
	other := newProviderRegistry(declaredRoutes)
	if err := other.Register(synthProvider{"copilot", []contract.Route{{Owner: "antigravity", ID: "antigravity.hub", Permission: consent.ScopeAntigravityRuntimeUsage, Priority: 1, BudgetGroup: "g"}}}); err == nil {
		t.Error("a route under another vendor's id prefix registered")
	}
}

// The fidelity scenario table is also the source for the browser audit matrix.
func TestProviderRegistryHasCockpitSurfaceFixtures(t *testing.T) {
	body, err := os.ReadFile("../../../desktop/tests/cockpit/fidelity/provider-surfaces.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []struct {
		ID, Source, VendorKey, Name, Model, ModelName string
	}
	if err := json.Unmarshal(body, &fixtures); err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for _, f := range fixtures {
		if f.ID == "" || f.Source == "" || f.VendorKey == "" || f.Name == "" || f.Model == "" || f.ModelName == "" {
			t.Errorf("incomplete cockpit surface fixture: %+v", f)
		}
		if ids[f.ID] {
			t.Errorf("duplicate cockpit surface fixture for %q", f.ID)
		}
		ids[f.ID] = true
	}
	reg := loadRouteRegistry(t)
	for _, selection := range reg.Selections {
		if !ids[selection.Provider] {
			t.Errorf("provider %q needs a cockpit surface fixture in fidelity/provider-surfaces.json", selection.Provider)
		}
	}
	for _, route := range reg.Routes {
		if route.Adapter != "" && !ids[route.Adapter] {
			t.Errorf("adapter %q for %s needs a cockpit surface fixture", route.Adapter, route.ID)
		}
	}
}

func TestContractPreservesQuotaFacts(t *testing.T) {
	now := time.Date(2026, 12, 14, 18, 0, 0, 0, time.UTC)
	used := 42.0
	reset := now.Add(time.Hour)
	count := 2
	entry := entryFromReading("codex", contract.Reading{ObservedAt: now, PoolKey: "reserve", Balance: &contract.Balance{Amount: &used, Unit: "credits"}, Cards: []contract.Card{{Kind: "full", Count: &count, ExpiresAt: &reset}}, Windows: []contract.Window{{Kind: "weekly", Limit: "reserve", UsedPercent: &used, ResetMode: "rolling", ModelIDs: []string{"gpt-5"}, ScopeKnown: true, ResetsAt: &reset}}})
	if entry.PoolKey != "reserve" || entry.Balance == nil || *entry.Balance.Balance != used || len(entry.Cards) != 1 || entry.Windows[0].ResetMode != "rolling" || len(entry.Windows[0].ModelIDs) != 1 || entry.Windows[0].Limit != "reserve" {
		t.Fatal("quota facts lost")
	}
}

// Exercise the real OpenCode Go fixture collector, the contract conversion,
// the admitted native cache and the engine-owned surface row at the same clock.
func TestContractProductionSourceToSurface(t *testing.T) {
	d := lcLegacyHTTP("opencodego")(t)
	cache := t.TempDir()
	p := lcPaths(cache)
	if err := d.refresh(p, d.at); err != nil {
		t.Fatal(err)
	}
	before := lcObserveAt(p, "opencodego", d.source, d.at)
	if before.account == nil || before.row == nil || before.rowsErr != nil || len(before.account.Windows) != 1 {
		t.Fatal("production fixture did not reach surface", before.rowsErr)
	}
	snap := loadNative(cache)
	if snap == nil {
		t.Fatal("no production capture")
	}
	for i, old := range snap.Providers {
		if old.Provider != "opencodego" {
			continue
		}
		if len(old.Windows) != 1 {
			t.Fatal("missing source window")
		}
		w := old.Windows[0]
		converted := entryFromReading(old.Provider, contract.Reading{ObservedAt: old.ObservedAt, Binding: old.SubscriptionRef, Plan: old.Plan,
			Windows: []contract.Window{{Kind: w.Kind, Limit: w.Limit, UsedPercent: w.UsedPercent, WindowMinutes: w.WindowMinutes, ResetsAt: w.ResetsAt, ResetMode: w.ResetMode, DurationUnreported: w.DurationUnreported, ScopeKnown: w.ScopeKnown, ObservedAt: w.ObservedAt}}})
		// Retain the real admission, generation and identity metadata owned by the host.
		old.Windows = converted.Windows
		snap.Providers[i] = old
	}
	if err := writeAtomic(nativePath(cache), marshal(snap)); err != nil {
		t.Fatal(err)
	}
	after := lcObserveAt(p, "opencodego", d.source, d.at)
	if after.rowsErr != nil || after.row == nil || !reflect.DeepEqual(before.row, after.row) {
		t.Fatal("contract changed the production surface", after.rowsErr)
	}
	productionConsent(t, "opencodego", false)
	denied := lcObserveAt(lcPaths(cache), "opencodego", d.source, d.at)
	if denied.account != nil {
		t.Fatal("revoked capture reached surface")
	}
}

func TestContractRouteGrantsRemainDistinct(t *testing.T) {
	for _, pair := range [][2]string{
		{"zcode.provider_file_key", "zcode.signin"},
		{"kimi.api_key", "kimi.saved_login"},
		{"opencodego.api_key", "opencodego.opencode_store"},
	} {
		for _, id := range pair {
			route, _ := declaredRoutes(id)
			state := consent.Empty()
			state.RequireConsent = true
			state.Scopes = map[string]consent.Record{route.Scope: {Allowed: true, ConsentTextVersion: consent.TextVersion}}
			for _, other := range pair {
				if routePermitted(other, state, consent.Automatic) != state.AllowsScope(compiledRouteDecls()[other].Scope, consent.Automatic) {
					t.Fatalf("%s: route changed consent", other)
				}
			}
		}
	}
	state := consent.Empty()
	state.RequireConsent = true
	state.Scopes = map[string]consent.Record{consent.ScopeCodexRuntimeUsage: {Allowed: true, ConsentTextVersion: consent.TextVersion}}
	if routePermitted("codex.oauth", state, consent.Automatic) {
		t.Fatal("runtime alone admitted OAuth")
	}
	state.Scopes[consent.ScopeCodexAccountUsageSavedLogin] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	if !routePermitted("codex.oauth", state, consent.Automatic) {
		t.Fatal("existing OAuth grant denied")
	}
	if routePermitted("codex.oauth", state, consent.Passive) {
		t.Fatal("passive OAuth admitted")
	}
	state.Scopes[consent.ScopeCodexAccountUsageSavedLogin] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
	if routePermitted("codex.oauth", state, consent.Automatic) {
		t.Fatal("recorded OAuth denial ignored")
	}
	legacy := consent.Empty()
	if routePermitted("codex.oauth", legacy, consent.Automatic) != legacy.AllowsScope(consent.ScopeCodexAccountUsageSavedLogin, consent.Automatic) {
		t.Fatal("legacy consent changed")
	}
}

func TestContractZCodeRouteKeepsIDAndExplicitOwner(t *testing.T) {
	route := contract.Route{ID: "zcode.signin", Owner: "zai", Permission: consent.ScopeZaiAccountUsageSavedLogin, ConfigSource: "zcode-login", BudgetGroup: "zai", Priority: 1}
	declaration, ok := declaredRoutes(route.ID)
	if !ok {
		t.Fatal("missing stable route")
	}
	route.ConfigSource = declaration.ConfigSource
	// A future migration must explicitly assign this existing registry row.
	declaration.Adapter = "zai"
	registry := newProviderRegistry(func(id string) (routeDecl, bool) { return declaration, id == declaration.ID })
	if err := registry.Register(synthProvider{"zai", []contract.Route{route}}); err != nil {
		t.Fatal(err)
	}
	if owner, ok := registry.Owner("zcode.signin"); !ok || owner != "zai" {
		t.Fatal("route owner lost")
	}
}
