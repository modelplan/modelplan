// SPDX-License-Identifier: MIT
package rows

import (
	"strings"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// CauseDisplay supplies the compact controls for a row and its card. The wire
// carries the full reason and step. Code-only records use these compiled words.
type CauseDisplay struct {
	Reason, Step, Button                      Text
	UnnamedReason, UnnamedStep, UnnamedButton Text
	Target, App                               string
	Settings, Informational, AlternateKey     bool
	KeyButton                                 Text
}

var replaceKeyStep = Text{"Replace or remove the key in Settings", "在设置中更换或移除密钥"}

type causeKey struct {
	tool string
	code Code
}

// These readers use the same wire code for different failures. Resolve the
// distinction in the engine before a surface decides which controls it can draw.
var toolCauses = map[causeKey]CauseDisplay{
	{antigravityID, CodeUnsupportedLogin}: {
		Reason: Text{appName(antigravityID) + "'s local service could not be verified", "无法确认 Antigravity 的本地服务"},
		Step:   Text{"Quit and reopen Antigravity, then refresh", "退出并重新打开 Antigravity 后刷新"},
		Button: Text{"Restart Antigravity", "重启 Antigravity"}, Target: "restartTool",
	},
	{toolid.Gemini, CodeUnsupportedClient}: {
		Reason: Text{"Google ended Gemini CLI for personal, AI Pro and Ultra accounts", "谷歌已停止个人账号和个人付费订阅使用 Gemini CLI"},
		Step:   Text{"Use Antigravity instead; it is read on its own row", "请改用 Antigravity，它会在自己的一行里读取"},
		Button: Text{"Open Antigravity", "打开 Antigravity"}, Target: "openTool", App: antigravityID,
	},
	{toolid.Copilot, CodeUnsupportedLogin}: {
		Reason:      Describe(CodeNotSignedIn).Text,
		Step:        Text{"Sign in to {tool} in your editor or terminal", "在编辑器或终端中登录 {tool}"},
		UnnamedStep: Text{"Sign in where the tool runs", "在工具运行的地方登录"},
		Button:      Text{"How to sign in", "查看登录方法"}, Target: "explain",
	},
	{toolid.Codex, CodeSchemaChanged}: {
		Reason: Text{"The Codex CLI is too old; please update it", "Codex 命令行过旧，请更新"},
		Step:   Text{"Update the Codex CLI", "更新 Codex 命令行"}, Target: "installTool",
	},
	{kiroID, CodeOptionRejected}: {
		Reason: Text{"This kiro-cli is too old", "Kiro 命令行工具版本太旧"},
		Step:   Text{"Update kiro-cli, then refresh", "更新 Kiro 命令行工具后刷新"},
		Button: Text{"Update kiro-cli", "更新 Kiro 命令行工具"}, Target: "installTool",
	},
	{kiroID, CodeRuntimeMissing}: {
		Reason: Text{"kiro-cli was not found or could not start", "没有找到 Kiro 命令行工具，或它无法启动"},
		Step:   Text{"Install kiro-cli, or check the kiro-cli path you configured, then refresh", "安装 Kiro 命令行工具，或检查你配置的 Kiro 命令行工具路径，然后刷新"},
		Button: Text{"Install kiro-cli, or check the kiro-cli path you configured", "安装 Kiro 命令行工具，或检查你配置的 Kiro 命令行工具路径"}, Target: "installTool",
	},
	{toolid.Cursor, CodeUnsupportedLogin}: {
		Reason:        Describe(CodeNotSignedIn).Text,
		Step:          Text{"Open {tool} and sign in", "打开 {tool} 并登录"},
		UnnamedStep:   Text{"Open the tool and sign in", "打开工具并登录"},
		UnnamedButton: Text{"Open the tool", "打开工具"},
		Button:        Text{"Open {tool}", "打开 {tool}"}, Target: "openTool",
	},
	{toolid.Codex, CodeRuntimeMissing}: {
		Reason: Text{"Node.js is required", "需要 Node.js"},
		Step:   Text{"Install Node.js, then refresh", "安装 Node.js 后刷新"},
		Button: Text{"Install Node.js", "安装 Node.js"}, Target: "installNode",
	},
}

func appName(tool string) string {
	name, _, _ := rowTitle(tool)
	return name.EN
}

func specialCause(tool string, code Code) (CauseDisplay, bool) {
	display, ok := toolCauses[causeKey{tool, code}]
	if ok {
		name, _, _ := rowTitle(tool)
		display.Step.EN = strings.ReplaceAll(display.Step.EN, "{tool}", name.EN)
		display.Step.ZH = strings.ReplaceAll(display.Step.ZH, "{tool}", name.ZH)
	}
	return display, ok
}

// CauseDisplays is the code-only catalogue used by swiftwire. A missing card
// step means the caller uses the wire message. A missing button uses the step.
func CauseDisplays() map[string]CauseDisplay {
	result := make(map[string]CauseDisplay)
	put := func(tool string, code Code, display CauseDisplay) {
		if display.Reason == (Text{}) {
			display.Reason = reasonForTool(tool, Describe(code)).Text
		}
		if display.Button == (Text{}) {
			display.Button = display.Step
			display.UnnamedButton = display.UnnamedStep
		}
		result[tool+":"+string(code)] = display
	}
	for key, display := range toolCauses {
		put(key.tool, key.code, display)
	}
	for code, display := range commonCauses {
		put("", code, display)
	}
	for key, display := range toolDisplays() {
		if display.Step == (Text{}) {
			base := result[":"+string(key.code)]
			display.Step = base.Step
			display.Reason = base.Reason
			display.UnnamedStep = base.UnnamedStep
			display.UnnamedReason = base.UnnamedReason
		}
		put(key.tool, key.code, display)
	}
	for _, tool := range titles {
		if !tool.PastedKey {
			continue
		}
		for _, code := range []Code{CodeKeyMissing, CodeRegionRefused} {
			display, ok := result[tool.ID+":"+string(code)]
			if !ok {
				display = result[":"+string(code)]
			}
			display.KeyButton = Text{"Add key", "添加密钥"}
			put(tool.ID, code, display)
		}
		put(tool.ID, CodeKeychainNotFound, CauseDisplay{
			Step:   Text{"Paste the key again in Settings", "在设置中重新粘贴密钥"},
			Target: "openSettings", Settings: true, KeyButton: pasteKey,
		})
	}
	return result
}

// PausedReasons compiles the fallback for a stored lastCause. Live rows already
// carry the complete sentence, including any recorded process exit.
func PausedReasons() map[string]Text {
	result := map[string]Text{"": neverReadReason("", "", nil).Text}
	for code := range outcomes {
		if code == CodeNeverRead || code == CodeOK {
			continue
		}
		base := neverReadReason("", code, nil).Text
		result[string(code)] = base
		for _, tool := range titles {
			if text := neverReadReason(tool.ID, code, nil).Text; text != base {
				result[tool.ID+":"+string(code)] = text
			}
		}
	}
	return result
}

var pasteKey = Text{"Paste key…", "粘贴密钥…"}

var commonCauses = commonDisplays()

func commonDisplays() map[Code]CauseDisplay {
	retry := Text{"No action needed; it retries on its own", "会自动重试，不用处理"}
	reopen := Text{"It retries on its own; reopen the tool if it keeps failing", "会自动重试；一直失败就重新打开这个工具"}
	open := Text{"Open {tool}", "打开 {tool}"}
	openUnnamed := Text{"Open the tool", "打开工具"}
	allow := Text{"Allow reading", "允许读取"}
	settings := Text{"Open Settings", "在设置查看"}
	keychain := CauseDisplay{
		Reason: Text{"Keychain access needed", "需要允许读取钥匙串"},
		Step:   Text{"Allow Keychain reading in Settings", "在设置允许读取钥匙串"},
		Button: allow, Target: "allowKeychain", Settings: true,
	}
	return map[Code]CauseDisplay{
		CodeNotFound: {
			Reason:        Text{"Can't find the {tool} command", "找不到 {tool} 命令"},
			UnnamedReason: Text{"Can't find the tool command", "找不到工具命令"},
			Step:          Text{"Check connected tools in Settings", "到设置里检查已连接的工具"},
			Button:        Text{"Open install page", "打开安装页面"}, Target: "installTool", Settings: true,
		},
		CodeRuntimeMissing: toolCauses[causeKey{toolid.Codex, CodeRuntimeMissing}],
		CodeTimeout: {
			Reason: Text{"The reading timed out; it will retry on its own", "读取超时，稍后自动重试"},
			Step:   retry, Button: Text{"Retry now", "立即重试"}, Target: "retry",
		},
		CodeHTTP429: {
			Reason: Text{"The provider is receiving too many requests; it will retry on its own", "请求太频繁，稍后自动重试"},
			Step:   retry, Button: Text{"Wait a moment, then retry", "稍后再试"}, Target: "retry",
		},
		CodeHTTP5xx: {
			Reason: Text{"The provider service is unavailable; it will retry on its own", "服务商暂时不可用，稍后自动重试"},
			Step:   retry, Button: Text{"Retry later", "稍后重试"}, Target: "retry",
		},
		CodeKeychainTemporarilyUnavailable: {Step: retry, Button: Text{"Retry now", "立即重试"}, Target: "retry"},
		CodeRPCError: {
			Reason:        Text{"{tool}'s background service returned an error", "{tool} 后台服务出错"},
			UnnamedReason: Text{"The tool's background service returned an error", "工具后台服务出错"},
			Step:          reopen, Button: Text{"Retry", "重试"}, Target: "retry",
		},
		CodeClosed: {Step: reopen, Button: Text{"Retry", "重试"}, Target: "retry"},
		CodeNeverRead: {
			Step:   Text{"Try again, or switch it off", "再试一次，或关掉"},
			Button: Text{"Try again", "再试一次"}, Target: "retry",
		},
		CodeNotSignedIn: {
			Step:          Text{"Open {tool} and sign in", "打开 {tool} 并登录"},
			UnnamedStep:   Text{"Open the tool and sign in", "打开工具并登录"},
			UnnamedButton: openUnnamed,
			Button:        open, Target: "openTool",
		},
		CodeLoginExpired: {
			Reason:        Text{"The sign-in has expired", "登录已过期"},
			Step:          Text{"Open {tool} and sign in again", "打开 {tool} 并重新登录"},
			UnnamedStep:   Text{"Open the tool and sign in again", "打开工具并重新登录"},
			UnnamedButton: openUnnamed,
			Button:        open, Target: "openTool",
		},
		CodeKeychainUnset: keychain, CodeKeychainUnavailable: keychain, CodeKeychainNotFound: keychain,
		CodeKeychainDenied: {
			Reason: Text{"Keychain access was denied", "钥匙串被拒绝"},
			Step:   Text{"Allow it again in Settings", "在设置重新允许"},
			Button: Text{"How to allow it", "查看允许方法"}, Target: "explain", Settings: true,
		},
		CodeKeyMissing: {
			Reason: Text{"A key is needed", "需要配置密钥"}, Step: settings, Target: "openSettings", Settings: true,
		},
		CodeFileLinked: {Step: settings, Target: "openSettings", Settings: true},
		CodeSavedKeyRefused: {
			Step: replaceKeyStep, Button: Text{"Replace key", "更换密钥"}, Target: "openSettings", Settings: true,
			KeyButton: Text{"Replace key", "更换密钥"},
		},
		CodeConsentRequired: {
			Reason: Text{"Reading permission needed", "需要读取授权"},
			Step:   Text{"Review permission in Settings", "在设置检查授权"}, Target: "openSettings", Settings: true,
		},
		CodeConsentDenied: {
			Reason: Text{"Reading was not allowed", "未允许读取"},
			Step:   Text{"Allow it again in Settings", "在设置重新允许"}, Target: "openSettings", Settings: true,
		},
		CodeRegionRefused: {
			Reason: Text{"This address is a third-party relay, so its quota can't be read", "这个地址是第三方转发服务，查不到额度"},
			Step:   Text{"Use the official address to read its quota", "改用官方地址才能读取额度"},
			Button: Text{"Why?", "了解原因"}, Target: "explain",
		},
		CodeNoPlan: {
			Reason: Text{"This account has no plan to read", "这个账号没有可读取的套餐"},
			Step:   Text{"Check the plan with the provider", "到服务商处查看套餐"},
			Button: Text{"Check the plan with the provider", "向服务商确认套餐"}, Target: "explain",
		},
		CodeUsageNotReported: {
			Reason:        Text{"{tool} reports no usage percentage; only the balance is shown", "{tool} 不提供用量百分比，只显示余额"},
			UnnamedReason: Text{"No usage percentage is reported; only the balance is shown", "不提供用量百分比，只显示余额"},
			Step:          Text{"No action needed", "不用处理"}, Target: "explain", Informational: true,
		},
		CodeUnsupportedLogin: {
			Reason: Text{"This sign-in type is not supported for reading", "还读不了这种登录方式"},
			Step:   Text{"Use a supported sign-in, then refresh", "换一种支持的登录方式后刷新"},
			Button: Text{"Use a supported sign-in", "换一种支持的登录方式"}, Target: "explain",
		},
		CodeUnsupportedClient: {
			Reason: Text{"The provider no longer serves this tool for this account", "服务商不再给这个账号提供这个工具"},
			Step:   Text{"Use the provider's replacement tool", "改用服务商的替代工具"},
			Button: Text{"Use the replacement tool", "改用替代工具"}, Target: "explain",
		},
		CodeOptionRejected: {
			Reason:        Text{"{tool} is too old", "{tool} 版本太旧"},
			UnnamedReason: Text{"This tool is too old", "这个工具版本太旧"},
			Step:          Text{"Update the tool, then refresh", "更新这个工具后刷新"},
			Button:        Text{"Update the tool", "更新这个工具"}, Target: "explain",
		},
		CodeParseError:          {Button: Text{"Check for updates", "检查更新"}, Target: "checkUpdate"},
		CodeSchemaChanged:       {Button: Text{"Open Settings", "打开设置"}, Target: "openSettings"},
		CodeHTTP401:             {Reason: Text{"The sign-in was rejected", "登录信息被拒绝"}, Button: Text{"Check the sign-in", "检查登录状态"}, Target: "openTool"},
		CodeHTTP403:             {Button: Text{"Review access with the provider", "问一下服务商这个账号的访问权限"}, Target: "explain"},
		CodeNetwork:             {Button: Text{"Check the connection, then retry", "检查连接后重试"}, Target: "retry"},
		CodeOther:               {Button: Text{"Retry the reading", "重试读取"}, Target: "retry"},
		CodeFileMissing:         {Button: Text{"Open the tool and check its sign-in", "打开工具并检查登录状态"}, Target: "openTool"},
		CodeFileUnreadable:      {Button: Text{"Open the tool and check its sign-in", "打开工具并检查登录状态"}, Target: "openTool"},
		CodeTeamUnsupported:     {Button: Text{"Use a supported sign-in", "换一种支持的登录方式"}, Target: "explain"},
		CodeCodexCustomProvider: {Button: Text{"Use a supported sign-in", "换一种支持的登录方式"}, Target: "explain"},
	}
}

func toolDisplays() map[causeKey]CauseDisplay {
	allow := Text{"Allow reading", "允许读取"}
	keychain := CauseDisplay{
		Reason: Text{"ZCode may keep its sign-in key in the Keychain", "ZCode 的登录密钥可能保存在钥匙串中"},
		Step:   Text{"Allow reading in Settings; when macOS asks, choose Always Allow", "在设置中允许读取；macOS 询问时请选择“始终允许”"},
		Button: allow, Target: "allowKeychain", Settings: true, AlternateKey: true,
	}
	unreadable := CauseDisplay{Reason: ZCodeUnreadableText, Step: pasteKey, Target: "openSettings", Settings: true, KeyButton: pasteKey}
	kiroSignIn := CauseDisplay{Button: Text{"Sign in to kiro-cli", "登录 Kiro 命令行工具"}, Target: "explain"}
	return map[causeKey]CauseDisplay{
		{toolid.Zai, CodeKeychainUnset}: keychain, {toolid.Zai, CodeKeychainUnavailable}: keychain, {toolid.Zai, CodeKeychainDenied}: keychain,
		{toolid.Zai, CodeUnsupportedLogin}: unreadable, {"", "unknown_store_format"}: unreadable,
		{toolid.Zai, CodeKeyMissing}: {
			Reason: Text{"No GLM key found on this Mac", "本机没有找到 GLM 密钥"},
			Step:   Text{"Sign in to ZCode, or add a key in Settings", "在 ZCode 里登录，或在设置里添加密钥"},
			Button: Text{"Open ZCode", "打开 ZCode"}, Target: "openTool", Settings: true,
		},
		{toolid.Zai, CodeNoPlan}: {
			Step:   Text{"Use a key with a GLM Coding Plan, or subscribe to one", "换用已开通 GLM 编程套餐的密钥，或开通套餐"},
			Button: Text{"Use a key with a GLM Coding Plan", "换用已开通 GLM 编程套餐的密钥"}, Target: "explain",
		},
		{toolid.Zai, CodeLoginExpired}: {
			Reason: Text{"The ZCode sign-in has ended", "ZCode 登录已失效"},
			Step:   Text{"Sign in to ZCode again; it is read after that", "请重新登录 ZCode，之后会自动读取"},
			Button: Text{"Sign in to ZCode again", "重新登录 ZCode"}, Target: "openTool",
		},
		{toolid.Zai, CodeConsentRequired}: {
			Reason: Text{"ZCode sign-in found; reading it needs your permission", "已找到 ZCode 登录，读取需要你的授权"},
			Step:   Text{"Allow reading it in Settings", "在设置中允许读取"},
			Button: allow, Target: "allowKeychain", Settings: true, AlternateKey: true,
		},
		{toolid.Zai, CodeConsentDenied}: {
			Reason: Text{"ZCode sign-in found; reading it was not allowed", "已找到 ZCode 登录，但未允许读取"},
			Step:   Text{"Allow it again in Settings", "在设置重新允许"},
			Button: allow, Target: "allowKeychain", Settings: true, AlternateKey: true,
		},
		{toolid.Grok, CodeUsageNotReported}: {
			Reason: Text{"The X Subscription reports no usage percentage; only the balance is shown", "X 订阅不提供用量百分比，只显示余额"},
			Step:   Text{"No action needed", "不用处理"}, Target: "explain", Informational: true,
		},
		{antigravityID, CodeRuntimeMissing}: {
			Reason: Text{"Open Antigravity to read the quota", "打开 Antigravity 后读取额度"},
			Step:   Text{"Open Antigravity", "打开 Antigravity"}, Target: "openTool", Informational: true,
		},
		{kiroID, CodeNotFound}: {
			Reason:        commonCauses[CodeNotFound].Reason,
			UnnamedReason: commonCauses[CodeNotFound].UnnamedReason,
			Step:          Text{"Check connected tools in Settings", "到设置里检查已连接的工具"},
			Button:        Text{"Install kiro-cli", "安装 Kiro 命令行工具"}, Target: "installTool", Settings: true,
		},
		{kiroID, CodeNotSignedIn}: kiroSignIn, {kiroID, CodeLoginExpired}: kiroSignIn, {kiroID, CodeUnsupportedLogin}: kiroSignIn,
	}
}
