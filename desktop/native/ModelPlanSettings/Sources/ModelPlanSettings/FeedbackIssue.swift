// SPDX-License-Identifier: MIT
import Foundation

/// D534: "Send feedback" opens a new public GitHub issue in the browser, prefilled from the same allowlisted fields
/// as Copy diagnostics (versions, macOS, readers, error codes). The app sends nothing: the person reads the text in
/// the browser and decides whether to submit. No paths, account ids, e-mail addresses or free text ever enter it.
public enum SettingsFeedbackIssue {
    public static let newIssueURL = "https://github.com/modelplan/modelplan/issues/new"
    public static let template = "beta-feedback.yml"
    /// GitHub accepts far longer links, but proxies and browsers do not all; the builder drops fields to stay under this.
    public static let maxURLBytes = 6000
    static let maxValueBytes = 400

    public static let attachHint = SettingsText(
        "Optional: in Settings > Diagnostics choose Export diagnostics, save the zip and drag it into this issue. Review it first; nothing is attached for you.",
        "可选：在“设置 > 诊断”里选择“导出诊断包”，保存后把 zip 拖进这个问题。请先自己检查，应用不会替你附上任何文件。")
    public static let quitNote = SettingsText("ModelPlan quit unexpectedly last time.", "上次 ModelPlan 意外退出。")
    public static let feedbackTitle = SettingsText("[Beta] Feedback", "[Beta] 反馈")
    public static let quitTitle = SettingsText("[Beta] Unexpected quit", "[Beta] 意外退出")

    /// Keeps only characters a version, a reader id or an error code can contain. A value that looks like a path or an
    /// address is replaced whole, and the result is capped.
    static func safe(_ value: String) -> String {
        if value.contains("/") || value.contains("\\") || value.contains("@") || value.contains("~") { return "[redacted]" }
        let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-+:, ")
        var out = String(value.filter { allowed.contains($0) })
        while out.utf8.count > maxValueBytes { out.removeLast() }
        return out
    }
    /// The diagnostic text as `key=value` pairs in a fixed order; unknown keys are dropped.
    static func fields(_ text: String) -> [(key: String, value: String)] {
        var found: [String: String] = [:]
        for line in text.split(separator: "\n") {
            guard let equals = line.firstIndex(of: "=") else { continue }
            let key = String(line[line.startIndex..<equals])
            guard ["app", "cli", "macOS", "readers", "errors"].contains(key) else { continue }
            found[key] = safe(String(line[line.index(after: equals)...]))
        }
        return ["app", "cli", "macOS", "readers", "errors"].compactMap { key in found[key].map { (key, $0) } }
    }
    static func encode(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")) ?? ""
    }

    public static func url(about: SettingsAbout, language: SettingsLanguage, afterUnexpectedQuit: Bool = false, maxBytes: Int = maxURLBytes) -> URL {
        let pairs = fields(about.diagnosticText)
        func value(_ key: String) -> String { pairs.first { $0.key == key }?.value ?? "" }
        let report = pairs.map { $0.key + "=" + $0.value }.joined(separator: "\n")
        let note = (afterUnexpectedQuit ? quitNote.value(language) + "\n\n" : "") + attachHint.value(language)
        let title = (afterUnexpectedQuit ? quitTitle : feedbackTitle).value(language)
        // Most important first; each pass drops the last optional field until the link fits.
        var items: [(String, String)] = [("template", template), ("title", title), ("app", value("app")), ("cli", value("cli")),
                                         ("macos", value("macOS")), ("readers", value("readers")),
                                         ("what-happened", note), ("diagnostics", report)]
        func build() -> String { newIssueURL + "?" + items.filter { !$0.1.isEmpty }.map { $0.0 + "=" + encode($0.1) }.joined(separator: "&") }
        var link = build()
        while link.utf8.count > maxBytes, items.count > 4 {
            items.removeLast(); link = build()
        }
        if link.utf8.count > maxBytes { link = newIssueURL + "?template=" + template }
        return URL(string: link) ?? URL(string: newIssueURL)!
    }
}
