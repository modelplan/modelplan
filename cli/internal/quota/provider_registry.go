// SPDX-License-Identifier: MIT
package quota

import (
	_ "embed"
	"encoding/json"
	"fmt"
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
	ID           string `json:"id"`
	Reader       string `json:"reader"`
	Adapter      string `json:"adapter"`
	Scope        string `json:"scope"`
	ConfigSource string `json:"configSource"`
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
// ProviderConfigSources returns the config sources declared by the engine's
// route registry, independent of current admission or credential availability.
func ProviderConfigSources(tool string) []string {
	sources := map[string]bool{}
	for _, route := range compiledRouteDecls() {
		if route.Reader == tool && route.ConfigSource != "" {
			sources[route.ConfigSource] = true
		}
	}
	result := make([]string, 0, len(sources))
	for source := range sources {
		result = append(result, source)
	}
	sort.Strings(result)
	return result
}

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
		if d.Scope != route.Permission || d.ConfigSource != route.ConfigSource || d.Reader != scope.Tool {
			return fmt.Errorf("route %s differs from routes.registry.json: scope %q source %q reader %q, declared scope %q source %q reader %q",
				route.ID, route.Permission, route.ConfigSource, scope.Tool, d.Scope, d.ConfigSource, d.Reader)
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

// entryFromReading converts a vendor's Reading to the host's cache entry. Windows are plan-wide: the contract
// carries no model scope yet. PoolKey and Balance have no cache field until a vendor package needs them (P2);
// Binding becomes the entry's subscription reference.
func entryFromReading(provider string, reading contract.Reading) codexbarEntry {
	entry := codexbarEntry{Provider: provider, Status: "ok", ObservedAt: reading.ObservedAt, SubscriptionRef: reading.Binding}
	if reading.Code != "" {
		entry.Status, entry.ErrorCode = "error", reading.Code
		return entry
	}
	for _, w := range reading.Windows {
		entry.Windows = append(entry.Windows, Window{
			Kind: w.Kind, UsedPercent: w.UsedPercent, WindowMinutes: w.WindowMinutes, ResetsAt: w.ResetsAt,
			ObservedAt: reading.ObservedAt, ScopeKnown: true,
		})
	}
	return entry
}
