// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// D87 slice 6: where one fix button on a Subscriptions row leads.
public enum RowFixTarget: String, Sendable, Equatable {
    case installNode, retry, allowKeychain, openTool, openSettings, explain
    /// Open the tool's install page (kiro-cli) or reveal the manual key entry (D90).
    case installTool, addKey
    /// G8: quit the tool's running app and open it again (ToolAppRestart), for a local service that could not be verified.
    case restartTool
    /// b8-owner-56: a changed reading format is fixed by a newer ModelPlan, so the button checks for updates (D531).
    case checkUpdate
    /// #4291: decide about a possible older saved key: the consent of the tool's API key path.
    case allowKey
    /// #4290: say under the row where a key that ModelPlan does not hold is set.
    case showKeyPlace
}

/// The button of one row, in both languages. Why there is one is the engine's sentence (`ReaderCause`), never a word here.
public struct RowFixEntry: Equatable, Sendable {
    public let action: SettingsText
    public let target: RowFixTarget
    /// A plain fact with nothing to fix: no attention flag and no button.
    public let isInformational: Bool
    /// G8 (macrevb-1407-2): for `.openTool`, the tool whose app the button opens when it is not the row's own (Gemini's
    /// replacement is Antigravity). nil opens the row's tool.
    public let appTool: String?
    /// b8-owner-38: the row also offers the manual key entry (D90) as a second, smaller choice after its own action.
    public let alternateKey: Bool
    public init(action: SettingsText, target: RowFixTarget, isInformational: Bool = false, appTool: String? = nil, alternateKey: Bool = false) {
        self.action = action; self.target = target; self.isInformational = isInformational; self.appTool = appTool
        self.alternateKey = alternateKey
    }
    /// The secondary choice's words.
    public static let alternateKeyAction = SettingsText("or add a key", "或添加密钥")
}

/// Which button a cause gets on a Subscriptions row. The cause and its words are the engine's; only the control is chosen here.
public enum ReaderRowFix {
    /// Codes that share one button.
    public static func canonical(_ code: String) -> String {
        switch code {
        case "no_key": return "key_missing"
        case "consent_needed": return "consent_required"
        case "keychain_needed", "keychain_choice_needed", "keychain_canceled", "keychain_confirmation_needed": return "keychain_unset"
        case "tool_not_found": return "not_found"
        default: return code
        }
    }
    private static func isGLM(_ tool: String?) -> Bool { ["zai", "zcode", "glm"].contains((tool ?? "").lowercased()) }
    private static func isKiro(_ tool: String?) -> Bool { (tool ?? "").lowercased() == "kiro" }
    private static func isDeepSeek(_ tool: String?) -> Bool { ReaderKeyProvider(rawValue: (tool ?? "").lowercased()) == .deepseek }
    static func isKeyProvider(_ tool: String?) -> Bool { isGLM(tool) || isDeepSeek(tool) || ["opencodego", "opencode"].contains((tool ?? "").lowercased()) }

    /// #4290: whether a 401 refused a saved sign-in. The engine words it by the route it read, also inside a paused row's
    /// line. Without its sentence, only a tool that takes no key was refused one.
    public static func refusedSignIn(_ tool: String?, reason: SettingsText? = nil) -> Bool {
        if let said = reason?.english, !said.isEmpty { return said.lowercased().contains("sign-in expired") }
        let id = (tool ?? "").lowercased()
        let scopes = GeneratedProviders.catalogue.providers.first { $0.id == id || $0.aliases.contains(id) }?.consentScopes ?? []
        return !scopes.contains { $0.hasSuffix(".account_usage.api_key") }
    }

    /// #4290: where a key set outside the app is: the variable the provider's reader takes it from.
    public static func keyPlace(tool: String) -> SettingsText {
        let id = tool.lowercased()
        guard let name = GeneratedProviders.catalogue.providers.first(where: { $0.id == id || $0.aliases.contains(id) })?.keyVariable else {
            return .init("Change the key where it is set.", "请在设置该密钥的地方修改。")
        }
        return .init("Change the key in \(name), or in the variable you chose instead.",
                     "请在环境变量 \(name)（或你另行指定的变量）中更换密钥。")
    }

    /// `keyEntryAvailable`: the app can show the manual key entry (D90). A missing key then offers "Add key"
    /// for the key-based providers, after auto-detect found nothing.
    public static func entry(code rawCode: String, tool: String? = nil, toolName: String? = nil, keyEntryAvailable: Bool = false,
                             reason: SettingsText? = nil) -> RowFixEntry? {
        let name = toolName.flatMap { $0.isEmpty ? nil : $0 }
        let canon = canonical(rawCode)
        if isKiro(tool) {
            switch canon {
            case "not_found":
                return .init(action: .init("Install kiro-cli", "安装 Kiro 命令行工具"), target: .installTool)
            case "runtime_missing":
                // Also the cause when the configured kiro-cli path names a file that cannot start: reinstalling would not help.
                return .init(action: .init("Install kiro-cli, or check the kiro-cli path you configured", "安装 Kiro 命令行工具，或检查你配置的 Kiro 命令行工具路径"), target: .installTool)
            case "not_signed_in", "login_expired", "unsupported_login":
                return .init(action: .init("Sign in to kiro-cli", "登录 Kiro 命令行工具"), target: .explain)
            case "schema_changed":
                return .init(action: SubscriptionCapabilities.checkUpdate, target: .checkUpdate)
            case "option_rejected":
                // A24: this kiro-cli rejected an option the reader passes; the install page has the current kiro-cli.
                return .init(action: .init("Update kiro-cli", "更新 Kiro 命令行工具"), target: .installTool)
            default: break
            }
        }
        if canon == "key_missing", keyEntryAvailable, isKeyProvider(tool) {
            return .init(action: .init("Add key", "添加密钥"), target: .addKey)
        }
        if isGLM(tool), canon == "unsupported_login" || canon == "unknown_store_format" {
            // Owner 11-22: the action opens the D90 key field on this row directly; without key entry it opens Settings.
            return .init(action: .init("Paste key…", "粘贴密钥…"), target: keyEntryAvailable ? .addKey : .openSettings)
        }
        if canon == "keychain_not_found", isKeyProvider(tool) {
            // P2-54: the pasted key's own item. Only a new paste helps; there is no macOS question to allow.
            return .init(action: .init("Paste key…", "粘贴密钥…"), target: keyEntryAvailable ? .addKey : .openSettings)
        }
        if isGLM(tool), ["keychain_unset", "keychain_unavailable", "keychain_denied"].contains(canon) {
            // D380: one button, the same Keychain consent as Claude Code's; macOS then asks (Always Allow).
            return .init(action: .init(catalogue: { WireCatalogue.sentence("hover.allowReading", locale: $0)! }), target: .allowKeychain, alternateKey: keyEntryAvailable)
        }
        if isGLM(tool), canon == "consent_required" || canon == "consent_denied" {
            // b8-owner-36: ZCode's QR-code sign-in was found. The button is the permission itself (the saved-login scope with
            // its Keychain choice, `allowKeychain(tool:)`), granted on click; "Allow in Settings" only unfolded the path list
            // at the bottom of the pane, so nothing seemed to happen. The key entry stays as the second choice.
            return .init(action: .init(catalogue: { WireCatalogue.sentence("hover.allowReading", locale: $0)! }), target: .allowKeychain, alternateKey: keyEntryAvailable)
        }
        if canon == "region_refused", keyEntryAvailable, isKeyProvider(tool) {
            // SET-9-41: a third-party relay address cannot be read, but the user can still enter a key of their own, which goes
            // only to the official host; the row says why and offers the same Add key entry.
            return .init(action: .init("Add key", "添加密钥"), target: .addKey)
        }
        switch canon {
        case "not_found":
            // No path setting exists in the engine, so the button links to the install page.
            return .init(action: .init("Open install page", "打开安装页面"), target: .installTool)
        case "runtime_missing" where (tool ?? "").lowercased() == "antigravity":
            // The app is not open (no Node.js involved): a plain fact, no error and no attention flag (D943).
            return .init(action: .init("Open Antigravity", "打开 Antigravity"), target: .openTool, isInformational: true)
        case "runtime_missing":
            return .init(action: .init("Install Node.js", "安装 Node.js"), target: .installNode)
        case "schema_changed" where (tool ?? "").lowercased() == "codex":
            // Owner bad case 2026-11-28: the row's button opens the install page to update the Codex CLI.
            return .init(action: .init("Update the Codex CLI", "更新 Codex 命令行"), target: .installTool)
        case "parse_error":
            return .init(action: SubscriptionCapabilities.checkUpdate, target: .checkUpdate)
        case "schema_changed":
            return .init(action: .init("Open Settings", "打开设置"), target: .openSettings)
        case "saved_key_refused":
            // #2986: the button opens this row's key field, which replaces or removes the saved key.
            return .init(action: .init("Replace key", "更换密钥"), target: keyEntryAvailable ? .addKey : .openSettings)
        case "key_removal_unfinished":
            return .init(action: ReaderKeyStatus.removalStep, target: keyEntryAvailable ? .addKey : .openSettings)
        case "saved_key_waits":
            return .init(action: .init(catalogue: { WireCatalogue.sentence("settings.allowKey", locale: $0)! }), target: .allowKey)
        case "key_save_unconfirmed":
            // #4292: the button opens this row's key field, whose Remove takes both keys away. There is nothing to retry.
            return .init(action: .init("Remove saved keys…", "移除已存密钥…"), target: keyEntryAvailable ? .addKey : .openSettings)
        case "http_401":
            if refusedSignIn(tool, reason: reason) { return .init(action: .init("Check the sign-in", "检查登录状态"), target: .openTool) }
            // A tool whose key is pasted here gets its key field; a key set outside the app is checked where it is set.
            let field = keyEntryAvailable && ReaderKeyProvider(rawValue: (tool ?? "").lowercased()) != nil
            return .init(action: .init("Check the key", "检查密钥"), target: field ? .addKey : .showKeyPlace)
        case "http_403":
            return .init(action: .init("Review access with the provider", "问一下服务商这个账号的访问权限"), target: .explain)
        case "http_429":
            return .init(action: .init("Wait a moment, then retry", "稍后再试"), target: .retry)
        case "http_5xx":
            return .init(action: .init("Retry later", "稍后重试"), target: .retry)
        case "network":
            return .init(action: .init("Check the connection, then retry", "检查连接后重试"), target: .retry)
        case "file_missing", "file_unreadable":
            return .init(action: .init("Open the tool and check its sign-in", "打开工具并检查登录状态"), target: .openTool)
        case "unsupported_login" where (tool ?? "").lowercased() == "copilot":
            // G8: Copilot reports a signed-out tool as unsupported_login. It has no app of its own to open
            // (macrevb-1407-2), so the button opens GitHub's Copilot sign-in help (SubscriptionFixLauncher).
            return .init(action: .init("How to sign in", "查看登录方法"), target: .explain)
        case "unsupported_login" where (tool ?? "").lowercased() == "cursor":
            // G8: Cursor reports a signed-out tool as unsupported_login; its button opens Cursor.app.
            return entry(code: "not_signed_in", tool: tool, toolName: toolName, keyEntryAvailable: keyEntryAvailable)
        case "unsupported_login" where (tool ?? "").lowercased() == "antigravity":
            // G8 (owner 50, macrevb-1407-2 ruling): the running app's local service could not be verified. The button
            // really quits and reopens Antigravity (ToolAppRestart); when it is not running it opens it.
            return .init(action: .init("Restart Antigravity", "重启 Antigravity"), target: .restartTool)
        case "unsupported_client" where (tool ?? "").lowercased() == "gemini":
            // G8 (owner 50): signing in again cannot help; the button opens Antigravity, which is read on its own row.
            return .init(action: .init("Open Antigravity", "打开 Antigravity"), target: .openTool, appTool: "antigravity")
        case "unsupported_client":
            return .init(action: .init("Use the replacement tool", "改用替代工具"), target: .explain)
        case "option_rejected":
            return .init(action: .init("Update the tool", "更新这个工具"), target: .explain)
        case "unsupported_login", "team_unsupported", "codex_custom_provider":
            return .init(action: .init("Use a supported sign-in", "换一种支持的登录方式"), target: .explain)
        case "other":
            return .init(action: .init("Retry the reading", "重试读取"), target: .retry)
        case "timeout":
            return .init(action: .init("Retry now", "立即重试"), target: .retry)
        case "keychain_temporarily_unavailable":
            return .init(action: .init("Retry now", "立即重试"), target: .retry)
        case "rpc_error":
            return .init(action: .init("Retry", "重试"), target: .retry)
        case "never_read":
            return .init(action: .init("Try again", "再试一次"), target: .retry)
        case "closed":
            return .init(action: .init("Retry", "重试"), target: .retry)
        case "not_signed_in":
            return .init(action: .init(name.map { "Open \($0)" } ?? "Open the tool", name.map { "打开 \($0)" } ?? "打开工具"), target: .openTool)
        case "login_expired":
            if isGLM(tool) {
                // D369: ZCode's QR-code sign-in has ended; ModelPlan never renews it.
                return .init(action: .init("Sign in to ZCode again", "重新登录 ZCode"), target: .openTool)
            }
            return .init(action: .init(name.map { "Open \($0)" } ?? "Open the tool", name.map { "打开 \($0)" } ?? "打开工具"), target: .openTool)
        case "keychain_unset", "keychain_unavailable", "keychain_not_found":
            return .init(action: .init(catalogue: { WireCatalogue.sentence("hover.allowReading", locale: $0)! }), target: .allowKeychain)
        case "keychain_denied":
            return .init(action: .init("How to allow it", "查看允许方法"), target: .explain)
        case "key_missing":
            if isGLM(tool) {
                return .init(action: .init("Open ZCode", "打开 ZCode"), target: .openTool)
            }
            return .init(action: .init("Open Settings", "在设置查看"), target: .openSettings)
        case "no_plan":
            if isGLM(tool) {
                return .init(action: .init("Use a key with a GLM Coding Plan", "换用已开通 GLM 编程套餐的密钥"), target: .explain)
            }
            return .init(action: .init("Check the plan with the provider", "向服务商确认套餐"), target: .explain)
        case "region_refused":
            return .init(action: .init("Why?", "了解原因"), target: .explain)
        case "usage_not_reported":
            // D228: a current reading with a balance and no percentage.
            return .init(action: .init(catalogue: { WireCatalogue.sentence("hover.noAction", locale: $0)! }), target: .explain, isInformational: true)
        case "file_linked":
            return .init(action: .init("Open Settings", "在设置查看"), target: .explain, isInformational: true)
        case "consent_required", "consent_outdated":
            // A GLM row (ZCode's sign-in) is answered above with its own Allow button.
            return .init(action: .init("Review permission in Settings", "在设置检查授权"), target: .openSettings)
        case "consent_denied":
            // b7-owner-11g: a refused scope offers the way back, never a bare explanation (GLM: above).
            return .init(action: .init("Allow it again in Settings", "在设置重新允许"), target: .openSettings)
        default:
            return nil
        }
    }
}
