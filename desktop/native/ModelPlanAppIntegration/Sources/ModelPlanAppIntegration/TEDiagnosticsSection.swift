// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire

/// P2-42 Diagnostics (its own page, as in the signed prototype): one line per subscription with how it is read, its
/// state and the last read time; the recent refreshes; and the help links for the three common authorisation problems.
/// Exporting the diagnostics package is on the About page, so this page only points there.
@MainActor final class TEDiagnosticsSection: NSObject, TESettingsSection {
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var structure = ""

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish) {
        self.editor = editor
        self.finish = finish
        page = TESettingsPage(finish: finish)
        super.init()
        observer = editor.observeChanges { [weak self] in self?.refresh() }
        refresh()
    }

    deinit {
        MainActor.assumeIsolated {
            if let observer { editor.removeChangeObserver(observer) }
        }
    }

    /// The state text of one subscription: normal, or the fixed cause sentence the reader table gives for the failure.
    static func state(_ sub: SettingsSubscription, hidden: Bool, language: SettingsLanguage) -> String {
        let t = TESettingsText(english: language == .english)
        if hidden { return t("隐藏 · 不读", "Hidden · not read") }
        switch sub.source {
        case .fresh: return sub.payAsYouGo ? t("正常 · 按量付费", "OK · pay as you go") : t("正常", "OK")
        case .stale: return t("读数偏旧", "Reading is old")
        case .denied: return t("没有同意读取", "Reading not allowed")
        case .readerDisabled: return t("读取器已关", "Reader is off")
        case .unavailable:
            if let code = sub.causeCode,
               let entry = ReaderCauseTable.entry(code: code, tool: sub.vendor, toolName: sub.name.value(language)) {
                return t("读不到 · ", "Cannot read · ") + entry.reason.value(language)
            }
            return t("读不到", "Cannot read")
        }
    }

    static func how(_ sub: SettingsSubscription, language: SettingsLanguage) -> String {
        let t = TESettingsText(english: language == .english)
        switch sub.readRoute {
        case .apiKeyApi?: return t("API 密钥", "API key")
        case nil: return ""
        default: return t("本机登录", "Local sign-in")
        }
    }

    func refresh() {
        guard let p = editor.snapshot?.preferences else { return }
        let c = editor.context
        let hiddenIDs = p.subscriptions.hiddenIDs
        let time = DateFormatter()
        time.dateFormat = "HH:mm"
        let t = TESettingsText(english: p.language == .english)
        let readerRows = c.subscriptions.map { sub -> TESettingsRow in
            let hidden = hiddenIDs.contains(sub.id)
            let last = (hidden ? nil : sub.observedAt).map(time.string(from:)) ?? "—"
            let how = Self.how(sub, language: p.language)
            let value = TEWindowValueText(Self.state(sub, hidden: hidden, language: p.language) + "  " + last, finish: finish)
            return .init(id: "reader-" + sub.id, title: sub.name.value(p.language), note: how, controls: [value])
        }
        let history = (c.refreshHistory ?? []).suffix(12).reversed().enumerated().map { index, attempt -> TESettingsRow in
            let outcome = [attempt.outcome, attempt.reason].filter { !$0.isEmpty }.joined(separator: " · ")
            return .init(id: "refresh-\(index)", title: attempt.scope, note: attempt.relativeTime,
                         controls: [TEWindowValueText(outcome, finish: finish)])
        }
        func help(_ id: String, _ title: String, _ note: String, _ label: String) -> TESettingsRow {
            let link = TEWindowLink(label, finish: finish)
            link.setAccessibilityLabel(title)
            link.target = self
            link.action = #selector(openHelp)
            return .init(id: id, title: title, note: note, controls: [link])
        }
        let key = [p.language.rawValue, readerRows.map(\.title).joined(), String(describing: readerRows.map { ($0.note, ($0.controls.first as? TEWindowValueText)?.text ?? "") }),
                   history.map(\.id).joined(), history.map { ($0.controls.first as? TEWindowValueText)?.text ?? "" }.joined()].joined(separator: "|")
        guard key != structure else { return }
        structure = key
        page.setGroups([
            .init(id: "readers", title: t("读取器", "READERS"), rows: readerRows.isEmpty
                ? [.init(id: "none", title: t("还没有订阅", "No subscriptions yet"))] : readerRows),
            .init(id: "history", title: t("最近刷新", "RECENT REFRESHES"), rows: history.isEmpty
                ? [.init(id: "none", title: t("还没有刷新记录", "No refreshes yet"))] : history),
            .init(id: "help", title: t("授权帮助", "AUTHORISATION HELP"), rows: [
                help("disk", t("完全磁盘访问", "Full Disk Access"), t("Antigravity 要它才能读本机记录", "Antigravity needs it to read its local records"), t("怎么打开 ↗", "How to turn it on ↗")),
                help("keychain", t("钥匙串", "Keychain"),
                     t("Claude Code 的登录存在钥匙串里，macOS 会问一次，选“始终允许”",
                       "Claude Code keeps its sign-in in the Keychain; macOS asks once, choose Always Allow"), t("说明 ↗", "Details ↗")),
                help("signin", t("登录过期", "Signed out"), t("在那个工具里重新登录，再回来按“重试”", "Sign in again in that tool, then come back and press Retry"), t("说明 ↗", "Details ↗")),
            ]),
            .init(id: "foot", title: "", rows: [
                .init(id: "export", title: t("要发给我们看：关于 › 导出诊断…", "To send it to us: About › Export Diagnostics…")),
            ]),
        ])
    }

    @objc private func openHelp() { try? editor.request(.openLink(.consentHelp)) }
}
