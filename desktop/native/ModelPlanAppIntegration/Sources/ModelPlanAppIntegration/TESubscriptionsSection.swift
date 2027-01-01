// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

@MainActor final class TESubscriptionsSection: NSObject, TESettingsSection {
    static func addKeyTitle(chinese: Bool) -> String { chinese ? "接入…" : "Add…" }
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private let consent: ScopeConsentController?
    private let manage: (String?) -> Void
    private var editorObserver: UUID?
    private var consentObserver: UUID?
    private var language: SettingsLanguage?
    /// The consent view and plugin rows (reading permissions, keys, aliases), the rest of "My subscriptions".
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
        let names = detected.map { SettingsScopeConsentView.toolName($0.tool).value(preferences.language) }.joined(separator: t("、", ", "))
        page.update(row: "detected", enabled: true, note: names.isEmpty ? t("还没有检测结果", "No tools reported yet") : names)
    }

    private func build(_ t: TESettingsText) {
        let manageKey = TEWindowFrame.makeKey(Self.addKeyTitle(chinese: language == .chinese), style: .grey, finish: finish)
        manageKey.setAccessibilityIdentifier("subscriptions.connect")
        manageKey.target = self
        manageKey.action = #selector(openManager)
        page.setGroups([
            .init(id: "subscriptions", title: t("我的订阅", "MY SUBSCRIPTIONS"), rows: [
                .init(id: "detected", title: t("本机找到的工具", "Tools found on this Mac")),
            ], accessory: manageKey),
        ] + (content.map { pane in [TESettingsGroup(id: "permissions", content: pane,
                                                    keyViews: { [weak pane] in pane?.keyViews ?? [] })] } ?? []))
    }

    @objc private func openManager() { manage(nil) }
}
