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

type LocalizedText struct {
	EN string `json:"en"`
	ZH string `json:"zh"`
}

// NativePresentation holds surface-specific wording and fixed locations, never live account facts.
type NativePresentation struct {
	ReaderName            string         `json:"readerName,omitempty"`
	ScopeTitle            string         `json:"scopeTitle,omitempty"`
	SubscriptionTitle     string         `json:"subscriptionTitle,omitempty"`
	AppName               string         `json:"appName,omitempty"`
	InstallURL            string         `json:"installURL,omitempty"`
	HelpURL               string         `json:"helpURL,omitempty"`
	CLIName               string         `json:"cliName,omitempty"`
	PeakSchedule          bool           `json:"peakSchedule,omitempty"`
	HistoryPath           string         `json:"historyPath,omitempty"`
	RuntimeSource         *LocalizedText `json:"runtimeSource,omitempty"`
	FirstRunRuntimeSource *LocalizedText `json:"firstRunRuntimeSource,omitempty"`
	SavedLoginSource      *LocalizedText `json:"savedLoginSource,omitempty"`
	MissingKey            *LocalizedText `json:"missingKey,omitempty"`
	UnsupportedLogin      *LocalizedText `json:"unsupportedLogin,omitempty"`
}

type ProviderDescriptor struct {
	Native             *NativePresentation   `json:"native,omitempty"`
	SessionDisplay     bool                  `json:"sessionDisplay"`
	FirstRunTitle      bool                  `json:"firstRunTitle"`
	DisplayAliases     map[string]string     `json:"displayAliases,omitempty"`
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
	KeyVariable        string                `json:"keyVariable,omitempty"` // where the reader takes a key from by default (#4290)
}

type Scope struct {
	SeparateOptIn       bool   `json:"separateOptIn,omitempty"`
	IndependentHistory  bool   `json:"independentHistory,omitempty"`
	ExternalKeyStore    bool   `json:"externalKeyStore,omitempty"`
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
