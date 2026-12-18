// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@_spi(SettingsAcceptance) import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Records what the app asks of the updater (no Sparkle).
@MainActor private final class RecordingUpdater: AppUpdateServing {
    var onStateChange: ((SettingsUpdateState, String?) -> Void)?
    var lastUpdateCheckDate: Date?
    var starts: [(Bool, UpdateChannel)] = []
    var applies: [(Bool, UpdateChannel)] = []
    var checks = 0
    func start(automaticChecks: Bool, channel: UpdateChannel) { starts.append((automaticChecks, channel)) }
    func apply(automaticChecks: Bool, channel: UpdateChannel) { applies.append((automaticChecks, channel)) }
    func checkNow() { checks += 1 }
}

private actor IdleEngineClient: EngineClient {
    let store: EngineStore
    let context = EngineDeliveryContext(sessionID: "synthetic-update-entry", floor: .init(storeEpoch: "synthetic-update-entry", generation: 1), revision: 1)
    init(store: EngineStore) { self.store = store }
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { context.sessionID == "synthetic-update-entry" }
    func start() async throws -> EngineDeliveryContext { await store.consume(.connection(.ready(context))); return context }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string(request.requestId)) }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-refresh")) }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-plugin")) }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class SilentSettingsSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}

/// macrev2-1393-2 / ghglm-1393-1 at the normal entry: on a cold launch the settings editor has no snapshot until the
/// store loads inside prepare(); the updater must still start exactly once with the saved choices, and "Check for
/// updates" and the found-update lamp must reach it.
@MainActor final class AppUpdateEntryTests: XCTestCase {
    func testColdLaunchStartsTheUpdaterOnceWithTheSavedChoices() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("update-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settingsStore = try SettingsStore(url: profile.appendingPathComponent("settings.json"))
        try await settingsStore.update { $0.automaticUpdates = false; $0.updateChannel = .beta }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settingsStore, createsNativePanels: false, edition: .official,
            makeClient: { _, store in IdleEngineClient(store: store) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        app.usesPackagedTEDeck = true
        let updater = RecordingUpdater()
        app.updateService = updater
        XCTAssertNil(app.settingsHost.application.editor.snapshot, "cold launch: nothing loaded before prepare()")
        await app.prepare()
        XCTAssertEqual(updater.starts.count, 1)
        XCTAssertEqual(updater.starts.first?.0, false)
        XCTAssertEqual(updater.starts.first?.1, .beta)
        try app.settingsHost.application.editor.request(.checkForUpdates)
        XCTAssertEqual(updater.checks, 1, "Check for updates reaches the updater")
        let editor = app.settingsHost.application.editor
        try await editor.commit(SettingsB21Edit.language(.chinese))
        try await editor.commit(SettingsB21Edit.automaticUpdates(true))
        let about = TEAboutSection(editor: editor, finish: .silver)
        about.page.frame = NSRect(x: 0, y: 0, width: 464, height: 650)
        func notes() -> [String] {
            about.page.layoutSubtreeIfNeeded()
            return about.page.subviews.compactMap { ($0 as? NSTextField)?.stringValue }
        }
        updater.onStateChange?(.current, nil)
        XCTAssertTrue(notes().contains("已是最新"))
        for minute in [12, 16] {
            updater.lastUpdateCheckDate = Calendar.current.date(bySettingHour: 10, minute: minute, second: 0, of: Date())
            updater.onStateChange?(.current, nil)
            XCTAssertTrue(notes().contains("已是最新 · 今天 10:\(minute) 检查过"))
        }
        updater.onStateChange?(.available, "1.2.0")
        XCTAssertEqual(app.settingsHost.application.editor.context.updateState, .available)
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "1.2.0")

        XCTAssertTrue(app.teStatusHasUnread, "the update offer alone lights the shared status dot")
        let offer = try XCTUnwrap(app.teUpdateReminder)
        app.acknowledgeTEUpdate(offer)
        XCTAssertFalse(app.teStatusHasUnread)
        XCTAssertEqual(editor.context.availableUpdateVersion, "1.2.0")
        let menu = try XCTUnwrap(app.liveStatusMenu)
        let install = try XCTUnwrap(menu.items.firstIndex { $0.accessibilityIdentifier() == "status.installUpdate" })
        menu.performActionForItem(at: install)
        XCTAssertEqual(updater.checks, 2)

        try await editor.commit(SettingsB21Edit.automaticUpdates(false))
        updater.onStateChange?(.available, "1.3.0")
        XCTAssertNil(app.teUpdateReminder)
        XCTAssertFalse(app.teStatusHasUnread)
    }
}
