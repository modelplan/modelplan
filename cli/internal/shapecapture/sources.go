// SPDX-License-Identifier: MIT
package shapecapture

import (
	"os"
	"path/filepath"
	"runtime"
	"sort"
)

// Source is one file family a reader consumes.
type Source struct {
	Label  string   // logical name used in output; never a real path
	Glob   []string // patterns under the tool root
	Format string   // json, jsonl or sqlite
	Newest int      // how many newest matching files to sample
	Allow  Allow
	Tables []string // sqlite only: allow-listed table names
	// File, when set and non-empty, names the one file the reader consumes instead of Glob
	// (the reader's own override variable, e.g. MODELPLAN_ZCODE_DB).
	File func(Env) string
	// Root, when set, replaces the tool root for this source.
	Root func(Env) string
	// RootKind RefMap: the file's top level is an object keyed by selectors (a credential store).
	RootKind Kind
	// Confirm, when set, says why the app itself reads this source only after a consent or
	// Keychain step; the capture then reads it only after an explicit yes (Env.Confirm).
	Confirm string
	// Gate (live sources): the label of the source this one depends on; its prompt is asked
	// first and a No skips this source without asking or running the reader.
	Gate string
	// Live (format "live") names the in-memory response Env.Live returns for this source; no
	// file is read. Format "presence" records only whether the file exists; nothing is opened.
	Live string
}

// Tool is one supported tool.
type Tool struct {
	Name    string
	Root    func(Env) string
	Sources []Source
	Note    string // shown in the manifest when nothing can be captured
}

// Env carries the locations a capture may read.
type Env struct {
	Home     string
	CacheDir string
	Getenv   func(string) string
	// Live runs a reader once for exactly the named responses (methods) and returns their
	// in-memory bodies; doctor shapes wires the Antigravity reader here, under that reader's
	// consent. It is called only with methods whose prompts were answered yes; nil skips them.
	Live func(methods []string) map[string][]byte
	// ModelIDs: the published catalog's model ids and harness aliases, lowercased; a model id is
	// kept when it equals one of them or the fixed public list (exact match only).
	ModelIDs map[string]bool
	// Confirm asks before a Source with Confirm set is read; nil or false skips it unread.
	Confirm func(tool string, s Source) bool
	// HistoryRefused reports that the app would not read the tool's local history now (refused,
	// not granted, or readers off); its file sources then need a Confirm yes like any gated one.
	HistoryRefused func(tool string) bool
}

func (e Env) env(k string) string {
	if e.Getenv != nil {
		return e.Getenv(k)
	}
	return os.Getenv(k)
}

func under(sub ...string) func(Env) string {
	return func(e Env) string { return filepath.Join(append([]string{e.Home}, sub...)...) }
}

var common = Allow{
	"type": Enum, "role": Enum, "status": Enum, "model": Model, "effort": Enum, "speed": Enum,
	"timestamp": Time, "input_tokens": Struct, "output_tokens": Struct, "total_tokens": Struct,
}

func merge(parts ...Allow) Allow {
	out := Allow{}
	for _, p := range parts {
		for k, v := range p {
			out[k] = v
		}
	}
	return out
}

// Tools lists the supported tools in a fixed order.
func Tools() []Tool {
	return []Tool{
		{Name: "codex", Root: func(e Env) string {
			if h := e.env("CODEX_HOME"); h != "" && filepath.IsAbs(h) {
				return h
			}
			return filepath.Join(e.Home, ".codex")
		}, Sources: []Source{
			{Label: "sessions", Glob: []string{"sessions/*/*/*/*.jsonl"}, Format: "jsonl", Newest: 3, Allow: merge(common, Allow{
				"payload": Struct, "info": Struct, "total_token_usage": Struct, "last_token_usage": Struct,
				"cached_input_tokens": Struct, "reasoning_output_tokens": Struct, "model_context_window": Struct,
				"rate_limits": Struct, "primary": Struct, "secondary": Struct, "used_percent": Struct,
				"window_minutes": Struct, "resets_in_seconds": Struct, "resets_at": Time, "plan_type": Enum,
				"credits": Struct, "has_credits": Struct, "unlimited": Struct, "balance": Struct,
				"reasoning_effort": Enum, "service_tier": Enum, "collaboration_mode": Struct, "mode": Enum,
				"settings": Struct, "started_at_ms": Time, "duration_ms": Struct, "item": Struct, "usage": Struct,
				"error": Struct, "turn_id": Struct, "id": Struct,
			})},
			{Label: "auth", Confirm: "Codex sign-in file (auth.json): key names and value types only", Glob: []string{"auth.json"}, Format: "json", Newest: 1, Allow: Allow{
				"auth_mode": Enum, "tokens": Struct, "id_token": Struct, "access_token": Struct,
				"refresh_token": Struct, "account_id": Struct, "last_refresh": Time, "OPENAI_API_KEY": Struct,
			}},
		}},
		{Name: "claude", Root: func(e Env) string {
			if h := e.env("CLAUDE_CONFIG_DIR"); h != "" && filepath.IsAbs(h) {
				return h
			}
			return filepath.Join(e.Home, ".claude")
		}, Sources: []Source{
			{Label: "sessions", Glob: []string{"projects/*/*.jsonl"}, Format: "jsonl", Newest: 3, Allow: merge(common, Allow{
				"message": Struct, "usage": Struct, "cache_creation_input_tokens": Struct, "cache_read_input_tokens": Struct,
				"cache_creation": Struct, "ephemeral_5m_input_tokens": Struct, "ephemeral_1h_input_tokens": Struct,
				"service_tier": Enum, "stop_reason": Enum, "requestId": Struct, "thinkingDurationMs": Struct,
				"isSidechain": Struct, "isMeta": Struct, "isCompactSummary": Struct, "content": Struct,
				"cwd": Struct, "sessionId": Struct, "version": Struct, "gitBranch": Struct, "userType": Enum,
				"uuid": Struct, "parentUuid": Struct, "id": Struct,
			})},
			{Label: "credentials", Confirm: "Claude Code sign-in file (.credentials.json): key names, plan tier and value types only", Glob: []string{".credentials.json"}, Format: "json", Newest: 1, Allow: Allow{
				"claudeAiOauth": Struct, "accessToken": Struct, "refreshToken": Struct, "expiresAt": Time,
				"scopes": Struct, "subscriptionType": Enum, "rateLimitTier": Enum,
			}},
			// The GLM / Z.ai route through Claude Code (quota.zaiConfiguredKeyCode): endpoint host,
			// model overrides, whether a token is set (never the token).
			{Label: "settings", Confirm: "Claude Code settings.json (may hold a Z.ai key in env): endpoint host, model ids, key present or not", Glob: []string{"settings.json"}, Format: "json", Newest: 1, Allow: Allow{
				"env": Struct, "ANTHROPIC_BASE_URL": Endpoint, "ANTHROPIC_AUTH_TOKEN": Struct, "ANTHROPIC_API_KEY": Struct,
				"ANTHROPIC_MODEL": Model, "ANTHROPIC_SMALL_FAST_MODEL": Model, "ANTHROPIC_DEFAULT_OPUS_MODEL": Model,
				"ANTHROPIC_DEFAULT_SONNET_MODEL": Model, "ANTHROPIC_DEFAULT_HAIKU_MODEL": Model, "model": Model,
			}},
		}},
		{Name: "gemini", Root: func(e Env) string {
			if h := e.env("MODELPLAN_GEMINI_HOME"); h != "" && filepath.IsAbs(h) {
				return filepath.Clean(h)
			}
			return filepath.Join(e.Home, ".gemini")
		}, Sources: []Source{
			{Label: "chats", Glob: []string{"tmp/*/chats/*.json", "tmp/*/chats/*.jsonl"}, Format: "json", Newest: 3, Allow: merge(common, Allow{
				"sessionId": Struct, "projectHash": Struct, "startTime": Time, "lastUpdated": Time, "messages": Struct,
				"id": Struct, "content": Struct, "tokens": Struct, "input": Struct, "output": Struct, "cached": Struct,
				"thoughts": Struct, "tool": Struct, "total": Struct, "usageMetadata": Struct, "promptTokenCount": Struct,
				"candidatesTokenCount": Struct, "totalTokenCount": Struct, "cachedContentTokenCount": Struct,
				"thoughtsTokenCount": Struct, "toolUsePromptTokenCount": Struct,
			})},
			{Label: "oauth", Confirm: "Gemini sign-in file (oauth_creds.json): key names and value types only", Glob: []string{"oauth_creds.json"}, Format: "json", Newest: 1, Allow: Allow{
				"access_token": Struct, "refresh_token": Struct, "scope": Struct, "token_type": Enum,
				"id_token": Struct, "expiry_date": Time,
			}},
		}},
		{Name: "grok", Root: func(e Env) string {
			if h := e.env("GROK_HOME"); h != "" && filepath.IsAbs(h) {
				return h
			}
			return filepath.Join(e.Home, ".grok")
		}, Sources: []Source{
			{Label: "auth", Confirm: "Grok sign-in file (auth.json): key names and value types only", Glob: []string{"auth.json"}, Format: "json", Newest: 1, Allow: Allow{
				"key": Struct, "auth_mode": Enum, "user_id": Struct, "expires_at": Time, "oidc_issuer": Struct,
				"oidc_client_id": Struct, "principal_id": Struct, "principal_type": Enum, "team_id": Struct,
			}},
			{Label: "sessions", Glob: []string{"sessions/*/*.jsonl", "sessions/*.jsonl"}, Format: "jsonl", Newest: 3, Allow: merge(common, Allow{
				"payload": Struct, "data": Struct, "info": Struct, "message": Struct, "token_usage": Struct,
				"tokenUsage": Struct, "usage": Struct, "inputTokens": Struct, "outputTokens": Struct,
				"cacheReadTokens": Struct, "cacheWriteTokens": Struct, "reasoningTokens": Struct, "created_at": Time,
				"session_kind": Enum, "protocol_version": Struct, "num_messages": Struct,
			})},
		}},
		{Name: "antigravity", Root: func(e Env) string { return e.CacheDir }, Sources: []Source{
			{Label: "observed", Glob: []string{"observed/antigravity-v1.json"}, Format: "json", Newest: 1, Allow: Allow{
				"schemaVersion": Struct, "failures": Struct, "availability": Enum, "loginGeneration": Struct,
				"goodGeneration": Struct, "lastGood": Struct, "windows": Struct, "resetTime": Time,
				"remainingFraction": Struct, "modelId": Model, "observedAt": Time,
			}},
			// Antigravity 2.34 hub descriptor: key names and value types only (the token is never kept).
			{Label: "hub-descriptor", Confirm: "Antigravity hub descriptor (holds its local access token): key names and value types only", Root: under(".gemini", "antigravity", "daemon"), Glob: []string{"hub_*.json"}, Format: "json", Newest: 2, Allow: Allow{
				"pid": Struct, "httpPort": Struct, "csrfToken": Struct,
			}},
			// The reader's own RetrieveUserQuotaSummary response (hub mode), as Token Monitor's
			// quotaSummaryWindows reads it: groups, bucket windows, remaining fractions, resets.
			{Label: "quota-summary", Gate: "hub-descriptor", Confirm: "Ask the running Antigravity app for its quota summary through the admitted reader", Format: "live", Live: "RetrieveUserQuotaSummary", Allow: antigravitySummary},
			// The reader's own GetUserStatus response: per-model quota and the models listed.
			{Label: "user-status", Gate: "hub-descriptor", Confirm: "Ask the running Antigravity app for its user status through the admitted reader (account fields dropped)", Format: "live", Live: "GetUserStatus", Allow: Allow{
				"userStatus": Struct, "cascadeModelConfigData": Struct, "clientModelConfigs": Struct,
				"modelOrAlias": Struct, "model": Model, "label": Label, "quotaInfo": Struct,
				"remainingFraction": Struct, "resetTime": Time, "seconds": Time, "isRecommended": Struct,
				"planStatus": Struct, "planInfo": Struct, "planName": Label, "teamsTier": Enum,
				"availablePromptCredits": Struct, "availableFlowCredits": Struct,
			}},
		}, Note: "Antigravity quota comes from the running app's loopback endpoint. Its two responses are captured only when the Antigravity reader is admitted, through that reader's own verified connection; group and plan names are kept as vendor labels, account fields are dropped."},
		{Name: "kiro", Note: "The Kiro reader consumes CLI output, not a file; nothing on disk is captured."},
		{Name: "opencode", Root: func(e Env) string {
			if h := e.env("XDG_DATA_HOME"); h != "" && filepath.IsAbs(h) {
				return filepath.Join(h, "opencode")
			}
			return filepath.Join(e.Home, ".local", "share", "opencode")
		}, Sources: []Source{
			// OpenCode V2 history: the app reads it only after the opencode.local_history consent
			// (DefaultCheck=false), so the capture asks first as well (audit A01).
			{Label: "db", Confirm: "OpenCode history database (opencode.db): message types, token counts, model ids and times only", Glob: []string{"opencode.db"}, Format: "sqlite", Newest: 1, Tables: []string{"session_message"}, Allow: Allow{
				"type": Enum, "data": Struct, "time": Struct, "created": Time, "completed": Time, "tokens": Struct,
				"input": Struct, "output": Struct, "reasoning": Struct, "cache": Struct, "read": Struct, "write": Struct,
				"model": Struct, "id": Struct, "modelID": Model, "providerID": Ref, "role": Enum, "mode": Enum,
			}},
			// OpenCode's saved provider logins (the Z.ai / OpenCode Go routes): provider names,
			// login type and expiry; never a key.
			{Label: "auth", Confirm: "OpenCode auth.json (saved provider keys): provider names and login type only", Glob: []string{"auth.json"}, Format: "json", Newest: 1, RootKind: RefMap, Allow: Allow{
				"type": Enum, "key": Struct, "access": Struct, "refresh": Struct, "expires": Time,
			}},
			// OpenCode's config (the Z.ai route): provider names, endpoint hosts, model ids.
			{Label: "config", Confirm: "OpenCode opencode.json (may hold provider keys): provider names, endpoint hosts, model ids", Root: func(e Env) string {
				if h := e.env("XDG_CONFIG_HOME"); h != "" && filepath.IsAbs(h) {
					return filepath.Join(h, "opencode")
				}
				return filepath.Join(e.Home, ".config", "opencode")
			}, Glob: []string{"opencode.json"}, Format: "json", Newest: 1, Allow: Allow{
				"provider": RefMap, "options": Struct, "baseURL": Endpoint, "apiKey": Struct, "models": Struct,
				"model": Model, "small_model": Model, "npm": Struct,
			}},
		}},
		{Name: "kimi", Root: func(e Env) string {
			if h := e.env("KIMI_CODE_HOME"); h != "" && filepath.IsAbs(h) {
				return h
			}
			return filepath.Join(e.Home, ".kimi-code")
		}, Sources: []Source{
			{Label: "credentials", Confirm: "Kimi Code saved login (credentials/kimi-code.json): key names, expiry and value types only", Glob: []string{"credentials/kimi-code.json"}, Format: "json", Newest: 1, Allow: Allow{
				"access_token": Struct, "refresh_token": Struct, "expires_at": Time, "token_type": Enum, "scope": Struct,
			}},
		}},
		{Name: "cursor", Root: cursorRoot, Sources: []Source{
			{Label: "state-db", Glob: []string{"state.vscdb"}, Format: "presence", Newest: 1},
			{Label: "state-db-wal", Glob: []string{"state.vscdb-wal"}, Format: "presence", Newest: 1},
		}, Note: "Cursor keeps its sign-in inside its editor database; only whether that database (and its write-ahead log) exists is recorded, nothing in it is opened."},
		{Name: "copilot", Note: "The Copilot reader asks the installed Copilot CLI runtime; it reads no file, so nothing is captured."},
		{Name: "minimax", Note: "The MiniMax reader uses an API key from the environment; it reads no file, so nothing is captured."},
		{Name: "deepseek", Note: "The DeepSeek reader uses an API key from the environment; it reads no file, so nothing is captured."},
		{Name: "opencodego", Note: "The OpenCode Go reader uses an API key from the environment (or OpenCode's auth.json, captured under opencode); nothing else is captured."},
		{Name: "zcode", Root: under(".zcode"), Sources: []Source{
			{Label: "db", Glob: []string{"cli/db/db.sqlite"}, Format: "sqlite", Newest: 1, Tables: []string{"model_usage", "session"}, File: func(e Env) string {
				if p := e.env("MODELPLAN_ZCODE_DB"); p != "" && filepath.IsAbs(p) {
					return p
				}
				return ""
			}, Allow: Allow{
				"model_id": Model, "started_at": Time, "completed_at": Time, "output_tokens": Struct,
				"input_tokens": Struct, "cache_read_input_tokens": Struct, "cache_creation_input_tokens": Struct,
				"provider_id": Ref, "time_created": Time, "time_updated": Time,
			}},
			// The provider file the key route reads (quota.zcodeProviderKey): which provider is
			// selected, its access type, whether a key is there (never the key) and its endpoint host.
			{Label: "provider-config", Confirm: "ZCode provider file (may hold an API key): selected provider, key present or not, endpoint host", Glob: []string{"v2/provider_config.json"}, Format: "json", Newest: 1, Allow: Allow{
				"schemaVersion": Struct, "config": Struct, "providerConfigRules": Struct, "providerRules": Struct,
				"providerId": Ref, "templateId": Ref, "enabled": Struct, "access": Struct, "type": Enum,
				"apiKey": Struct, "api": Struct, "baseUrl": Endpoint, "defaultModelSelection": Struct,
				"modelId": Model, "models": Struct,
			}},
			// The sign-in route's selection (quota.zcodeSelectedProvider).
			{Label: "setting", Confirm: "ZCode sign-in selection (read by the app only after the Keychain choice)", Glob: []string{"v2/setting.json"}, Format: "json", Newest: 1, Allow: Allow{
				"providerFamilyDomain": Enum, "providerFamilyConnectionSelections": Struct, "kind": Enum,
				"modelProviderFamilySelectedKeys": Struct, "zai": Ref, "bigmodel": Ref,
			}},
			// The sign-in route's provider registry (quota.zcodeSelect): per provider, enabled,
			// disabled reason, whether a key mirror is there and the endpoint host.
			{Label: "registry", Confirm: "ZCode sign-in provider registry (read by the app only after the Keychain choice)", Glob: []string{"v2/config.json"}, Format: "json", Newest: 1, Allow: Allow{
				"provider": RefMap, "enabled": Struct, "systemDisabledReason": Enum, "options": Struct,
				"apiKey": Struct, "baseURL": Endpoint,
			}},
			// The sign-in store: entry names (account parts become <id>) and each value's sealing
			// format only (enc:v1, enc:v2:os); nothing is decrypted.
			{Label: "credential-store", Confirm: "ZCode sign-in store credentials.json (read by the app only after the Keychain choice): entry names and sealing format only, nothing decrypted", Glob: []string{"v2/credentials.json"}, Format: "json", Newest: 1, RootKind: RefMap, Allow: Allow{
				"$value": Envelope,
			}},
			{Label: "credential-source", Glob: []string{"v2/credential-source"}, Format: "presence", Newest: 1},
		}},
	}
}

var antigravitySummary = Allow{
	"response": Struct, "summary": Struct, "groups": Struct, "displayName": Label, "buckets": Struct,
	"bucketId": Ref, "window": Enum, "disabled": Struct, "remainingFraction": Struct, "remaining": Struct,
	"case": Enum, "value": Struct, "resetTime": Time, "seconds": Time, "description": Struct,
}

// cursorRoot: Cursor's globalStorage folder, as quota.CursorReadPath resolves it.
func cursorRoot(e Env) string {
	root := filepath.Join(e.Home, ".config")
	switch runtime.GOOS {
	case "darwin":
		root = filepath.Join(e.Home, "Library", "Application Support")
	case "windows":
		root = e.env("APPDATA")
		if !filepath.IsAbs(root) {
			root = filepath.Join(e.Home, "AppData", "Roaming")
		}
	default:
		if x := e.env("XDG_CONFIG_HOME"); filepath.IsAbs(x) {
			root = x
		}
	}
	return filepath.Join(root, "Cursor", "User", "globalStorage")
}

// ToolNames lists the supported tool names.
func ToolNames() []string {
	var n []string
	for _, t := range Tools() {
		n = append(n, t.Name)
	}
	sort.Strings(n)
	return n
}

// newest returns up to n regular files matching the patterns, newest first. Symlinks are skipped.
func newest(root string, patterns []string, n int) []string {
	type fm struct {
		p string
		t int64
	}
	var all []fm
	for _, pat := range patterns {
		matches, _ := filepath.Glob(filepath.Join(root, pat))
		for _, m := range matches {
			fi, err := os.Lstat(m)
			if err != nil || !fi.Mode().IsRegular() {
				continue
			}
			all = append(all, fm{m, fi.ModTime().UnixNano()})
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i].t > all[j].t })
	var out []string
	for i := 0; i < len(all) && i < n; i++ {
		out = append(out, all[i].p)
	}
	return out
}
