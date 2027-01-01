// SPDX-License-Identifier: MIT
package providerdesc_test

import (
	"bytes"
	"encoding/json"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestProviderDescriptorInventory(t *testing.T) {
	data, err := os.ReadFile("../../../schema/app-cli/provider-descriptors.json")
	if err != nil {
		t.Fatal(err)
	}
	actual, err := json.MarshalIndent(providerdesc.All(), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(append(actual, '\n'), data) {
		t.Fatal("generated Go catalogue differs from shared artifact")
	}
	var doc providerdesc.Catalogue
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatal(err)
	}
	scopes, sources := map[string]string{}, map[string]string{}
	countSources, routeOwners := map[string]string{}, map[string]string{}
	ids := map[string]bool{}
	for _, p := range doc.Providers {
		if ids[p.ID] || toolid.Canonical(p.ID) != p.ID {
			t.Fatalf("invalid provider %s", p.ID)
		}
		ids[p.ID] = true
		if !slices.Equal(p.Aliases, toolid.Aliases(p.ID)) {
			t.Errorf("alias inventory drift for %s", p.ID)
		}
		for _, a := range p.Aliases {
			if toolid.Canonical(a) != p.ID {
				t.Errorf("alias %s", a)
			}
		}
		for _, s := range p.ConsentScopes {
			if scopes[s] != "" {
				t.Errorf("duplicate scope %s", s)
			}
			scopes[s] = p.ID
		}
		for _, s := range p.HistorySources {
			if sources[s] != "" {
				t.Errorf("duplicate source %s", s)
			}
			sources[s] = p.ID
		}
		for _, source := range p.CountSources {
			if countSources[source] != "" {
				t.Errorf("duplicate count source %s", source)
			}
			countSources[source] = p.ID
		}
		for _, route := range p.RouteIDs {
			if routeOwners[route] != "" {
				t.Errorf("duplicate provider route %s", route)
			}
			routeOwners[route] = p.ID
		}
		if p.ID == "deepseek" && (p.Capabilities["balance"].Support != providerdesc.Supported ||
			p.Capabilities["quotaWindows"].Support != providerdesc.Unsupported) {
			t.Error("DeepSeek should declare a balance and no quota windows")
		}
	}
	scopeFacts := map[string]providerdesc.Scope{}
	for _, s := range doc.Scopes {
		scopeFacts[s.ID] = s
	}
	for _, s := range consent.Definitions() {
		fact := scopeFacts[s.ID]
		if fact.Class != s.Class || fact.Route != s.Route || fact.Requires != s.Requires || fact.DefaultCheck != s.DefaultCheck || fact.ConditionalKeychain != s.Keychain {
			t.Errorf("scope metadata drift %s", s.ID)
		}
		if scopes[s.ID] != toolid.Canonical(s.Tool) {
			t.Errorf("missing or misowned scope %s", s.ID)
		}
	}
	for _, s := range toolid.LedgerSources() {
		if sources[s] != toolid.LedgerTool(s) {
			t.Errorf("missing or misowned ledger %s", s)
		}
	}
	countProviders := localusage.HistoryProviders()
	if len(countSources) != len(countProviders) {
		t.Error("count source inventory size drift")
	}
	for _, source := range countProviders {
		if countSources[source] != toolid.Canonical(source) {
			t.Errorf("missing or misowned count source %s", source)
		}
	}
	registryData, err := os.ReadFile("../quota/routes.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry struct {
		Routes []struct{ ID, Reader, Adapter, Scope, ConfigSource string }
	}
	if err := json.Unmarshal(registryData, &registry); err != nil {
		t.Fatal(err)
	}
	routes := map[string]providerdesc.Route{}
	for _, r := range doc.Routes {
		routes[r.ID] = r
	}
	if len(routes) != len(registry.Routes) || len(routeOwners) != len(registry.Routes) {
		t.Fatal("route count drift")
	}
	for _, r := range registry.Routes {
		want := providerdesc.Route{ID: r.ID, Owner: r.Reader, Adapter: r.Adapter, Scope: r.Scope, ConfigSource: r.ConfigSource}
		if routes[r.ID] != want || routeOwners[r.ID] != r.Reader || scopes[r.Scope] != r.Reader {
			t.Errorf("route metadata drift %s", r.ID)
		}
	}
}

// Keep the expected copy independent of the generator. The native tests check
// that each surface actually uses these names and its own alias policy.
func TestProviderPresentationNames(t *testing.T) {
	type names struct {
		heading, app, subscription, reader string
	}
	want := map[string]names{
		"claude":      {"Claude Code", "Claude", "Claude Code", "Claude"},
		"codex":       {"Codex", "Codex", "Codex", "Codex"},
		"cursor":      {"Cursor", "Cursor", "Cursor", "Cursor"},
		"copilot":     {"GitHub Copilot", "", "GitHub Copilot", "Copilot"},
		"gemini":      {"Gemini", "Gemini", "Gemini CLI", "Gemini"},
		"grok":        {"Grok Build", "Grok", "Grok", "Grok"},
		"kimi":        {"Kimi", "Kimi", "Kimi", "Kimi"},
		"zai":         {"ZCode", "ZCode", "ZCode", "Z.ai"},
		"qwen":        {"Qwen", "", "Qwen", "Qwen"},
		"opencodego":  {"OpenCode Go", "OpenCode", "OpenCode Go", "OpenCode"},
		"kiro":        {"Kiro", "", "Kiro", "Kiro"},
		"amp":         {"Amp", "", "amp", "Amp"},
		"droid":       {"Droid", "", "droid", ""},
		"antigravity": {"Antigravity", "Antigravity", "Antigravity", "Antigravity"},
		"minimax":     {"MiniMax", "", "MiniMax", "MiniMax"},
		"deepseek":    {"DeepSeek API", "", "DeepSeek", ""},
	}
	providers := providerdesc.All().Providers
	if len(providers) != len(want) {
		t.Fatalf("got %d providers, want %d", len(providers), len(want))
	}
	for _, p := range providers {
		native := p.Native
		if native == nil {
			native = &providerdesc.NativePresentation{}
		}
		got := names{native.ScopeTitle, native.AppName, native.SubscriptionTitle, native.ReaderName}
		if got.heading == "" {
			got.heading = p.EN
		}
		if got.subscription == "" {
			got.subscription = p.EN
		}
		if got != want[p.ID] {
			t.Errorf("%s: got %+v, want %+v", p.ID, got, want[p.ID])
		}
		// Only OpenCode has a display alias for both Settings surfaces.
		for alias, label := range p.DisplayAliases {
			if p.ID != "opencodego" || alias != "opencode" || label != "OpenCode" {
				t.Errorf("%s: unexpected display alias %q = %q", p.ID, alias, label)
			}
		}
		if p.ID == "opencodego" && (!slices.Contains(p.Aliases, "opencode") || p.DisplayAliases["opencode"] != "OpenCode") {
			t.Error("OpenCode display alias missing")
		}
	}
}

func TestProviderDescriptorRowTitles(t *testing.T) {
	providers := providerdesc.All().Providers
	input := rows.Input{Now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	for _, provider := range providers {
		input.Catalogue = append(input.Catalogue, rows.CatalogueEntry{
			ToolID: provider.ID, Detected: true, ReaderExists: true,
		})
	}
	projection := rows.Build(input)
	if len(projection.Rows) != len(providers) {
		t.Fatalf("got %d rows for %d providers", len(projection.Rows), len(providers))
	}
	for i, row := range projection.Rows {
		provider := providers[i]
		if row.ID != provider.ID || row.Name.EN != provider.EN || row.Name.ZH != provider.ZH {
			t.Errorf("row %d: got %s (%+v), want %s (%s, %s)", i, row.ID, row.Name, provider.ID, provider.EN, provider.ZH)
		}
	}
}
