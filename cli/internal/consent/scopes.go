package consent

// Stable read-scope identifiers shared by persistence, reader admission and the
// app-server. A scope names a read path. New scopes never inherit old grants.
const (
	// C15 is an explicit opt-in seam, excluded from the v1 reader inventory.
	ScopeOpenCodeV2LocalHistory       = "opencode.local_history"
	ScopeClaudeLocalHistory           = "claude.local_history"
	ScopeClaudeAccountUsageSavedLogin = "claude.account_usage.saved_login"
	ScopeCodexLocalHistory            = "codex.local_history"
	ScopeCodexRuntimeUsage            = "codex.runtime_usage"
	ScopeCursorLocalHistory           = "cursor.local_history"
	ScopeCursorAccountUsageSavedLogin = "cursor.account_usage.saved_login"
	ScopeGeminiLocalHistory           = "gemini.local_history"
	ScopeGeminiAccountUsageSavedLogin = "gemini.account_usage.saved_login"
	ScopeGrokLocalHistory             = "grok.local_history"
	ScopeGrokAccountUsageSavedLogin   = "grok.account_usage.saved_login"
	ScopeKimiLocalHistory             = "kimi.local_history"
	ScopeKimiAccountUsageSavedLogin   = "kimi.account_usage.saved_login"
	ScopeKimiAccountUsageAPIKey       = "kimi.account_usage.api_key"
	ScopeKiroRuntimeUsage             = "kiro.runtime_usage"
	ScopeCopilotLocalHistory          = "copilot.local_history"
	ScopeCopilotRuntimeUsage          = "copilot.runtime_usage"
	ScopeAntigravityRuntimeUsage      = "antigravity.runtime_usage"
	// Antigravity conversation databases, per-model local usage: an opt-in seam like OpenCode V2.
	ScopeAntigravityLocalHistory = "antigravity.local_history"
	ScopeZaiLocalHistory         = "zai.local_history"
	ScopeZaiAccountUsageAPIKey   = "zai.account_usage.api_key"
	// ZCode's own sign-in (QR code / OAuth), D369: opt-in, read-only, memory only.
	ScopeZaiAccountUsageSavedLogin    = "zai.account_usage.saved_login"
	ScopeOpenCodeGoLocalHistory       = "opencodego.local_history"
	ScopeOpenCodeGoAccountUsageAPIKey = "opencodego.account_usage.api_key"
	// D529 (owner 2026-12-01): the OpenCode Go key OpenCode saved in its own credential store, read
	// after its own opt-in, used in memory for the quota request only. Never inherited from the key scope.
	ScopeOpenCodeGoAccountUsageOpenCodeStore = "opencodego.account_usage.opencode_store"
	ScopeMiniMaxAccountUsageAPIKey           = "minimax.account_usage.api_key"
	ScopeDeepSeekAccountUsageAPIKey          = "deepseek.account_usage.api_key"
	ScopeAmpLocalHistory                     = "amp.local_history"
	ScopeDroidLocalHistory                   = "droid.local_history"
	ScopeQwenLocalHistory                    = "qwen.local_history"
)

// ScopeGeminiAccountUsageTokenRefresh (D232) is an opt-in extension of the Gemini saved-login
// scope: when the Gemini CLI's one-hour access token has lapsed, the reader may exchange the
// saved refresh token for a new access token held in memory. Nothing is written back.
const ScopeGeminiAccountUsageTokenRefresh = "gemini.account_usage.token_refresh"

// ScopeCodexAccountUsageSavedLogin (b9-owner-105; owner 2026-12-04 revised D35) extends the Codex
// runtime scope: the reader may read Codex's saved ChatGPT sign-in (~/.codex/auth.json, read-only,
// never refreshed or stored) for two pinned GETs to chatgpt.com. Its own scope, so Revoke and
// Forget withdraw what it read; on by default since D564 with a one-time notice in the app.
const ScopeCodexAccountUsageSavedLogin = "codex.account_usage.saved_login"
