// SPDX-License-Identifier: MIT
package shapecapture

import (
	"regexp"
	"strconv"
	"strings"
)

// Public vocabularies (#914 review macrev2-914-1). A shape keeps a selector, model id, label or
// endpoint path only when every part of it is a public vendor word or a version number, so a
// custom provider, model alias, label or path that names a project or a person never survives,
// even when it has the right shape.

func words(s string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(s) {
		m[w] = true
	}
	return m
}

// refParts: the words selectors, plan kinds and bucket ids are made of (ZCode zcodeProviderIDs,
// zcodeSelectionSlot and its store entry names; OpenCode provider ids; Antigravity bucket ids).
var refParts = words(`builtin preset custom coding plan start team individual account provider oauth user info api
	key zai bigmodel zhipu zhipuai zcodejwttoken jwt token anthropic openai google gemini vertex opencode go kimi for
	moonshot moonshotai cn deepseek openrouter minimax qwen alibaba dashscope xai grok github copilot amazon bedrock
	azure ollama lmstudio claude gpt weekly session five hour 5h 5 argon pro flash models model other default`)

// publicModelIDs: the reviewed public vendor model ids a shape may keep (R11 ruling on #914, round
// 3). A model id is kept only when it equals one of these, or a published catalog id or alias
// (Env.ModelIDs), ignoring case; there is no partial, prefix or glued-token matching, so any
// other id, including an alias that starts like a public one, is <string>.
var publicModelIDs = func() map[string]bool {
	m := words(`claude-opus-4-5 claude-opus-4-5-20251101 claude-opus-4-5[1m] claude-sonnet-4-5 claude-sonnet-4-5-20250929
	claude-sonnet-4-5[1m] claude-haiku-4-5 claude-haiku-4-5-20251001 claude-opus-4-1 claude-opus-4-1-20250805 claude-opus-4
	claude-opus-4-20250514 claude-sonnet-4 claude-sonnet-4-20250514 claude-sonnet-4@20250514 claude-3-7-sonnet-20250219
	claude-3-5-haiku-20241022 opus sonnet haiku opus[1m] sonnet[1m] opusplan default
	gpt-5 gpt-5-codex gpt-5-mini gpt-5-nano gpt-5.1 gpt-5.1-codex gpt-5.1-codex-max gpt-5.1-codex-mini gpt-5.2 gpt-5.2-codex
	gpt-5.5 gpt-4.1 gpt-4.1-mini gpt-4o gpt-4o-mini o3 o3-mini o4-mini codex-mini-latest gpt-oss-120b gpt-oss-20b
	gemini-2.5-pro gemini-2.5-flash gemini-2.5-flash-lite gemini-3-pro gemini-3-pro-preview gemini-3-pro-high gemini-3-pro-low
	gemini-3-flash gemini-3-flash-preview
	glm-4.5 glm-4.5-air glm-4.5-flash glm-4.6 glm-4.6v glm-4.7 glm-5 glm-5.1 glm-5.3 glm-5.3-flash glm4.5 glm4.6
	zai/glm-4.5 zai/glm-4.6 zai/glm-4.7 zai-coding-plan/glm-4.6 zai-coding-plan/glm-4.7 zhipuai/glm-4.6
	kimi-k2 kimi-k2-thinking kimi-k2-turbo-preview kimi-for-coding deepseek-chat deepseek-reasoner deepseek-v3.1 deepseek-v3.2
	qwen3-coder qwen3-coder-plus qwen3-max minimax-m2 minimax-m2.1 grok-4 grok-4-fast grok-4.1-fast grok-code-fast-1`)
	// Antigravity reports its models as numbered vendor placeholders.
	for i := 0; i < 100; i++ {
		m["model_placeholder_m"+strconv.Itoa(i)] = true
	}
	return m
}()

// modelPublic: exact (case-insensitive) membership in the fixed list or the published catalog.
func modelPublic(s string, published map[string]bool) bool {
	low := strings.ToLower(s)
	return publicModelIDs[low] || published[low]
}

// versionToken: a version number in a label or selector part (4, 4.5, 5h, k2, m26).
var versionToken = regexp.MustCompile(`^[a-z]{0,2}[0-9]{1,8}([a-z]{1,2}[0-9]{0,4})?$`)

// labelWords: the words of vendor quota group, model and plan names (Antigravity
// RetrieveUserQuotaSummary groups, clientModelConfigs labels, plan names).
var labelWords = words(`gemini claude gpt and & models model pro flash argon high low medium thinking weekly limit
	hour session sonnet opus haiku free ultra plus team teams enterprise individual standard lite quota other image
	agent fast mini tab premium business starter max preview deep think oss nano quick remaining 5-hour five
	resets daily monthly usage`)

var labelSplit = regexp.MustCompile(`[\s/()]+`)

func labelPublic(s string) bool {
	n := 0
	for _, w := range labelSplit.Split(strings.ToLower(s), -1) {
		if w == "" {
			continue
		}
		n++
		if !labelWords[w] && !versionToken.MatchString(w) {
			return false
		}
	}
	return n > 0
}

// vendorPaths: the documented API base paths an endpoint may keep; any other path (a project or
// deployment id, a relay route) is cut and only the host is written.
var vendorPaths = words(`/ /v1 /v1beta /api/v1 /api/anthropic /api/coding/paas/v4 /api/paas/v4 /anthropic
	/compatible-mode/v1 /api/coding /coding/v1 /zcode-plan`)
