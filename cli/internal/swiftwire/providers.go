// SPDX-License-Identifier: MIT
package swiftwire

import (
	"encoding/json"
	"fmt"
	"go/format"
	"os"
	"path/filepath"
	"slices"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// readerFacts: what each reader records besides per-model token use, by the source name it stores or counts under.
// A ledger source must be listed, so a new reader states its own facts instead of taking another's.
var readerFacts = map[string][]string{
	toolid.ClaudeCodeSource: {"sessions", "projects", "titles", "generationSpeed", "endToEndTiming"},
	toolid.Codex:            {"sessions", "projects", "titles", "generationSpeed", "endToEndTiming"},
	// OpenCode's database records no request timing (speed/sqlite.go, dbRequest).
	toolid.OpenCodeSource: {"sessions", "projects", "titles"},
	toolid.ZCodeSource:    {"sessions", "projects", "titles", "generationSpeed", "endToEndTiming"},
	// Per-conversation token sums only (localusage.AntigravitySession): no project, title or timing.
	"antigravity": {"sessions"},
}

// ProviderOutputs joins static declarations only. No runtime reads or admission decisions.
func ProviderOutputs(root string) (map[string][]byte, error) {
	var catalogue providerdesc.Catalogue
	catalogue.SchemaRevision = 1
	read := func(path string, dst any) error {
		data, err := os.ReadFile(filepath.Join(root, path))
		if err != nil {
			return err
		}
		return json.Unmarshal(data, dst)
	}
	if err := read("cli/internal/providerdesc/catalogue.json", &catalogue.Providers); err != nil {
		return nil, err
	}
	index := map[string]*providerdesc.ProviderDescriptor{}
	for i := range catalogue.Providers {
		p := &catalogue.Providers[i]
		if p.ID == "" || toolid.Canonical(p.ID) != p.ID || index[p.ID] != nil || p.EN == "" || p.ZH == "" {
			return nil, fmt.Errorf("invalid provider %q", p.ID)
		}
		index[p.ID] = p
		// logoKey is the one mark table every surface reads, so each provider names a mark file (#2987).
		if p.LogoKey == "" {
			return nil, fmt.Errorf("missing logo for %s", p.ID)
		}
		marks := filepath.Join(root, "desktop/third-party/dock-resources/Resources/Marks")
		if _, err := os.Stat(filepath.Join(marks, p.LogoKey+".svg")); err != nil {
			if _, raster := os.Stat(filepath.Join(marks, p.LogoKey+".png")); raster != nil {
				return nil, fmt.Errorf("unknown logo %s: %w", p.LogoKey, err)
			}
		}
		regions, keyVariable, _ := quota.NativeReader(p.ID)
		p.Regions, p.KeyVariable = append([]string{}, regions...), keyVariable
		p.Aliases = toolid.Aliases(p.ID)
		p.HistorySources = []string{}
		p.CountSources = []string{}
		p.ConsentScopes = []string{}
		p.RouteIDs = []string{}
		if p.Capabilities == nil {
			p.Capabilities = map[string]providerdesc.Capability{}
		}
		for _, key := range []string{"quotaWindows", "balance", "requests", "overage", "modelUsage", "sessions", "projects", "titles", "generationSpeed", "endToEndTiming", "manualKey", "regions", "savedLogin", "runtime", "statusLine", "localHistory"} {
			if _, exists := p.Capabilities[key]; !exists {
				p.Capabilities[key] = providerdesc.Capability{Support: providerdesc.Unsupported}
			}
		}
	}
	for _, p := range catalogue.Providers {
		for alias, name := range p.DisplayAliases {
			if !slices.Contains(p.Aliases, alias) || name == "" {
				return nil, fmt.Errorf("invalid display alias %s/%s", p.ID, alias)
			}
		}
		if p.ReadDisclosure != nil && (p.ReadDisclosure.EN == "" || p.ReadDisclosure.ZH == "") || p.FirstRunDisclosure != nil && (p.FirstRunDisclosure.EN == "" || p.FirstRunDisclosure.ZH == "") {
			return nil, fmt.Errorf("incomplete disclosure %s", p.ID)
		}
		if n := p.Native; n != nil {
			for _, text := range []*providerdesc.LocalizedText{n.RuntimeSource, n.FirstRunRuntimeSource, n.SavedLoginSource, n.MissingKey, n.UnsupportedLogin} {
				if text != nil && (text.EN == "" || text.ZH == "") {
					return nil, fmt.Errorf("incomplete native presentation %s", p.ID)
				}
			}
		}
	}
	set := func(p *providerdesc.ProviderDescriptor, key string, support providerdesc.Support, limitation string) {
		p.Capabilities[key] = providerdesc.Capability{Support: support, Limitation: limitation}
	}
	for _, source := range toolid.LedgerSources() {
		p := index[toolid.LedgerTool(source)]
		if p == nil {
			return nil, fmt.Errorf("unknown ledger owner %s", source)
		}
		p.HistorySources = append(p.HistorySources, source)
		facts, ok := readerFacts[source]
		if !ok {
			return nil, fmt.Errorf("missing reader facts for %s", source)
		}
		for _, key := range append([]string{"modelUsage"}, facts...) {
			set(p, key, providerdesc.Partial, "recorded_fields_only")
		}
	}
	for _, source := range localusage.HistoryProviders() {
		p := index[toolid.Canonical(source)]
		if p == nil {
			return nil, fmt.Errorf("unknown count source %s", source)
		}
		p.CountSources = append(p.CountSources, source)
		for _, key := range append([]string{"modelUsage"}, readerFacts[source]...) {
			set(p, key, providerdesc.Partial, "recorded_fields_only")
		}
	}
	scopes := map[string]providerdesc.Scope{}
	for _, d := range consent.Definitions() {
		p := index[toolid.Canonical(d.Tool)]
		if p == nil {
			return nil, fmt.Errorf("unknown scope owner %s", d.ID)
		}
		scope := providerdesc.Scope{ID: d.ID, Owner: p.ID, Class: d.Class, Route: d.Route, DefaultCheck: d.DefaultCheck, ConditionalKeychain: d.Keychain, Requires: d.Requires}
		// Settings choices are separate from the engine's default admission policy.
		scope.ExternalKeyStore = d.ID == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
		scope.IndependentHistory = d.ID == consent.ScopeAntigravityLocalHistory
		scope.SeparateOptIn = scope.ExternalKeyStore || d.ID == consent.ScopeGeminiAccountUsageTokenRefresh ||
			d.ID == consent.ScopeZaiAccountUsageSavedLogin || d.ID == consent.ScopeCodexAccountUsageSavedLogin
		if _, dup := scopes[d.ID]; dup {
			return nil, fmt.Errorf("duplicate scope %s", d.ID)
		}
		scopes[d.ID] = scope
		catalogue.Scopes = append(catalogue.Scopes, scope)
		p.ConsentScopes = append(p.ConsentScopes, d.ID)
		switch d.Route {
		case "local_log":
			set(p, "localHistory", providerdesc.Partial, "source_specific_fields")
		case "runtime_rpc":
			set(p, "runtime", providerdesc.Supported, "")
		case "saved_login_api":
			set(p, "savedLogin", providerdesc.Supported, "")
		case "api_key_api":
			set(p, "manualKey", providerdesc.Partial, "configured_key_sources")
		}
	}
	for _, s := range catalogue.Scopes {
		if s.Requires != "" && scopes[s.Requires].Owner != s.Owner {
			return nil, fmt.Errorf("invalid dependency %s", s.ID)
		}
	}
	var registry struct {
		Routes []struct{ ID, Reader, Adapter, Scope, ConfigSource string }
	}
	if err := read("cli/internal/quota/routes.registry.json", &registry); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, r := range registry.Routes {
		p := index[r.Reader]
		if p == nil || scopes[r.Scope].Owner != r.Reader || seen[r.ID] || r.ID == "" {
			return nil, fmt.Errorf("invalid route %s", r.ID)
		}
		seen[r.ID] = true
		p.RouteIDs = append(p.RouteIDs, r.ID)
		catalogue.Routes = append(catalogue.Routes, providerdesc.Route{ID: r.ID, Owner: r.Reader, Adapter: r.Adapter, Scope: r.Scope, ConfigSource: r.ConfigSource})
		if r.Reader == "deepseek" {
			set(p, "balance", providerdesc.Supported, "")
		} else if r.Scope != consent.ScopeAntigravityLocalHistory {
			set(p, "quotaWindows", providerdesc.Supported, "")
		}
	}
	for _, p := range catalogue.Providers {
		if len(p.Regions) > 0 {
			index[p.ID].Capabilities["regions"] = providerdesc.Capability{Support: providerdesc.Supported}
		}
		for key, cap := range p.Capabilities {
			if cap.Support != providerdesc.Supported && cap.Support != providerdesc.Partial && cap.Support != providerdesc.Unsupported || cap.Support == providerdesc.Partial && cap.Limitation == "" {
				return nil, fmt.Errorf("invalid capability %s/%s", p.ID, key)
			}
		}
		if len(p.ConsentScopes) == 0 {
			return nil, fmt.Errorf("missing scopes for %s", p.ID)
		}
		slices.Sort(p.RouteIDs)
	}
	data, err := json.MarshalIndent(catalogue, "", "  ")
	if err != nil {
		return nil, err
	}
	data = append(data, '\n')
	goSource, err := format.Source([]byte("// SPDX-License-Identifier: MIT\n// Code generated by swiftwire. DO NOT EDIT.\npackage providerdesc\n\nimport \"encoding/json\"\n\n// All returns the static catalogue as a fresh value.\nfunc All() Catalogue {\n var c Catalogue\n if err := json.Unmarshal([]byte(catalogueJSON), &c); err != nil { panic(err) }; return c\n}\nconst catalogueJSON = `" + string(data) + "`\n"))
	if err != nil {
		return nil, err
	}
	swift := `// SPDX-License-Identifier: MIT
// Generated by swiftwire. DO NOT EDIT.
import Foundation

public struct StaticProviderCapability: Codable, Sendable {
    public enum Support: String, Codable, Sendable {
        case supported, partial, unsupported
    }
    public let support: Support
    public let limitation: String?
}

public struct StaticProviderText: Codable, Sendable {
    public let en, zh: String
}

public struct StaticNativePresentation: Codable, Sendable {
    public let readerName, scopeTitle, subscriptionTitle, appName, installURL, helpURL, cliName, historyPath: String?
    public let peakSchedule: Bool?
    public let runtimeSource, savedLoginSource, missingKey, unsupportedLogin: StaticProviderText?
    public let firstRunRuntimeSource: StaticProviderText?
}

public struct StaticProviderDescriptor: Codable, Sendable {
    public let native: StaticNativePresentation?
    public let sessionDisplay, firstRunTitle: Bool
    public let displayAliases: [String: String]?
    public let readDisclosure, firstRunDisclosure: StaticProviderText?
    public let id, en, zh, brandKey, logoKey: String
    public let keyVariable: String?
    public let defaultMakers, aliases, historySources, countSources, consentScopes, routeIds, regions: [String]
    public let capabilities: [String: StaticProviderCapability]
}

public struct StaticProviderScope: Codable, Sendable {
    public let separateOptIn, independentHistory, externalKeyStore: Bool?
    public let id, owner, className, route, requires: String
    public let defaultCheck, conditionalKeychain: Bool
    enum CodingKeys: String, CodingKey {
        case id, owner, route, requires, defaultCheck, conditionalKeychain
        case separateOptIn, independentHistory, externalKeyStore
        case className = "class"
    }
}

public struct StaticProviderRoute: Codable, Sendable {
    public let id, owner, adapter, scope, configSource: String
}

public struct StaticProviderCatalogue: Codable, Sendable {
    public let schemaRevision: Int
    public let providers: [StaticProviderDescriptor]
    public let scopes: [StaticProviderScope]
    public let routes: [StaticProviderRoute]

    public func provider(id: String) -> StaticProviderDescriptor? {
        providers.first { $0.id == id }
    }

    public func provider(idOrAlias: String) -> StaticProviderDescriptor? {
        providers.first { $0.id == idOrAlias || $0.aliases.contains(idOrAlias) }
    }

    public func keychainScope(for tool: String) -> StaticProviderScope? {
        guard let owner = provider(idOrAlias: tool)?.id else { return nil }
        return scopes.first { $0.owner == owner && $0.conditionalKeychain &&
            ($0.owner == tool || $0.separateOptIn == true) }
    }
}

public enum GeneratedProviders {
    public static let catalogue = try! JSONDecoder().decode(StaticProviderCatalogue.self, from: Data(json.utf8))
    public static let json = #"""
` + string(data) + `"""#
}
`

	return map[string][]byte{
		"cli/internal/providerdesc/generated.go":                                     goSource,
		"schema/app-cli/provider-descriptors.json":                                   data,
		"clients/swift/ModelPlanWire/Sources/ModelPlanWire/GeneratedProviders.swift": []byte(swift),
	}, nil
}
