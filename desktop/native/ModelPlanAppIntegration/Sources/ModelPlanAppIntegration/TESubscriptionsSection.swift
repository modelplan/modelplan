// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

@MainActor final class TESubscriptionsSection: NSObject, TESettingsSection {
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private let consent: ScopeConsentController?
    private let manage: (String?) -> Void
    private var editorObserver: UUID?
    private var consentObserver: UUID?
    private var language: SettingsLanguage?
    /// The consent view and plugin rows (reading permissions, keys, aliases), under the summary rows.
    private let content: SettingsHostedPane?

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish, consent: ScopeConsentController?, content: SettingsHostedPane? = nil,
         manage: @escaping (String?) -> Void) {
        self.content = content
        self.editor = editor
        self.finish = finish
        self.consent = consent
        self.manage = manage
        page = TESettingsPage(finish: finish)
        super.init()
        content?.onHeightChange = { [weak page] in page?.invalidateRowSizes() }
        editorObserver = editor.observeChanges { [weak self] in self?.refresh() }
        consentObserver = consent?.observe { [weak self] in self?.refresh() }
        refresh()
    }

    deinit {
        MainActor.assumeIsolated {
            if let editorObserver { editor.removeChangeObserver(editorObserver) }
            if let consentObserver { consent?.removeObserver(consentObserver) }
        }
    }

    func refresh() {
        guard let preferences = editor.snapshot?.preferences else { return }
        let t = TESettingsText(english: preferences.language == .english)
        let detected = consent?.settingsTools.filter(\.detected) ?? []
        if language != preferences.language {
            language = preferences.language
            build(t)
        }
        let subscriptions = editor.context.subscriptions
        let hidden = subscriptions.filter { preferences.subscriptions.hiddenIDs.contains($0.id) }.count
        page.update(row: "manage", enabled: true, note: t("\(subscriptions.count) 个 · \(hidden) 个隐藏",
                     "\(subscriptions.count) \(subscriptions.count == 1 ? "subscription" : "subscriptions") · \(hidden) hidden"))
        let names = detected.map { SettingsScopeConsentView.toolName($0.tool).value(preferences.language) }.joined(separator: t("、", ", "))
        page.update(row: "detected", enabled: true, note: names.isEmpty ? t("还没有检测结果", "No tools reported yet") : names)
        page.update(row: "history", enabled: detected.contains { $0.tool == SettingsConnectionTool.antigravity.rawValue })
    }

    private func build(_ t: TESettingsText) {
        let manageKey = TEWindowFrame.makeKey(t("订阅管理…", "Manage Subscriptions…"), style: .grey, finish: finish)
        manageKey.target = self
        manageKey.action = #selector(openManager)
        let history = TEWindowFrame.makeKey(t("管理…", "Manage…"), style: .grey, finish: finish)
        history.target = self
        history.action = #selector(openHistory)
        history.setAccessibilityLabel(t("管理 Antigravity 本机用量记录", "Manage Antigravity local usage history"))
        page.setGroups([
            .init(id: "subscriptions", title: t("订阅", "SUBSCRIPTIONS"), rows: [
                .init(id: "manage", title: t("订阅", "Subscriptions"), controls: [manageKey]),
                .init(id: "detected", title: t("本机找到的工具", "Tools found on this Mac")),
            ]),
            .init(id: "readers", title: t("可选读取器", "OPTIONAL READERS"), rows: [
                .init(id: "history", title: t("Antigravity 本机用量记录", "Antigravity local usage history"),
                      note: t("在订阅管理里单独授权读取本机历史", "Authorize local history separately in subscription management"),
                      controls: [history]),
            ]),
        ] + (content.map { pane in [TESettingsGroup(id: "permissions", title: t("我的订阅", "MY SUBSCRIPTIONS"), content: pane,
                                                    keyViews: { [weak pane] in pane?.keyViews ?? [] })] } ?? []))
    }

    @objc private func openManager() { manage(nil) }
    @objc private func openHistory() { manage(SettingsConnectionTool.antigravity.rawValue) }
}
