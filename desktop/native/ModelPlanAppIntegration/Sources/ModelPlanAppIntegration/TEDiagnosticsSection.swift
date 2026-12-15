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
    private var structure: [[String]] = []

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
        case .savedLoginApi?, .runtimeRpc?: return t("本机登录", "Local sign-in")
        case .localLog?, .localSqlite?: return t("本机记录", "Local data")
        case .statusLine?: return t("状态栏", "Status line")
        case .browserSession?: return t("浏览器", "Browser")
        case .manual?: return t("手动", "Manual")
        case nil, .knownUnknown?, .unknown?: return ""
        }
    }

    func refresh() {
        guard let p = editor.snapshot?.preferences else { return }
        let c = editor.context
        let hiddenIDs = p.subscriptions.hiddenIDs
        let time = DateFormatter()
        time.dateFormat = "HH:mm"
        let t = TESettingsText(english: p.language == .english)
        let readers = c.subscriptions
        // The source classifier admits only allowed, working current readings as fresh.
        // observedAt and SettingsReaderDiagnostic.lastRead share the account timestamp.
        let eligible = readers.filter { $0.source == .fresh && !hiddenIDs.contains($0.id) }
        let dates = eligible.compactMap(\.observedAt)
        let oldest = dates.count == eligible.count ? dates.min() : nil
        let summary = oldest.map { t("上次全部读完 ", "Last complete read ") + time.string(from: $0) } ?? ""
        let attempts = (c.refreshHistory ?? []).suffix(12).reversed()
        let values = readers.map { sub in
            let hidden = hiddenIDs.contains(sub.id)
            let last = (hidden ? nil : sub.observedAt).map(time.string(from:)) ?? "—"
            return [sub.name.value(p.language), Self.how(sub, language: p.language),
                    Self.state(sub, hidden: hidden, language: p.language), last, sub.vendor, sub.tool]
        }
        let key = [[p.language.rawValue, summary]] + values + attempts.map { [$0.scope, $0.relativeTime, $0.outcome, $0.reason] }
        guard key != structure else { return }
        structure = key
        let zai = Bundle.main.object(forInfoDictionaryKey: "zaiMarkEnabled") as? Bool ?? false
        let readerRows = zip(readers, values).map { sub, fields -> TEWindowTable.Row in
            let hidden = hiddenIDs.contains(sub.id)
            let vendor = sub.vendor == "anthropic" ? "claude" : sub.vendor
            let mark = StaticDockPreviewHost.teVendorMark(vendor, zaiMarkEnabled: zai)
                ?? StaticDockPreviewHost.teVendorMark(sub.tool, zaiMarkEnabled: zai)
            return .init(name: fields[0], method: fields[1], status: fields[2], time: fields[3],
                         failure: !hidden && sub.source == .unavailable, muted: hidden, vendor: vendor, mark: mark)
        }
        let history = attempts.map { attempt -> TEWindowTable.Row in
            let outcome = [attempt.outcome, attempt.reason].filter { !$0.isEmpty }.joined(separator: " · ")
            return .init(name: attempt.scope, status: outcome, time: attempt.relativeTime)
        }
        let readerHeading = readers.isEmpty ? t("还没有订阅", "No subscriptions yet")
            : t("\(readers.count) 个订阅", readers.count == 1 ? "1 subscription" : "\(readers.count) subscriptions")
        let historyHeading = t("\(history.count) 条记录", history.count == 1 ? "1 entry" : "\(history.count) entries")
        func help(_ id: String, _ title: String, _ note: String, _ label: String) -> TESettingsRow {
            let link = TEWindowLink(label, finish: finish)
            link.setAccessibilityLabel(title)
            link.target = self
            link.action = #selector(openHelp)
            return .init(id: id, title: title, note: note, controls: [link])
        }
        var groups: [TESettingsGroup] = [
            .init(id: "readers", title: t("读取器", "READERS"),
                  content: TEWindowTable(heading: readerHeading, detail: summary, rows: readerRows, history: false, finish: finish)),
        ]
        if !history.isEmpty {
            groups.append(.init(id: "history", title: t("最近刷新", "RECENT REFRESHES"),
                                content: TEWindowTable(heading: historyHeading, rows: history, history: true, finish: finish)))
        }
        groups.append(contentsOf: [
            .init(id: "help", title: t("授权帮助", "AUTHORISATION HELP"), rows: [
                help("disk", t("完全磁盘访问", "Full Disk Access"), t("Antigravity 要它才能读本机记录", "Antigravity needs it to read its local records"), t("怎么打开 ↗", "How to turn it on ↗")),
                help("keychain", t("钥匙串", "Keychain"),
                     t("Claude Code 的登录存在钥匙串里，macOS 会问一次，选“始终允许”",
                       "Claude Code keeps its sign-in in the Keychain; macOS asks once, choose Always Allow"), t("说明 ↗", "Details ↗")),
                help("signin", t("登录过期", "Signed out"), t("在那个工具里重新登录，再回来按“重试”", "Sign in again in that tool, then come back and press Retry"), t("说明 ↗", "Details ↗")),
            ]),
            .init(id: "foot", content: TEWindowFooter(
                t("要发给我们看：关于 › 导出诊断…", "To send it to us: About › Export Diagnostics…"), finish: finish)),
        ])
        page.setGroups(groups)
    }

    @objc private func openHelp() { try? editor.request(.openLink(.consentHelp)) }
}
