// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// The notifications page (#3151): the app's opt-in with the state of the macOS permission, the way to System
/// Settings when macOS refuses, and the kinds v1 delivers (#1886, ALR-52). Rows and words come from the Settings
/// catalogue, so what this copy of the app cannot do reads the same as in the former window.
@MainActor final class TENotificationsSection: NSObject, TESettingsSavingSection {
    let page: TESettingsPage
    var status = TESettingsStatus()
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private let openSystemSettings: (SettingsSystemPane) -> Void
    private var observer: UUID?
    private var structure = ""
    private(set) var rockers: [SettingKey: TEWindowRocker] = [:]
    /// What the page draws, row by row.
    private(set) var rows: [TESettingsRow] = []

    init(editor: SettingsEditor, finish: TEWindowFrame.Finish,
         openSystemSettings: @escaping (SettingsSystemPane) -> Void = { _ in }) {
        self.editor = editor
        self.finish = finish
        self.openSystemSettings = openSystemSettings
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

    func refresh() {
        guard let p = editor.snapshot?.preferences,
              let catalogue = try? SettingsCatalogue.rows(preferences: p, context: editor.context,
                                                          paneID: "notifications", structure: .te) else { return }
        let authorization = editor.context.notificationAuthorization
        let key = ([p.language.rawValue, authorization.rawValue]
                   + catalogue.map { "\($0.key.rawValue) \($0.availability) \($0.subtitle.value(p.language))" }).joined(separator: "|")
        if key != structure {
            structure = key
            build(catalogue, language: p.language, authorization: authorization)
        }
        for row in catalogue {
            if case .toggle(let on) = row.value { rockers[row.key]?.selectDetent(on ? 1 : 0) }
        }
        // With notifications off, the kinds below the switch are dimmed. The rows keep their controls, so focus stays.
        for index in rows.indices {
            guard let key = SettingKey(rawValue: rows[index].id), key != .notificationConsent, key != .notificationSystemSettings else { continue }
            rows[index].enabled = p.notifications.optedIn && editor.context.unavailableControls[key] == nil
            page.update(row: rows[index].id, enabled: rows[index].enabled)
        }
    }

    private func build(_ catalogue: [SettingsRow], language: SettingsLanguage, authorization: NotificationAuthorization) {
        let t = TESettingsText(english: language == .english)
        rockers = [:]
        rows = catalogue.map { row in
            let title = row.title.value(language)
            let unavailable = editor.context.unavailableControls[row.key] != nil
            if row.key == .notificationSystemSettings {
                let open = TEWindowFrame.makeKey(t("打开系统设置", "Open System Settings"), style: .grey, finish: finish)
                open.target = self
                open.action = #selector(openNotificationSettings)
                open.setAccessibilityLabel(title)
                return TESettingsRow(id: row.key.rawValue, title: title, note: row.subtitle.value(language), controls: [open])
            }
            // The switch saves a preference. A blocked choice cannot deliver a notification.
            let permitted = authorization == .authorized || authorization == .provisional
            let enabledLabel = permitted ? t("开", "On")
                : row.key == .notificationConsent ? t("已选择开启", "Opted in") : t("已选择", "Selected")
            let rocker = TEWindowRocker(labels: [t("关", "Off"), enabledLabel], selected: 0, finish: finish)
            rocker.focusView.setAccessibilityLabel(title)
            rocker.onSelection = { [weak self] index in self?.set(row.key, index == 1) }
            rockers[row.key] = rocker
            // The opt-in says what macOS answered; a copy that cannot notify says why instead.
            let note = row.key == .notificationConsent && !unavailable
                ? authorization.settingsStatus.value(language) : row.subtitle.value(language)
            return TESettingsRow(id: row.key.rawValue, title: title, note: note, controls: [rocker], enabled: !unavailable)
        }
        page.setGroups([.init(id: "notifications", title: t("通知", "NOTIFICATIONS"), rows: rows)])
    }

    /// Saves one edit. The page re-reads the saved snapshot afterwards, so a refused edit puts the control back.
    /// Turning the opt-in on is what makes the host ask macOS for permission.
    private func set(_ key: SettingKey, _ on: Bool) {
        Task { @MainActor [weak self] in
            guard let self, let edit = try? SettingsB22Edit(key: key, value: String(on)) else { return }
            await status.save { _ = try await self.editor.commit(edit) }
            refresh()
        }
    }

    @objc private func openNotificationSettings() { openSystemSettings(.notifications) }
}
