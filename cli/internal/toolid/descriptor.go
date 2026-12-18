// SPDX-License-Identifier: MIT
package toolid

import (
	"maps"
	"slices"
)

// Descriptor is the stable presentation contract for a provider.
type Descriptor struct {
	ID                     string            `json:"id"`
	ReaderName             string            `json:"readerName"`
	ConsentName            string            `json:"consentName"`
	EN                     string            `json:"en"`
	ZH                     string            `json:"zh"`
	Developer              string            `json:"developer"`
	Vendor                 string            `json:"vendor"`
	Logo                   string            `json:"logo"`
	Abbreviation           string            `json:"abbreviation"`
	Aliases                []string          `json:"aliases"`
	HistorySources         []string          `json:"historySources"`
	BindingPolicy          string            `json:"bindingPolicy"`
	FirstRunKeychain       bool              `json:"firstRunKeychain"`
	LoginSourceEN          string            `json:"loginSourceEN"`
	LoginSourceZH          string            `json:"loginSourceZH"`
	ManualKey              bool              `json:"manualKey"`
	AutoRuntime            bool              `json:"autoRuntime"`
	UpdateRuntime          bool              `json:"updateRuntime"`
	CredentialKind         string            `json:"credentialKind"`
	LoginPath              string            `json:"loginPath"`
	CompactLoginPath       string            `json:"compactLoginPath"`
	LoginLabel             string            `json:"loginLabel"`
	HistoryPath            string            `json:"historyPath"`
	TimeRules              bool              `json:"timeRules"`
	EstablishedPlaceholder bool              `json:"establishedPlaceholder"`
	ResetCardSource        string            `json:"resetCardSource"`
	RuntimeLabelEN         string            `json:"runtimeLabelEN"`
	RuntimeLabelZH         string            `json:"runtimeLabelZH"`
	WindowNames            map[string]string `json:"windowNames"`
}

var descriptors = []Descriptor{
	{ID: "claude", FirstRunKeychain: true, LoginSourceEN: "Claude login in the macOS Keychain or .credentials.json in the Claude profile", LoginSourceZH: "macOS 钥匙串中的 Claude 登录，或 Claude 配置目录中的 .credentials.json", ReaderName: "Claude", ConsentName: "Claude Code", EN: "Claude Code", Developer: "anthropic", Vendor: "claude", Logo: "claude", Abbreviation: "CL", CredentialKind: "keychain", LoginLabel: "claudeLogin", BindingPolicy: "account-at-read"},
	{ID: "codex", LoginSourceEN: "Quota token in ~/.codex/auth.json", LoginSourceZH: "~/.codex/auth.json 里的额度令牌", UpdateRuntime: true, EN: "Codex", Developer: "openai", Vendor: "openai", Logo: "openai", Abbreviation: "CX", CredentialKind: "runtime", LoginPath: "~/.codex/auth.json", BindingPolicy: "account-at-read", RuntimeLabelEN: "Codex local app server (account/rateLimits/read)", RuntimeLabelZH: "Codex 本机服务的额度接口（account/rateLimits/read）"},
	{ID: "cursor", EN: "Cursor", Vendor: "cursor", Logo: "cursor", Abbreviation: "CU", CredentialKind: "login", LoginPath: "~/Library/Application Support/Cursor/User/globalStorage/state.vscdb", CompactLoginPath: "~/…/Cursor/User/globalStorage/state.vscdb"},
	{ID: "copilot", ReaderName: "Copilot", ConsentName: "GitHub Copilot", EN: "GitHub Copilot", Vendor: "copilot", Logo: "copilot", Abbreviation: "CP", CredentialKind: "runtime", RuntimeLabelEN: "GitHub Copilot local quota endpoint (account.getQuota)", RuntimeLabelZH: "GitHub Copilot 本机服务的额度接口（account.getQuota）"},
	{ID: "gemini", LoginSourceEN: "~/.gemini/oauth_creds.json", LoginSourceZH: "~/.gemini/oauth_creds.json", ReaderName: "Gemini", ConsentName: "Gemini", EN: "Gemini CLI", Developer: "google", Abbreviation: "GE", CredentialKind: "login", LoginPath: "~/.gemini/oauth_creds.json"},
	{ID: "grok", ReaderName: "Grok", ConsentName: "Grok", EN: "Grok Build", Developer: "xai", Abbreviation: "GR", CredentialKind: "login", LoginPath: "~/.grok/auth.json"},
	{ID: "kimi", ManualKey: true, ReaderName: "Kimi", ConsentName: "Kimi", EN: "Kimi Code", Developer: "kimi", Vendor: "kimi", Logo: "kimi", Abbreviation: "KI", CredentialKind: "login", LoginPath: "~/.kimi-code/credentials/kimi-code.json"},
	{ID: "zai", LoginSourceEN: "~/.zcode/v2/ (settings, config and credentials); macOS Keychain if bound", LoginSourceZH: "~/.zcode/v2/（设置、配置与登录文件）；绑定时会用 macOS 钥匙串", WindowNames: map[string]string{"mcp": "MCP"}, ManualKey: true, ReaderName: "Z.ai", ConsentName: "ZCode", EN: "ZCode / GLM", Developer: "zhipuai", Vendor: "glm", Logo: "zai-white", Abbreviation: "GL", CredentialKind: "keychain", LoginLabel: "zcodeLogin", HistoryPath: "~/.zcode/cli/db/db.sqlite", TimeRules: true, EstablishedPlaceholder: true, ResetCardSource: "zcode-account", BindingPolicy: "account-at-read"},
	{ID: "qwen", EN: "Qwen", Developer: "alibaba", Abbreviation: "QW"},
	{ID: "opencodego", ManualKey: true, ReaderName: "OpenCode", ConsentName: "OpenCode", EN: "OpenCode Go", Vendor: "opencode", Logo: "opencode", Abbreviation: "OC", CredentialKind: "key"},
	{ID: "kiro", WindowNames: map[string]string{"kiro_credits": "Credit", "kiro_agentic_requests": "Agent"}, EN: "Kiro", CredentialKind: "runtime", RuntimeLabelEN: "Kiro local usage endpoint (_kiro/account/getUsage)", RuntimeLabelZH: "Kiro 本机服务的用量接口（_kiro/account/getUsage）"},
	{ID: "amp", EN: "Amp"},
	{ID: "droid", EN: "Droid"},
	{ID: "antigravity", WindowNames: map[string]string{"claude_gpt": "C/GPT", "gemini_argon": "Argon"}, AutoRuntime: true, EN: "Antigravity", CredentialKind: "runtime", RuntimeLabelEN: "Antigravity language server at 127.0.0.1 or the local Antigravity CLI", RuntimeLabelZH: "Antigravity 本机语言服务（127.0.0.1）或本机 CLI"},
	{ID: "minimax", ManualKey: true, EN: "MiniMax", Developer: "minimax", Abbreviation: "MM", CredentialKind: "key"},
	{ID: "deepseek", ManualKey: true, ReaderName: "DeepSeek", ConsentName: "DeepSeek", EN: "DeepSeek API", CredentialKind: "key"},
}

// Descriptors returns the catalogue in engine row order, with aliases and ledger
// sources derived from the canonical source mapping.
func compileDescriptors() []Descriptor {
	out := append([]Descriptor(nil), descriptors...)
	for i := range out {
		d := &out[i]
		d.ZH = d.EN
		if d.WindowNames == nil {
			d.WindowNames = map[string]string{}
		}
		if d.ReaderName == "" {
			d.ReaderName = d.EN
		}
		if d.ConsentName == "" {
			d.ConsentName = d.EN
		}
		if d.BindingPolicy == "" {
			d.BindingPolicy = "none"
		}
		d.Aliases = []string{}
		d.HistorySources = []string{}
		for source, alias := range aliases {
			if alias.tool != d.ID {
				continue
			}
			if source != d.ID {
				d.Aliases = append(d.Aliases, source)
			}
			if alias.ledger {
				d.HistorySources = append(d.HistorySources, source)
			}
		}
		slices.Sort(d.Aliases)
		slices.Sort(d.HistorySources)
	}
	return out
}

var catalogue = compileDescriptors()

func copyDescriptor(d Descriptor) Descriptor {
	d.Aliases = slices.Clone(d.Aliases)
	d.HistorySources = slices.Clone(d.HistorySources)
	d.WindowNames = maps.Clone(d.WindowNames)
	return d
}

func Descriptors() []Descriptor {
	out := make([]Descriptor, len(catalogue))
	for i, d := range catalogue {
		out[i] = copyDescriptor(d)
	}
	return out
}

func Provider(id string) Descriptor {
	id = Canonical(id)
	for _, d := range catalogue {
		if d.ID == id {
			return copyDescriptor(d)
		}
	}
	return Descriptor{}
}

// WindowName resolves a reviewed provider limit key to its short label.
func WindowName(key string) (string, bool) {
	for _, d := range catalogue {
		if label, ok := d.WindowNames[key]; ok {
			return label, true
		}
	}
	return "", false
}
