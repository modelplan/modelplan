// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// Why a subscription has no new reading, in the engine's own words (ADR 0002, #3313). The engine names the cause, its class,
/// one sentence and one next step for every tool (cli/internal/rows/causes.go); the app only draws them. A button is the
/// app's own (`ReaderRowFix`), and it never carries a sentence.
public struct ReaderCause: Equatable, Sendable {
    public let code: String
    /// What the cause asks of the user. Nil from an engine that does not say it.
    public let kind: RowsClass?
    public let reason: SettingsText
    public let nextStep: SettingsText?
    /// #3001: for `never_read`, how the last read ended. The sentence already says it; this picks the button.
    public let lastCause: String?

    public init(code: String, kind: RowsClass? = nil, reason: SettingsText, nextStep: SettingsText? = nil, lastCause: String? = nil) {
        self.code = code; self.kind = kind; self.reason = reason; self.nextStep = nextStep; self.lastCause = lastCause
    }
    /// The cause a row states.
    public init(_ reason: RowsReason, nextStep: RowsNextStep?) {
        self.init(code: reason.code.rawValue, kind: reason.class, reason: .init(reason.text.en, reason.text.zh),
                  nextStep: nextStep.map { .init($0.text.en, $0.text.zh) }, lastCause: reason.lastCause?.rawValue)
    }
    /// The failure of one account; nil when its last read worked. An engine that sends only its code has said the rest on the row.
    public init?(_ failure: RowsFailure?, row: ReaderCause) {
        guard let failure, failure.code != .ok else { return nil }
        self.init(code: failure.code.rawValue, kind: failure.class ?? row.kind,
                  reason: failure.text.map { .init($0.en, $0.zh) } ?? row.reason,
                  nextStep: failure.nextStep.map { .init($0.en, $0.zh) } ?? row.nextStep)
    }

    /// D943: the tool is only read while its app runs, and the app is not open. No error and no reminder.
    public static func notOpen(_ code: String?, tool: String?) -> Bool {
        code == "runtime_missing" && (tool ?? "").lowercased() == SettingsConnectionTool.antigravity.rawValue
    }

    /// A step that starts by repeating the sentence ("… · Paste a key …") is one line in Settings; beside the sentence, on
    /// a card, only the rest of it is new.
    private static let join = " · "
    private var stepRepeatsReason: Bool {
        nextStep.map { $0.english.hasPrefix(reason.english + Self.join) && $0.chinese.hasPrefix(reason.chinese + Self.join) } ?? false
    }
    public var stepBesideReason: SettingsText? {
        guard stepRepeatsReason, let nextStep else { return nextStep }
        return .init(String(nextStep.english.dropFirst((reason.english + Self.join).count)),
                     String(nextStep.chinese.dropFirst((reason.chinese + Self.join).count)))
    }

    /// The one line a Settings row has for a cause. Where the step is the message (an app to open, #3081: a sign-in file
    /// behind a link; #4291: an older key that may be here), the line is the step.
    public func settingsLine(tool: String?) -> SettingsText {
        // Kiro can give a specific remedy after a closed read. The generic retry and switch controls cannot show it.
        if code == "never_read", lastCause == "closed", tool?.lowercased() == SettingsConnectionTool.kiro.rawValue, let step = stepBesideReason {
            return .init(reason.english + Self.join + step.english, reason.chinese + Self.join + step.chinese)
        }
        return stepRepeatsReason || code == "file_linked" || code == "saved_key_waits" || Self.notOpen(code, tool: tool) ? nextStep ?? reason : reason
    }

    /// "Last good reading 3h ago · cause: …" / "上次成功读取：3 小时前 · 原因：…" for a kept reading.
    public func keptLine(ageSeconds: Int, language: SettingsLanguage) -> String {
        let age = Self.ageText(ageSeconds, language), cause = reason.value(language)
        return language == .english ? "Last good reading \(age) · cause: \(cause)" : "上次成功读取：\(age) · 原因：\(cause)"
    }

    static func ageText(_ seconds: Int, _ language: SettingsLanguage) -> String {
        let minutes = max(0, seconds) / 60
        if minutes < 1 { return WireCatalogue.sentence("hover.underMinute", locale: language.rawValue)! }
        let en: String, zh: String
        if minutes < 60 { en = "\(minutes)m ago"; zh = "\(minutes) 分钟前" }
        else if minutes < 48 * 60 { en = "\(minutes / 60)h ago"; zh = "\(minutes / 60) 小时前" }
        else { en = "\(minutes / 1440)d ago"; zh = "\(minutes / 1440) 天前" }
        return language == .english ? en : zh
    }
}
