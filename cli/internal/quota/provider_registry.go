// SPDX-License-Identifier: MIT
package quota

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"sync"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers/contract"
)

// D825 P1: the host side of the provider contract (cli/internal/readers/contract). A vendor declares several routes
// (stable id, permission, config source, candidate priority, budget group, allowed fallback); the host registers them
// against routes.registry.json, which stays the one authority per route, and converts a vendor's Reading into its own
// cache types. Registration is pure: it reads the compiled declarations and the consent table, never the disk or network.

//go:embed routes.registry.json
var routesRegistryJSON []byte

// routeDecl is the part of a routes.registry.json entry registration compares with.
type routeDecl struct {
	ID                    string   `json:"id"`
	Reader                string   `json:"reader"`
	Adapter               string   `json:"adapter"`
	Scope                 string   `json:"scope"`
	AdditionalPermissions []string `json:"additionalPermissions"`
	ConfigSource          string   `json:"configSource"`
}

var compiledRouteDecls = sync.OnceValue(func() map[string]routeDecl {
	var doc struct {
		Routes []routeDecl `json:"routes"`
	}
	if err := json.Unmarshal(routesRegistryJSON, &doc); err != nil {
		panic("routes.registry.json: " + err.Error())
	}
	out := make(map[string]routeDecl, len(doc.Routes))
	for _, r := range doc.Routes {
		out[r.ID] = r
	}
	return out
})

// declaredRoutes looks a route up in the compiled routes.registry.json.
func declaredRoutes(id string) (routeDecl, bool) {
	d, ok := compiledRouteDecls()[id]
	return d, ok
}

type providerRegistry struct {
	declared func(string) (routeDecl, bool)
	vendors  map[string][]contract.Route // by priority
	owners   map[string]string           // route id -> vendor
}

func newProviderRegistry(declared func(string) (routeDecl, bool)) *providerRegistry {
	return &providerRegistry{declared: declared, vendors: map[string][]contract.Route{}, owners: map[string]string{}}
}

// providers holds the compiled vendors; registerReaderAdapter fills it from init functions.
var providers = newProviderRegistry(declaredRoutes)

// Register admits a vendor's routes or none of them. It rejects a malformed declaration, a second registration of the
// vendor, a route id another vendor owns, a permission outside the consent table, and a route whose permission,
// reader or config source differs from its routes.registry.json entry. A route registers only when the registry lists it
// with this vendor as its adapter, so neither an unlisted id nor a route another owner holds (a host-owned local history,
// a row naming no adapter) can ride along; a new vendor adds its registry rows first.
func (r *providerRegistry) Register(p contract.Provider) error {
	if err := contract.ValidateProvider(p); err != nil {
		return err
	}
	vendor := p.Vendor()
	if _, dup := r.vendors[vendor]; dup {
		return fmt.Errorf("provider %s is already registered", vendor)
	}
	routes := append([]contract.Route(nil), p.Routes()...)
	for _, route := range routes {
		if owner, taken := r.owners[route.ID]; taken {
			return fmt.Errorf("route %s is already owned by %s", route.ID, owner)
		}
		scope, ok := consent.Definition(route.Permission)
		if !ok {
			return fmt.Errorf("route %s names unknown consent %q", route.ID, route.Permission)
		}
		d, listed := r.declared(route.ID)
		if !listed {
			return fmt.Errorf("route %s is not listed in routes.registry.json", route.ID)
		}
		if d.Adapter != vendor {
			return fmt.Errorf("route %s is assigned to adapter %q in routes.registry.json, not to %s", route.ID, d.Adapter, vendor)
		}
		if !slices.Equal(d.AdditionalPermissions, route.AdditionalPermissions) || d.Scope != route.Permission || d.ConfigSource != route.ConfigSource || d.Reader != scope.Tool {
			return fmt.Errorf("route %s differs from routes.registry.json: scope %q source %q reader %q, declared scope %q source %q reader %q",
				route.ID, route.Permission, route.ConfigSource, scope.Tool, d.Scope, d.ConfigSource, d.Reader)
		}
		for _, permission := range route.AdditionalPermissions {
			extra, ok := consent.Definition(permission)
			if !ok || extra.Tool != d.Reader {
				return fmt.Errorf("route %s names invalid additional consent %q", route.ID, permission)
			}
		}
	}
	sort.SliceStable(routes, func(i, j int) bool { return routes[i].Priority < routes[j].Priority })
	r.vendors[vendor] = routes
	for _, route := range routes {
		r.owners[route.ID] = vendor
	}
	return nil
}

// Routes returns a vendor's routes, lowest priority number first.
func (r *providerRegistry) Routes(vendor string) []contract.Route {
	return append([]contract.Route(nil), r.vendors[vendor]...)
}

// Owner names the vendor that declared a route.
func (r *providerRegistry) Owner(routeID string) (string, bool) {
	v, ok := r.owners[routeID]
	return v, ok
}

// adapterAllowsScopeRefresh checks the candidates of the legacy adapter-wide
// refresh. A multi-scope adapter names its selected route (routeSelector) and
// only that route is authorized; without a selector a scope refresh cannot
// authorize the adapter's other routes.
func adapterAllowsScopeRefresh(p Paths, vendor, scope string, state consent.State, mode string) bool {
	if selector, ok := readerAdapters[vendor].(routeSelector); ok {
		return selectedRefreshScope(p, vendor, selector, state, mode) == scope
	}
	routes := providers.Routes(vendor)
	if len(routes) == 0 {
		return false
	}
	for _, route := range routes {
		if route.Permission != scope || !routePermitted(route.ID, state, mode) {
			return false
		}
	}
	return true
}

// SelectedRefreshScope resolves the adapter's choice against the same route
// declaration and grants that dispatch checks. An unavailable route has no scope.
func SelectedRefreshScope(p Paths, vendor string) string {
	selector, ok := readerAdapters[vendor].(routeSelector)
	if !ok {
		return ""
	}
	admission := admissionFor(p)
	return selectedRefreshScope(p, vendor, selector, admission.State(), admission.Mode())
}

func selectedRefreshScope(p Paths, vendor string, selector routeSelector, state consent.State, mode string) string {
	selected := selector.SelectedRoute(p)
	route, declared := declaredRoutes(selected)
	owner, owned := providers.Owner(selected)
	if !declared || !owned || owner != vendor || !routePermitted(selected, state, mode) {
		return ""
	}
	return route.Scope
}

// routePermitted checks all grants declared by the selected route.
func routePermitted(id string, state consent.State, mode string) bool {
	route, ok := declaredRoutes(id)
	if !ok || !state.AllowsScope(route.Scope, mode) {
		return false
	}
	for _, scope := range route.AdditionalPermissions {
		if !state.AllowsScope(scope, mode) {
			return false
		}
	}
	return true
}

// entryFromReading preserves the observed facts. The host owns evaluation,
// retention, account binding and publication.
func entryFromReading(provider string, reading contract.Reading) nativeCacheEntry {
	entry := nativeCacheEntry{Provider: provider, Status: "ok", ObservedAt: reading.ObservedAt, SubscriptionRef: reading.Binding}
	if reading.Code != "" {
		entry.Status, entry.ErrorCode = "error", reading.Code
		return entry
	}
	entry.Plan, entry.PoolKey, entry.ReportedModels = reading.Plan, reading.PoolKey, reading.ReportedModels
	for _, w := range reading.Windows {
		at := w.ObservedAt
		if at.IsZero() {
			at = reading.ObservedAt
		}
		window := Window{Kind: w.Kind, Limit: w.Limit, Disabled: w.Disabled, ModelIDs: w.ModelIDs, ScopeName: w.ScopeName, OtherModel: w.OtherModel, ScopeKnown: w.ScopeKnown, UsedPercent: w.UsedPercent, WindowMinutes: w.WindowMinutes, DurationUnreported: w.DurationUnreported, ResetsAt: w.ResetsAt, ResetMode: w.ResetMode, ExpiresAt: w.ExpiresAt, ObservedAt: at, UsedUSD: w.UsedUSD, LimitUSD: w.LimitUSD, OverageAllowed: w.OverageAllowed}
		if w.Requests != nil {
			requests := RequestUsage(*w.Requests)
			window.Requests = &requests
		}
		entry.Windows = append(entry.Windows, window)
	}
	for _, card := range reading.Cards {
		entry.Cards = append(entry.Cards, Card(card))
	}
	if b := reading.Balance; b != nil {
		at := b.ObservedAt
		if at.IsZero() {
			at = reading.ObservedAt
		}
		entry.Balance = &Credits{Balance: b.Amount, Unit: b.Unit, Currency: b.Currency, Scope: b.Scope, Unlimited: b.Unlimited, Exhausted: b.Exhausted, ObservedAt: at, Granted: b.Granted, ToppedUp: b.ToppedUp, Peak: b.Peak, PeakSince: b.PeakSince}
		for _, wallet := range b.Wallets {
			entry.Balance.Wallets = append(entry.Balance.Wallets, Wallet(wallet))
		}
	}
	return entry
}
