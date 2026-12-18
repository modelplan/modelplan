// SPDX-License-Identifier: MIT
package providerdesc_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/providerdesc/gen"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

const root = "../../.."

func read(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestProviderDescriptorInventory(t *testing.T) {
	doc, err := providerdesc.Catalogue()
	if err != nil {
		t.Fatal(err)
	}
	if doc.SchemaRevision != providerdesc.SchemaRevision {
		t.Fatalf("schema revision = %d", doc.SchemaRevision)
	}
	providers := map[toolid.ID]providerdesc.ProviderDescriptor{}
	aliases := map[string]toolid.ID{}
	scopes := map[providerdesc.ScopeID]toolid.ID{}
	routes := map[providerdesc.RouteID]toolid.ID{}
	history := map[providerdesc.SourceID]toolid.ID{}
	input := rows.Input{Now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	for _, p := range doc.Providers {
		if _, dup := providers[p.ID]; dup || toolid.Canonical(string(p.ID)) != string(p.ID) {
			t.Fatalf("duplicate or noncanonical provider %s", p.ID)
		}
		providers[p.ID] = p
		input.Catalogue = append(input.Catalogue, rows.CatalogueEntry{ToolID: string(p.ID), Detected: true, ReaderExists: true})
		for _, alias := range p.Aliases {
			if _, dup := aliases[alias]; dup {
				t.Fatalf("duplicate alias %s", alias)
			}
			aliases[alias] = p.ID
		}
		for _, scope := range p.ConsentScopeIDs {
			if _, dup := scopes[scope]; dup {
				t.Fatalf("duplicate scope %s", scope)
			}
			scopes[scope] = p.ID
		}
		for _, route := range p.RouteIDs {
			if _, dup := routes[route]; dup {
				t.Fatalf("duplicate route %s", route)
			}
			routes[route] = p.ID
		}
		for _, source := range p.HistorySources {
			if _, dup := history[source]; dup {
				t.Fatalf("duplicate history source %s", source)
			}
			history[source] = p.ID
		}
		if (p.Capabilities["manualKeyEntry"].Support == providerdesc.Supported) != quota.ManualKeyProvider(string(p.ID)) {
			t.Errorf("manual-key capability mismatch: %s", p.ID)
		}
		if !slices.Equal(p.SupportedRegions, quota.ManualKeyRegionChoices(string(p.ID))) {
			t.Errorf("region mismatch: %s", p.ID)
		}
		if (p.Capabilities["localHistory"].Support == providerdesc.Supported) != (len(p.HistorySources) > 0) {
			t.Errorf("history capability mismatch: %s", p.ID)
		}
		if p.Capabilities["sessions"].Support != providerdesc.Unsupported && toolid.LedgerSource(string(p.ID)) == "" {
			t.Errorf("sessions without ledger: %s", p.ID)
		}
		for _, key := range []string{"quotaWindows", "balance", "requests", "overage", "modelUsage", "accountingMeasure", "sessions", "projects", "titles", "generationSpeed", "endToEndTiming", "manualKeyEntry", "regions", "savedLogin", "runtime", "statusLine", "localHistory"} {
			if _, exists := p.Capabilities[key]; !exists {
				t.Errorf("missing capability %s/%s", p.ID, key)
			}
		}
		for key, cap := range p.Capabilities {
			if cap.Support != providerdesc.Supported && cap.Support != providerdesc.Partial && cap.Support != providerdesc.Unsupported || cap.Support == providerdesc.Partial && cap.Limitation == "" {
				t.Errorf("invalid support %s/%s", p.ID, key)
			}
		}
	}
	// The production OpenCode parser has no recorded timing, and DeepSeek
	// supplies a money balance without a quota window.
	if providers["opencodego"].Capabilities["generationSpeed"].Support != providerdesc.Unsupported || providers["opencodego"].Capabilities["endToEndTiming"].Support != providerdesc.Unsupported {
		t.Fatal("OpenCode timing is not supported")
	}
	if providers["deepseek"].Capabilities["quotaWindows"].Support != providerdesc.Unsupported || providers["deepseek"].Capabilities["balance"].Support != providerdesc.Supported {
		t.Fatal("DeepSeek is a balance-only reader")
	}
	// Compare the existing production row projection using synthetic detection
	// inputs. P1 does not move the existing display table or alter this path.
	projection := rows.Build(input)
	if len(projection.Rows) != len(doc.Providers) {
		t.Fatalf("display inventory rows=%d providers=%d", len(projection.Rows), len(doc.Providers))
	}
	for i, row := range projection.Rows {
		p := doc.Providers[i]
		msg := doc.Messages[p.NameKey]
		if row.ID != string(p.ID) || row.Name.EN != msg.EN || row.Name.ZH != msg.ZH {
			t.Errorf("row title/order differs for %s: %+v", p.ID, row.Name)
		}
	}
	for _, d := range detect.Fallback().Detectors {
		if _, ok := providers[toolid.ID(d.ProviderID)]; !ok {
			t.Errorf("missing detected provider %s", d.ProviderID)
		}
	}
	expectedAliases := toolid.Aliases()
	for alias, owner := range expectedAliases {
		if alias == string(owner) {
			delete(expectedAliases, alias)
		}
	}
	if !reflect.DeepEqual(aliases, expectedAliases) {
		t.Errorf("alias inventory differs: got %v, want %v", aliases, expectedAliases)
	}
	// Every compiled scope retains its exact ID and metadata. In particular,
	// the OpenCode V2 scope stays distinct even though the tool has an alias.
	scopeSpecs := map[providerdesc.ScopeID]providerdesc.ScopeSpec{}
	for _, s := range doc.ConsentScopes {
		scopeSpecs[s.ID] = s
	}
	for _, s := range consent.Definitions() {
		id := providerdesc.ScopeID(s.ID)
		actual, ok := scopeSpecs[id]
		if !ok || scopes[id] != toolid.ID(toolid.Canonical(s.Tool)) || actual.Tool != s.Tool || actual.Class != s.Class || actual.Route != s.Route || actual.DefaultCheck != s.DefaultCheck || actual.Keychain != s.Keychain || string(actual.Requires) != s.Requires {
			t.Errorf("scope inventory mismatch: %s", id)
		}
	}
	if len(scopeSpecs) != len(consent.Definitions()) || len(scopes) != len(scopeSpecs) {
		t.Fatal("unexpected scope inventory entries")
	}
	// Compare every registry ID and declared owner, without assuming a route
	// name has the same prefix as its owner (zcode.* deliberately belongs to zai).
	var registry struct {
		Routes []struct {
			ID                    providerdesc.RouteID
			Reader                toolid.ID
			Scope                 providerdesc.ScopeID
			Adapter, ConfigSource string
		}
	}
	if err := json.Unmarshal(read(t, "cli/internal/quota/routes.registry.json"), &registry); err != nil {
		t.Fatal(err)
	}
	routeSpecs := map[providerdesc.RouteID]providerdesc.RouteSpec{}
	for _, r := range doc.Routes {
		routeSpecs[r.ID] = r
	}
	for _, r := range registry.Routes {
		actual, ok := routeSpecs[r.ID]
		if !ok || routes[r.ID] != r.Reader || actual.Owner != r.Reader || actual.Adapter != r.Adapter || actual.ConfigSource != r.ConfigSource || !slices.Contains(actual.RequiredScopes, r.Scope) {
			t.Errorf("route inventory mismatch: %s", r.ID)
		}
		for _, scope := range actual.RequiredScopes {
			if scopes[scope] != r.Reader {
				t.Errorf("route %s refers to unrelated scope %s", r.ID, scope)
			}
		}
	}
	if len(routes) != len(registry.Routes) || len(routeSpecs) != len(routes) {
		t.Fatal("unexpected route inventory entries")
	}
	historySpecs := map[providerdesc.SourceID]providerdesc.HistorySourceSpec{}
	for _, s := range doc.HistorySources {
		historySpecs[s.ID] = s
	}
	for _, source := range toolid.LedgerSources() {
		id := providerdesc.SourceID(source)
		actual := historySpecs[id]
		if history[id] != toolid.ID(toolid.LedgerTool(source)) || string(actual.Scope) != toolid.LocalHistoryScope(source) || actual.BindingPolicy != string(speed.BindingPolicyFor(source)) || actual.Inventory != "session-ledger" {
			t.Errorf("ledger inventory mismatch: %s", source)
		}
	}
	for _, source := range localusage.HistoryProviders() {
		id := providerdesc.SourceID(source)
		actual := historySpecs[id]
		if history[id] != toolid.ID(source) || string(actual.Scope) != source+".local_history" || actual.Inventory != "count-adapter" {
			t.Errorf("count adapter inventory mismatch: %s", source)
		}
	}
	if len(historySpecs) != len(toolid.LedgerSources())+len(localusage.HistoryProviders()) || len(history) != len(historySpecs) {
		t.Fatal("unexpected history inventory entries")
	}
}

func TestProviderDescriptorGeneration(t *testing.T) {
	first, err := gen.Generate(root)
	if err != nil {
		t.Fatal(err)
	}
	second, err := gen.Generate(root)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(first, second) {
		t.Fatal("generation is nondeterministic")
	}
	for path, want := range first {
		if !bytes.Equal(read(t, path), want) {
			t.Errorf("generated drift: %s", path)
		}
	}
	data := first["schema/app-cli/provider-descriptors.json"]
	if !bytes.Equal(providerdesc.JSON(), data) {
		t.Fatal("generated Go catalogue differs from JSON")
	}
	swift, err := gen.Swift(data)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(read(t, "clients/swift/ModelPlanWire/Sources/ModelPlanWire/GeneratedProviders.swift"), swift) {
		t.Fatal("generated Swift catalogue drift")
	}
	// Decode the exact payload in each client export without requiring a Mac.
	// The client tests also compare the typed values in their actual runtimes.
	_, swiftPayload, ok := strings.Cut(string(swift), "let json = #\"\"\"\n")
	if !ok {
		t.Fatal("Swift catalogue payload missing")
	}
	swiftPayload, _, ok = strings.Cut(swiftPayload, "\"\"\"#")
	if !ok || swiftPayload != string(data) {
		t.Fatal("Swift catalogue payload differs")
	}
	ts := string(read(t, "desktop/cockpit/generated/providers.ts"))
	_, payload, ok := strings.Cut(ts, "export const providerCatalogue = ")
	if !ok {
		t.Fatal("TS catalogue payload missing")
	}
	payload, _, ok = strings.Cut(payload, " as const;")
	if !ok {
		t.Fatal("TS catalogue terminator missing")
	}
	var expected, actual any
	if err := json.Unmarshal(data, &expected); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(payload), &actual); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(expected, actual) {
		t.Fatal("TS catalogue payload differs")
	}
}
