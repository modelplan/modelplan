// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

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

    public init(reason: RowsReason, nextStep: RowsNextStep?) {
        self.reason = .init(reason.text.en, reason.text.zh)
        self.action = .init(nextStep?.text.en ?? "", nextStep?.text.zh ?? "")
        self.target = nextStep?.action == .openSettingsConsent || nextStep?.action == .openSettingsKeychain
            ? .openSettings : .guidance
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

    /// Code-only records use the engine's compiled fallback. Live rows carry the full sentence.
    public static func neverRead(lastCause: String?, tool: String? = nil, toolName: String? = nil) -> SettingsText {
        let code = canonical(lastCause ?? "")
        let id = SubscriptionRowModel.toolID(vendor: tool ?? "")
        let lines = RowsCauseDisplay.paused
        let text = lines[id + ":" + code] ?? lines[code] ?? lines[""]!
        return .init(text.0, text.1)
    }

    /// A recorded exit can give a closed reader a specific step beyond the pause controls.
    static func pausedStatus(_ cause: ReaderCauseEntry?, lastCause: String?, tool: String) -> SettingsText {
        guard let cause else { return neverRead(lastCause: lastCause, tool: tool) }
        guard lastCause == "closed", cause.action != entry(code: "never_read")?.action,
              !cause.action.english.isEmpty, !cause.action.chinese.isEmpty else { return cause.reason }
        return .init(cause.reason.english + " · " + cause.action.english,
                     cause.reason.chinese + " · " + cause.action.chinese)
    }

    static func display(_ code: String, _ tool: String?) -> RowsCauseDisplay? {
        let id = SubscriptionRowModel.toolID(vendor: tool ?? "")
        let suffix = ":" + canonical(code)
        return RowsCauseDisplay.byCode[id + suffix] ?? RowsCauseDisplay.byCode[suffix]
    }

    static func render(_ text: (String, String), unnamed: (String, String)? = nil, name: String?) -> SettingsText {
        guard let name, !name.isEmpty else {
            let fallback = unnamed ?? text
            return .init(fallback.0, fallback.1)
        }
        return .init(text.0.replacingOccurrences(of: "{tool}", with: name),
                     text.1.replacingOccurrences(of: "{tool}", with: name))
    }

    public static func entry(code rawCode: String, tool: String? = nil, toolName: String? = nil) -> ReaderCauseEntry? {
        guard let display = display(rawCode, tool), !display.step.0.isEmpty else { return nil }
        return .init(reason: render(display.reason, unnamed: display.unnamedReason, name: toolName),
                     action: render(display.step, unnamed: display.unnamedStep, name: toolName),
                     target: display.settings ? .openSettings : .guidance)
    }

    public static let geminiRetired = entry(code: "unsupported_client", tool: "gemini")!.reason
    public static let savedKeyRefused = entry(code: "saved_key_refused")!.reason
    public static let codexOutdated = entry(code: "schema_changed", tool: "codex")!
    public static let zcodeUnreadable = entry(code: "unknown_store_format")!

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
