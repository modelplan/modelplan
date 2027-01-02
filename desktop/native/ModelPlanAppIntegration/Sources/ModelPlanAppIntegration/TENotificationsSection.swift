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
    private(set) var switches: [SettingKey: SettingsSwitch] = [:]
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
        let canAsk = p.notifications.optedIn && authorization == .notDetermined
        let key = ([p.language.rawValue, authorization.rawValue, String(canAsk)]
                   + catalogue.map { "\($0.key.rawValue) \($0.availability) \($0.subtitle.value(p.language))" }).joined(separator: "|")
        if key != structure {
            structure = key
            build(catalogue, language: p.language, authorization: authorization, canAsk: canAsk)
        }
        for row in catalogue {
            if case .toggle(let on) = row.value { switches[row.key]?.state = on ? .on : .off }
        }
        // With notifications off, the kinds below the switch are dimmed. The rows keep their controls, so focus stays.
        for index in rows.indices {
            guard let key = SettingKey(rawValue: rows[index].id), key != .notificationConsent, key != .notificationSystemSettings else { continue }
            rows[index].enabled = p.notifications.optedIn && editor.context.unavailableControls[key] == nil
            page.update(row: rows[index].id, enabled: rows[index].enabled)
        }
    }

    private func build(_ catalogue: [SettingsRow], language: SettingsLanguage, authorization: NotificationAuthorization, canAsk: Bool) {
        let t = TESettingsText(english: language == .english)
        switches = [:]
        let system = catalogue.first { $0.key == .notificationSystemSettings }
        rows = catalogue.filter { $0.key != .notificationSystemSettings }.map { row in
            let title = row.title.value(language)
            let unavailable = editor.context.unavailableControls[row.key] != nil
            let toggle = SettingsSwitch(name: title) { [weak self] on in self?.set(row.key, on) }
            switches[row.key] = toggle
            var controls: [NSView] = [toggle]
            var alwaysEnabled: [NSView] = []
            if row.key == .notificationConsent, let system {
                let open = TEWindowFrame.makeKey(t("打开系统设置", "Open System Settings"), style: .grey, finish: finish)
                open.target = self
                open.action = #selector(openNotificationSettings)
                open.setAccessibilityLabel(system.title.value(language))
                controls.insert(open, at: 0)
                alwaysEnabled.append(open)
            }
            // The opt-in says what macOS answered; a copy that cannot notify says why instead.
            let note = row.key == .notificationConsent && !unavailable
                ? authorization.settingsStatus.value(language) : row.subtitle.value(language)
            if row.key == .notificationConsent && !unavailable && canAsk {
                let ask = TEWindowFrame.makeKey(t("请求权限", "Ask for permission"), style: .grey, finish: finish)
                ask.target = self
                ask.action = #selector(askPermission)
                controls.insert(ask, at: 0)
            }
            return TESettingsRow(id: row.key.rawValue, title: title, note: note, controls: controls,
                                 enabled: !unavailable, alwaysEnabled: alwaysEnabled)
        }
        page.setGroups([.init(id: "notifications", title: "", rows: Array(rows.prefix(1))),
                        .init(id: "resets", title: "", rows: Array(rows.dropFirst()))])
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

    @objc private func askPermission() {
        do { try editor.request(.requestNotificationPermission) }
        catch { status.report(.init("Could not ask for notification permission.", "无法请求通知权限。")) }
    }

    @objc private func openNotificationSettings() { openSystemSettings(.notifications) }
}
