// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// #3151: the notifications page over the scenes Go wrote for it (`noticeScenes` in
/// schema/app-cli/surfaces/scenes.json): permission allowed, not asked and denied, the switch on and off.
@MainActor final class TENotificationsSectionTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Scene: Decodable { let name, permission: String; let on: Bool; let policy: WireDesktopNoticeSettings }
        let noticeScenes: [Scene]
    }

    private static func scenes() throws -> [Fixture.Scene] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("schema/app-cli/surfaces/scenes.json"))
        return try JSONDecoder().decode(Fixture.self, from: data).noticeScenes
    }

    /// An editor as the running app prepares it: notifications can be delivered and macOS has been asked.
    private func editor(_ authorization: NotificationAuthorization, on: Bool) async throws -> SettingsEditor {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-notify-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let store = try SettingsStore(url: directory.appendingPathComponent("preferences.json"))
        try await store.update { $0.language = .english; $0.followsSystemLanguage = false; $0.notifications.optedIn = on }
        let editor = SettingsEditor(store: store)
        await editor.reload()
        var context = editor.context
        context.configureV1NormalEntry()
        context.notificationAuthorization = authorization
        context.notificationServiceObserved = true
        context.unavailableControls.removeValue(forKey: .notificationConsent)
        context.observeNotificationDelivery(true)
        editor.update(context: context)
        return editor
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(3))
        while !condition(), clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition())
    }

    private func flip(_ section: TENotificationsSection, _ key: SettingKey, to index: Int) throws {
        let control = try XCTUnwrap(section.switches[key])
        control.state = index == 1 ? .on : .off
        _ = control.sendAction(control.action, to: control.target)
    }

    func testEverySceneShowsThePermissionStateTheSwitchAndTheDeliveredKinds() async throws {
        let scenes = try Self.scenes()
        XCTAssertEqual(scenes.map(\.name), ["allowed_on", "allowed_off", "not_asked_on", "not_asked_off", "denied_on", "denied_off"])
        for scene in scenes {
            let authorization = try XCTUnwrap(NotificationAuthorization(rawValue: scene.permission), scene.name)
            let section = TENotificationsSection(editor: try await editor(authorization, on: scene.on), finish: .silver)
            section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
            section.page.layoutSubtreeIfNeeded()
            XCTAssertEqual(section.rows.map(\.id), ["notificationConsent", "reset", "official"], scene.name)
            XCTAssertEqual(section.rows.first?.controls.count, authorization == .denied || (authorization == .notDetermined && scene.on) ? 2 : 1, scene.name)
            XCTAssertEqual(section.rows.first?.note, authorization.settingsStatus.english, scene.name)
            XCTAssertEqual(section.switches[.notificationConsent]?.state, scene.on ? .on : .off, scene.name)
            // With notifications off the kinds are dimmed; the switch and the way to System Settings stay.
            let kinds = ["reset", "official"]
            XCTAssertTrue(section.rows.filter { !kinds.contains($0.id) }.allSatisfy(\.enabled), scene.name)
            for row in section.rows where kinds.contains(row.id) {
                XCTAssertEqual(row.enabled, scene.on, "\(scene.name) \(row.id)")
            }
            for key in [SettingKey.reset, .official] where section.switches[key] != nil {
                let control = try XCTUnwrap(section.switches[key])
                XCTAssertEqual(control.isEnabled, scene.on, "\(scene.name) \(key.rawValue)")
            }
            // The policy the app sends in this state asks only for what the page offers.
            XCTAssertEqual(scene.policy.enabled, scene.on, scene.name)
            XCTAssertEqual(scene.policy.forecast, NotificationKind.delivered.contains(.forecast), scene.name)
            XCTAssertEqual(scene.policy.expiring, NotificationKind.delivered.contains(.expiring), scene.name)
            XCTAssertEqual(scene.policy.stale, NotificationKind.delivered.contains(.stale), scene.name)
        }
    }

    func testAlreadyOnCanAskWithoutSavingAgain() async throws {
        let editor = try await editor(.notDetermined, on: true)
        let snapshot = try XCTUnwrap(editor.snapshot)
        var intents: [SettingsHostIntent] = []
        editor.onHostRequest = { intents.append($0.intent) }
        let section = TENotificationsSection(editor: editor, finish: .silver)
        let ask = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first { $0.title == "Ask for permission" })
        _ = ask.sendAction(ask.action, to: ask.target)
        XCTAssertEqual(intents, [.requestNotificationPermission])
        XCTAssertEqual(editor.snapshot?.revision, snapshot.revision)
        let consumer = SettingsNotificationConsumer()
        guard case .requestAuthorization = consumer.requestPermission(snapshot: snapshot) else {
            return XCTFail("Expected one permission request")
        }
        XCTAssertEqual(consumer.requestPermission(snapshot: snapshot), .none)
        var context = editor.context
        context.notificationAuthorization = .authorized
        editor.update(context: context)
        XCTAssertFalse(section.page.controls.contains { $0 === ask })
    }

    func testTurningTheSwitchOnAsksTheHostAndTheKindsAreSaved() async throws {
        let editor = try await editor(.notDetermined, on: false)
        var intents = [SettingsHostIntent]()
        editor.onHostRequest = { intents.append($0.intent) }
        let section = TENotificationsSection(editor: editor, finish: .silver)
        try flip(section, .notificationConsent, to: 1)
        try await waitUntil { editor.snapshot?.preferences.notifications.optedIn == true }
        XCTAssertEqual(intents, [.notificationConsentChanged(previous: false, enabled: true)])
        try flip(section, .reset, to: 0)
        try await waitUntil { editor.snapshot?.preferences.notifications.kinds.contains(.reset) == false }
        XCTAssertEqual(editor.snapshot?.preferences.notifications.kinds.contains(.official), true)
    }

    func testARefusedPermissionLeadsToSystemSettings() async throws {
        var opened = [SettingsSystemPane]()
        let section = TENotificationsSection(editor: try await editor(.denied, on: true), finish: .silver,
                                             openSystemSettings: { opened.append($0) })
        let key = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first)
        XCTAssertEqual(key.accessibilityLabel(), "Open Notification Settings")
        _ = key.sendAction(key.action, to: key.target)
        XCTAssertEqual(opened, [.notifications])
    }

    func testACopyThatCannotNotifySaysWhyAndTurnsTheSwitchOff() async throws {
        let editor = try await editor(.unavailable, on: false)
        var context = editor.context
        let reason = SettingsText("Unavailable for this copy of the app.", "此应用副本不可用。")
        context.unavailableControls[.notificationConsent] = reason
        editor.update(context: context)
        var opened = [SettingsSystemPane]()
        let section = TENotificationsSection(editor: editor, finish: .silver,
                                             openSystemSettings: { opened.append($0) })
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        let consent = try XCTUnwrap(section.rows.first)
        XCTAssertEqual(consent.note, reason.english)
        XCTAssertFalse(consent.enabled)
        let toggle = try XCTUnwrap(section.switches[.notificationConsent])
        XCTAssertFalse(toggle.isEnabled)
        let fallback = try XCTUnwrap(consent.controls.compactMap { $0 as? NSButton }.first)
        XCTAssertTrue(fallback.isEnabled)
        fallback.performClick(nil)
        XCTAssertEqual(opened, [.notifications])
    }
}
