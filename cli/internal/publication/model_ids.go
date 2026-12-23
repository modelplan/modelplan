// SPDX-License-Identifier: MIT
package publication

import (
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// ModelIDs contains only literal IDs from a verified publication. Aliases
// belong to the harness that published them, never to a different harness.
func ModelIDs(models []digest.Model, tool string) map[string]bool {
	ids := make(map[string]bool)
	for _, model := range models {
		if model.ID != "" {
			ids[model.ID] = true
		}
		for harness, aliases := range model.HarnessIDs {
			if toolid.Canonical(harness) != toolid.Canonical(tool) {
				continue
			}
			for _, id := range aliases {
				if id != "" {
					ids[id] = true
				}
			}
		}
	}
	return ids
}

// CachedModelIDs reads only the existing verified cache. The caller's legacy
// validation remains available when the publication has not been downloaded.
func CachedModelIDs(cache, tool string) map[string]bool {
	ids, err := LoadModelIDs(cache, tool)
	if err != nil {
		return nil
	}
	return ids
}

// LoadModelIDs is CachedModelIDs for a caller that must tell "the publication does not list
// this ID" from "no publication could be read", which is an error.
func LoadModelIDs(cache, tool string) (map[string]bool, error) {
	var s *store.Store
	if cache != "" {
		s = &store.Store{Dir: cache}
	} else {
		var err error
		s, err = store.Locate()
		if err != nil {
			return nil, err
		}
	}
	d, _, err := LoadShared(s)
	if err != nil {
		return nil, err
	}
	return ModelIDs(d.Models, tool), nil
}
