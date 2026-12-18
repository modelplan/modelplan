// SPDX-License-Identifier: MIT
package gen

import "github.com/modelplan/modelplan/cli/internal/toolid"

// These types describe static catalogue metadata only. The generator copies
// these declarations verbatim to the leaf providerdesc package.
type MessageKey string
type RouteID string
type ScopeID string
type SourceID string
type CapabilityStatus string

const (
	Supported   CapabilityStatus = "supported"
	Partial     CapabilityStatus = "partial"
	Unsupported CapabilityStatus = "unsupported"
)

type Capability struct {
	Support    CapabilityStatus `json:"support"`
	Limitation string           `json:"limitation"`
}

type CapabilitySet map[string]Capability

type Message struct {
	EN string `json:"en"`
	ZH string `json:"zh"`
}

type ProviderDescriptor struct {
	SupportedRegions []string      `json:"supportedRegions"`
	ID               toolid.ID     `json:"id"`
	NameKey          MessageKey    `json:"nameKey"`
	BrandKey         string        `json:"brandKey"`
	LogoKey          string        `json:"logoKey"`
	DefaultMakers    []string      `json:"defaultMakers"`
	Aliases          []string      `json:"aliases"`
	RouteIDs         []RouteID     `json:"routeIds"`
	ConsentScopeIDs  []ScopeID     `json:"consentScopeIds"`
	HistorySources   []SourceID    `json:"historySources"`
	Capabilities     CapabilitySet `json:"capabilities"`
}

// RouteSpec inventories the declared route, without changing admission or
// deriving an attempted or successful reading route from configuration.
// RequiredScopes contains the registry scope and its compiled dependencies;
// additional runtime route requirements remain in the admission implementation.
type RouteSpec struct {
	ID             RouteID   `json:"id"`
	Owner          toolid.ID `json:"owner"`
	Adapter        string    `json:"adapter"`
	RequiredScopes []ScopeID `json:"requiredScopes"`
	ConfigSource   string    `json:"configSource"`
}

// ScopeSpec reflects compiled scope metadata. Tool retains the exact scope
// owner (including the separate OpenCode V2 seam).
type ScopeSpec struct {
	RequestPolicy string  `json:"requestPolicy"`
	ID            ScopeID `json:"id"`
	Tool          string  `json:"tool"`
	Class         string  `json:"class"`
	Route         string  `json:"route"`
	DefaultCheck  bool    `json:"defaultCheck"`
	Keychain      bool    `json:"keychain"`
	Requires      ScopeID `json:"requires"`
}

type HistorySourceSpec struct {
	ID            SourceID  `json:"id"`
	Owner         toolid.ID `json:"owner"`
	Scope         ScopeID   `json:"scope"`
	Inventory     string    `json:"inventory"`
	BindingPolicy string    `json:"bindingPolicy"`
}

type ProviderCatalogue struct {
	SchemaRevision int                    `json:"schemaRevision"`
	Providers      []ProviderDescriptor   `json:"providers"`
	Messages       map[MessageKey]Message `json:"messages"`
	Routes         []RouteSpec            `json:"routes"`
	ConsentScopes  []ScopeSpec            `json:"consentScopes"`
	HistorySources []HistorySourceSpec    `json:"historySources"`
}
