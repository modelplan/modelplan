// SPDX-License-Identifier: MIT
// Package gen joins the public static metadata with the engine inventories.
// It is build tooling; production readers must never depend on this package.
package gen

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"go/format"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

//go:embed model.go
var modelSource string

var capabilityKeys = []string{
	"quotaWindows", "balance", "requests", "overage", "modelUsage", "accountingMeasure",
	"sessions", "projects", "titles", "generationSpeed", "endToEndTiming",
	"manualKeyEntry", "regions", "savedLogin", "runtime", "statusLine", "localHistory",
}

type inputProvider struct {
	ID               toolid.ID     `json:"id"`
	NameKey          MessageKey    `json:"nameKey"`
	Name             Message       `json:"name"`
	BrandKey         string        `json:"brandKey"`
	LogoKey          string        `json:"logoKey"`
	DefaultMakers    []string      `json:"defaultMakers"`
	SupportedRegions []string      `json:"supportedRegions"`
	Capabilities     CapabilitySet `json:"capabilities"`
}

type inputCatalogue struct {
	SchemaRevision int             `json:"schemaRevision"`
	Providers      []inputProvider `json:"providers"`
}

type registry struct {
	Routes []struct {
		ID           RouteID   `json:"id"`
		Reader       toolid.ID `json:"reader"`
		Scope        ScopeID   `json:"scope"`
		Adapter      string    `json:"adapter"`
		ConfigSource string    `json:"configSource"`
	} `json:"routes"`
}

func readJSON(root, name string, value any) error {
	data, err := os.ReadFile(filepath.Join(root, name))
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, value); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

// Normalize reads only checked-in declarations and compiled inventory metadata.
func Normalize(root string) (ProviderCatalogue, error) {
	var input inputCatalogue
	inputData, err := os.ReadFile(filepath.Join(root, "cli/internal/providerdesc/catalogue.json"))
	if err != nil {
		return ProviderCatalogue{}, err
	}
	decoder := json.NewDecoder(bytes.NewReader(inputData))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return ProviderCatalogue{}, fmt.Errorf("provider catalogue: %w", err)
	}
	var routes registry
	if err := readJSON(root, "cli/internal/quota/routes.registry.json", &routes); err != nil {
		return ProviderCatalogue{}, err
	}
	var livery struct{ Makers map[string]json.RawMessage }
	if err := readJSON(root, "desktop/cockpit/src/livery-shared.json", &livery); err != nil {
		return ProviderCatalogue{}, err
	}
	// Tool accents are declared in the existing generated livery table.
	liveryTS, err := os.ReadFile(filepath.Join(root, "desktop/cockpit/src/livery-table.ts"))
	if err != nil {
		return ProviderCatalogue{}, err
	}
	brandKeys := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^ ([a-z0-9]+):\{colour:`).FindAllStringSubmatch(string(liveryTS), -1) {
		brandKeys[m[1]] = true
	}

	doc := ProviderCatalogue{SchemaRevision: input.SchemaRevision, Providers: []ProviderDescriptor{}, Messages: map[MessageKey]Message{}, Routes: []RouteSpec{}, ConsentScopes: []ScopeSpec{}, HistorySources: []HistorySourceSpec{}}
	if doc.SchemaRevision != 1 {
		return doc, fmt.Errorf("unsupported catalogue revision %d", doc.SchemaRevision)
	}
	indices := map[toolid.ID]int{}
	for _, p := range input.Providers {
		if !consent.ValidTool(string(p.ID)) || toolid.Canonical(string(p.ID)) != string(p.ID) {
			return doc, fmt.Errorf("noncanonical provider %q", p.ID)
		}
		if _, exists := indices[p.ID]; exists {
			return doc, fmt.Errorf("duplicate provider %s", p.ID)
		}
		if strings.TrimSpace(string(p.NameKey)) == "" || strings.TrimSpace(p.Name.EN) == "" || strings.TrimSpace(p.Name.ZH) == "" {
			return doc, fmt.Errorf("incomplete message for %s", p.ID)
		}
		if _, exists := doc.Messages[p.NameKey]; exists {
			return doc, fmt.Errorf("duplicate message key %s", p.NameKey)
		}
		if p.BrandKey != "" && !brandKeys[p.BrandKey] {
			return doc, fmt.Errorf("unknown brand %s for %s", p.BrandKey, p.ID)
		}
		for _, maker := range p.DefaultMakers {
			if _, ok := livery.Makers[maker]; !ok {
				return doc, fmt.Errorf("unknown default maker %s", maker)
			}
		}
		if !regexp.MustCompile(`^[a-z0-9-]+$`).MatchString(p.LogoKey) {
			return doc, fmt.Errorf("invalid logo key %q", p.LogoKey)
		}
		logoExists := false
		for _, ext := range []string{".svg", ".png"} {
			if info, err := os.Stat(filepath.Join(root, "desktop/third-party/dock-resources/Resources/Marks", p.LogoKey+ext)); err == nil && info.Mode().IsRegular() {
				logoExists = true
			}
		}
		if !logoExists {
			return doc, fmt.Errorf("unknown logo %s", p.LogoKey)
		}
		caps := CapabilitySet{}
		for _, key := range capabilityKeys {
			caps[key] = Capability{Support: Unsupported}
		}
		for key, c := range p.Capabilities {
			if !slices.Contains(capabilityKeys, key) {
				return doc, fmt.Errorf("unknown capability %s", key)
			}
			if c.Support != Supported && c.Support != Partial && c.Support != Unsupported || c.Support == Partial && c.Limitation == "" {
				return doc, fmt.Errorf("invalid capability %s for %s", key, p.ID)
			}
			caps[key] = c
		}
		if (caps["manualKeyEntry"].Support == Supported) != quota.ManualKeyProvider(string(p.ID)) {
			return doc, fmt.Errorf("manual-key inventory mismatch for %s", p.ID)
		}
		if (caps["regions"].Support == Supported) != (len(p.SupportedRegions) > 0) {
			return doc, fmt.Errorf("region capability mismatch for %s", p.ID)
		}
		if !slices.Equal(p.SupportedRegions, quota.ManualKeyRegionChoices(string(p.ID))) {
			return doc, fmt.Errorf("region inventory mismatch for %s", p.ID)
		}
		indices[p.ID] = len(doc.Providers)
		doc.Messages[p.NameKey] = p.Name
		doc.Providers = append(doc.Providers, ProviderDescriptor{ID: p.ID, NameKey: p.NameKey, BrandKey: p.BrandKey, LogoKey: p.LogoKey, DefaultMakers: p.DefaultMakers, SupportedRegions: p.SupportedRegions, Aliases: []string{}, RouteIDs: []RouteID{}, ConsentScopeIDs: []ScopeID{}, HistorySources: []SourceID{}, Capabilities: caps})
	}
	for _, d := range detect.Fallback().Detectors {
		if _, ok := indices[toolid.ID(d.ProviderID)]; !ok {
			return doc, fmt.Errorf("missing detected provider %s", d.ProviderID)
		}
	}
	for alias, owner := range toolid.Aliases() {
		i, ok := indices[owner]
		if !ok || toolid.Canonical(alias) != string(owner) {
			return doc, fmt.Errorf("invalid alias %s", alias)
		}
		if alias == string(owner) {
			continue
		}
		if _, exists := indices[toolid.ID(alias)]; exists {
			return doc, fmt.Errorf("alias collides with provider %s", alias)
		}
		doc.Providers[i].Aliases = append(doc.Providers[i].Aliases, alias)
	}
	scopeIndex := map[ScopeID]consent.ScopeDefinition{}
	for _, s := range consent.Definitions() {
		id := ScopeID(s.ID)
		owner := toolid.ID(toolid.Canonical(s.Tool))
		i, ok := indices[owner]
		if !ok {
			return doc, fmt.Errorf("scope %s has unknown owner %s", id, s.Tool)
		}
		if _, exists := scopeIndex[id]; exists {
			return doc, fmt.Errorf("duplicate scope %s", id)
		}
		scopeIndex[id] = s
		policy := "not-declared"
		switch err := readers.CheckAdmission(s.ID); {
		case err == nil:
			policy = "accepted"
		case errors.Is(err, readers.ErrPolicyPending):
			policy = "pending"
		}
		doc.ConsentScopes = append(doc.ConsentScopes, ScopeSpec{ID: id, Tool: s.Tool, Class: s.Class, Route: s.Route, DefaultCheck: s.DefaultCheck, Keychain: s.Keychain, Requires: ScopeID(s.Requires), RequestPolicy: policy})
		p := &doc.Providers[i]
		p.ConsentScopeIDs = append(p.ConsentScopeIDs, id)
		switch s.Route {
		case "saved_login_api":
			p.Capabilities["savedLogin"] = Capability{Support: Supported}
		case "runtime_rpc":
			p.Capabilities["runtime"] = Capability{Support: Supported}
		}
	}
	for id, s := range scopeIndex {
		if s.Requires != "" {
			dep, ok := scopeIndex[ScopeID(s.Requires)]
			if !ok || dep.Tool != s.Tool {
				return doc, fmt.Errorf("invalid scope dependency %s -> %s", id, s.Requires)
			}
		}
	}
	routeIDs := map[RouteID]bool{}
	for _, r := range routes.Routes {
		i, ok := indices[r.Reader]
		if !ok || r.ID == "" || routeIDs[r.ID] || (r.Adapter != "" && toolid.Canonical(r.Adapter) != string(r.Reader)) {
			return doc, fmt.Errorf("invalid route %s owned by %s", r.ID, r.Reader)
		}
		def, ok := scopeIndex[r.Scope]
		if !ok || toolid.Canonical(def.Tool) != string(r.Reader) {
			return doc, fmt.Errorf("route %s has invalid scope %s", r.ID, r.Scope)
		}
		routeIDs[r.ID] = true
		required := []ScopeID{r.Scope}
		for dep := ScopeID(def.Requires); dep != ""; dep = ScopeID(scopeIndex[dep].Requires) {
			if slices.Contains(required, dep) {
				return doc, fmt.Errorf("cyclic scope dependency at %s", dep)
			}
			required = append(required, dep)
		}
		doc.Routes = append(doc.Routes, RouteSpec{ID: r.ID, Owner: r.Reader, Adapter: r.Adapter, RequiredScopes: required, ConfigSource: r.ConfigSource})
		doc.Providers[i].RouteIDs = append(doc.Providers[i].RouteIDs, r.ID)
	}
	historyIDs := map[SourceID]bool{}
	addHistory := func(source, owner, scope, inventory, binding string) error {
		i, ok := indices[toolid.ID(owner)]
		def, scopeOK := scopeIndex[ScopeID(scope)]
		id := SourceID(source)
		if !ok || !scopeOK || def.Tool != owner || historyIDs[id] {
			return fmt.Errorf("invalid history source %s (%s, %s)", source, owner, scope)
		}
		historyIDs[id] = true
		doc.HistorySources = append(doc.HistorySources, HistorySourceSpec{ID: id, Owner: toolid.ID(owner), Scope: ScopeID(scope), Inventory: inventory, BindingPolicy: binding})
		doc.Providers[i].HistorySources = append(doc.Providers[i].HistorySources, id)
		doc.Providers[i].Capabilities["localHistory"] = Capability{Support: Supported}
		return nil
	}
	for _, source := range toolid.LedgerSources() {
		if err := addHistory(source, toolid.LedgerTool(source), toolid.LocalHistoryScope(source), "session-ledger", string(speed.BindingPolicyFor(source))); err != nil {
			return doc, err
		}
	}
	for _, source := range localusage.HistoryProviders() {
		if err := addHistory(source, source, source+".local_history", "count-adapter", "none"); err != nil {
			return doc, err
		}
	}
	for i := range doc.Providers {
		p := &doc.Providers[i]
		slices.Sort(p.Aliases)
		slices.Sort(p.RouteIDs)
		slices.Sort(p.ConsentScopeIDs)
		slices.Sort(p.HistorySources)
	}
	sort.Slice(doc.Routes, func(i, j int) bool { return doc.Routes[i].ID < doc.Routes[j].ID })
	sort.Slice(doc.ConsentScopes, func(i, j int) bool { return doc.ConsentScopes[i].ID < doc.ConsentScopes[j].ID })
	sort.Slice(doc.HistorySources, func(i, j int) bool { return doc.HistorySources[i].ID < doc.HistorySources[j].ID })
	return doc, nil
}

// Generate exports the normalized JSON and its leaf Go representation.
func Generate(root string) (map[string][]byte, error) {
	doc, err := Normalize(root)
	if err != nil {
		return nil, err
	}
	data, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, err
	}
	data = append(data, '\n')
	source := strings.Replace(modelSource, "package gen", "package providerdesc", 1)
	source = strings.Replace(source, `import "github.com/modelplan/modelplan/cli/internal/toolid"`, `import ("encoding/json"; "github.com/modelplan/modelplan/cli/internal/toolid")`, 1)
	var b bytes.Buffer
	b.WriteString("// Code generated by providerdesc/gen. DO NOT EDIT.\n")
	b.WriteString(source)
	literal := strconv.Quote(string(data))
	if !bytes.ContainsRune(data, '`') {
		literal = "`" + string(data) + "`"
	}
	fmt.Fprintf(&b, "\nconst SchemaRevision = %d\n\nconst normalizedJSON = %s\n", doc.SchemaRevision, literal)
	b.WriteString(`
// JSON returns a fresh copy of the normalized static catalogue.
func JSON() []byte { return []byte(normalizedJSON) }

// Catalogue decodes a fresh typed catalogue. It contains no account observations.
func Catalogue() (ProviderCatalogue, error) {
    var doc ProviderCatalogue
    err := json.Unmarshal(JSON(), &doc)
    return doc, err
}
`)
	code, err := format.Source(b.Bytes())
	if err != nil {
		return nil, err
	}
	return map[string][]byte{"cli/internal/providerdesc/generated.go": code, "schema/app-cli/provider-descriptors.json": data}, nil
}
