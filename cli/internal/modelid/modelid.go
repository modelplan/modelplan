// SPDX-License-Identifier: MIT

// Package modelid is the one model identity layer (b8-owner-14/15/16, owner 2026-11-30: fix model mapping once, for
// every subscription). Every raw model id a reader records (a session log, a quota window, a tool's own model list)
// resolves here to a verified publication model id, or to unknown. Nothing else in the CLI maps a raw id.
//
// Resolution is data-driven: the publication's reviewed harness aliases first, then a deterministic key that both
// sides share (case, separators, provider routing prefixes, date stamps, bracketed context tags), matched against
// every published id, display name and alias. A key two published models share is dropped rather than guessed, and
// only routing variants (effort words, "-thinking", "-tiered") are ever stripped: "flash", "lite", "pro" and the like
// name a different model, so "glm-5.3-flash" can never attach to GLM-5.3. An unresolved id stays unknown on purpose;
// `modelplan doctor models` lists it so the catalog can be extended.
package modelid

import (
	"regexp"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/digest"
)

// maxRaw bounds what is read; a longer string is not a model id.
const maxRaw = 128

var (
	// "(High)", "(Thinking)" in a picker label (ccusage normalize_antigravity_model) and "[1m]" context tags.
	bracketed = regexp.MustCompile(`\([^)]*\)|\[[^\]]*\]`)
	// Bedrock-style "us.anthropic.claude-…-v1:0": a region and a vendor before the id, a revision after it.
	region   = regexp.MustCompile(`^(us|eu|apac|global|jp|au|ca)\.`)
	vendor   = regexp.MustCompile(`^(anthropic|google|openai|meta|amazon|mistral|zai|zhipuai|moonshotai|qwen|alibaba|deepseek|xai|minimax)\.`)
	revision = regexp.MustCompile(`-v[0-9]+(:[0-9]+)?$`)
	split    = regexp.MustCompile(`[^a-z0-9]+`)
	stamp8   = regexp.MustCompile(`^20[0-9]{6}$`)
	year     = regexp.MustCompile(`^20[0-9]{2}$`)
	two      = regexp.MustCompile(`^[0-9]{2}$`)
)

// variants are the routing suffixes that name the same model: reasoning efforts and the tier/thinking routes
// Antigravity records (CodexBar AntigravityLocalReader routingVariantSuffixes, ccusage gemini_flash_effort_variant).
// "max" and "pro" are deliberately absent: they are part of model names (Qwen4 Max, Kimi K3.1 Pro).
var variants = map[string]bool{"minimal": true, "low": true, "medium": true, "high": true, "xhigh": true, "extra": true, "none": true, "thinking": true, "tiered": true}

// Key is the deterministic normal form of a model id or display name: lower case, provider routing prefix
// ("openrouter/google/", "zai/", "models/") and bracketed tags dropped, every run of separators one hyphen, date
// stamps and "latest" dropped. "GLM-5.3-Flash", "zai/glm-5.3-flash" and "glm-5.3-flash" share "glm-5-3-flash";
// "Claude Opus 5.5", "claude-opus-5.5" and "claude-opus-5-5-20261001" share "claude-opus-5-5". "" when unreadable.
func Key(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || len(s) > maxRaw {
		return ""
	}
	s = bracketed.ReplaceAllString(s, " ")
	if i := strings.LastIndex(s, "/"); i >= 0 {
		s = s[i+1:]
	}
	s = strings.TrimSpace(s)
	s = vendor.ReplaceAllString(region.ReplaceAllString(s, ""), "")
	s = revision.ReplaceAllString(s, "")
	parts := strings.Fields(split.ReplaceAllString(s, " "))
	out := parts[:0]
	for i := 0; i < len(parts); i++ {
		p := parts[i]
		switch {
		case p == "latest" || stamp8.MatchString(p):
			continue
		case year.MatchString(p) && i+2 < len(parts) && two.MatchString(parts[i+1]) && two.MatchString(parts[i+2]):
			i += 2 // 2026-10-01
			continue
		}
		out = append(out, p)
	}
	return strings.Join(out, "-")
}

// Base strips trailing routing variants from a key ("gemini-4-hydrogen-medium" -> "gemini-4-hydrogen"); it returns
// the key unchanged when nothing would be left.
func Base(key string) string {
	parts := strings.Split(key, "-")
	n := len(parts)
	for n > 1 && variants[parts[n-1]] {
		n--
	}
	return strings.Join(parts[:n], "-")
}

// Harness is the publication's harnessIds key for a reader source ("native:antigravity" -> "antigravity").
func Harness(source string) string { return strings.TrimPrefix(source, "native:") }

// Index resolves raw ids against one verified publication's models.
type Index struct {
	exact map[string]map[string]string // harness -> reviewed alias -> model id
	ids   map[string]bool
	keys  map[string]string // key -> model id; "" when two models share the key
}

// New indexes the published models: their ids, display names and every harness alias.
func New(models []digest.Model) *Index {
	x := &Index{exact: map[string]map[string]string{}, ids: map[string]bool{}, keys: map[string]string{}}
	add := func(k, id string) {
		if k == "" {
			return
		}
		if prior, seen := x.keys[k]; seen && prior != id {
			x.keys[k] = ""
			return
		}
		x.keys[k] = id
	}
	for _, m := range models {
		if m.ID == "" {
			continue
		}
		x.ids[m.ID] = true
		add(Key(m.ID), m.ID)
		add(Key(m.Name), m.ID)
		for harness, aliases := range m.HarnessIDs {
			for _, a := range aliases {
				if a == "" {
					continue
				}
				if x.exact[harness] == nil {
					x.exact[harness] = map[string]string{}
				}
				x.exact[harness][a] = m.ID
				add(Key(a), m.ID)
			}
		}
	}
	return x
}

// Resolve maps a raw id a reader recorded for source to a published model id: the reviewed alias for that harness,
// the published id itself, the shared key, then the key without routing variants. ok is false for an unknown id.
//
// An empty source is an unattributed observation (a history ranking row): a reviewed alias then counts only when
// every harness that lists it names the same model. Any ambiguity stops resolution: a key two models share never
// falls through to the base key or to another harness's alias (macrevb-1352-3).
func (x *Index) Resolve(source, raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if x == nil || raw == "" || len(raw) > maxRaw {
		return "", false
	}
	if source != "" {
		if id, ok := x.exact[Harness(source)][raw]; ok {
			return id, true
		}
	} else {
		found := ""
		for _, aliases := range x.exact {
			if id, ok := aliases[raw]; ok {
				if found != "" && found != id {
					return "", false
				}
				found = id
			}
		}
		if found != "" {
			return found, true
		}
	}
	if x.ids[raw] {
		return raw, true
	}
	if source != "" {
		// A tool's own id names a board identity through the shared alias table (D541).
		if slug, ok := ToolAlias(source, raw); ok {
			raw = slug
			if x.ids[raw] {
				return raw, true
			}
		}
	}
	k := Key(raw)
	if id, seen := x.keys[k]; seen {
		return id, id != ""
	}
	// ccusage@56b9a7b6 and @9f5f8c47: Grok Build's routing suffix may be
	// removed for an identity lookup. Fast is a distinct model variant.
	if Harness(source) == "grok" && strings.HasPrefix(k, "grok-") {
		switch {
		case strings.HasSuffix(k, "-build-fast"):
			k = strings.TrimSuffix(k, "-build-fast") + "-fast"
			id := x.keys[k]
			return id, id != ""
		case strings.HasSuffix(k, "-build"):
			k = strings.TrimSuffix(k, "-build")
			id := x.keys[k]
			return id, id != ""
		}
	}
	if b := Base(k); b != k {
		if id := x.keys[b]; id != "" {
			return id, true
		}
	}
	return "", false
}
