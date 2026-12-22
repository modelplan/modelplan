// SPDX-License-Identifier: MIT
// Command provider-inventory emits the engine's provider IDs for the literal lint.
package main

import (
	"encoding/json"
	"os"
	"slices"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func main() {
	ids := map[string]bool{}
	for _, scope := range consent.Definitions() {
		ids[scope.Tool] = true
	}
	for _, entry := range detect.Fallback().Detectors {
		ids[entry.ProviderID] = true
	}
	for _, source := range toolid.AliasSources() {
		ids[source] = true
		ids[toolid.Canonical(source)] = true
	}
	var inventory []string
	for id := range ids {
		inventory = append(inventory, id)
	}
	slices.Sort(inventory)
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(inventory); err != nil {
		panic(err)
	}
}
