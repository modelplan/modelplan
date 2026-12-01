// SPDX-License-Identifier: MIT
import Foundation

/// D534 option A: "Send feedback" opens an empty public GitHub issue form after the person confirms. The link holds only
/// the template and a title; the redacted Copy diagnostics fields go to the clipboard, never into the URL. The app sends
/// nothing. No paths, account ids, e-mail addresses or free text ever enter the clipboard text.
public enum SettingsFeedbackIssue {
    public static let newIssueURL = "https://github.com/modelplan/modelplan/issues/new"
    public static let template = "beta-feedback.yml"
    static let maxValueBytes = 400

    public static let attachHint = SettingsText(
        "Optional: in Settings > Diagnostics choose Export diagnostics, save the file and drag it into this issue. Review it first; nothing is attached for you.",
        "可选：在“设置 > 诊断”里选择“导出诊断包”，保存后把文件拖进这个问题。请先自己检查，应用不会替你附上任何文件。")
    public static let copiedNote = SettingsText("Diagnostics copied - paste them into the issue if you want", "诊断信息已复制，可粘贴到问题里")
    public static let confirmQuestion = SettingsText("Open the feedback form?", "打开反馈表单？")
    public static let confirmDetail = SettingsText(
        "Your browser opens an empty GitHub issue form; the link carries no diagnostics. Redacted diagnostics are copied to your clipboard so you can paste them. Publishing the issue is a separate step you choose.",
        "浏览器会打开一个空白的公开问题表单，链接里不含任何诊断信息。已脱敏的诊断信息会复制到剪贴板，由你决定是否粘贴。发布问题是单独的一步，由你自己决定。")
    public static let openForm = SettingsText("Open Form", "打开表单")
    public static let cancel = SettingsText("Cancel", "取消")
    public static let quitNote = SettingsText("ModelPlan quit unexpectedly last time.", "上次 ModelPlan 意外退出。")
    public static let feedbackTitle = SettingsText("Feedback", "反馈")
    public static let quitTitle = SettingsText("Unexpected quit", "意外退出")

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

    /// The redacted diagnostics as text for the clipboard (never the link), led by the attachment hint and, after an
    /// unexpected quit, a one-line note.
    public static func clipboardText(about: SettingsAbout, language: SettingsLanguage, afterUnexpectedQuit: Bool = false) -> String {
        let report = fields(about.diagnosticText).map { $0.key + "=" + $0.value }.joined(separator: "\n")
        let head = (afterUnexpectedQuit ? quitNote.value(language) + "\n" : "") + attachHint.value(language)
        return head + "\n\n" + report
    }

    /// The issue form link carries only the template and a fixed title: no versions, reader ids or error codes.
    public static func url(language: SettingsLanguage, afterUnexpectedQuit: Bool = false) -> URL {
        let title = (afterUnexpectedQuit ? quitTitle : feedbackTitle).value(language)
        return URL(string: newIssueURL + "?template=" + template + "&title=" + encode(title)) ?? URL(string: newIssueURL)!
    }
}
