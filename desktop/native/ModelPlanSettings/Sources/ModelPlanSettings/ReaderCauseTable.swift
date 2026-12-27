// SPDX-License-Identifier: MIT
import Foundation

/// What a cause's next step is. Only the card's existing "Settings" entry button is a real control today, so a
/// step that points there is `.openSettings`; every other step is plain guidance text and renders no control
/// (a dead "Retry now" or "Why?" button was the D87 slice 4 review finding).
public enum ReaderCauseTarget: String, Sendable, Equatable {
    case openSettings, guidance
    /// Whether the card or row may draw a control for this step. Only the existing Settings entry is wired.
    public var rendersControl: Bool { self == .openSettings }
}

/// One cause: a short reason and one action, in both languages.
public struct ReaderCauseEntry: Equatable, Sendable {
    public let reason: SettingsText
    public let action: SettingsText
    public let target: ReaderCauseTarget
    public init(reason: SettingsText, action: SettingsText, target: ReaderCauseTarget) {
        self.reason = reason; self.action = action; self.target = target
    }
}

/// The shared next-step table: a fixed, data-free engine cause code to a plain reason and action.
/// Codes are the engine's wire codes (`runtime_missing`, `not_found`, `rpc_error`, `region_refused`,
/// `key_missing`, `keychain_*`, ...); the ledger names `keychain_needed`, `no_key` and `consent_needed`
/// are accepted as aliases. A code without an entry returns nil and keeps the engine's own text.
public enum ReaderCauseTable {
    public static func canonical(_ code: String) -> String {
        switch code {
        case "no_key": return "key_missing"
        case "consent_needed": return "consent_required"
        case "keychain_needed", "keychain_choice_needed", "keychain_canceled", "keychain_confirmation_needed": return "keychain_unset"
        case "tool_not_found": return "not_found"
        default: return code
        }
    }

    /// #3081: the refused-link sentence is Settings' own. A card or Dock row keeps the words of an unreadable file.
    public static func outsideSettings(_ code: String) -> String { code == "file_linked" ? "file_unreadable" : code }

    /// #3001: causes that do not say why a tool never read. Only after one of these, or an unknown or missing cause, does the
    /// paused line ask whether the subscription has ended (cli/internal/rows/mapping.go, `unexplainedCauses`).
    static let unexplainedCauses: Set<String> = ["other", "closed", "rpc_error", "http_403", "parse_error", "no_usage_windows"]

    /// #3001: the line of a tool that was never read and whose automatic reading is paused. It says that it is paused and
    /// how the last try ended, in this table's words for that cause (cli/internal/rows/mapping.go, `neverReadReason`).
    public static func neverRead(lastCause: String?, tool: String? = nil, toolName: String? = nil) -> SettingsText {
        var english = "Never read successfully; automatic reading is paused.", chinese = "从未读取成功，已暂停自动读取。"
        let code = lastCause.map { canonical($0) }.flatMap { $0.isEmpty || $0 == "never_read" ? nil : $0 }
        let cause = code.flatMap { rowEntry(code: $0, tool: tool, toolName: toolName)?.reason }
        if let cause {
            // A paused row does not retry on its own.
            var en = cause.english.replacingOccurrences(of: "; it will retry on its own", with: "")
            let zh = cause.chinese.replacingOccurrences(of: "，稍后自动重试", with: "")
            // Only a common word loses its capital inside the sentence; a product name keeps it.
            if ["A ", "An ", "Can't ", "Install ", "No ", "Not ", "Reading ", "The ", "This "].contains(where: { en.hasPrefix($0) }) {
                en = en.prefix(1).lowercased() + en.dropFirst()
            }
            english += " Last try: \(en)."; chinese += "上次尝试：\(zh)。"
        }
        if cause == nil || unexplainedCauses.contains(code ?? "") {
            english += " No subscription any more?"; chinese += "订阅已经停了？"
        }
        return .init(english, chinese)
    }

    private static func isGLM(_ tool: String?) -> Bool { ["zai", "zcode", "glm"].contains((tool ?? "").lowercased()) }

    static let kiroFormatChanged = SettingsText("Answer format changed; needs a ModelPlan update", "返回格式变了，需更新 ModelPlan")

    public static func entry(code rawCode: String, tool: String? = nil, toolName: String? = nil) -> ReaderCauseEntry? {
        let name = toolName.flatMap { $0.isEmpty ? nil : $0 }
        if isGLM(tool), let own = zcodeEntry(canonical(rawCode)) { return own }
        switch canonical(rawCode) {
        case "not_found":
            return .init(reason: .init(name.map { "Can't find the \($0) command" } ?? "Can't find the tool command",
                                       name.map { "找不到 \($0) 命令" } ?? "找不到工具命令"),
                         action: .init("Check connected tools in Settings", "到设置里检查已连接的工具"), target: .openSettings)
        case "runtime_missing":
            // Kiro's reader needs the kiro-cli command itself, not Node.js (same text as its row, ReaderRowFix).
            if (tool ?? "").lowercased() == "kiro" {
                // The same cause covers a configured kiro-cli path that cannot start, so reinstalling is not the only fix.
                return .init(reason: .init("kiro-cli was not found or could not start", "没有找到 Kiro 命令行工具，或它无法启动"),
                             action: .init("Install kiro-cli, or check the kiro-cli path you configured, then refresh", "安装 Kiro 命令行工具，或检查你配置的 Kiro 命令行工具路径，然后刷新"), target: .guidance)
            }
            // G3 owner report 2026-11-26: Antigravity's reader needs no Node.js. It reads the running Antigravity app's own
            // language server (as CodexBar's AntigravityStatusProbe does), so this cause means the app is not open or its service was not found.
            if (tool ?? "").lowercased() == "antigravity" {
                return .init(reason: .init("Open Antigravity to read the quota", "打开 Antigravity 后读取额度"),
                             action: .init("Open Antigravity", "打开 Antigravity"), target: .guidance)
            }
            return .init(reason: .init("Node.js is required", "需要 Node.js"),
                         action: .init("Install Node.js, then refresh", "安装 Node.js 后刷新"), target: .guidance)
        case "timeout":
            return .init(reason: .init("The reading timed out; it will retry on its own", "读取超时，稍后自动重试"),
                         action: .init("No action needed; it retries on its own", "会自动重试，不用处理"), target: .guidance)
        case "rpc_error":
            return .init(reason: .init(name.map { "\($0)'s background service returned an error" } ?? "The tool's background service returned an error",
                                       name.map { "\($0) 后台服务出错" } ?? "工具后台服务出错"),
                         action: .init("It retries on its own; reopen the tool if it keeps failing", "会自动重试；一直失败就重新打开这个工具"), target: .guidance)
        case "schema_changed" where rowIsKiro(tool):
            return .init(reason: kiroFormatChanged, action: SubscriptionCapabilities.checkUpdate, target: .guidance)
        case "schema_changed" where (tool ?? "").lowercased() == "codex":
            // Owner bad case 2026-11-28: Codex could not decode the usage answer, so its CLI is older than the plan.
            return codexOutdated
        case "http_5xx":
            return .init(reason: .init("The provider service is unavailable; it will retry on its own", "服务商暂时不可用，稍后自动重试"),
                         action: .init("No action needed; it retries on its own", "会自动重试，不用处理"), target: .guidance)
        case "keychain_temporarily_unavailable":
            // Issue #2157: macOS named a passing state, so there is nothing to allow.
            return .init(reason: .init("The Keychain is temporarily unavailable; it will retry on its own", "钥匙串暂时不可用，稍后自动重试"),
                         action: .init("No action needed; it retries on its own", "会自动重试，不用处理"), target: .guidance)
        case "http_429":
            return .init(reason: .init("The provider is receiving too many requests; it will retry on its own", "请求太频繁，稍后自动重试"),
                         action: .init("No action needed; it retries on its own", "会自动重试，不用处理"), target: .guidance)
        case "never_read":
            return .init(reason: neverRead(lastCause: nil), action: .init("Try again, or switch it off", "再试一次，或关掉"), target: .guidance)
        case "closed":
            return .init(reason: .init("The quota could not be read; the reason is unknown", "读不到额度，原因未知"),
                         action: .init("It retries on its own; reopen the tool if it keeps failing", "会自动重试；一直失败就重新打开这个工具"), target: .guidance)
        case "unsupported_login" where (tool ?? "").lowercased() == "copilot":
            // G8: Copilot reports a signed-out tool as unsupported_login. It has no app of its own: sign in where it runs.
            return .init(reason: .init("Not signed in", "未登录"),
                         action: .init(name.map { "Sign in to \($0) in your editor or terminal" } ?? "Sign in where the tool runs",
                                       name.map { "在编辑器或终端中登录 \($0)" } ?? "在工具运行的地方登录"), target: .guidance)
        case "unsupported_login" where (tool ?? "").lowercased() == "cursor":
            // G8: Cursor reports a signed-out tool as unsupported_login; it reads as signed out everywhere.
            return entry(code: "not_signed_in", tool: tool, toolName: toolName)
        case "unsupported_login" where (tool ?? "").lowercased() == "antigravity":
            // G8 (owner 50): the running app's local service (its descriptor or listener) could not be verified. Not a sign-in.
            return .init(reason: .init("Antigravity's local service could not be verified", "无法确认 Antigravity 的本地服务"),
                         action: .init("Quit and reopen Antigravity, then refresh", "退出并重新打开 Antigravity 后刷新"), target: .guidance)
        case "unsupported_login":
            // G8 (owner 50): a sign-in the reader cannot use (an API key, another endpoint), not a signed-out tool.
            return .init(reason: .init("This sign-in type is not supported for reading", "还读不了这种登录方式"),
                         action: .init("Use a supported sign-in, then refresh", "换一种支持的登录方式后刷新"), target: .guidance)
        case "unsupported_client" where (tool ?? "").lowercased() == "gemini":
            // G8 (owner 50): Google's June 2026 consumer-tier Gemini CLI shutdown (CodexBar GeminiConsumerTierMigration).
            return .init(reason: geminiRetired,
                         action: .init("Use Antigravity instead; it is read on its own row", "请改用 Antigravity，它会在自己的一行里读取"), target: .guidance)
        case "unsupported_client":
            return .init(reason: .init("The provider no longer serves this tool for this account", "服务商不再给这个账号提供这个工具"),
                         action: .init("Use the provider's replacement tool", "改用服务商的替代工具"), target: .guidance)
        case "option_rejected" where (tool ?? "").lowercased() == "kiro":
            // A24: this kiro-cli rejected the --agent-engine option; repeating the same call cannot help.
            return .init(reason: .init("This kiro-cli is too old", "Kiro 命令行工具版本太旧"),
                         action: .init("Update kiro-cli, then refresh", "更新 Kiro 命令行工具后刷新"), target: .guidance)
        case "option_rejected":
            return .init(reason: .init(name.map { "\($0) is too old" } ?? "This tool is too old",
                                       name.map { "\($0) 版本太旧" } ?? "这个工具版本太旧"),
                         action: .init("Update the tool, then refresh", "更新这个工具后刷新"), target: .guidance)
        case "not_signed_in":
            return .init(reason: .init("Not signed in", "未登录"),
                         action: .init(name.map { "Open \($0) and sign in" } ?? "Open the tool and sign in", name.map { "打开 \($0) 并登录" } ?? "打开工具并登录"), target: .guidance)
        case "login_expired":
            if isGLM(tool) {
                // D369: ZCode's QR-code sign-in has ended; ModelPlan never renews it.
                return .init(reason: .init("The ZCode sign-in has ended", "ZCode 登录已失效"),
                             action: .init("Sign in to ZCode again; it is read after that", "请重新登录 ZCode，之后会自动读取"), target: .guidance)
            }
            return .init(reason: .init("The sign-in has expired", "登录已过期"),
                         action: .init(name.map { "Open \($0) and sign in again" } ?? "Open the tool and sign in again", name.map { "打开 \($0) 并重新登录" } ?? "打开工具并重新登录"), target: .guidance)
        case "unknown_store_format":
            return zcodeUnreadable
        case "keychain_not_found" where rowIsKeyProvider(tool):
            return .init(reason: .init("Keychain access needed", "需要允许读取钥匙串"),
                         action: .init("Paste the key again in Settings", "在设置中重新粘贴密钥"), target: .openSettings)
        case "keychain_unset", "keychain_unavailable", "keychain_not_found":
            return .init(reason: .init("Keychain access needed", "需要允许读取钥匙串"),
                         action: .init("Allow Keychain reading in Settings", "在设置允许读取钥匙串"), target: .openSettings)
        case "keychain_denied":
            return .init(reason: .init("Keychain access was denied", "钥匙串被拒绝"),
                         action: .init("Allow it again in Settings", "在设置重新允许"), target: .openSettings)
        case "key_missing":
            if isGLM(tool) {
                return .init(reason: .init("No GLM key found on this Mac", "本机没有找到 GLM 密钥"),
                             action: .init("Sign in to ZCode, or add a key in Settings", "在 ZCode 里登录，或在设置里添加密钥"), target: .openSettings)
            }
            return .init(reason: .init("A key is needed", "需要配置密钥"),
                         action: .init("Open Settings", "在设置查看"), target: .openSettings)
        case "file_linked":
            return .init(reason: .init("The sign-in file is behind a link; not read, for safety", "登录文件的位置是链接，出于安全没有读取"),
                         action: .init("Open Settings", "在设置查看"), target: .openSettings)
        case "saved_key_refused":
            // #2986: the engine names the key the user saved in Settings, so no other credential is blamed.
            return .init(reason: savedKeyRefused, action: .init("Replace or remove the key in Settings", "在设置中更换或移除密钥"), target: .openSettings)
        case "region_refused":
            return .init(reason: .init("This address is a third-party relay, so its quota can't be read", "这个地址是第三方转发服务，查不到额度"),
                         action: .init("Use the official address to read its quota", "改用官方地址才能读取额度"), target: .guidance)
        case "no_plan":
            // z.ai answers a key without a Coding Plan with a body code, not a server error.
            if isGLM(tool) {
                return .init(reason: .init("This key has no GLM Coding Plan", "这个密钥没有开通 GLM 编程套餐"),
                             action: .init("Use a key with a GLM Coding Plan, or subscribe to one", "换用已开通 GLM 编程套餐的密钥，或开通套餐"), target: .guidance)
            }
            return .init(reason: .init("This account has no plan to read", "这个账号没有可读取的套餐"),
                         action: .init("Check the plan with the provider", "到服务商处查看套餐"), target: .guidance)
        case "usage_not_reported":
            // D228: a current reading that has a balance but no usage percentage. Grok's X Subscription
            // billing reports only the prepaid balance, so its card says that in one line instead of "--" rows.
            let reason: SettingsText = (tool ?? "").lowercased() == "grok"
                ? .init("The X Subscription reports no usage percentage; only the balance is shown", "X 订阅不提供用量百分比，只显示余额")
                : .init(name.map { "\($0) reports no usage percentage; only the balance is shown" } ?? "No usage percentage is reported; only the balance is shown",
                        name.map { "\($0) 不提供用量百分比，只显示余额" } ?? "不提供用量百分比，只显示余额")
            return .init(reason: reason, action: .init("No action needed", "不用处理"), target: .guidance)
        case "consent_required":
            if isGLM(tool) {
                // D369: ZCode's QR-code sign-in was found; its own permission is off by default.
                return .init(reason: .init("ZCode sign-in found; reading it needs your permission", "已找到 ZCode 登录，读取需要你的授权"),
                             action: .init("Allow reading it in Settings", "在设置中允许读取"), target: .openSettings)
            }
            return .init(reason: .init("Reading permission needed", "需要读取授权"),
                         action: .init("Review permission in Settings", "在设置检查授权"), target: .openSettings)
        case "consent_denied":
            // b7-owner-11g: a refused saved-login scope is stated as refused, never left as "Reading…".
            if isGLM(tool) {
                return .init(reason: .init("ZCode sign-in found; reading it was not allowed", "已找到 ZCode 登录，但未允许读取"),
                             action: .init("Allow it again in Settings", "在设置重新允许"), target: .openSettings)
            }
            return .init(reason: .init("Reading was not allowed", "未允许读取"),
                         action: .init("Allow it again in Settings", "在设置重新允许"), target: .openSettings)
        default:
            return nil
        }
    }

    /// ZCode's own causes (D380 Keychain, owner 11-22 unreadable store); nil keeps the shared entry.
    static func zcodeEntry(_ code: String) -> ReaderCauseEntry? {
        switch code {
        case "keychain_unset", "keychain_unavailable", "keychain_denied":
            // D380: ZCode 3.19+ keeps its sign-in key in the Keychain; macOS asks, and Always Allow keeps it readable.
            return .init(reason: .init("ZCode may keep its sign-in key in the Keychain", "ZCode 的登录密钥可能保存在钥匙串中"),
                         action: .init("Allow reading in Settings; when macOS asks, choose Always Allow", "在设置中允许读取；macOS 询问时请选择“始终允许”"), target: .openSettings)
        case "unsupported_login", "unknown_store_format":
            // Owner 11-22: never a bare "not supported"; the pasted-key route (D90) still reads the quota.
            return zcodeUnreadable
        default: return nil
        }
    }

    /// G8 (owner 50): Google's consumer-tier Gemini CLI shutdown, one sentence for the card and the Settings row (D516: the
    /// Chinese names the account kinds in Chinese, LBL-2.2-07).
    public static let geminiRetired = SettingsText("Google ended Gemini CLI for personal, AI Pro and Ultra accounts",
                                                   "谷歌已停止个人账号和个人付费订阅使用 Gemini CLI")

    /// #2986: the provider refused the key saved in Settings; one sentence for the card, the row and the key field.
    public static let savedKeyRefused = SettingsText("The saved key no longer works", "保存的密钥已失效")

    /// Owner bad case 2026-11-28: the Codex CLI that ran could not decode the plan's usage, and no newer one is installed.
    public static let codexOutdated = ReaderCauseEntry(
        reason: .init("The Codex CLI is too old; please update it", "Codex 命令行过旧，请更新"),
        action: .init("Update the Codex CLI", "更新 Codex 命令行"), target: .guidance)

    /// Owner 11-22: ZCode's sign-in cannot be read automatically (unsupported or unknown store format).
    public static let zcodeUnreadable = ReaderCauseEntry(
        reason: .init("Can't read the ZCode sign-in automatically · Paste a Zhipu / Z.ai API key to read the quota",
                      "无法自动读取 ZCode 登录 · 可粘贴智谱 / Z.ai 的 API key 读取额度"),
        action: .init("Paste key…", "粘贴密钥…"), target: .openSettings)

    /// A card is narrow and its own button reads again: Kiro's changed format is said short there, with no bare next step,
    /// which would read as a button that does nothing. Nil keeps the whole entry.
    public static func cardEntry(code: String, tool: String?) -> ReaderCauseEntry? {
        guard canonical(code) == "schema_changed", rowIsKiro(tool) else { return nil }
        return .init(reason: .init("Needs update", "需更新"), action: .init("", ""), target: .guidance)
    }

    /// "Last good reading 3h ago · cause: …" / "上次成功读取：3 小时前 · 原因：…" for a stale reading.
    public static func staleLine(entry: ReaderCauseEntry, ageSeconds: Int, language: SettingsLanguage) -> String {
        let age = ageText(ageSeconds, language)
        let cause = entry.reason.value(language)
        return language == .english ? "Last good reading \(age) · cause: \(cause)" : "上次成功读取：\(age) · 原因：\(cause)"
    }

    static func ageText(_ seconds: Int, _ language: SettingsLanguage) -> String {
        let minutes = max(0, seconds) / 60
        let en: String, zh: String
        if minutes < 1 { en = "under a minute ago"; zh = "不到 1 分钟前" }
        else if minutes < 60 { en = "\(minutes)m ago"; zh = "\(minutes) 分钟前" }
        else if minutes < 48 * 60 { en = "\(minutes / 60)h ago"; zh = "\(minutes / 60) 小时前" }
        else { en = "\(minutes / 1440)d ago"; zh = "\(minutes / 1440) 天前" }
        return language == .english ? en : zh
    }
}
