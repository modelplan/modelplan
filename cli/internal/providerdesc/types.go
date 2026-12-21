// SPDX-License-Identifier: MIT
// Package providerdesc contains static presentation metadata generated from the engine inventories.
package providerdesc

type Support string

const (
	Supported   Support = "supported"
	Partial     Support = "partial"
	Unsupported Support = "unsupported"
)

type Capability struct {
	Support    Support `json:"support"`
	Limitation string  `json:"limitation,omitempty"`
}

// Presence describes the provisional command and path checks, in detector order.
type Presence struct {
	Order    int      `json:"order"`
	Commands []string `json:"commands"`
	Paths    []string `json:"paths"`
}
type LocalizedText struct {
	EN string `json:"en"`
	ZH string `json:"zh"`
}

type ProviderDescriptor struct {
	SessionDisplay     bool                  `json:"sessionDisplay"`
	FirstRunTitle      bool                  `json:"firstRunTitle"`
	DisplayAliases     map[string]string     `json:"displayAliases,omitempty"`
	FirstRunPresence   *Presence             `json:"firstRunPresence,omitempty"`
	FirstRunDisclosure *LocalizedText        `json:"firstRunDisclosure,omitempty"`
	ReadDisclosure     *LocalizedText        `json:"readDisclosure,omitempty"`
	Regions            []string              `json:"regions"`
	ID                 string                `json:"id"`
	EN                 string                `json:"en"`
	ZH                 string                `json:"zh"`
	BrandKey           string                `json:"brandKey"`
	LogoKey            string                `json:"logoKey"`
	DefaultMakers      []string              `json:"defaultMakers"`
	Aliases            []string              `json:"aliases"`
	HistorySources     []string              `json:"historySources"`
	CountSources       []string              `json:"countSources"`
	ConsentScopes      []string              `json:"consentScopes"`
	RouteIDs           []string              `json:"routeIds"`
	Capabilities       map[string]Capability `json:"capabilities"`
}

type Scope struct {
	ID                  string `json:"id"`
	Owner               string `json:"owner"`
	Class               string `json:"class"`
	Route               string `json:"route"`
	DefaultCheck        bool   `json:"defaultCheck"`
	ConditionalKeychain bool   `json:"conditionalKeychain"`
	Requires            string `json:"requires"`
}

type Route struct {
	ID           string `json:"id"`
	Owner        string `json:"owner"`
	Adapter      string `json:"adapter"`
	Scope        string `json:"scope"`
	ConfigSource string `json:"configSource"`
}

type Catalogue struct {
	SchemaRevision int                  `json:"schemaRevision"`
	Providers      []ProviderDescriptor `json:"providers"`
	Scopes         []Scope              `json:"scopes"`
	Routes         []Route              `json:"routes"`
}
