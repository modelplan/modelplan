// SPDX-License-Identifier: MIT
// Package provider describes the engine's provider inventory for display clients.
package provider

import (
	"slices"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type Descriptor struct {
	toolid.Descriptor
	LocalHistorySources []string `json:"localHistorySources"`
	ConsentScopes       []string `json:"consentScopes"`
	ConfigSources       []string `json:"configSources"`
	Quota               bool     `json:"quota"`
	Usage               bool     `json:"usage"`
	Sessions            bool     `json:"sessions"`
	Projects            bool     `json:"projects"`
	Speed               bool     `json:"speed"`
	Title               bool     `json:"title"`
}

// Descriptors combines the provider catalogue with the engine's existing
// consent and route authorities. Capabilities describe implemented paths,
// not grants or evidence of a current reading.
func Descriptors() []Descriptor {
	var out []Descriptor
	countSources := localusage.HistoryProviders()
	for _, d := range toolid.Descriptors() {
		p := Descriptor{Descriptor: d, ConsentScopes: []string{}, ConfigSources: quota.ProviderConfigSources(d.ID)}
		p.LocalHistorySources = slices.Clone(d.HistorySources)
		if slices.Contains(countSources, d.ID) {
			p.LocalHistorySources = append(p.LocalHistorySources, d.ID)
		}
		for _, scope := range consent.Definitions() {
			if scope.Tool != d.ID {
				continue
			}
			p.ConsentScopes = append(p.ConsentScopes, scope.ID)
			if scope.Route == "local_log" {
				p.Usage = true
			} else {
				p.Quota = true
			}
		}
		p.Sessions = len(d.HistorySources) > 0
		p.Projects, p.Speed, p.Title = p.Sessions, p.Sessions, p.Sessions
		out = append(out, p)
	}
	return out
}
