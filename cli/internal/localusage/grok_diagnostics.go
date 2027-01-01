// SPDX-License-Identifier: MIT
package localusage

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type grokHistoryRule string

func (r grokHistoryRule) Error() string { return "unsupported history" }

type historyRefusal struct {
	Rule   string            `json:"rule"`
	Fields map[string]string `json:"fields,omitempty"`
}

// Revalidate even ModelPlan-owned cache data before sharing it.
func (r *historyRefusal) safe(tool string) historyRefusal {
	if r == nil {
		return historyRefusal{Rule: "incomplete_read"}
	}
	switch r.Rule {
	case "decode_failed", "unsupported_mapping", "record_limit":
		return historyRefusal{Rule: r.Rule}
	case "invalid_json", "summary_fields", "summary_required", "turn_fields", "turns_required", "turn_limit", "model_limit":
		if tool == toolid.Grok {
			fields := map[string]string{}
			for name, kind := range r.Fields {
				if !slices.Contains(grokFields, name) {
					continue
				}
				switch kind {
				case "object", "array", "string", "number", "boolean", "null", "mixed":
					fields[name] = kind
				}
			}
			return historyRefusal{Rule: r.Rule, Fields: fields}
		}
	}
	return historyRefusal{Rule: "unknown"}
}

func historyDecodeRefusal(data []byte, err error) *historyRefusal {
	refusal := &historyRefusal{Rule: "decode_failed"}
	if errors.Is(err, errUnsupportedHistory) {
		refusal.Rule = "unsupported_mapping"
	}
	var rule grokHistoryRule
	if errors.As(err, &rule) {
		refusal.Rule = string(rule)
		if !json.Valid(data) {
			refusal.Rule = "invalid_json"
		} else {
			refusal.Fields = grokSchema(data)
		}
	}
	return refusal
}

// Only compiled schema names may cross the cache boundary. In particular,
// modelUsage keys are model identifiers and info may contain private metadata.
var grokFields = []string{
	"info", "created_at", "num_messages", "parent_session_id", "session_kind", "forked_at", "hidden",
	"sessionId", "session", "turns", "turnNumber", "endedAt", "totalTokens", "costUsdTicks",
	"primaryModelId", "usageIsIncomplete", "modelUsage", "inputTokens", "outputTokens",
	"cachedReadTokens", "cacheCreationTokens", "reasoningTokens",
}

func grokSchema(data []byte) map[string]string {
	fields := map[string]string{}
	var visit func(json.RawMessage, int)
	visit = func(raw json.RawMessage, depth int) {
		if depth > 3 {
			return
		}
		var object map[string]json.RawMessage
		if json.Unmarshal(raw, &object) != nil {
			return
		}
		for _, name := range grokFields {
			value, ok := object[name]
			if !ok {
				continue
			}
			kind := grokJSONType(value)
			if previous := fields[name]; previous != "" && previous != kind {
				kind = "mixed"
			}
			fields[name] = kind
			switch name {
			case "turns":
				var turns []json.RawMessage
				if json.Unmarshal(value, &turns) == nil {
					for _, turn := range turns[:min(len(turns), 8)] {
						visit(turn, depth+1)
					}
				}
			case "modelUsage":
				var models map[string]json.RawMessage
				if json.Unmarshal(value, &models) == nil && len(models) <= 256 {
					for _, usage := range models {
						visit(usage, depth+1)
					}
				}
			case "session":
				visit(value, depth+1)
			}
		}
	}
	visit(data, 0)
	return fields
}

func grokJSONType(raw json.RawMessage) string {
	switch bytes.TrimSpace(raw)[0] {
	case '{':
		return "object"
	case '[':
		return "array"
	case '"':
		return "string"
	case 't', 'f':
		return "boolean"
	case 'n':
		return "null"
	default:
		return "number"
	}
}
