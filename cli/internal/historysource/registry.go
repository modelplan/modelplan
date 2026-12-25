// SPDX-License-Identifier: MIT
// Package historysource describes shipped local history integrations. Admission remains with the readers.
package historysource

import "slices"

// HistorySourceSpec declares exact storage identity separately from canonical tool ownership.
// The held OpenCode V2 reader has no production registration and is outside this inventory.
type HistorySourceSpec struct {
	ID              string           `json:"id"`
	Owner           string           `json:"owner"`
	Scope           string           `json:"scope"`
	Format          string           `json:"format"`
	Storage         string           `json:"storage"`
	Parser          string           `json:"parser"`
	BindingPolicy   string           `json:"bindingPolicy"`
	BindingEvidence []string         `json:"bindingEvidence"`
	AccountingBasis string           `json:"accountingBasis"`
	ActivitySignals []ActivitySignal `json:"activitySignals"`
	MappingVersion  int              `json:"mappingVersion"`
	Capabilities    Capabilities     `json:"capabilities"`
	Limitation      string           `json:"limitation"`
}
type ActivitySignal struct {
	Kind        string `json:"kind"`
	Implemented bool   `json:"implemented"`
}
type Capabilities struct {
	Session string `json:"session"`
	Title   string `json:"title"`
	Speed   string `json:"speed"`
	Counts  string `json:"counts"`
	Project string `json:"project"`
}

var sources = []HistorySourceSpec{
	{
		ID:              "codex",
		Owner:           "codex",
		Scope:           "codex.local_history",
		Format:          "jsonl",
		Storage:         "ledger",
		Parser:          "speed/codex.go",
		BindingPolicy:   "current-binding-and-session",
		AccountingBasis: "normalized-buckets",
		Limitation:      "",
		BindingEvidence: []string{"fresh verified source account, stamped session subscription"},
		ActivitySignals: []ActivitySignal{{Kind: "session-file", Implemented: true}},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "supported", Title: "supported", Speed: "supported", Counts: "supported", Project: "supported"},
	},
	{
		ID:              "claude-code",
		Owner:           "claude",
		Scope:           "claude.local_history",
		Format:          "jsonl",
		Storage:         "ledger",
		Parser:          "speed/claude.go",
		BindingPolicy:   "current-binding-and-session",
		AccountingBasis: "normalized-buckets",
		Limitation:      "",
		BindingEvidence: []string{"fresh verified source account, stamped session subscription"},
		ActivitySignals: []ActivitySignal{{Kind: "session-file", Implemented: true}},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "supported", Title: "supported", Speed: "supported", Counts: "supported", Project: "supported"},
	},
	{
		ID:              "zcode",
		Owner:           "zai",
		Scope:           "zai.local_history",
		Format:          "sqlite",
		Storage:         "ledger",
		Parser:          "speed/zcode.go",
		BindingPolicy:   "current-binding-and-session",
		AccountingBasis: "normalized-buckets",
		Limitation:      "",
		BindingEvidence: []string{"fresh verified source account; observed provider and session binding; mixed or changed accounts invalidate ownership"},
		ActivitySignals: []ActivitySignal{{Kind: "log", Implemented: true}},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "supported", Title: "supported", Speed: "supported", Counts: "supported", Project: "supported"},
	},
	{
		ID:              "opencode",
		Owner:           "opencodego",
		Scope:           "opencodego.local_history",
		Format:          "sqlite/json",
		Storage:         "ledger",
		Parser:          "speed/opencode.go",
		BindingPolicy:   "unattributed",
		AccountingBasis: "normalized-buckets",
		Limitation:      "",
		BindingEvidence: []string{"mixed providers; no subscription ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "supported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "supported"},
	},
	{
		ID:              "cursor",
		Owner:           "cursor",
		Scope:           "cursor.local_history",
		Format:          "jsonl",
		Storage:         "counts",
		Parser:          "localusage/cursor_history.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "reported-total",
		Limitation:      "",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
	{
		ID:              "kimi",
		Owner:           "kimi",
		Scope:           "kimi.local_history",
		Format:          "jsonl",
		Storage:         "counts",
		Parser:          "localusage/history_adapters.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "disjoint-buckets",
		Limitation:      "",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
	{
		ID:              "gemini",
		Owner:           "gemini",
		Scope:           "gemini.local_history",
		Format:          "json/jsonl",
		Storage:         "counts",
		Parser:          "localusage/history_adapters.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "reported-total",
		Limitation:      "",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
	{
		ID:              "copilot",
		Owner:           "copilot",
		Scope:           "copilot.local_history",
		Format:          "jsonl/otel",
		Storage:         "counts",
		Parser:          "localusage/history_copilot.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "native-buckets",
		Limitation:      "",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
	{
		ID:              "grok",
		Owner:           "grok",
		Scope:           "grok.local_history",
		Format:          "json/jsonl",
		Storage:         "counts",
		Parser:          "localusage/history_adapters.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "native-buckets",
		Limitation:      "",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
	{
		ID:              "qwen",
		Owner:           "qwen",
		Scope:           "qwen.local_history",
		Format:          "jsonl",
		Storage:         "counts",
		Parser:          "localusage/history_adapters.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "native-buckets",
		Limitation:      "",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
	{
		ID:              "amp",
		Owner:           "amp",
		Scope:           "amp.local_history",
		Format:          "json",
		Storage:         "counts",
		Parser:          "localusage/history_amp.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "native-buckets",
		Limitation:      "",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
	{
		ID:              "droid",
		Owner:           "droid",
		Scope:           "droid.local_history",
		Format:          "json",
		Storage:         "counts",
		Parser:          "localusage/history_adapters.go",
		BindingPolicy:   "unattributed",
		AccountingBasis: "undated-native-buckets",
		Limitation:      "No historical model or date allocation",
		BindingEvidence: []string{"no dated model or ownership evidence"},
		ActivitySignals: []ActivitySignal{},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "unsupported", Title: "unsupported", Speed: "unsupported", Counts: "partial", Project: "unsupported"},
	},
	{
		ID:              "antigravity",
		Owner:           "antigravity",
		Scope:           "antigravity.local_history",
		Format:          "sqlite/protobuf",
		Storage:         "counts",
		Parser:          "localusage/antigravity_usage.go",
		BindingPolicy:   "source-wide",
		AccountingBasis: "disjoint-buckets",
		Limitation:      "Conversation counts only; no account ownership or timing",
		BindingEvidence: []string{"one fresh verified current account permits source-wide display; no session ownership"},
		ActivitySignals: []ActivitySignal{{Kind: "database", Implemented: false}},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "partial", Title: "unsupported", Speed: "unsupported", Counts: "supported", Project: "unsupported"},
	},
}

// All returns the declared sources in registry order, with independent slices.
func All() []HistorySourceSpec {
	out := make([]HistorySourceSpec, 0, len(sources))
	for _, spec := range sources {
		out = append(out, copySpec(spec))
	}
	return out
}

func copySpec(spec HistorySourceSpec) HistorySourceSpec {
	spec.ActivitySignals = slices.Clone(spec.ActivitySignals)
	spec.BindingEvidence = slices.Clone(spec.BindingEvidence)
	return spec
}

// Lookup matches an exact source identity; account aliases are never accepted.
func Lookup(id string) (HistorySourceSpec, bool) {
	for _, spec := range sources {
		if spec.ID == id {
			return copySpec(spec), true
		}
	}
	return HistorySourceSpec{}, false
}

// LedgerIdentity resolves only the exact persisted ledger key, without copying metadata on a hot read path.
func LedgerIdentity(id string) (owner, scope string) {
	for _, spec := range sources {
		if spec.ID == id && spec.Storage == "ledger" {
			return spec.Owner, spec.Scope
		}
	}
	return "", ""
}
