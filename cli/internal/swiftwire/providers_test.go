// SPDX-License-Identifier: MIT
package swiftwire

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/providerdesc"
)

func TestProviderDescriptorGeneration(t *testing.T) {
	root := repoRoot(t)
	first, err := ProviderOutputs(root)
	if err != nil {
		t.Fatal(err)
	}
	second, err := ProviderOutputs(root)
	if err != nil {
		t.Fatal(err)
	}
	for path, data := range first {
		checked, err := os.ReadFile(filepath.Join(root, path))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(data, second[path]) || !bytes.Equal(data, checked) {
			t.Errorf("generated provider drift: %s", path)
		}
	}
}

func TestRejectInvalidProviderCatalogue(t *testing.T) {
	root := repoRoot(t)
	const cataloguePath = "cli/internal/providerdesc/catalogue.json"
	input, err := os.ReadFile(filepath.Join(root, cataloguePath))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, want string
		mutate     func([]providerdesc.ProviderDescriptor) []providerdesc.ProviderDescriptor
	}{
		{"duplicate provider", "invalid provider", func(providers []providerdesc.ProviderDescriptor) []providerdesc.ProviderDescriptor {
			return append(providers, providers[0])
		}},
		{"alias as provider", "invalid provider", func(providers []providerdesc.ProviderDescriptor) []providerdesc.ProviderDescriptor {
			providers[0].ID = "glm"
			return providers
		}},
		{"missing translation", "invalid provider", func(providers []providerdesc.ProviderDescriptor) []providerdesc.ProviderDescriptor {
			providers[0].ZH = ""
			return providers
		}},
		{"missing logo", "missing logo", func(providers []providerdesc.ProviderDescriptor) []providerdesc.ProviderDescriptor {
			providers[0].LogoKey = ""
			return providers
		}},
		{"unknown logo", "unknown logo", func(providers []providerdesc.ProviderDescriptor) []providerdesc.ProviderDescriptor {
			providers[0].LogoKey = "synthetic-missing"
			return providers
		}},
		{"partial capability without limitation", "invalid capability", func(providers []providerdesc.ProviderDescriptor) []providerdesc.ProviderDescriptor {
			providers[0].Capabilities["requests"] = providerdesc.Capability{Support: providerdesc.Partial}
			return providers
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var providers []providerdesc.ProviderDescriptor
			if err := json.Unmarshal(input, &providers); err != nil {
				t.Fatal(err)
			}
			mutated, err := json.Marshal(tc.mutate(providers))
			if err != nil {
				t.Fatal(err)
			}
			fixture := t.TempDir()
			for _, dir := range []string{"cli/internal/providerdesc", "cli/internal/quota"} {
				if err := os.MkdirAll(filepath.Join(fixture, dir), 0755); err != nil {
					t.Fatal(err)
				}
			}
			for _, path := range []string{"desktop", "cli/internal/quota/routes.registry.json"} {
				if err := os.Symlink(filepath.Join(root, path), filepath.Join(fixture, path)); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(filepath.Join(fixture, cataloguePath), mutated, 0644); err != nil {
				t.Fatal(err)
			}
			if _, err := ProviderOutputs(fixture); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want error containing %q", err, tc.want)
			}
		})
	}
}

// #2272: the catalogue claims for a provider only what its reader records.
func TestProviderCapabilitiesFollowReaderFacts(t *testing.T) {
	outputs, err := ProviderOutputs(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	var catalogue providerdesc.Catalogue
	if err := json.Unmarshal(outputs["schema/app-cli/provider-descriptors.json"], &catalogue); err != nil {
		t.Fatal(err)
	}
	providers := map[string]providerdesc.ProviderDescriptor{}
	for _, p := range catalogue.Providers {
		providers[p.ID] = p
	}
	partial := providerdesc.Capability{Support: providerdesc.Partial, Limitation: "recorded_fields_only"}
	unsupported := providerdesc.Capability{Support: providerdesc.Unsupported}
	keys := []string{"sessions", "projects", "titles", "generationSpeed", "endToEndTiming", "modelUsage"}
	for id, recorded := range map[string][]string{
		"claude": keys,
		"codex":  keys,
		"zai":    keys,
		// OpenCode's database records no request timing (speed/sqlite.go, dbRequest).
		"opencodego": {"sessions", "projects", "titles", "modelUsage"},
		// Antigravity gives per-conversation token sums (localusage.AntigravitySession).
		"antigravity": {"sessions", "modelUsage"},
	} {
		for _, key := range keys {
			want := unsupported
			if slices.Contains(recorded, key) {
				want = partial
			}
			if got := providers[id].Capabilities[key]; got != want {
				t.Errorf("%s %s = %+v, want %+v", id, key, got, want)
			}
		}
	}
}
