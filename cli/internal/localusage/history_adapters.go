package localusage

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/historysource"
)

// HistoryCounts retain each emitter's native buckets; input/cache/reasoning may
// overlap. No total, bill, model, timestamp or quota is inferred from another field.
type HistoryCounts struct {
	Input      *int64 `json:"inputTokens,omitempty"`
	Output     *int64 `json:"outputTokens,omitempty"`
	CacheRead  *int64 `json:"cacheReadTokens,omitempty"`
	CacheWrite *int64 `json:"cacheWriteTokens,omitempty"`
	Reasoning  *int64 `json:"reasoningTokens,omitempty"`
	Total      *int64 `json:"totalTokens,omitempty"`
}
type historyDatum struct {
	Copilot     *copilotRecord
	ID, Model   string
	At          time.Time
	Counts      HistoryCounts
	Unallocated string
	// CostUSD is a provider-recorded cost (Grok costUsdTicks); nil when the provider recorded none.
	CostUSD  *float64
	KimiCode bool
}

var errUnsupportedHistory = errors.New("unsupported history mapping")
var errDroidTokenRange = errors.New("Droid token count out of range")

type historyDecodeState struct {
	grokFile     string
	GrokScope    string `json:"grokScope,omitempty"`
	Protocol     string `json:"protocol,omitempty"`
	KimiOverflow bool   `json:"kimiOverflow,omitempty"`
	kimiRejected *historyDatum
	StartAt      *time.Time `json:"startAt,omitempty"`
}

const maxHistoryCount = 1e15
const droidTool = "droid"

func historyCount(p *int64) *int64 {
	if p == nil || *p < 0 || *p > maxHistoryCount {
		return nil
	}
	v := *p
	return &v
}
func (c HistoryCounts) valid() HistoryCounts {
	return HistoryCounts{historyCount(c.Input), historyCount(c.Output), historyCount(c.CacheRead), historyCount(c.CacheWrite), historyCount(c.Reasoning), historyCount(c.Total)}
}
func (c HistoryCounts) known() bool {
	return c.Input != nil || c.Output != nil || c.CacheRead != nil || c.CacheWrite != nil || c.Reasoning != nil || c.Total != nil
}
func (c *HistoryCounts) add(x HistoryCounts) {
	if !x.known() { // a cost-only entry carries no counts and must not blank the ones already summed
		return
	}
	sum := func(a **int64, b *int64) {
		if *a == nil || b == nil || **a > math.MaxInt64-*b {
			*a = nil
			return
		}
		n := **a + *b
		*a = &n
	}
	sum(&c.Input, x.Input)
	sum(&c.Output, x.Output)
	sum(&c.CacheRead, x.CacheRead)
	sum(&c.CacheWrite, x.CacheWrite)
	sum(&c.Reasoning, x.Reasoning)
	sum(&c.Total, x.Total)
}

// Pulse@0a220151 AgentLogIO.countOrZero. A nil pointer means absent or null.
// Keep invalid values local to their turn so later lines remain readable.
type kimiCount int64

func (c *kimiCount) UnmarshalJSON(raw []byte) error {
	*c = -1
	text := string(raw)
	if raw[0] == '"' {
		var value string
		if json.Unmarshal(raw, &value) != nil {
			return nil
		}
		text = strings.TrimSpace(value)
	} else if strings.ContainsAny(text, ".eE") {
		// Bound work on hostile exponents and check integrality before rounding.
		if len(text) > 128 {
			return nil
		}
		if i := strings.IndexAny(text, "eE"); i >= 0 {
			exponent, err := strconv.Atoi(text[i+1:])
			if err != nil || exponent < -128 || exponent > 128 {
				return nil
			}
		}
		if n, ok := new(big.Rat).SetString(text); ok && n.IsInt() && n.Num().IsInt64() {
			*c = kimiCount(n.Num().Int64())
		}
		return nil
	}
	if n, err := strconv.ParseInt(text, 10, 64); err == nil {
		*c = kimiCount(n)
	}
	return nil
}

// A recorded legacy total is an alternative measure, never an extra bucket.
func kimiTally(c HistoryCounts) (int64, bool) {
	var sum int64
	for _, p := range []*int64{c.Input, c.Output, c.CacheRead, c.CacheWrite} {
		if p == nil {
			continue
		}
		if *p < 0 || *p > math.MaxInt64-sum {
			return 0, false
		}
		sum += *p
	}
	if c.Total != nil {
		sum = max(sum, *c.Total)
	}
	return sum, true
}

func (state *historyDecodeState) kimiTurn(row historyDatum) []historyDatum {
	c := row.Counts
	for _, count := range []*int64{c.Input, c.Output, c.CacheRead, c.CacheWrite, c.Total} {
		if count != nil && *count < 0 {
			// Older decoders could retain the other buckets. Keep the rejected
			// turn only long enough to find its previous key during replay.
			state.kimiRejected = &row
			return nil
		}
	}
	sum, ok := kimiTally(c)
	if !ok {
		state.KimiOverflow = true
	}
	if sum == 0 {
		return nil
	}
	return []historyDatum{row}
}

// The four counts distinguish a missing counter from a reported zero.
func kimiSignature(timestamp int64, counts HistoryCounts) string {
	n := func(p *int64) int64 {
		if p == nil {
			return -1
		}
		return *p
	}
	return fmt.Sprintf("%d:%d:%d:%d:%d", timestamp, n(counts.Input), n(counts.Output), n(counts.CacheRead), n(counts.CacheWrite))
}

func historyStamp(raw json.RawMessage) time.Time {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		t, _ := time.Parse(time.RFC3339Nano, s)
		return t.UTC()
	}
	// Numeric timestamps are only decoded in adapters whose emitter specifies the unit.
	return time.Time{}
}
func historyModel(s string) string {
	if len(s) > 96 || strings.ContainsAny(s, "/@\\") {
		return ""
	}
	s = cleanModel(s)
	return s
}

// ccusage@56b9a7b6 (Grok parser) recognizes the xAI routing prefixes. The
// remaining reported ID still identifies the exact model variant.
func historyGrokModel(s string) string {
	if prefix, tail, ok := strings.Cut(s, "/"); ok {
		switch strings.ToLower(prefix) {
		case "xai", "x-ai":
			s = tail
		}
	}
	return historyModel(s)
}

func historyAllowed(tool, rel string) bool {
	p := strings.Split(filepath.ToSlash(rel), "/")
	name := p[len(p)-1]
	switch tool {
	case "cursor":
		return len(p) == 1 && name == "usage.jsonl"
	case projectionTool:
		return len(p) == 3 && p[0] == "projects" && projectionSessionName(name)
	case "amp":
		return len(p) == 1 && strings.HasPrefix(name, "T-") && strings.HasSuffix(name, ".json")
	case droidTool:
		return len(p) == 2 && strings.HasSuffix(name, ".settings.json")
	case "kimi":
		// Legacy Kimi CLI: <group>/<session>/wire.jsonl. Kimi Code: <wd>/<session>/agents/<agent>/wire.jsonl.
		return name == "wire.jsonl" && (len(p) == 3 || (len(p) == 5 && p[2] == "agents"))
	case "copilot":
		return len(p) == 2 && name == "events.jsonl"
	case "copilot-otel":
		return strings.HasSuffix(name, ".jsonl")
	case "grok":
		return (len(p) == 2 || len(p) == 3) && (name == "usage.json" || name == "summary.json")
	case "grok-agent":
		return len(p) == 2 && name == "usage.json"
	case "qwen":
		return ((len(p) == 4 && (p[0] == "projects" || p[0] == "tmp") && p[2] == "chats") || (len(p) == 3 && p[1] == "chats")) && (strings.HasSuffix(name, ".jsonl") || (strings.HasPrefix(name, "session-") && strings.HasSuffix(name, ".json")))
	case "gemini":
		return ((len(p) == 4 && p[0] == "tmp" && p[2] == "chats") || (len(p) == 3 && p[1] == "chats")) && strings.HasPrefix(name, "session-") && strings.HasSuffix(name, ".json")
	}
	return false
}

var historyDepths = func() map[string]int {
	depths := make(map[string]int)
	for _, spec := range historysource.All() {
		if spec.Storage == "counts" {
			depths[spec.ID] = spec.CountDepth
		}
	}
	return depths
}()

func historyDepth(tool string) int {
	// The database seam has no file-discovery adapter and is not registered in v1.
	if tool == "opencode" {
		return 0
	}
	if tool == projectionTool {
		return 2
	}
	if depth, ok := historyDepths[tool]; ok {
		return depth
	}
	return -1
}

// historyKimiCode reports a Kimi Code wire log (<wd>/<session>/agents/<agent>/wire.jsonl), with or without a store index.
func historyKimiCode(rel string) bool {
	p := strings.Split(filepath.ToSlash(rel), "/")
	return len(p) >= 5 && p[len(p)-3] == "agents"
}

func historySession(tool, rel string) string {
	p := strings.Split(filepath.ToSlash(rel), "/")
	name := p[len(p)-1]
	if tool == "copilot" || tool == "grok" {
		return p[len(p)-2]
	}
	return strings.TrimSuffix(strings.TrimSuffix(name, ".settings.json"), filepath.Ext(name))
}

func decodeHistory(tool string, b []byte, jsonl bool, state *historyDecodeState) ([]historyDatum, error) {
	switch tool {
	case "cursor":
		if !jsonl {
			return nil, errUnsupportedHistory
		}
		return decodeCursorCounts(b)
	case "qwen", "gemini":
		var records []record
		var err error
		if tool == "qwen" {
			records, err = parseQwenRecords(b, jsonl)
		} else {
			records, err = parseRecords(b, jsonl)
		}
		if err != nil {
			return nil, err
		}
		var out []historyDatum
		for _, r := range records {
			messages := r.Messages
			if r.Set != nil {
				messages = append(messages, r.Set.Messages...)
			}
			if r.ID != "" {
				messages = append(messages, r.message)
			}
			for _, m := range messages {
				if (tool == "qwen" && m.Type != "assistant") || (tool == "gemini" && m.Type != "gemini") || m.ID == "" || m.Tokens == nil {
					continue
				}
				c := countsOf(m.Tokens)
				at, _ := time.Parse(time.RFC3339Nano, m.Timestamp)
				out = append(out, historyDatum{ID: m.ID, Model: historyModel(m.Model), At: at, Counts: HistoryCounts{Input: c.Input, Output: c.Output, CacheRead: c.Cached, Reasoning: c.Thoughts, Total: c.Total}})
			}
		}
		return out, nil
	case "amp":
		return decodeAmpHistory(b)
	case droidTool:
		// Factory settings provide cumulative own-session tokens. Current model and
		// file mtime cannot allocate them historically: retain them explicitly undated.
		var r struct {
			Usage *struct {
				Input    *int64 `json:"inputTokens"`
				Output   *int64 `json:"outputTokens"`
				Read     *int64 `json:"cacheReadTokens"`
				Write    *int64 `json:"cacheCreationTokens"`
				Thinking *int64 `json:"thinkingTokens"`
			} `json:"tokenUsage"`
		}
		if json.Unmarshal(b, &r) != nil {
			return nil, fmt.Errorf("unsupported history")
		}
		if r.Usage == nil {
			return nil, nil
		}
		u := r.Usage
		counts := HistoryCounts{Input: u.Input, Output: u.Output, CacheRead: u.Read, CacheWrite: u.Write, Reasoning: u.Thinking}
		// Reject the snapshot before shared validation can discard a single
		// unrepresentable bucket and leave a misleading partial count.
		hasUsage := false
		for _, n := range []*int64{counts.Input, counts.Output, counts.CacheRead, counts.CacheWrite, counts.Reasoning} {
			if n == nil {
				continue
			}
			if historyCount(n) == nil {
				return nil, errDroidTokenRange
			}
			hasUsage = hasUsage || *n > 0
		}
		if !hasUsage {
			return nil, nil
		}
		return []historyDatum{{ID: "own-session-total", Counts: counts, Unallocated: "historical_model_and_day_unavailable"}}, nil
	case "kimi":
		state.kimiRejected = nil
		var header struct {
			Type     string `json:"type"`
			Protocol string `json:"protocol_version"`
		}
		if json.Unmarshal(b, &header) != nil {
			return nil, fmt.Errorf("malformed history")
		}
		if header.Type == "metadata" && state.Protocol == "kimi-code" {
			// Kimi Code's metadata line is not versioned like the legacy one; ccusage ignores it.
			return nil, nil
		}
		if header.Type == "metadata" {
			switch header.Protocol {
			case "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8", "1.9", "1.10":
				state.Protocol = header.Protocol
				return nil, nil
			default:
				return nil, errUnsupportedHistory
			}
		}
		var r struct {
			At float64 `json:"timestamp"`
			// Kimi Code usage.record: time is epoch milliseconds, usageScope "turn" is one request
			// ("session" records are cumulative and would count the same tokens again).
			Time  float64 `json:"time"`
			Scope string  `json:"usageScope"`
			Model string  `json:"model"`
			Usage *struct {
				Input  *kimiCount `json:"inputOther"`
				Output *kimiCount `json:"output"`
				Read   *kimiCount `json:"inputCacheRead"`
				Write  *kimiCount `json:"inputCacheCreation"`
			} `json:"usage"`
			Message struct {
				Type    string `json:"type"`
				Payload struct {
					ID    string `json:"message_id"`
					Usage *struct {
						Input  *kimiCount `json:"input_other"`
						Output *kimiCount `json:"output"`
						Read   *kimiCount `json:"input_cache_read"`
						Write  *kimiCount `json:"input_cache_creation"`
						Total  *kimiCount `json:"total"`
					} `json:"token_usage"`
				} `json:"payload"`
			} `json:"message"`
		}
		if json.Unmarshal(b, &r) != nil {
			return nil, fmt.Errorf("unsupported history")
		}
		if header.Type == "usage.record" {
			if (r.Scope != "" && r.Scope != "turn") || r.Usage == nil {
				return nil, nil
			}
			u := r.Usage
			at := time.Time{}
			if r.Time >= 1e11 && r.Time < 1e14 {
				at = time.UnixMilli(int64(r.Time)).UTC()
			}
			model := r.Model
			if i := strings.LastIndex(model, "/"); i >= 0 {
				// "<provider>/<id>": the provider is the user's own endpoint name (Pulse KimiCLIStore.swift:34-39).
				model = model[i+1:]
			}
			counts := HistoryCounts{Input: (*int64)(u.Input), Output: (*int64)(u.Output), CacheRead: (*int64)(u.Read), CacheWrite: (*int64)(u.Write)}
			return state.kimiTurn(historyDatum{KimiCode: true, Model: historyModel(model), At: at, Counts: counts}), nil
		}
		if (r.Message.Type != "" && r.Message.Type != "StatusUpdate") || r.Message.Payload.Usage == nil {
			return nil, nil
		}
		p := r.Message.Payload
		u := p.Usage
		at := time.Time{}
		if r.At > 0 && r.At < 1e11 {
			at = time.UnixMilli(int64(r.At * 1000)).UTC()
		}
		// StatusUpdate has no model: do not splice session settings into old steps.
		counts := HistoryCounts{Input: (*int64)(u.Input), Output: (*int64)(u.Output), CacheRead: (*int64)(u.Read), CacheWrite: (*int64)(u.Write), Total: (*int64)(u.Total)}
		return state.kimiTurn(historyDatum{ID: p.ID, At: at, Counts: counts}), nil
	case "copilot":
		return decodeCopilotEvent(b, state, "")
	case "grok":
		var summary struct {
			Info     json.RawMessage `json:"info"`
			Created  time.Time       `json:"created_at"`
			Messages *int            `json:"num_messages"`
			Parent   string          `json:"parent_session_id"`
			Kind     string          `json:"session_kind"`
			Forked   json.RawMessage `json:"forked_at"`
			Hidden   bool            `json:"hidden"`
		}
		if json.Unmarshal(b, &summary) != nil {
			return nil, grokHistoryRule("summary_fields")
		}
		if len(summary.Info) > 0 && !summary.Created.IsZero() && summary.Messages != nil {
			if state.grokFile == "usage.json" {
				return nil, grokHistoryRule("turns_required")
			}
			state.GrokScope = "root"
			if summary.Parent != "" || summary.Hidden || strings.HasPrefix(summary.Kind, "subagent") || strings.Contains(summary.Kind, "fork") || (len(summary.Forked) > 0 && string(summary.Forked) != "null") {
				state.GrokScope = "excluded"
			}
			return nil, nil
		}
		if state.grokFile == "summary.json" {
			return nil, grokHistoryRule("summary_required")
		}
		var r struct {
			Turns []grokTurn `json:"turns"`
		}
		if json.Unmarshal(b, &r) != nil {
			return nil, grokHistoryRule("turn_fields")
		}
		if r.Turns == nil {
			return nil, grokHistoryRule("turns_required")
		}
		if len(r.Turns) > 20000 {
			return nil, grokHistoryRule("turn_limit")
		}
		return decodeGrokTurns(r.Turns)
	}
	return nil, errUnsupportedHistory
}

type grokUsage struct {
	Input      *int64    `json:"inputTokens"`
	Output     *int64    `json:"outputTokens"`
	Read       *int64    `json:"cachedReadTokens"`
	Write      *int64    `json:"cacheCreationTokens"`
	Reasoning  *int64    `json:"reasoningTokens"`
	Total      *int64    `json:"totalTokens"`
	Ticks      grokTicks `json:"costUsdTicks"`
	Incomplete bool      `json:"usageIsIncomplete"`
}

type grokTurn struct {
	grokUsage
	Number  int                  `json:"turnNumber"`
	At      string               `json:"endedAt"`
	Primary string               `json:"primaryModelId"`
	Models  map[string]grokUsage `json:"modelUsage"`
	// display is the model shown for a row that records none; it is never part of
	// the row's ID, so a legacy row of the same turn replaces the captured one.
	display string
}

func decodeGrokTurns(turns []grokTurn) ([]historyDatum, error) {
	// Each turn counts once (CodexBar 7e51f6593, behaviour only): the turn's own totalTokens
	// and endedAt are authoritative. Model subtotals are kept as the breakdown only while
	// they add up to that total; otherwise the turn counts as one row. The session-level
	// figures are never read, so nothing is added on top of the turns.
	var out []historyDatum
	for i, turn := range turns {
		if len(turn.Models) > 256 {
			return nil, grokHistoryRule("model_limit")
		}
		at, _ := time.Parse(time.RFC3339Nano, turn.At)
		key := strconv.Itoa(turn.Number)
		if turn.Number <= 0 {
			key = "index:" + strconv.Itoa(i)
		}
		shown := func(model string) string {
			if model == "" {
				model = turn.display
			}
			return historyGrokModel(model)
		}
		matched := len(turn.Models) > 0
		var sum int64
		for _, u := range turn.Models {
			if u.Total == nil || *u.Total < 0 || sum > 1<<62-*u.Total {
				matched = false
				break
			}
			sum += *u.Total
		}
		if turn.Total != nil && (!matched || sum != *turn.Total) {
			model, incomplete := turn.Primary, turn.Incomplete
			var only *grokUsage
			for id, u := range turn.Models {
				if len(turn.Models) == 1 {
					model, only = id, &u
				}
				incomplete = incomplete || u.Incomplete
			}
			counts := HistoryCounts{Total: turn.Total}
			ticks := turn.Ticks.value()
			if only != nil {
				if ticks == nil {
					ticks = only.Ticks.value()
				}
				counts = HistoryCounts{Input: only.Input, Output: only.Output, CacheRead: only.Read, CacheWrite: only.Write, Reasoning: only.Reasoning, Total: turn.Total}
			}
			d := historyDatum{ID: key + "/" + model, Model: shown(model), At: at, Counts: counts, CostUSD: grokTicksUSD(ticks)}
			if incomplete {
				d.Unallocated = "provider_reports_incomplete_usage"
			}
			out = append(out, d)
			continue
		}
		// The turn's own recorded cost is authoritative (Tokei 915e33b _read_grok_saved_usage). A
		// model's cost is kept only when the model costs add up to it, or when the turn has none.
		// A lone model takes the turn cost; several models that disagree with it are folded into
		// one row so the full turn cost survives with no model-level attribution.
		turnTicks := turn.Ticks.value()
		ticks := make(map[string]*int64, len(turn.Models))
		var ticksSum int64
		for id, u := range turn.Models {
			ticks[id] = u.Ticks.value()
			if ticks[id] != nil && ticksSum <= 1<<62-*ticks[id] {
				ticksSum += *ticks[id]
			}
		}
		if turnTicks != nil && len(turn.Models) == 1 {
			for id := range turn.Models {
				ticks[id] = turnTicks
			}
		} else if turnTicks != nil && ticksSum != *turnTicks {
			// A08: only the cost allocation is uncertain, so each model keeps its own tokens
			// (no model-level cost) and the turn cost is recorded once on a row with no tokens.
			for id, u := range turn.Models {
				m := historyDatum{ID: key + "/" + id, Model: shown(id), At: at, Counts: HistoryCounts{Input: u.Input, Output: u.Output, CacheRead: u.Read, CacheWrite: u.Write, Reasoning: u.Reasoning, Total: u.Total}}
				if turn.Incomplete || u.Incomplete {
					m.Unallocated = "provider_reports_incomplete_usage"
				}
				out = append(out, m)
			}
			cost := historyDatum{ID: key + "/unknown", Model: historyGrokModel("unknown"), At: at, CostUSD: grokTicksUSD(turnTicks)}
			if turn.Incomplete {
				cost.Unallocated = "provider_reports_incomplete_usage"
			}
			out = append(out, cost)
			continue
		}
		for id, u := range turn.Models {
			d := historyDatum{ID: key + "/" + id, Model: shown(id), At: at, CostUSD: grokTicksUSD(ticks[id]), Counts: HistoryCounts{Input: u.Input, Output: u.Output, CacheRead: u.Read, CacheWrite: u.Write, Reasoning: u.Reasoning, Total: u.Total}}
			if turn.Incomplete || u.Incomplete {
				d.Unallocated = "provider_reports_incomplete_usage"
			}
			out = append(out, d)
		}
	}
	return out, nil
}

// grokTicks is the optional costUsdTicks field. Tokei's integer reader takes a JSON integer or a
// numeric string holding one; anything else is no recorded cost and never fails the file.
type grokTicks struct{ v *int64 }

func (g *grokTicks) UnmarshalJSON(b []byte) error {
	g.v = nil
	s := strings.TrimSpace(string(b))
	if strings.HasPrefix(s, "\"") {
		var str string
		if json.Unmarshal(b, &str) != nil {
			return nil
		}
		s = strings.TrimSpace(str)
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f != math.Trunc(f) || f < 0 || f >= 1<<63 {
		return nil
	}
	n := int64(f)
	g.v = &n
	return nil
}

// value is the recorded ticks, or nil when absent, invalid or negative.
func (g grokTicks) value() *int64 {
	if g.v == nil || *g.v < 0 {
		return nil
	}
	return g.v
}

// grokTicksUSD converts Grok costUsdTicks (ten billion ticks to the dollar; Tokei 915e33b
// CALCULATION.md, behaviour only). A missing or negative value is no recorded cost, never zero.
func grokTicksUSD(ticks *int64) *float64 {
	if ticks == nil || *ticks < 0 {
		return nil
	}
	usd := float64(*ticks) / 1e10
	return &usd
}

// Projection discovery visits only projects/<encoded-project>, never other
// Claude stores. Existing count-reader path rules retain their own bounds.
func historyDescend(tool, rel string, depth int) bool {
	if tool == "grok-agent" {
		return depth == 0
	}
	if tool == "copilot-otel" {
		return depth < 4
	}
	if tool == projectionTool && depth == 0 {
		return rel == "projects"
	}
	return depth < historyDepth(tool)
}
