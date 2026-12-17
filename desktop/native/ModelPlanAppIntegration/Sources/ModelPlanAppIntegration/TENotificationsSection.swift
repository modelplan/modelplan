// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

@MainActor final class TENotificationsSection: NSObject, TESettingsSection {
    let page: TESettingsPage
    private let editor: SettingsEditor
    private let finish: TEWindowFrame.Finish
    private var observer: UUID?
    private var language: SettingsLanguage?
    private var permission: TEWindowRocker?
    private var status: TEWindowValueText?
    private var kinds: [NotificationKind: TEWindowRocker] = [:]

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

    func refresh() {
        guard let preferences = editor.snapshot?.preferences else { return }
        let t = TESettingsText(english: preferences.language == .english)
        if language != preferences.language {
            language = preferences.language
            build(t)
        }

        let context = editor.context
        permission?.selectDetent(preferences.notifications.optedIn ? 1 : 0)
        let unavailable = context.unavailableControls[.notificationConsent]
        page.update(row: "notificationConsent", enabled: unavailable == nil,
                    note: unavailable?.value(preferences.language)
                        ?? t("样式、声音和勿扰由 macOS 管", "macOS manages style, sound and Do Not Disturb"))
        let systemStatus: String
        switch context.notificationAuthorization {
        case .authorized: systemStatus = t("已允许", "Allowed")
        case .provisional: systemStatus = t("临时授权", "Provisionally allowed")
        case .notDetermined: systemStatus = t("尚未请求", "Not requested")
        case .denied: systemStatus = t("已拒绝", "Denied")
        case .unavailable: systemStatus = t("不可用", "Unavailable")
        }
        if let status, status.text != systemStatus { status.setText(systemStatus) }
        page.update(row: "notificationSystemSettings", enabled: context.notificationServiceObserved)

        for (kind, control) in kinds {
            control.selectDetent(preferences.notifications.kinds.contains(kind) ? 1 : 0)
            let reason = SettingKey(rawValue: kind.rawValue).flatMap { context.unavailableControls[$0] }
            let delivered = NotificationKind.delivered.contains(kind)
            page.update(row: kind.rawValue, enabled: delivered && reason == nil,
                        note: reason?.value(preferences.language) ?? (delivered ? "" : t("此版本尚不发送此类通知", "This version does not deliver this notification yet")))
        }
    }

    private func build(_ t: TESettingsText) {
        let allow = rocker(t, title: t("允许通知", "Allow notifications"), edit: SettingsB22Edit.notificationConsent)
        permission = allow
        let status = TEWindowValueText("", finish: finish)
        self.status = status
        let system = TEWindowFrame.makeKey(t("打开系统设置", "Open System Settings"), style: .grey, finish: finish)
        system.target = self
        system.action = #selector(openSystemSettings)
        let titles: [(NotificationKind, String)] = [
            (.reset, t("重置", "Reset")), (.official, t("官宣重置", "Announced reset")),
            (.forecast, t("可能撑不到重置", "May run out before reset")),
            (.expiring, t("额外重置即将过期", "Extra reset expiring")),
            (.stale, t("数据停止更新", "Data stopped updating")),
        ]
        let rows = titles.map { kind, title in
            let control = rocker(t, title: title) { .notification(kind, $0) }
            kinds[kind] = control
            return TESettingsRow(id: kind.rawValue, title: title, controls: [control])
        }
        page.setGroups([
            .init(id: "permission", title: t("权限", "PERMISSION"), rows: [
                .init(id: "notificationConsent", title: t("允许通知", "Allow notifications"), controls: [allow]),
                .init(id: "notificationSystemSettings", title: t("系统里的状态", "System status"), controls: [status, system]),
            ]),
            .init(id: "kinds", title: t("发什么", "KINDS"), rows: rows),
        ])
    }

    private func rocker(_ t: TESettingsText, title: String, edit: @escaping (Bool) -> SettingsB22Edit) -> TEWindowRocker {
        let control = TEWindowRocker(labels: [t("关", "Off"), t("开", "On")], selected: 0, finish: finish)
        control.focusView.setAccessibilityLabel(title)
        control.onSelection = { [weak self] index in
            Task { @MainActor in
                guard let self else { return }
                try? await self.editor.commit(edit(index == 1))
                self.refresh()
            }
        }
        return control
    }

    @objc private func openSystemSettings() { try? editor.request(.openSystemSettings(.notifications)) }
}
