// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration
import ModelPlanSettings

/// An engine that negotiates the desktop notices and records the policy the app sends it.
private actor DesktopNoticeClient: EngineClient {
    let store: EngineStore
    let context = EngineDeliveryContext(sessionID: "synthetic-notices", floor: .init(storeEpoch: "synthetic-notices", generation: 1), revision: 1)
    private(set) var policies: [WireDesktopNoticeSettings] = []
    init(store: EngineStore) { self.store = store }
    nonisolated func isCurrent(_ value: EngineDeliveryContext) -> Bool { value.sessionID == "synthetic-notices" }
    func supportsCapability(_ capability: String) async -> Bool { ["desktopNoticesV1", "forecastProducerV1"].contains(capability) }
    func configureDesktopNotices(_ policy: WireDesktopNoticeSettings, in context: EngineDeliveryContext) async throws { policies.append(policy) }
    func start() async throws -> EngineDeliveryContext { await store.consume(.connection(.ready(context))); await store.consume(.context(context)); return context }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?, prepared: @escaping @Sendable (WireRequestID) async -> Void) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// ALR-52 (WP-11): v1 offers and delivers only the quota-reset and official-extra-reset notifications, also with an
/// engine that negotiates `desktopNoticesV1` and a saved preference that holds every kind.
@MainActor final class ALR52DesktopNoticeTests: XCTestCase {
    func testALR_52NegotiatedDesktopNoticesAreNeitherOfferedNorDelivered() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("alr-52-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en-US"])
        try await settings.update { $0.notifications.optedIn = true; $0.notifications.kinds = Set(NotificationKind.allCases) }
        var client: DesktopNoticeClient?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment,
            makeClient: { _, store in let made = DesktopNoticeClient(store: store); client = made; return made }, activateSettings: {})
        defer { app.composition.dock.close() }
        var delivered: [String] = []
        app.composition.setForecastNotificationDelivery { delivered.append($0) }
        await app.prepare(); await app.composition.start()

        // One active notice of each new kind, none expiring, for a subscription the rows show.
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var notice = try XCTUnwrap((projection["desktopNotices"] as? [[String: Any]])?.first)
        notice["expiresAt"] = nil
        projection["desktopNotices"] = [("forecast", "a"), ("expiring", "b"), ("stale", "c")].map { kind, digit in
            var copy = notice
            copy["kind"] = kind; copy["id"] = String(repeating: digit, count: 32)
            return copy
        }
        json["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
        let ref = try XCTUnwrap(notice["subscriptionRef"] as? String)
        XCTAssertTrue(rows.projection.rows.contains { $0.accounts.contains { $0.subscriptionRef == ref } })
        let context = EngineDeliveryContext(sessionID: "synthetic-notices", floor: .init(storeEpoch: "synthetic-notices", generation: 1), revision: 1)
        await app.composition.store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
        XCTAssertEqual(app.composition.store.snapshot.rows?.projection.desktopNotices?.count, 3)

        let engine = try XCTUnwrap(client)
        for _ in 0..<100 {
            if await !engine.policies.isEmpty { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        try await Task.sleep(for: .milliseconds(100))
        let policies = await engine.policies
        XCTAssertEqual(policies.last?.enabled, true, "the app is opted in and did send its policy")
        XCTAssertFalse(policies.contains { $0.forecast || $0.expiring || $0.stale }, "ALR-52: no new kind is asked for")
        XCTAssertEqual(delivered, [], "ALR-52: no new kind is delivered")

        let editor = app.settingsHost.application.editor
        let offered = try SettingsCatalogue.rows(preferences: try XCTUnwrap(editor.snapshot).preferences, context: editor.context, paneID: "notifications")
        XCTAssertEqual(Set(offered.compactMap { NotificationKind(rawValue: $0.key.rawValue) }), NotificationKind.delivered)
        await app.composition.stop()
    }
}
