// SPDX-License-Identifier: MIT
package gen

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Invalid catalogue inputs must fail generation instead of producing a
// plausible but inconsistent provider inventory. All inputs here are static
// repository declarations with synthetic mutations.
func TestRejectInvalidProviderCatalogue(t *testing.T) {
	root, err := filepath.Abs("../../../..")
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(root, "cli/internal/providerdesc/catalogue.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, want string
		mutate     func(*inputCatalogue)
	}{
		{"duplicate provider", "duplicate provider", func(c *inputCatalogue) { c.Providers = append(c.Providers, c.Providers[0]) }},
		{"alias as provider", "noncanonical provider", func(c *inputCatalogue) { c.Providers[0].ID = "glm" }},
		{"missing translation", "incomplete message", func(c *inputCatalogue) { c.Providers[0].Name.ZH = "" }},
		{"duplicate message", "duplicate message key", func(c *inputCatalogue) { c.Providers[1].NameKey = c.Providers[0].NameKey }},
		{"missing logo", "unknown logo", func(c *inputCatalogue) { c.Providers[0].LogoKey = "synthetic-missing" }},
		{"unknown default maker", "unknown default maker", func(c *inputCatalogue) { c.Providers[0].DefaultMakers = []string{"synthetic-maker"} }},
		{"invalid capability", "invalid capability", func(c *inputCatalogue) { c.Providers[0].Capabilities["generationSpeed"] = Capability{Support: Partial} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var input inputCatalogue
			if err := json.Unmarshal(data, &input); err != nil {
				t.Fatal(err)
			}
			tc.mutate(&input)
			temp := t.TempDir()
			for _, dir := range []string{"cli/internal/providerdesc", "cli/internal/quota"} {
				if err := os.MkdirAll(filepath.Join(temp, dir), 0755); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Symlink(filepath.Join(root, "desktop"), filepath.Join(temp, "desktop")); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(filepath.Join(root, "cli/internal/quota/routes.registry.json"), filepath.Join(temp, "cli/internal/quota/routes.registry.json")); err != nil {
				t.Fatal(err)
			}
			mutated, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(temp, "cli/internal/providerdesc/catalogue.json"), mutated, 0644); err != nil {
				t.Fatal(err)
			}
			if _, err := Normalize(temp); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want %s", err, tc.want)
			}
		})
	}
}
