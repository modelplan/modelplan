// SPDX-License-Identifier: MIT
// Package historysource describes shipped local history integrations. Admission remains with the readers.
package historysource

import (
	"slices"
	"sort"
)

// HistorySourceSpec declares exact storage identity separately from canonical tool ownership.
// The held OpenCode V2 reader has no production registration and is outside this inventory.
type HistorySourceSpec struct {
	ID      string `json:"id"`
	Owner   string `json:"owner"`
	Scope   string `json:"scope"`
	Format  string `json:"format"`
	Storage string `json:"storage"`
	// SchemaOneGrant is frozen to scopes covered by the shipped tool-level grant.
	// A new source never inherits a grant by default.
	SchemaOneGrant  bool             `json:"schemaOneGrant,omitempty"`
	LegacyParser    string           `json:"legacyParser,omitempty"`
	Importer        string           `json:"importer,omitempty"`
	ClearDB         string           `json:"clearDB,omitempty"`
	CountDepth      int              `json:"countDepth,omitempty"`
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
	Reference   string `json:"reference"`
	Root        string `json:"root,omitempty"`
}
type Capabilities struct {
	Session string `json:"session"`
	Title   string `json:"title"`
	Speed   string `json:"speed"`
	Counts  string `json:"counts"`
	Project string `json:"project"`
}

const (
	PulseActivity      = "Pulse@fd98328 Sources/Pulse/Usage/AgentActivity.swift"
	CodexRolloutV1     = "codex-rollout/1"
	ClaudeTranscriptV1 = "claude-transcript/1"
	ZCodeDBV1          = "zcode-db/1"
)

// Signal names an activity signal and its exact log source when implemented.
type Signal struct {
	Tool, Kind, Source, Reference string
	Implemented                   bool
	Root                          string
}

// Activity includes reference-only tools with no shipped source. They never
// enter All, consent migration, or the scanner's set of enabled roots.
func Activity() []Signal {
	var live []Signal
	pending := []Signal{{Tool: "kiro", Kind: "session-file", Reference: PulseActivity + ":373"}}
	for _, spec := range sources {
		for _, signal := range spec.ActivitySignals {
			s := Signal{Tool: spec.ID, Kind: signal.Kind, Reference: signal.Reference, Implemented: signal.Implemented, Root: signal.Root}
			if signal.Implemented {
				s.Source = spec.ID
				live = append(live, s)
			} else {
				pending = append(pending, s)
			}
		}
	}
	sort.SliceStable(live, func(i, j int) bool { return live[i].Source < live[j].Source })
	pending = append(pending, Signal{Tool: "command-code", Kind: "session-file", Reference: PulseActivity + ":402"})
	return append(live, pending...)
}

var sources = []HistorySourceSpec{
	{
		ID:              "codex",
		LegacyParser:    CodexRolloutV1,
		SchemaOneGrant:  true,
		Importer:        "rollout",
		Owner:           "codex",
		Scope:           "codex.local_history",
		Format:          "jsonl",
		Storage:         "ledger",
		Parser:          "speed/codex.go",
		BindingPolicy:   "current-binding-and-session",
		AccountingBasis: "normalized-buckets",
		Limitation:      "",
		BindingEvidence: []string{"fresh verified source account, stamped session subscription"},
		ActivitySignals: []ActivitySignal{{Kind: "session-file", Implemented: true, Reference: PulseActivity + ":354", Root: "sessions"}},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "supported", Title: "supported", Speed: "supported", Counts: "supported", Project: "supported"},
	},
	{
		ID:              "claude-code",
		LegacyParser:    ClaudeTranscriptV1,
		SchemaOneGrant:  true,
		Importer:        "transcript",
		Owner:           "claude",
		Scope:           "claude.local_history",
		Format:          "jsonl",
		Storage:         "ledger",
		Parser:          "speed/claude.go",
		BindingPolicy:   "current-binding-and-session",
		AccountingBasis: "normalized-buckets",
		Limitation:      "",
		BindingEvidence: []string{"fresh verified source account, stamped session subscription"},
		ActivitySignals: []ActivitySignal{{Kind: "session-file", Implemented: true, Reference: PulseActivity + ":321", Root: "projects"}},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "supported", Title: "supported", Speed: "supported", Counts: "supported", Project: "supported"},
	},
	{
		ID:              "zcode",
		LegacyParser:    ZCodeDBV1,
		SchemaOneGrant:  true,
		Importer:        "model_usage",
		ClearDB:         "model_usage",
		Owner:           "zai",
		Scope:           "zai.local_history",
		Format:          "sqlite",
		Storage:         "ledger",
		Parser:          "speed/zcode.go",
		BindingPolicy:   "current-binding-and-session",
		AccountingBasis: "normalized-buckets",
		Limitation:      "",
		BindingEvidence: []string{"fresh verified source account; observed provider and session binding; mixed or changed accounts invalidate ownership"},
		ActivitySignals: []ActivitySignal{{Kind: "log", Implemented: true, Reference: PulseActivity + ":478", Root: "cli/log"}},
		MappingVersion:  1,
		Capabilities:    Capabilities{Session: "supported", Title: "unsupported", Speed: "supported", Counts: "supported", Project: "supported"},
	},
	{
		ID:              "opencode",
		SchemaOneGrant:  true,
		ClearDB:         "session_message",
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
		SchemaOneGrant:  true,
		CountDepth:      4,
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
		SchemaOneGrant:  true,
		CountDepth:      3,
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
		SchemaOneGrant:  true,
		CountDepth:      1,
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
		SchemaOneGrant:  true,
		CountDepth:      2,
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
		SchemaOneGrant:  true,
		CountDepth:      3,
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
		SchemaOneGrant:  true,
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
		SchemaOneGrant:  true,
		CountDepth:      1,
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
		ActivitySignals: []ActivitySignal{{Kind: "database", Implemented: false, Reference: PulseActivity + ":581"}},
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

// LegacySource identifies the persisted ledger that used this parser at
// migration time. Never match aliases or later parsers to legacy evidence.
func LegacySource(parser string) string {
	for _, spec := range sources {
		if spec.Storage == "ledger" && parser != "" && spec.LegacyParser == parser {
			return spec.ID
		}
	}
	return ""
}

// Importer returns the import format for an exact persisted source without
// copying metadata on each file visited by the importer.
func Importer(id string) string {
	for _, spec := range sources {
		if spec.ID == id {
			return spec.Importer
		}
	}
	return ""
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
