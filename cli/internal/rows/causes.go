// SPDX-License-Identifier: MIT
package rows

import (
	"slices"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/catalogue"
)

// The words of a cause (#3313): one sentence and one next step per tool and code. The outcomes table holds the sentence of
// a code for any tool; the tables here hold the steps and what one tool says instead. Every surface draws these; none has
// words of its own.

// causeWords is what one tool says instead: its sentence, its step, or both. The title of the tool names its table. {tool} is
// that title.
type causeWords map[Code]struct{ Text, Step Text }

var codexCauses = causeWords{
	// Codex could not decode the usage answer, so its CLI is older than the plan.
	CodeSchemaChanged: {Text{EN: "The Codex CLI is too old; please update it", ZH: "Codex 命令行过旧，请更新"},
		Text{EN: "Update the Codex CLI", ZH: "更新 Codex 命令行"}},
}

// Copilot and Cursor report a signed-out tool as unsupported_login (G8).
var copilotCauses = causeWords{
	CodeUnsupportedLogin: {Text{EN: "Not signed in", ZH: "未登录"},
		Text{EN: "Sign in to {tool} in your editor or terminal", ZH: "在编辑器或终端中登录 {tool}"}},
}

var cursorCauses = causeWords{
	CodeUnsupportedLogin: {Text{EN: "Not signed in", ZH: "未登录"}, Text{EN: "Open {tool} and sign in", ZH: "打开 {tool} 并登录"}},
}

var geminiCauses = causeWords{
	CodeUnsupportedClient: {Text{EN: "Google ended Gemini CLI for personal, AI Pro and Ultra accounts", ZH: "谷歌已停止个人账号和个人付费订阅使用 Gemini CLI"},
		Text{EN: "Use Antigravity instead; it is read on its own row", ZH: "请改用 Antigravity，它会在自己的一行里读取"}},
}

var grokCauses = causeWords{
	CodeUsageNotReported: {Text: Text{EN: "The X Subscription reports no usage percentage; only the balance is shown", ZH: "X 订阅不提供用量百分比，只显示余额"}},
}

var antigravityCauses = causeWords{
	CodeUnsupportedLogin: {Text{EN: "{tool}'s local service could not be verified", ZH: "无法确认 {tool} 的本地服务"},
		Text{EN: "Quit and reopen Antigravity, then refresh", ZH: "退出并重新打开 Antigravity 后刷新"}},
}

var kiroCauses = causeWords{
	CodeSchemaChanged: {Text{EN: "Answer format changed; needs a ModelPlan update", ZH: "返回格式变了，需更新 ModelPlan"}, actionTexts[ActionUpdateCLI]},
	CodeRuntimeMissing: {Text{EN: "kiro-cli was not found or could not start", ZH: "没有找到 Kiro 命令行工具，或它无法启动"},
		Text{EN: "Install kiro-cli, or check the kiro-cli path you configured, then refresh", ZH: "安装 Kiro 命令行工具，或检查你配置的 Kiro 命令行工具路径，然后刷新"}},
	CodeOptionRejected: {Text{EN: "This kiro-cli is too old", ZH: "Kiro 命令行工具版本太旧"},
		Text{EN: "Update kiro-cli, then refresh", ZH: "更新 Kiro 命令行工具后刷新"}},
}

// #4290: no sign-in repairs a key. Where a read uses a key, a rejection (http_401) says that the key was rejected and to
// check it, with the region where the provider has one. The row names the tool, so the sentence stays short.
var keyRejectedText = Text{EN: "Key rejected", ZH: "密钥被拒绝"}

var miniMaxCauses = causeWords{
	CodeHTTP401: {keyRejectedText, Text{EN: "Check the MiniMax API key and region", ZH: "请检查 MiniMax 的 API 密钥和区域"}},
}

// Kimi Code is read with a sign-in or with a key, so these words are for the key route only (SourceState.APIKey).
var kimiKeyCauses = causeWords{
	CodeHTTP401: {keyRejectedText, Text{EN: "Check the Kimi Code API key and region", ZH: "请检查 Kimi Code 的 API 密钥和区域"}},
}

var deepSeekCauses = causeWords{
	CodeHTTP401: {keyRejectedText, Text{EN: "Check the DeepSeek API key", ZH: "请检查 DeepSeek 的 API 密钥"}},
}

var openCodeGoCauses = causeWords{
	CodeNoPlan:  {Text: Text{EN: "This key has no OpenCode Go subscription", ZH: "这个密钥没有开通 OpenCode Go 套餐"}},
	CodeHTTP401: {keyRejectedText, Text{EN: "Check the OpenCode Go API key", ZH: "请检查 OpenCode Go 的 API 密钥"}},
}

var glmCauses = causeWords{
	CodeNoPlan: {Text{EN: "This key has no GLM Coding Plan", ZH: "这个密钥没有开通 GLM 编程套餐"},
		Text{EN: "Use a key with a GLM Coding Plan, or subscribe to one", ZH: "换用已开通 GLM 编程套餐的密钥，或开通套餐"}},
	CodeKeyMissing: {Text{EN: "No GLM key found on this Mac", ZH: "本机没有找到 GLM 密钥"},
		Text{EN: "Sign in to ZCode, or add a key in Settings", ZH: "在 ZCode 里登录，或在设置里添加密钥"}},
	// D369: ZCode's QR-code sign-in was found but its own consent is off, or the sign-in has ended (ModelPlan never renews it).
	CodeConsentRequired: {Text{EN: "ZCode sign-in found; reading it needs your permission", ZH: "已找到 ZCode 登录，读取需要你的授权"},
		Text{EN: "ZCode sign-in found. Allow reading it in Settings to show its quota.", ZH: "已找到 ZCode 登录。在设置中允许读取后显示额度。"}},
	CodeConsentDenied: {Text: Text{EN: "ZCode sign-in found; reading it was not allowed", ZH: "已找到 ZCode 登录，但未允许读取"}},
	// A refused key is no sign-in that ended: ZCode's own sign-in reports login_expired.
	CodeHTTP401: {Text{EN: "GLM key rejected", ZH: "GLM 密钥被拒绝"},
		Text{EN: "Check the GLM API key and region", ZH: "请检查 GLM API 密钥和区域"}},
	// The pasted key is saved with its region, and the wrong one is refused like a wrong key.
	CodeSavedKeyRefused: {Step: Text{EN: "Replace the key or region in Settings", ZH: "在设置中更换密钥或区域"}},
	CodeLoginExpired:    {Step: Text{EN: "Sign in to ZCode again. ModelPlan reads it after you do.", ZH: "请重新登录 ZCode。登录后会自动读取。"}},
	// D380: ZCode 3.19+ keeps its sign-in key in the macOS Keychain.
	CodeKeychainUnset: {Step: ZCodeKeychainText}, CodeKeychainDenied: {Step: ZCodeKeychainText}, CodeKeychainCanceled: {Step: ZCodeKeychainText},
	CodeKeychainConfirmationNeeded: {Step: ZCodeKeychainText}, CodeKeychainUnavailable: {Step: ZCodeKeychainText},
	// Owner 11-22: a store ModelPlan cannot read automatically offers the pasted-key route.
	CodeUnsupportedLogin: {Text{EN: "Can't read the ZCode sign-in automatically", ZH: "无法自动读取 ZCode 登录"}, ZCodeUnreadableText},
}

// The steps of the approved widget cards (desktop/tests/shared/states/widget.json), so that the widget, the hover card and
// every other surface say the same.
var (
	signInStep = Text{EN: "Sign in to {tool} again", ZH: "重新登录 {tool} 后再读"}
	// KeychainStep is also the notice of an expired Claude Code file without Keychain permission (#4511).
	KeychainStep = Text{EN: "Review this tool’s Keychain access in Subscriptions.", ZH: "在订阅管理中查看该工具的钥匙串访问权限"}
)

// causeSteps are the next steps that say more than the action of the outcomes table does.
var causeSteps = map[Code]Text{
	CodeParseError:                     {EN: "Check for updates", ZH: "检查更新"},
	CodeLoginExpired:                   signInStep,
	CodeHTTP401:                        signInStep,
	CodeHTTP403:                        {EN: "The provider denied the request; check the account's access there", ZH: "服务商拒绝了请求，请到服务商处确认账号权限"},
	CodeFileUnreadable:                 {EN: "System Settings › Privacy & Security › Full Disk Access › ModelPlan", ZH: "系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan"},
	CodeFileLinked:                     {EN: "The sign-in file is behind a link; not read, for safety", ZH: "登录文件的位置是链接，出于安全没有读取"},
	CodeSavedKeyRefused:                {EN: "Replace or remove the key in Settings", ZH: "在设置中更换或移除密钥"},
	CodeSavedKeyWaits:                  deliveredText(catalogue.Message{Key: "rows.savedKeyStep"}),
	CodeKeySaveUnconfirmed:             {EN: "Remove both keys in Settings, then paste your key again", ZH: "在设置中移除两个密钥，再重新粘贴"},
	CodeKeyRemovalUnfinished:           deliveredText(catalogue.Message{Key: "readerKey.removalStep"}),
	CodeKeychainUnset:                  KeychainStep,
	CodeKeychainUnavailable:            KeychainStep,
	CodeKeychainNotFound:               KeychainStep,
	CodeKeychainCanceled:               KeychainStep,
	CodeKeychainConfirmationNeeded:     KeychainStep,
	CodeKeychainDenied:                 KeychainStep,
	CodeKeychainTemporarilyUnavailable: {EN: "No action needed; it retries on its own", ZH: "会自动重试，不用处理"},
	CodeTimeout:                        {EN: "No action needed; it retries on its own", ZH: "会自动重试，不用处理"},
	CodeNetwork:                        {EN: "Check the connection; it retries on its own", ZH: "请检查网络，会自动重试"},
	CodeHTTP429:                        {EN: "No action needed; it retries on its own", ZH: "会自动重试，不用处理"},
	CodeHTTP5xx:                        {EN: "No action needed; it retries on its own", ZH: "会自动重试，不用处理"},
	CodeRPCError:                       {EN: "It retries on its own; reopen the tool if it keeps failing", ZH: "会自动重试；一直失败就重新打开这个工具"},
	CodeClosed:                         {EN: "It retries on its own; reopen the tool if it keeps failing", ZH: "会自动重试；一直失败就重新打开这个工具"},
	CodeNotFound:                       {EN: "Check connected tools in Settings", ZH: "到设置里检查已连接的工具"},
	CodeRuntimeMissing:                 {EN: "Install Node.js, then refresh", ZH: "安装 Node.js 后刷新"},
	CodeUnsupportedLogin:               {EN: "Use a supported sign-in, then refresh", ZH: "换一种支持的登录方式后刷新"},
	CodeUnsupportedClient:              {EN: "Use the provider's replacement tool", ZH: "改用服务商的替代工具"},
	CodeOptionRejected:                 {EN: "Update the tool, then refresh", ZH: "更新这个工具后刷新"},
	CodeKeyMissing:                     {EN: "Add a key in Settings", ZH: "在设置中添加密钥"},
	CodeRegionRefused:                  {EN: "Use the official address to read its quota", ZH: "改用官方地址才能读取额度"},
	CodeNoPlan:                         {EN: "Check the plan with the provider", ZH: "到服务商处查看套餐"},
	CodeNeverRead:                      {EN: "Try again, or switch it off", ZH: "再试一次，或关掉"},
	CodeConsentRequired:                {EN: "Review permission in Settings", ZH: "在设置检查授权"},
	CodeConsentDenied:                  {EN: "Allow it again in Settings", ZH: "在设置重新允许"},
	CodeNoReader:                       {EN: "ModelPlan cannot read this tool yet", ZH: "还读不了这个工具"},
	CodeNoManualReading:                {EN: "Add a manual reading in Settings", ZH: "在设置中填写手动读数"},
}

// usesAPIKey reports whether this read of the tool went out with a key, for a tool that also has a sign-in.
func usesAPIKey(tool string, sources []SourceState) bool {
	return slices.ContainsFunc(sources, func(s SourceState) bool { return s.APIKey && CanonicalTool(s.Source) == tool })
}

// toldBy is what the tool says instead for this code: its key route's words first, then its own.
func toldBy(at int, code Code, apiKey bool) struct{ Text, Step Text } {
	if at >= len(titles) {
		return struct{ Text, Step Text }{}
	}
	if own, ok := titles[at].KeyCauses[code]; apiKey && ok {
		return own
	}
	return titles[at].Causes[code]
}

// causeText is why the tool has no new reading. apiKey: this read used a key (usesAPIKey).
func causeText(tool string, code Code, apiKey bool) Text {
	name, _, at := rowTitle(tool)
	if notOpen(tool, code) {
		return Text{EN: name.EN + " is not open", ZH: name.ZH + " 没有打开"}
	}
	if text := toldBy(at, code, apiKey).Text; text != (Text{}) {
		return naming(text, name)
	}
	return Describe(code).Text
}

// UsesSharedStep excludes tool-specific instructions, including a closed tool that must be opened.
func (f Failure) UsesSharedStep() bool {
	step, ok := causeSteps[f.Code]
	return ok && f.NextStep != nil && *f.NextStep == step
}

// causeStep is the one thing to do about it.
func causeStep(tool string, code Code, apiKey bool) Text {
	name, _, at := rowTitle(tool)
	if at == len(titles) {
		name = Name{EN: "the tool", ZH: "这个工具"}
	}
	if notOpen(tool, code) {
		return Text{EN: "Open " + name.EN + " to read the quota", ZH: "打开 " + name.ZH + " 后读取额度"}
	}
	if step := toldBy(at, code, apiKey).Step; step != (Text{}) {
		return naming(step, name)
	}
	if code == CodeKeychainNotFound && takesPastedKey(tool) {
		return Text{EN: "Paste the key again in Settings", ZH: "在设置中重新粘贴密钥"} // P2-54
	}
	if code == CodeNotSignedIn {
		return NotSignedInText(name.EN, name.ZH) // the row's own step (G3-38)
	}
	if step, ok := causeSteps[code]; ok {
		if step == signInStep { // one signs in to Gemini, not to its command line
			name = Name{EN: strings.TrimSuffix(name.EN, " CLI"), ZH: strings.TrimSuffix(name.ZH, " CLI")}
		}
		return naming(step, name)
	}
	return actionTexts[Describe(code).Action]
}

func naming(text Text, name Name) Text {
	return Text{EN: strings.ReplaceAll(text.EN, "{tool}", name.EN), ZH: strings.ReplaceAll(text.ZH, "{tool}", name.ZH)}
}

// explainFailures puts the class, the sentence and the step of its cause on every failed account of a row, so that a
// surface that draws one account needs no list of causes.
func explainFailures(tool string, accounts []Account, sources []SourceState) {
	for i := range accounts {
		if last := accounts[i].LastFailure; last != nil {
			said := failureFor(tool, last.Code, kiroExitFor(tool, sources, last.Code, ""), usesAPIKey(tool, sources))
			said.At = last.At
			accounts[i].LastFailure = &said
		}
	}
}

func failureFor(tool string, code Code, exit *KiroExit, apiKey bool) Failure {
	text, step := causeText(tool, code, apiKey), causeStep(tool, code, apiKey)
	if exit != nil {
		text, step = exit.reason(), exit.nextStep()
	}
	outcome := Describe(code)
	return Failure{Code: code, Class: outcome.Class, Action: stepAction(tool, outcome), Text: &text, NextStep: &step}
}
