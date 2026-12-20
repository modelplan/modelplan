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
            settingsStore: settingsStore, createsNativePanels: false,
            makeClient: { _, store in IdleEngineClient(store: store) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        let updater = RecordingUpdater()
        app.updateService = updater
        XCTAssertNil(app.settingsHost.application.editor.snapshot, "cold launch: nothing loaded before prepare()")
        await app.prepare()
        XCTAssertEqual(updater.starts.count, 1)
        XCTAssertEqual(updater.starts.first?.0, false)
        XCTAssertEqual(updater.starts.first?.1, .beta)
        try app.settingsHost.application.editor.request(.checkForUpdates)
        XCTAssertEqual(updater.checks, 1, "Check for updates reaches the updater")
        updater.onStateChange?(.available, "1.2.0")
        XCTAssertEqual(app.settingsHost.application.editor.context.updateState, .available)
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "1.2.0")
        XCTAssertNil(app.teUpdateReminder, "Automatic checks off: a manual offer never creates an unread reminder")
        var enabled = SettingsPreferences(); enabled.updateChannel = .beta; enabled.automaticUpdates = true
        app.applyUpdatePreferences(enabled)
        let id = try XCTUnwrap(app.teUpdateReminder)
        app.acknowledgeTEUpdate(id)
        XCTAssertNil(app.teUpdateReminder)
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "1.2.0")
        updater.onStateChange?(.available, "1.2.0")
        XCTAssertNil(app.teUpdateReminder, "Repeated delivery of the same offer stays read")
        updater.onStateChange?(.available, "1.3.0")
        let next = try XCTUnwrap(app.teUpdateReminder)
        XCTAssertNotEqual(next, id)
        app.acknowledgeTEUpdate(id)
        XCTAssertEqual(app.teUpdateReminder, next)
        app.acknowledgeTEUpdate(next)
        XCTAssertNil(app.teUpdateReminder)
    }
}
