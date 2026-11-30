// SPDX-License-Identifier: MIT
package shapecapture

import (
	"regexp"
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

// modelFamilies: the vendor families a model id may start with; modelWords: the words that may
// follow (tiers, modes, sizes). Anything else in an id makes it <string>.
var modelFamilies = words(`claude gpt chatgpt o1 o3 o4 codex gemini gemma glm chatglm kimi moonshot deepseek qwen qwq
	minimax abab grok llama mistral mixtral codestral devstral magistral kat doubao ernie phi sonnet opus haiku model
	big gpt-oss`)
var modelWords = words(`pro flash lite high low medium mini nano max turbo preview latest exp experimental thinking
	think fast coder code instruct chat air airx plus ultra opus sonnet haiku codex spark reasoner reasoning vision
	oss placeholder base it x v m k r a b free beta long context fp8 int4 omni audio realtime search image edge
	plan tools tool agent ai standard pickle default auto`)
var modelVendors = words(`anthropic openai google gemini vertex zai zhipuai bigmodel moonshotai deepseek openrouter
	minimax qwen alibaba xai grok meta mistral github copilot amazon bedrock azure opencode models`)

// versionToken: 4, 4.5, 20251101, 4o, k2, m26, r1, a35b, 480b, v3p1, 1m.
var versionToken = regexp.MustCompile(`^[a-z]{0,2}[0-9]{1,8}([a-z]{1,2}[0-9]{0,4})?$`)

var modelSplit = regexp.MustCompile(`[-_.:@\[\]]+`)

func modelPublic(s string) bool {
	low := strings.ToLower(s)
	parts := strings.Split(low, "/")
	for _, v := range parts[:len(parts)-1] {
		if !modelVendors[v] {
			return false
		}
	}
	id := parts[len(parts)-1]
	toks := []string{}
	for _, t := range modelSplit.Split(id, -1) {
		if t != "" {
			toks = append(toks, t)
		}
	}
	if len(toks) == 0 {
		return false
	}
	if !modelFamilies[toks[0]] && !(len(toks) > 1 && modelFamilies[toks[0]+"-"+toks[1]]) {
		// a family glued to its version (glm4, gpt4o, o3mini) counts too
		if m := regexp.MustCompile(`^([a-z]+)([0-9].*)$`).FindStringSubmatch(toks[0]); m == nil || !modelFamilies[m[1]] {
			return false
		}
	}
	for _, t := range toks[1:] {
		if !modelWords[t] && !modelFamilies[t] && !versionToken.MatchString(t) {
			return false
		}
	}
	return true
}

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
