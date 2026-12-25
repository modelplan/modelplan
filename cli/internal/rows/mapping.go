// SPDX-License-Identifier: MIT
package rows

import (
	"slices"
	"strings"
)

// Outcome is one entry in the closed normative reason table. Every code has a class; a test fails on one without.
type Outcome struct {
	State  State
	Class  Class
	Code   Code
	Action Action
	Text   Text
}

// Class is what the cause of a missing reading asks of the user (D943). It alone decides whether a subscription without a
// valid reading keeps its place on the widget, the Glance and the Deck; no tool or provider name takes part.
type Class string

const (
	// ClassReading: there is a reading, so there is no cause.
	ClassReading Class = "reading"
	// ClassUserMustAct: a sign-in, a key or macOS access was refused or has ended. Read before, the place stays with "?".
	ClassUserMustAct Class = "user_must_act"
	// ClassNothingToDo: the tool or its app is not open, its service closed, a timeout, no network, a provider or format
	// error. The last valid reading stays with its "old" mark; without one the place comes back with the next good reading.
	ClassNothingToDo Class = "nothing_to_do"
	// ClassNotApplicable: signed out, no key, no permission given yet, switched off, not installed or no plan to read. Settings only.
	ClassNotApplicable Class = "not_applicable"
)

// G3-38 (owner D52): CodeNotSignedIn is a tool that is installed but signed out (for Claude
// Code, no credentials file and no Keychain login item). Nothing to read and nothing to fix in
// ModelPlan; the row stays in Settings and the menu and leaves the Dock.
var outcomes = map[Code]Outcome{
	CodeOK:                             {State: StateFresh, Class: ClassReading, Code: CodeOK, Action: ActionNone, Text: Text{EN: "Reading available", ZH: "已读到用量"}},
	CodeEstimated:                      {State: StateFresh, Class: ClassReading, Code: CodeEstimated, Action: ActionNone, Text: Text{EN: "Estimated reading", ZH: "估算读数"}},
	CodeUsageNotReported:               {State: StateFresh, Class: ClassReading, Code: CodeUsageNotReported, Action: ActionNone, Text: Text{EN: "This plan reports no usage percentage; only the balance is shown", ZH: "该订阅不提供用量百分比，只显示余额"}},
	CodeStaleReading:                   {State: StateStale, Class: ClassReading, Code: CodeStaleReading, Action: ActionRefresh, Text: Text{EN: "A retained reading is shown", ZH: "正在显示保留的旧读数"}},
	CodeObservationTimeUnknown:         {State: StateStale, Class: ClassReading, Code: CodeObservationTimeUnknown, Action: ActionRefresh, Text: Text{EN: "The reading time is unknown", ZH: "读取时间未知"}},
	CodeNotReadYet:                     {State: StatePending, Class: ClassNothingToDo, Code: CodeNotReadYet, Action: ActionNone, Text: Text{EN: "Waiting for the first reading", ZH: "等待首次读取"}},
	CodeNeverRead:                      {State: StateOff, Class: ClassNotApplicable, Code: CodeNeverRead, Action: ActionRefresh, Text: Text{EN: "Never read successfully; automatic reading is paused. No subscription any more?", ZH: "从未读取成功，已暂停自动读取。订阅已经停了？"}},
	CodeReaderBusy:                     {State: StatePending, Class: ClassNothingToDo, Code: CodeReaderBusy, Action: ActionNone, Text: Text{EN: "A reading is already in progress", ZH: "读取正在进行"}},
	CodeConsentChanged:                 {State: StatePending, Class: ClassNothingToDo, Code: CodeConsentChanged, Action: ActionNone, Text: Text{EN: "Consent changed during the read", ZH: "读取期间授权已更改"}},
	CodeNoManualReading:                {State: StatePending, Class: ClassNotApplicable, Code: CodeNoManualReading, Action: ActionNone, Text: Text{EN: "No manual reading has been entered", ZH: "尚未填写手动读数"}},
	CodeNoUsageWindows:                 {State: StateEmpty, Class: ClassNothingToDo, Code: CodeNoUsageWindows, Action: ActionNone, Text: Text{EN: "No usage windows were reported", ZH: "未报告用量窗口"}},
	CodeConsentRequired:                {State: StateNeedsConsent, Class: ClassNotApplicable, Code: CodeConsentRequired, Action: ActionOpenSettingsConsent, Text: Text{EN: "Reader consent is needed", ZH: "需要读取授权"}},
	CodeConsentDenied:                  {State: StateNeedsConsent, Class: ClassNotApplicable, Code: CodeConsentDenied, Action: ActionOpenSettingsConsent, Text: Text{EN: "Reader consent is denied", ZH: "读取授权已拒绝"}},
	CodeConsentOutdated:                {State: StateNeedsConsent, Class: ClassNotApplicable, Code: CodeConsentOutdated, Action: ActionOpenSettingsConsent, Text: Text{EN: "Reader consent needs to be renewed", ZH: "读取授权需要更新"}},
	CodeLoginExpired:                   {State: StateNeedsAction, Class: ClassUserMustAct, Code: CodeLoginExpired, Action: ActionOpenTool, Text: Text{EN: "The saved sign-in has expired", ZH: "已保存的登录已过期"}},
	CodeRuntimeMissing:                 {State: StateNeedsAction, Class: ClassNothingToDo, Code: CodeRuntimeMissing, Action: ActionInstallRuntime, Text: Text{EN: "The tool runtime is missing", ZH: "缺少工具运行时"}},
	CodeUpdateRequired:                 {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeUpdateRequired, Action: ActionUpdateCLI, Text: Text{EN: "Update the CLI to use this reader", ZH: "请更新 CLI 以使用此读取器"}},
	CodeKeyMissing:                     {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeKeyMissing, Action: ActionOpenSettingsConsent, Text: Text{EN: "A configured key is required", ZH: "需要配置密钥"}},
	CodeToolNotFound:                   {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeToolNotFound, Action: ActionOpenSettingsConsent, Text: Text{EN: "The allowed tool is not detected", ZH: "未检测到已授权的工具"}},
	CodeCatalogueRetired:               {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeCatalogueRetired, Action: ActionOpenSettingsConsent, Text: Text{EN: "The allowed tool was retired from the catalogue", ZH: "已授权工具已从目录移除"}},
	CodeHTTP401:                        {State: StateNeedsAction, Class: ClassUserMustAct, Code: CodeHTTP401, Action: ActionOpenSettingsConsent, Text: Text{EN: "The provider rejected the saved sign-in", ZH: "服务商拒绝了已保存的登录"}},
	CodeUnsupportedLogin:               {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeUnsupportedLogin, Action: ActionOpenSettingsConsent, Text: Text{EN: "This saved sign-in is not supported", ZH: "不支持此已保存的登录"}},
	CodeNotSignedIn:                    {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeNotSignedIn, Action: ActionNone, Text: Text{EN: "Not signed in", ZH: "未登录"}},
	CodePrivacyBlocked:                 {State: StateOff, Class: ClassNotApplicable, Code: CodePrivacyBlocked, Action: ActionOpenSettingsConsent, Text: Text{EN: "Privacy settings block this reader", ZH: "隐私设置阻止此读取器"}},
	CodeCatalogueOff:                   {State: StateOff, Class: ClassNotApplicable, Code: CodeCatalogueOff, Action: ActionOpenSettingsConsent, Text: Text{EN: "This reader route is disabled", ZH: "此读取路由已停用"}},
	CodePolicyPending:                  {State: StateOff, Class: ClassNotApplicable, Code: CodePolicyPending, Action: ActionOpenSettingsConsent, Text: Text{EN: "This scope is awaiting approval", ZH: "此读取范围正在等待批准"}},
	CodeNotAdmitted:                    {State: StateOff, Class: ClassNotApplicable, Code: CodeNotAdmitted, Action: ActionOpenSettingsConsent, Text: Text{EN: "This reader is not admitted", ZH: "此读取器未获准运行"}},
	CodeCodexBarNotAudited:             {State: StateOff, Class: ClassNotApplicable, Code: CodeCodexBarNotAudited, Action: ActionOpenSettingsConsent, Text: Text{EN: "This helper route has not been audited", ZH: "此辅助路由尚未审核"}},
	CodeCodexBarNotRead:                {State: StateOff, Class: ClassNotApplicable, Code: CodeCodexBarNotRead, Action: ActionOpenSettingsConsent, Text: Text{EN: "This helper route does not read usage", ZH: "此辅助路由不读取用量"}},
	CodeCodexBarAccessUnknown:          {State: StateOff, Class: ClassNotApplicable, Code: CodeCodexBarAccessUnknown, Action: ActionOpenSettingsConsent, Text: Text{EN: "The helper access class is unknown", ZH: "辅助访问类别未知"}},
	CodeBrowserSessionConsentRequired:  {State: StateOff, Class: ClassNotApplicable, Code: CodeBrowserSessionConsentRequired, Action: ActionOpenSettingsConsent, Text: Text{EN: "Separate browser-session consent is required", ZH: "需要单独的浏览器会话授权"}},
	CodeNoReader:                       {State: StateUnsupported, Class: ClassNotApplicable, Code: CodeNoReader, Action: ActionNone, Text: Text{EN: "No usage reader is available for this tool", ZH: "此工具暂无用量读取器"}},
	CodeCleanupPending:                 {State: StateOff, Class: ClassNotApplicable, Code: CodeCleanupPending, Action: ActionOpenSettingsConsent, Text: Text{EN: "Consent was revoked; cleanup is pending", ZH: "授权已撤销，等待清理"}},
	CodeOther:                          {State: StateFailed, Class: ClassNothingToDo, Code: CodeOther, Action: ActionRefresh, Text: Text{EN: "The reading could not be completed", ZH: "无法完成读取"}},
	CodeKeychainUnset:                  {State: StateNeedsKeychain, Class: ClassUserMustAct, Code: CodeKeychainUnset, Action: ActionOpenSettingsKeychain, Text: Text{EN: "Allow Keychain access for this read", ZH: "请允许本次读取访问钥匙串"}},
	CodeKeychainDenied:                 {State: StateNeedsKeychain, Class: ClassUserMustAct, Code: CodeKeychainDenied, Action: ActionOpenSettingsKeychain, Text: Text{EN: "Keychain access was denied", ZH: "钥匙串访问已拒绝"}},
	CodeKeychainCanceled:               {State: StateNeedsKeychain, Class: ClassUserMustAct, Code: CodeKeychainCanceled, Action: ActionOpenSettingsKeychain, Text: Text{EN: "Keychain access was canceled", ZH: "钥匙串访问已取消"}},
	CodeKeychainNotFound:               {State: StateNeedsKeychain, Class: ClassUserMustAct, Code: CodeKeychainNotFound, Action: ActionOpenSettingsKeychain, Text: Text{EN: "The Keychain item was not found", ZH: "未找到钥匙串项目"}},
	CodeKeychainUnavailable:            {State: StateNeedsKeychain, Class: ClassUserMustAct, Code: CodeKeychainUnavailable, Action: ActionOpenSettingsKeychain, Text: Text{EN: "Keychain access is unavailable", ZH: "钥匙串访问不可用"}},
	CodeKeychainTemporarilyUnavailable: {State: StateFailed, Class: ClassNothingToDo, Code: CodeKeychainTemporarilyUnavailable, Action: ActionRefresh, Text: Text{EN: "The Keychain is temporarily unavailable; it will retry on its own", ZH: "钥匙串暂时不可用，稍后自动重试"}},
	CodeKeychainConfirmationNeeded:     {State: StateNeedsKeychain, Class: ClassUserMustAct, Code: CodeKeychainConfirmationNeeded, Action: ActionOpenSettingsKeychain, Text: Text{EN: "Keychain confirmation is needed", ZH: "需要确认钥匙串访问"}},
	CodeFileMissing:                    {State: StateFailed, Class: ClassNothingToDo, Code: CodeFileMissing, Action: ActionRefresh, Text: Text{EN: "The saved reading input is missing", ZH: "缺少已保存的读取输入"}},
	CodeFileUnreadable:                 {State: StateFailed, Class: ClassUserMustAct, Code: CodeFileUnreadable, Action: ActionRefresh, Text: Text{EN: "The saved reading input is unreadable", ZH: "无法读取已保存的输入"}},
	CodeFileLinked:                     {State: StateNeedsAction, Class: ClassUserMustAct, Code: CodeFileLinked, Action: ActionOpenSettingsConsent, Text: Text{EN: "The sign-in file is behind a link; not read, for safety", ZH: "登录文件的位置是链接，出于安全没有读取"}},
	CodeParseError:                     {State: StateFailed, Class: ClassNothingToDo, Code: CodeParseError, Action: ActionRefresh, Text: Text{EN: "The reader could not parse the response", ZH: "读取器无法解析响应"}},
	CodeSchemaChanged:                  {State: StateFailed, Class: ClassNothingToDo, Code: CodeSchemaChanged, Action: ActionRefresh, Text: Text{EN: "The reader input format has changed", ZH: "读取输入格式已更改"}},
	CodeSavedKeyRefused:                {State: StateNeedsAction, Class: ClassUserMustAct, Code: CodeSavedKeyRefused, Action: ActionOpenSettingsConsent, Text: Text{EN: "The saved key no longer works", ZH: "保存的密钥已失效"}},
	CodeHTTP403:                        {State: StateFailed, Class: ClassUserMustAct, Code: CodeHTTP403, Action: ActionRefresh, Text: Text{EN: "The provider denied the request", ZH: "服务商拒绝了请求"}},
	CodeHTTP429:                        {State: StateFailed, Class: ClassNothingToDo, Code: CodeHTTP429, Action: ActionRefresh, Text: Text{EN: "The provider is limiting requests", ZH: "服务商正在限制请求"}},
	CodeHTTP5xx:                        {State: StateFailed, Class: ClassNothingToDo, Code: CodeHTTP5xx, Action: ActionRefresh, Text: Text{EN: "The provider is temporarily unavailable", ZH: "服务商暂时不可用"}},
	CodeNetwork:                        {State: StateFailed, Class: ClassNothingToDo, Code: CodeNetwork, Action: ActionRefresh, Text: Text{EN: "The reader could not reach the provider", ZH: "读取器无法连接服务商"}},
	CodeTimeout:                        {State: StateFailed, Class: ClassNothingToDo, Code: CodeTimeout, Action: ActionRefresh, Text: Text{EN: "The reader timed out", ZH: "读取器超时"}},
	CodeNotFound:                       {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeNotFound, Action: ActionOpenSettingsConsent, Text: Text{EN: "The tool command was not found", ZH: "找不到工具命令"}},
	CodeRPCError:                       {State: StateFailed, Class: ClassNothingToDo, Code: CodeRPCError, Action: ActionRefresh, Text: Text{EN: "The tool background service returned an error", ZH: "工具后台服务返回错误"}},
	CodeClosed:                         {State: StateFailed, Class: ClassNothingToDo, Code: CodeClosed, Action: ActionRefresh, Text: Text{EN: "The quota could not be read; the reason is unknown", ZH: "读不到额度，原因未知"}},
	CodeRegionRefused:                  {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeRegionRefused, Action: ActionNone, Text: Text{EN: "This address is a third-party relay; its quota cannot be read", ZH: "这个地址是第三方转发服务，查不到额度"}},
	CodeCodexCustomProvider:            {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeCodexCustomProvider, Action: ActionNone, Text: Text{EN: "Codex uses another model provider, so there are no ChatGPT plan limits to read", ZH: "Codex 使用的是其他模型服务商，没有 ChatGPT 套餐额度可读"}},
	CodeTeamUnsupported:                {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeTeamUnsupported, Action: ActionNone, Text: Text{EN: "Team and enterprise usage cannot be read from this tool", ZH: "团队版和企业版的用量无法从这个工具读取"}},
	CodeNoPlan:                         {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeNoPlan, Action: ActionNone, Text: Text{EN: "This key has no GLM Coding Plan", ZH: "这个密钥没有开通 GLM 编程套餐"}},
	// G8 (owner 50, A24): two causes that are neither a sign-in nor a retry. Signing in again cannot bring back a tool the
	// provider retired for this account, and retrying cannot make an installed tool accept an option it rejects.
	CodeUnsupportedClient: {State: StateNeedsAction, Class: ClassNotApplicable, Code: CodeUnsupportedClient, Action: ActionNone, Text: Text{EN: "The provider no longer serves this tool for this account; use its replacement", ZH: "服务商已停止为此账户提供这个工具，请改用替代工具"}},
	CodeOptionRejected:    {State: StateNeedsAction, Class: ClassNothingToDo, Code: CodeOptionRejected, Action: ActionNone, Text: Text{EN: "The installed tool rejected an option the reader uses; update the tool", ZH: "已安装的工具不接受读取器使用的选项，请更新该工具"}},
}

// Describe returns only compiled messages. Unknown codes never carry caller text.
func Describe(code Code) Outcome {
	if out, ok := outcomes[code]; ok {
		return out
	}
	return outcomes[CodeOther]
}

// notOpen: the tool is read only while its app runs, so a missing runtime is a closed app: no error (D943). It words the
// reason and the step; the place follows the class like for every other tool.
func notOpen(tool string, code Code) bool {
	return code == CodeRuntimeMissing && slices.ContainsFunc(titles, func(t title) bool { return t.ID == tool && t.NeedsApp })
}

func reasonForTool(tool string, outcome Outcome) Reason {
	text := outcome.Text
	if tool == "opencodego" && outcome.Code == CodeNoPlan {
		text = Text{EN: "This key has no OpenCode Go subscription", ZH: "这个密钥没有开通 OpenCode Go 套餐"}
	}
	if notOpen(tool, outcome.Code) {
		name, _, _ := rowTitle(tool)
		text = Text{EN: name.EN + " is not open", ZH: name.ZH + " 没有打开"}
	}
	if outcome.Code == CodeKeychainNotFound && takesPastedKey(tool) {
		// P2-54: the pasted key's own Keychain item was refused, waits for an answer or is gone.
		text = Text{EN: "Keychain access needed", ZH: "需要允许读取钥匙串"}
	}
	return Reason{Code: outcome.Code, Text: text}
}

// unexplainedCauses do not say why the read failed, so only they leave room to ask whether the
// subscription has ended (#3001). "" is a paused row with no failed read to name.
var unexplainedCauses = map[Code]bool{"": true, CodeOther: true, CodeClosed: true, CodeRPCError: true,
	CodeHTTP403: true, CodeParseError: true, CodeNoUsageWindows: true}

// neverReadReason is the line of a paused row: that reading has stopped, and how the last try ended in
// the words that cause has on any other row.
func neverReadReason(tool string, cause Code) Reason {
	en, zh := "Never read successfully; automatic reading is paused.", "从未读取成功，已暂停自动读取。"
	if cause != "" {
		said := reasonForTool(tool, Describe(cause)).Text
		// A paused tool does not retry, so a cause that promises it drops the promise.
		en += " Last try: " + midSentence(strings.TrimSuffix(said.EN, "; it will retry on its own")) + "."
		zh += "上次尝试：" + strings.TrimSuffix(said.ZH, "，稍后自动重试") + "。"
	}
	if unexplainedCauses[cause] {
		en += " No subscription any more?"
		zh += "订阅已经停了？"
	}
	return Reason{Code: CodeNeverRead, Text: Text{EN: en, ZH: zh}, LastCause: cause}
}

// midSentence lowercases a cause's first word when it is no name ("Not signed in", not "Node.js").
func midSentence(s string) string {
	for _, word := range []string{"A ", "Add ", "Allow ", "An ", "No ", "Not ", "Privacy ", "Reader ", "Reading ", "Separate ", "Team ", "The ", "This ", "Update "} {
		if strings.HasPrefix(s, word) {
			return strings.ToLower(s[:1]) + s[1:]
		}
	}
	return s
}

// SignalChannel separates identical strings with different meanings. In
// particular credential-store consent_required is not reader consent.
type SignalChannel string

const (
	SignalStatus    SignalChannel = "status"
	SignalError     SignalChannel = "errorCode"
	SignalBlocked   SignalChannel = "blocked"
	SignalDetection SignalChannel = "detection"
	SignalKeychain  SignalChannel = "keychain"
)

type signalKey struct {
	Channel SignalChannel
	Value   string
}

var signalCodes = map[signalKey]Code{
	// These generic statuses defer to errorCode/reason; without one lookup is
	// the separately tested unknown fallback, never intentional generic success.
	{SignalStatus, "error"}:       "",
	{SignalStatus, "unavailable"}: "",

	{SignalError, "policy_pending"}:    CodePolicyPending,
	{SignalStatus, "policy_pending"}:   CodePolicyPending,
	{SignalBlocked, "policy_pending"}:  CodePolicyPending,
	{SignalError, "runtime_missing"}:   CodeRuntimeMissing,
	{SignalError, "http_401"}:          CodeHTTP401,
	{SignalError, "saved_key_refused"}: CodeSavedKeyRefused,
	{SignalError, "unsupported_login"}: CodeUnsupportedLogin,
	// D380: ZCode's Keychain-bound sign-in reports its Keychain state through the error channel.
	{SignalError, "keychain_unset"}:                     CodeKeychainUnset,
	{SignalError, "keychain_denied"}:                    CodeKeychainDenied,
	{SignalError, "keychain_canceled"}:                  CodeKeychainCanceled,
	{SignalError, "keychain_confirmation_needed"}:       CodeKeychainConfirmationNeeded,
	{SignalError, "keychain_unavailable"}:               CodeKeychainUnavailable,
	{SignalError, "keychain_not_found"}:                 CodeKeychainNotFound, // P2-54: a pasted key the Keychain did not give
	{SignalError, "keychain_temporarily_unavailable"}:   CodeKeychainTemporarilyUnavailable,
	{SignalError, "not_signed_in"}:                      CodeNotSignedIn,
	{SignalError, "other"}:                              CodeOther,
	{SignalError, "file_missing"}:                       CodeFileMissing,
	{SignalError, "file_unreadable"}:                    CodeFileUnreadable,
	{SignalError, "file_linked"}:                        CodeFileLinked,
	{SignalError, "parse_error"}:                        CodeParseError,
	{SignalError, "schema_changed"}:                     CodeSchemaChanged,
	{SignalError, "http_403"}:                           CodeHTTP403,
	{SignalError, "http_429"}:                           CodeHTTP429,
	{SignalError, "http_5xx"}:                           CodeHTTP5xx,
	{SignalError, "network"}:                            CodeNetwork,
	{SignalError, "timeout"}:                            CodeTimeout,
	{SignalError, "not_found"}:                          CodeNotFound,
	{SignalError, "rpc_error"}:                          CodeRPCError,
	{SignalError, "closed"}:                             CodeClosed,
	{SignalError, "no_key"}:                             CodeKeyMissing,
	{SignalError, "region_refused"}:                     CodeRegionRefused,
	{SignalError, "codex_custom_provider"}:              CodeCodexCustomProvider,
	{SignalError, "team_unsupported"}:                   CodeTeamUnsupported,
	{SignalError, "no_plan"}:                            CodeNoPlan,
	{SignalError, "no_limits"}:                          CodeNoUsageWindows,
	{SignalError, "unsupported_client"}:                 CodeUnsupportedClient,
	{SignalError, "option_rejected"}:                    CodeOptionRejected,
	{SignalBlocked, "native-off"}:                       CodePrivacyBlocked,
	{SignalBlocked, "codexbar-off"}:                     CodePrivacyBlocked,
	{SignalBlocked, "off"}:                              CodePrivacyBlocked,
	{SignalBlocked, "privacy_blocked"}:                  CodePrivacyBlocked,
	{SignalBlocked, "reader-privacy"}:                   CodePrivacyBlocked,
	{SignalBlocked, "consent-newer"}:                    CodePrivacyBlocked,
	{SignalBlocked, "catalogue-off"}:                    CodeCatalogueOff,
	{SignalBlocked, "no-native-reader"}:                 CodeNoReader,
	{SignalBlocked, "no-key"}:                           CodeKeyMissing,
	{SignalBlocked, "file-linked"}:                      CodeFileLinked,
	{SignalBlocked, "reader-consent-or-privacy"}:        CodeNotAdmitted,
	{SignalBlocked, "codexbar-not-audited"}:             CodeCodexBarNotAudited,
	{SignalBlocked, "codexbar-not-read"}:                CodeCodexBarNotRead,
	{SignalBlocked, "codexbar-access-unknown"}:          CodeCodexBarAccessUnknown,
	{SignalBlocked, "browser-session-consent-required"}: CodeBrowserSessionConsentRequired,
	{SignalBlocked, "update-required"}:                  CodeUpdateRequired,
	{SignalBlocked, "not_admitted"}:                     CodeNotAdmitted,
	{SignalBlocked, "unsafe_path"}:                      CodeNotAdmitted,
	{SignalBlocked, "not-configured"}:                   CodeNotAdmitted,
	{SignalDetection, "detected"}:                       CodeOK,
	{SignalDetection, "present"}:                        CodeOK,
	{SignalDetection, "not-detected"}:                   CodeToolNotFound,
	{SignalDetection, "not_detected"}:                   CodeToolNotFound,
	{SignalDetection, "absent"}:                         CodeToolNotFound,
	{SignalDetection, "unknown"}:                        CodeToolNotFound,
	{SignalDetection, "no-safe-signal"}:                 CodeToolNotFound,
	{SignalDetection, "update-required"}:                CodeUpdateRequired,
	{SignalDetection, "codexbar-not-audited"}:           CodeCodexBarNotAudited,
	{SignalDetection, "codexbar-not-read"}:              CodeCodexBarNotRead,
	{SignalDetection, "codexbar-access-unknown"}:        CodeCodexBarAccessUnknown,
	{SignalKeychain, "ok"}:                              CodeOK,
	{SignalKeychain, "consent-required"}:                CodeKeychainUnset,
	{SignalKeychain, "consent_required"}:                CodeKeychainUnset,
	{SignalKeychain, "keychain_choice_needed"}:          CodeKeychainUnset,
	{SignalKeychain, "unset"}:                           CodeKeychainUnset,
	{SignalKeychain, "keychain_unset"}:                  CodeKeychainUnset,
	{SignalKeychain, "denied"}:                          CodeKeychainDenied,
	{SignalKeychain, "keychain_denied"}:                 CodeKeychainDenied,
	{SignalKeychain, "canceled"}:                        CodeKeychainCanceled,
	{SignalKeychain, "not-found"}:                       CodeNotSignedIn,
	{SignalKeychain, "unavailable"}:                     CodeKeychainUnavailable,
	{SignalKeychain, "keychain-confirmation-needed"}:    CodeKeychainConfirmationNeeded,
	{SignalKeychain, "confirmation-needed"}:             CodeKeychainConfirmationNeeded,
	{SignalKeychain, "busy"}:                            CodeReaderBusy,
	{SignalStatus, "ok"}:                                CodeOK,
	{SignalStatus, "estimated"}:                         CodeEstimated,
	{SignalStatus, "stale"}:                             CodeStaleReading,
	{SignalStatus, "missing"}:                           CodeNotReadYet,
	{SignalStatus, "empty"}:                             CodeNoUsageWindows,
	{SignalStatus, "not_read"}:                          CodeNotReadYet,
	{SignalStatus, "not-read"}:                          CodeNotReadYet,
	{SignalStatus, "not_read_yet"}:                      CodeNotReadYet,
	{SignalStatus, "not read yet"}:                      CodeNotReadYet,
	{SignalStatus, "not-detected"}:                      CodeToolNotFound,
	{SignalStatus, "not_detected"}:                      CodeToolNotFound,
	{SignalStatus, "not-found"}:                         CodeToolNotFound,
	{SignalStatus, "busy"}:                              CodeReaderBusy,
	{SignalStatus, "reader_busy"}:                       CodeReaderBusy,
	{SignalStatus, "cooldown"}:                          CodeReaderBusy,
	{SignalStatus, "expired"}:                           CodeLoginExpired,
	{SignalStatus, "expired_login"}:                     CodeLoginExpired,
	{SignalStatus, "login_expired"}:                     CodeLoginExpired,
	{SignalStatus, "rate-limited"}:                      CodeHTTP429,
	{SignalStatus, "rate_limited"}:                      CodeHTTP429,
	{SignalStatus, "unsupported_schema"}:                CodeSchemaChanged,
	{SignalStatus, "not-supported"}:                     CodeSchemaChanged,
	{SignalStatus, "not_supported_yet"}:                 CodeSchemaChanged,
	{SignalStatus, "upstream_changed"}:                  CodeSchemaChanged,
	{SignalStatus, "invalid"}:                           CodeParseError,
	{SignalStatus, "unreadable"}:                        CodeFileUnreadable,
	{SignalStatus, "unsafe_path"}:                       CodeNotAdmitted,
	{SignalStatus, "too_large"}:                         CodeSchemaChanged,
	{SignalStatus, "network_error"}:                     CodeNetwork,
	{SignalStatus, "runtime_missing"}:                   CodeRuntimeMissing,
	{SignalStatus, "consent-changed"}:                   CodeConsentChanged,
	{SignalStatus, "off"}:                               CodePrivacyBlocked,
	{SignalStatus, "privacy_blocked"}:                   CodePrivacyBlocked,
	{SignalStatus, "consent_required"}:                  CodeNotAdmitted,
	{SignalStatus, "denied"}:                            CodeHTTP403,

	// D369: ZCode's QR-code sign-in. Its own saved-login scope is off (the tool's local reader is
	// implicit, so the tool-level consent cannot say so), or the sign-in has ended.
	{SignalError, "consent_required"}: CodeConsentRequired,
	{SignalError, "consent_denied"}:   CodeConsentDenied,
	{SignalError, "login_expired"}:    CodeLoginExpired,
}

// MapSignal performs exact, contextual lookup. No provider substring is parsed.
// The bool distinguishes an intentional compiled generic result from fallback.
func MapSignal(channel SignalChannel, value string) (Outcome, bool) {
	code, ok := signalCodes[signalKey{channel, value}]
	if !ok || code == "" {
		return Describe(CodeOther), false
	}
	return Describe(code), true
}

// IntentionalOther is restricted to reader_errors.go's compiled generic code.
// Canceled and untyped errors use this value; arbitrary status text does not.
func IntentionalOther(channel SignalChannel, value string) bool {
	return channel == SignalError && value == "other"
}
