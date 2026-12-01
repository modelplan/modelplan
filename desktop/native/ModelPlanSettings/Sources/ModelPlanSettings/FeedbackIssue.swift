// SPDX-License-Identifier: MIT
import Foundation

/// D534 option A: "Send feedback" opens a new public GitHub issue in the browser, prefilled from the same allowlisted
/// fields as Copy diagnostics (versions, macOS, readers, error codes). Before the browser opens, the confirm dialog shows
/// the exact text the link carries; the link is built from that same list, so cancelling sends nothing and confirming
/// sends only what was shown. No paths, account ids, e-mail addresses, logs or free text ever enter it.
public enum SettingsFeedbackIssue {
    public static let newIssueURL = "https://github.com/modelplan/modelplan/issues/new"
    public static let template = "beta-feedback.yml"
    /// GitHub accepts far longer links, but proxies and browsers do not all; the builder drops fields to stay under this.
    public static let maxURLBytes = 6000
    static let maxValueBytes = 400

    public static let attachHint = SettingsText(
        "Optional: in Settings > Diagnostics choose Export diagnostics, save the file and drag it into this issue. Review it first; nothing is attached for you.",
        "可选：在“设置 > 诊断”里选择“导出诊断包”，保存后把文件拖进这个问题。请先自己检查，应用不会替你附上任何文件。")
    public static let confirmQuestion = SettingsText("Open a public feedback issue with these details?", "用下面这些信息打开公开反馈问题？")
    public static let confirmDetail = SettingsText(
        "Open Form opens a new public GitHub issue form in your browser with exactly the text below filled in, and nothing else. GitHub receives it when the page loads. Publishing the issue is a separate step you choose. Cancel sends nothing.",
        "点击“打开表单”后，浏览器会打开一个新的公开问题表单，只填入下面这些内容，不含其他信息。页面打开时，这些内容就会发送到该网站；是否发布问题，由你另行决定。点击“取消”则不发送任何内容。")
    public static let openForm = SettingsText("Open Form", "打开表单")
    public static let cancel = SettingsText("Cancel", "取消")
    public static let quitNote = SettingsText("ModelPlan quit unexpectedly last time.", "上次 ModelPlan 意外退出。")
    public static let feedbackTitle = SettingsText("Feedback", "反馈")
    public static let quitTitle = SettingsText("Unexpected quit", "意外退出")

    /// One prefilled form field: its GitHub form id and the value the link carries.
    public struct Field: Equatable, Sendable {
        public let name: String, value: String
    }
    /// What the link will carry. `fields` is the single source for both the link and the text the dialog shows.
    public struct Draft: Equatable, Sendable {
        public let fields: [Field]
        public let url: URL
        public var shownText: String { fields.map { $0.name + ": " + $0.value }.joined(separator: "\n") }
    }
    /// The confirm dialog in one language: the question, the disclosure, the exact text and the two buttons.
    public struct Confirmation: Equatable, Sendable {
        public let message: String, detail: String, shownText: String, buttons: [String]
    }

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

    /// The prefilled link and the fields it carries. Most important first; each pass drops the last optional field until
    /// the link fits, and the shown fields always equal what is left in the link.
    public static func draft(about: SettingsAbout, language: SettingsLanguage, afterUnexpectedQuit: Bool = false,
                             maxBytes: Int = maxURLBytes) -> Draft {
        let pairs = fields(about.diagnosticText)
        func value(_ key: String) -> String { pairs.first { $0.key == key }?.value ?? "" }
        let report = pairs.map { $0.key + "=" + $0.value }.joined(separator: "\n")
        let note = (afterUnexpectedQuit ? quitNote.value(language) + "\n\n" : "") + attachHint.value(language)
        let title = (afterUnexpectedQuit ? quitTitle : feedbackTitle).value(language)
        var items: [Field] = [Field(name: "title", value: title), Field(name: "app", value: value("app")),
                              Field(name: "cli", value: value("cli")), Field(name: "macos", value: value("macOS")),
                              Field(name: "readers", value: value("readers")), Field(name: "what-happened", value: note),
                              Field(name: "diagnostics", value: report)].filter { !$0.value.isEmpty }
        func build() -> String { newIssueURL + "?template=" + template + items.map { "&" + $0.name + "=" + encode($0.value) }.joined() }
        var link = build()
        while link.utf8.count > maxBytes, !items.isEmpty { items.removeLast(); link = build() }
        return Draft(fields: items, url: URL(string: link) ?? URL(string: newIssueURL + "?template=" + template)!)
    }

    /// The dialog text for one draft, in the app language only.
    public static func confirmation(_ draft: Draft, language: SettingsLanguage) -> Confirmation {
        Confirmation(message: confirmQuestion.value(language), detail: confirmDetail.value(language), shownText: draft.shownText,
                     buttons: [openForm.value(language), cancel.value(language)])
    }
}
