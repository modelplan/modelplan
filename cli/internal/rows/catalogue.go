// SPDX-License-Identifier: MIT
package rows

import (
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type title struct {
	ID, EN, ZH, Vendor string
	PastedKey          bool // the user pastes a key for this tool in Settings, and the app may keep it (P2-54)
	NeedsApp           bool // its reader asks the running app, so a missing runtime is an app that is not open (D943)
	Causes             causeWords
	KeyCauses          causeWords // what differs when a tool that also has a sign-in was read with a key (#4290)
}

const kiroTool = "kiro"
const antigravityTool = "antigravity"

var titles = []title{
	{"claude", "Claude Code", "Claude Code", "claude", false, false, nil, nil}, {"codex", "Codex", "Codex", "openai", false, false, codexCauses, nil},
	{"cursor", "Cursor", "Cursor", "cursor", false, false, cursorCauses, nil}, {"copilot", "GitHub Copilot", "GitHub Copilot", "copilot", false, false, copilotCauses, nil},
	{"gemini", "Gemini CLI", "Gemini CLI", "", false, false, geminiCauses, nil}, {"grok", "Grok Build", "Grok Build", "", false, false, grokCauses, nil},
	{"kimi", "Kimi Code", "Kimi Code", "kimi", false, false, nil, kimiKeyCauses}, {"zai", "ZCode / GLM", "ZCode / GLM", "glm", true, false, glmCauses, nil},
	{"qwen", "Qwen", "Qwen", "", false, false, nil, nil}, {"opencodego", "OpenCode Go", "OpenCode Go", "opencode", true, false, openCodeGoCauses, nil},
	{kiroTool, "Kiro", "Kiro", "", false, false, kiroCauses, nil}, {"amp", "Amp", "Amp", "", false, false, nil, nil}, {"droid", "Droid", "Droid", "", false, false, nil, nil},
	{antigravityTool, "Antigravity", "Antigravity", "", false, true, antigravityCauses, nil}, {"minimax", "MiniMax", "MiniMax", "", false, false, miniMaxCauses, nil},
	{"deepseek", "DeepSeek API", "DeepSeek API", "", true, false, deepSeekCauses, nil},
}

// apiAccountTools are the prepaid pay-as-you-go API accounts (D543/D544): money only, no quota
// windows or resets. Every other tool's accounts are subscriptions.
var apiAccountTools = map[string]bool{"deepseek": true}

var toolPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)
var refPattern = regexp.MustCompile(`^[a-f0-9]{16}$`)

// CanonicalTool uses fixed source aliases only; it never creates a tool id from
// an arbitrary profile, login, endpoint, or provider label.
func CanonicalTool(value string) string { return toolid.Canonical(value) }
func declaredID(plan string) string     { return "declared:" + url.PathEscape(plan) }
func declaredKey(id string) (string, bool) {
	if !strings.HasPrefix(id, "declared:") {
		return "", false
	}
	key, err := url.PathUnescape(strings.TrimPrefix(id, "declared:"))
	return key, err == nil && key != "" && declaredID(key) == id
}
func takesPastedKey(tool string) bool {
	return slices.ContainsFunc(titles, func(t title) bool { return t.ID == tool && t.PastedKey })
}
func rowTitle(id string) (Name, *string, int) {
	for i, t := range titles {
		if t.ID == id {
			var vendor *string
			if t.Vendor != "" {
				value := t.Vendor
				vendor = &value
			}
			return Name{EN: t.EN, ZH: t.ZH}, vendor, i
		}
	}
	return Name{EN: "AI tool", ZH: "AI 工具"}, nil, len(titles)
}
func safeRef(ref *string, off bool) *string {
	if off || ref == nil || !refPattern.MatchString(*ref) {
		return nil
	}
	value := *ref
	return &value
}

// Values are compiled labels, never provider names. Lookup is exact after case
// folding; unknown harness plans export only {id:"unknown"}.
var plans = map[string]Name{
	"free": {EN: "Free", ZH: "免费"}, "plus": {EN: "Plus", ZH: "Plus"}, "pro": {EN: "Pro", ZH: "Pro"},
	"max": {EN: "Max", ZH: "Max"}, "team": {EN: "Team", ZH: "团队"}, "teams": {EN: "Teams", ZH: "团队"},
	"business": {EN: "Business", ZH: "商业版"}, "enterprise": {EN: "Enterprise", ZH: "企业版"},
	"ultra": {EN: "Ultra", ZH: "Ultra"}, "premium": {EN: "Premium", ZH: "Premium"},
	"grok build": {EN: "Grok Build", ZH: "Grok Build"}, "the x subscription": {EN: "The X Subscription", ZH: "The X Subscription"},
	"glm coding plan": {EN: "GLM Coding Plan", ZH: "GLM Coding Plan"},
	"kimi code":       {EN: "Kimi Code", ZH: "Kimi Code"}, "kimi code (china)": {EN: "Kimi Code (China)", ZH: "Kimi Code（中国）"},
	"minimax": {EN: "MiniMax", ZH: "MiniMax"},
}

// codexPlans: Codex reports its three Pro tiers as plan ids. Codex's own status view names them by
// monthly price (codex-rs tui subscription.rs: ProLite "Pro 100", Pro "Pro 200", ProMax "Pro 500"),
// as do the plan catalogue and Token Monitor (src/shared/providers/codex/limits.js). The id is kept
// for matching; only the name changes.
var codexPlans = map[string]string{
	"prolite": "prolite", "pro_lite": "prolite", "pro-lite": "prolite", "pro lite": "prolite",
	"pro":    "pro",
	"promax": "promax", "pro_max": "promax", "pro-max": "promax", "pro max": "promax",
}
var codexPlanNames = map[string]string{"prolite": "Pro 100", "pro": "Pro 200", "promax": "Pro 500"}

var unknownPlanName = Name{EN: "Unknown plan", ZH: "未知套餐"}

// PlanLabel resolves labels for callers that display plain text.
func PlanLabel(tool, raw string) string {
	return PlanDisplayLabel(tool, raw, "", false)
}

// PlanDisplayLabel resolves a plan using the same names as the account and row.
func PlanDisplayLabel(tool, raw, custom string, chinese bool) string {
	p := resolvePlan(CanonicalTool(tool), raw, custom)
	if p.Name == nil {
		return ""
	}
	if chinese {
		return p.Name.ZH
	}
	return p.Name.EN
}

// kiroPlans: the Kiro CLI reports its tier in capitals ("KIRO PRO+"). The plus is part of the tier
// name, so Pro+ stays apart from Pro (CodexBar 1ebab5e46, behaviour only).
var kiroPlans = map[string]string{"free": "Free", "pro": "Pro", "pro+": "Pro+", "power": "Power"}

func kiroPlan(raw string) (id, name string, ok bool) {
	words := strings.Fields(strings.ToLower(raw))
	if len(words) != 2 || words[0] != "kiro" {
		return "", "", false
	}
	tier, ok := kiroPlans[words[1]]
	if !ok {
		return "", "", false
	}
	return "kiro-" + words[1], "Kiro " + tier, true
}

func planValue(tool, raw, declared string) Plan {
	if declared != "" {
		return declaredPlanValue(declared, "")
	}
	return resolvePlan(tool, raw, "")
}

func declaredPlanValue(id, custom string) Plan {
	p := resolvePlan("", id, custom)
	p.ID = id // stable key used to match the user's declaration and its windows
	if p.Name == nil {
		name := unknownPlanName
		p.Name = &name
	}
	return p
}

func resolvePlan(tool, raw, custom string) Plan {
	if custom != "" {
		return Plan{ID: raw, Name: &Name{EN: custom, ZH: custom, UserAuthored: true}}
	}
	id := strings.ToLower(strings.TrimSpace(raw))
	if name := cataloguePlanNames[id]; name != "" {
		return Plan{ID: id, Name: &Name{EN: name, ZH: name}}
	}
	if tool == "codex" {
		if canonical, ok := codexPlans[id]; ok {
			label := codexPlanNames[canonical]
			return Plan{ID: canonical, Name: &Name{EN: label, ZH: label}}
		}
	}
	if name, ok := plans[id]; ok {
		return Plan{ID: id, Name: &name}
	}
	if tool == "kiro" {
		if id, label, ok := kiroPlan(raw); ok {
			return Plan{ID: id, Name: &Name{EN: label, ZH: label}}
		}
	}
	// Cursor's reader has its own fixed vocabulary, not arbitrary plan suffixes.
	if strings.HasPrefix(id, "cursor ") {
		suffix := strings.TrimPrefix(id, "cursor ")
		switch suffix {
		case "hobby", "pro", "pro+", "pro-plus", "ultra", "business", "teams", "plus", "premium", "super", "free":
			name := Name{EN: "Cursor " + suffix, ZH: "Cursor " + suffix}
			return Plan{ID: "cursor-" + suffix, Name: &name}
		}
	}
	if id == "" {
		return Plan{ID: "unknown"}
	}
	name := unknownPlanName
	return Plan{ID: "unknown", Name: &name}
}

var limitKeys = map[string]bool{"main": true, "reserve": true, "premium_interactions": true, "code_review": true, "requests": true, "tokens": true, "spend": true, "credits": true, "five_hour": true, "daily": true, "weekly": true, "monthly": true, "mcp": true, "claude_gpt": true, "gemini_argon": true, "other": true, "kiro_credits": true, "kiro_agentic_requests": true}
var poolKeys = map[string]bool{"main": true, "reserve": true, "code_review": true, "premium_interactions": true, "other": true}

// planLimitNames: what a reader calls the plan's own included quota (Grok Build and Cursor "Included", Grok's older
// "Legacy included", MiniMax "Coding"). Such a window is named by its period, never "Other limit" (#2988).
var planLimitNames = map[string]bool{"Included": true, "Legacy included": true, "Coding": true}

func limitKey(raw string) string {
	if raw == "" || planLimitNames[raw] {
		return "main"
	}
	if limitKeys[raw] {
		return raw
	}
	// D417: the ZCode MCP allowance names itself; the reader reports it as "MCP".
	if raw == "MCP" {
		return "mcp"
	}
	// b8-owner-1: Antigravity's reviewed quota group names (quota.antigravityGroupName) name their pools.
	if key, ok := namedLimits[raw]; ok {
		return key
	}
	// D507: Kiro's two monthly pools name themselves (display name or resource type, any case).
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "credit", "credits":
		return "kiro_credits"
	case "agentic request", "agentic requests":
		return "kiro_agentic_requests"
	}
	return "other"
}

// LimitKey is the key a window tells a reader's raw limit name as, for a ledger that kept the raw name.
func LimitKey(raw string) string { return limitKey(raw) }

// D417: an extra window is named by what it is. These short forms are the labels the widget and the
// cockpit column show in full (at most 6 characters), so neither surface clips or abbreviates them.
var scopeLabels = map[string]string{"opus": "Opus", "sonnet": "Sonnet", "fable": "Fable", "gemini-2.5-pro": "Pro", "gemini-2.5-flash": "Flash"}

// otherModelLabel is the D516 glossary label of a per-model quota without a reviewed model name (G8): "Other model" /
// 其他模型, numbered only when an account has two or more of them.
func otherModelLabel(n, count int) Text {
	if count < 2 {
		return Text{EN: "Other model", ZH: "其他模型"}
	}
	return Text{EN: "Other model " + strconv.Itoa(n), ZH: "其他模型 " + strconv.Itoa(n)}
}

func isOtherModel(v WindowInput, scope *ModelScope, key string) bool {
	return v.OtherModel && key == "other" && scope != nil && len(scope.Models) == 1 && scope.Models[0] == "unknown"
}

func otherModelCount(raw []WindowInput) int {
	n := 0
	for _, v := range raw {
		if scope, ok := modelScope(v.ModelIDs); ok && isOtherModel(v, scope, limitKey(v.Limit)) {
			n++
		}
	}
	return n
}

// ScopeLabel is the fixed label a reviewed single-model scope shows (scopeLabels), so a reader can keep its other
// windows' names distinct from it.
func ScopeLabel(model string) (string, bool) {
	label, ok := scopeLabels[model]
	return label, ok
}

// namedLimits: a provider's reviewed pool name, its limit key and the short label (at most 6 characters) both
// surfaces show in full. Antigravity's Claude/GPT and Gemini 4 Argon groups (b8-owner-1); the Gemini group is
// the account's main pool and "Other models" stays generic.
var namedLimits = map[string]string{"Claude/GPT": "claude_gpt", "Gemini 4 Argon": "gemini_argon"}
var namedLimitLabels = map[string]string{"claude_gpt": "C/GPT", "gemini_argon": "Argon"}

// These groups have their own allowances even when the reader supplies no model list.
func separatePool(w Window) bool {
	_, named := namedLimitLabels[w.LimitKey]
	return named || w.limitName == "Other models"
}

// PoolClaude and PoolGPT are the two families of the shared pool, cut from its reviewed name.
var PoolClaude, PoolGPT, _ = strings.Cut("Claude/GPT", "/")

// PoolMember is the one family a shared pool's model list named (CodexBar@4f9045bfa): Antigravity's Claude/GPT group
// that lists only Claude or only GPT models. It changes the label alone; the limit key and window ID stay the pool's.
func PoolMember(limit, name string) (string, bool) {
	if namedLimits[limit] == "claude_gpt" && (name == PoolClaude || name == PoolGPT) {
		return name, true
	}
	return "", false
}

// genericLimitLabel names a limit nothing else identifies.
var genericLimitLabel = Text{EN: "Other limit", ZH: "其他额度"}
var fiveHourLabel = Text{EN: "5 hours", ZH: "5 小时"}

// distinctLabels keeps two windows of one account from sharing a name (#2988). Every unnamed limit is numbered when
// there is more than one; any other name shared over one period stays on the plan's own window and the rest are
// numbered. It runs on the sorted windows, where unnamed limits stand in the order of the reader's own names, so a
// number stays on its limit as readings change.
func distinctLabels(windows []Window) {
	groups := map[string][]int{}
	for i, w := range windows {
		// A reviewed model or pool name already says which limit it is. Only a name that says no more than the
		// period, or nothing at all, can leave two windows alike.
		if _, period := role(string(w.Role)); w.Label != period && w.Label != genericLimitLabel && w.Label != fiveHourLabel {
			continue
		}
		key := w.Label.EN
		if w.Label != genericLimitLabel && w.DurationSeconds != nil {
			key += "\x00" + strconv.FormatInt(*w.DurationSeconds, 10)
		}
		groups[key] = append(groups[key], i)
	}
	for _, members := range groups {
		if len(members) < 2 {
			continue
		}
		first := 1
		if windows[members[0]].Label != genericLimitLabel {
			own := func(w Window) bool { return PlanWide(w) && w.LimitKey == "main" }
			sort.SliceStable(members, func(a, b int) bool { return own(windows[members[a]]) && !own(windows[members[b]]) })
			members, first = members[1:], 2
		}
		for n, i := range members {
			suffix := " " + strconv.Itoa(first+n)
			windows[i].Label = Text{EN: windows[i].Label.EN + suffix, ZH: windows[i].Label.ZH + suffix}
		}
	}
}

// PeriodNamed: the window's name says its period and no more. A further limit over that period has a number (#2988), a
// model or a pool its own name.
func PeriodNamed(w Window) bool {
	_, period := role(string(w.Role))
	return w.Role != RoleOther && (w.Label == period || w.Label == fiveHourLabel)
}

// unnumbered takes off the number distinctLabels adds: the same one, 1 to 64, in both languages.
func unnumbered(label Text) (Text, bool) {
	i := strings.LastIndexByte(label.EN, ' ')
	if i < 0 {
		return label, false
	}
	suffix := label.EN[i:]
	n, err := strconv.Atoi(suffix[1:])
	if err != nil || n < 1 || n > 64 || suffix[1:] != strconv.Itoa(n) || !strings.HasSuffix(label.ZH, suffix) {
		return label, false
	}
	return Text{EN: label.EN[:i], ZH: strings.TrimSuffix(label.ZH, suffix)}, true
}

// windowLabel is the one label for a window: a single reviewed model scope names the model, the
// MCP key names itself, an unknown limit stays generic, and anything else keeps its role label.
// SafeScopeName reduces a provider-supplied model name to what fits the label column in full: letters,
// digits and . + - joined by single spaces, at most 6 characters. Empty when nothing safe remains.
func SafeScopeName(raw string) string {
	var out []rune
	space := false
	for _, c := range raw {
		switch {
		case unicode.IsLetter(c) || unicode.IsDigit(c) || c == '.' || c == '+' || c == '-':
			if space && len(out) > 0 {
				out = append(out, ' ')
			}
			space = false
			out = append(out, c)
		default:
			space = true
		}
		if len(out) >= 6 {
			break
		}
	}
	return strings.TrimSpace(string(out))
}

func windowLabel(r Role, duration *int64, key string, scope *ModelScope, name string) Text {
	if scope != nil && len(scope.Models) == 1 {
		if name, ok := scopeLabels[scope.Models[0]]; ok {
			return Text{EN: name, ZH: name}
		}
	}
	if key == "mcp" {
		return Text{EN: "MCP", ZH: "MCP"}
	}
	// An unreviewed model scope still names itself by its safe provider name.
	if scope != nil && len(scope.Models) == 1 && scope.Models[0] == "unknown" && key == "other" && name != "" {
		return Text{EN: name, ZH: name}
	}
	if key == "claude_gpt" {
		if member, ok := PoolMember("Claude/GPT", name); ok {
			return Text{EN: member, ZH: member}
		}
	}
	if name, ok := namedLimitLabels[key]; ok {
		return Text{EN: name, ZH: name}
	}
	switch key {
	case "kiro_credits":
		return Text{EN: "Credit", ZH: "积分"}
	case "kiro_agentic_requests":
		return Text{EN: "Agent", ZH: "智能体"}
	}
	if key == "other" {
		return genericLimitLabel
	}
	if r == RoleSession && duration != nil && *duration == 5*3600 {
		return fiveHourLabel
	}
	_, label := role(string(r))
	return label
}
func poolKey(raw string) string {
	if raw == "" {
		return "main"
	}
	if poolKeys[raw] {
		return raw
	}
	return "other"
}
