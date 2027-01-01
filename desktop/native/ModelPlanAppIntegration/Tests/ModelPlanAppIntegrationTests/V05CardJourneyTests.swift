// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

private actor V05SyntheticClient: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "reserve-synthetic", floor: .init(storeEpoch: "reserve-synthetic", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
        return context
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-rows")) }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class V05Timer: DockEdgeScheduling {
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
    func cancel() {}
}

@MainActor final class V05CardJourneyTests: XCTestCase {
    func testV05NormalEntryRendersReserveWithoutDiagnosticLinesInBothLanguages() async throws {
        _ = NSApplication.shared
        let dates = ISO8601DateFormatter()
        let now = try XCTUnwrap(dates.date(from: "2027-01-01T00:00:00Z"))
        let observedAt = dates.string(from: now.addingTimeInterval(-120))
        let resetsAt = dates.string(from: now.addingTimeInterval(3600))
        let session = "session:18000:main:main"
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("v05-card-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var row = rows[0], accounts = try XCTUnwrap(row["accounts"] as? [[String: Any]])
        var account = accounts[0], windows = try XCTUnwrap(account["windows"] as? [[String: Any]])
        row["id"] = "codex"; row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock"]
        row["expiresAt"] = "2028-12-01T00:00:00Z"
        row["reason"] = ["code": "ok", "text": ["en": "Reading available", "zh": "已读到用量"]]
        row["nextStep"] = ["action": "open_settings_consent", "text": ["en": "Check read access in Settings", "zh": "在设置检查读取权限"], "availableAt": NSNull(), "disabledReason": NSNull()]
        account["subscriptionRef"] = "aaaaaaaaaaaaaaaa"; account["valueState"] = "current"
        account["observedAt"] = observedAt; account["freshUntil"] = resetsAt
        account["lastFailure"] = NSNull(); account["credits"] = ["balance": 123.45, "unit": "unknown"]
        account.removeValue(forKey: "resetCards")
        windows[0]["id"] = session
        windows[0]["durationSeconds"] = 18_000
        windows[0]["limitKey"] = "main"; windows[0]["poolKey"] = "main"
        windows[0].removeValue(forKey: "modelScope"); windows[0]["current"] = true
        windows[0]["observedAt"] = observedAt; windows[0]["validUntil"] = resetsAt
        windows[0]["resetsAt"] = resetsAt; windows[0]["remainingPercent"] = 42.0
        account["windows"] = [windows[0]]; row["accounts"] = [account]; rows[0] = row
        projection["rows"] = rows
        projection.removeValue(forKey: "resetEvents")
        projection.removeValue(forKey: "forecasts")
        root["projection"] = projection
        let snapshot = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        XCTAssertEqual(snapshot.projection.invalidRowCount, 0)
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let display = DockDisplayArea(id: "synthetic", frame: .init(x: 0, y: 0, width: 1440, height: 900), visibleFrame: .init(x: 0, y: 80, width: 1440, height: 820))
        var pointer = CGPoint(x: 700, y: 450), elapsed = 0.0
        let timer = V05Timer()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: "synthetic", pointer: pointer) },
            deadlineNow: { now }, deadlineElapsed: { elapsed }, deadlineScheduling: timer,
            makeClient: { _, store in V05SyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        defer { app.composition.dock.close() }
        try teAnswerCards(app.composition, ["native-reserve"])
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock, id = "aaaaaaaaaaaaaaaa"
        let tile = try dockTileFrame(dock, id: id)
        pointer = CGPoint(x: tile.midX, y: tile.midY)
        let interaction = try XCTUnwrap(dock.interactionControllerForChecks)
        interaction.refresh()
        elapsed += 0.301
        interaction.refresh()
        XCTAssertFalse(dock.card.isHidden)
        XCTAssertEqual(dock.card.bounds.width, 240, accuracy: 0.5)
        func textFields(_ view: NSView) -> [NSTextField] { ((view as? NSTextField).map { [$0] } ?? []) + view.subviews.flatMap(textFields) }
        let cases: [(SettingsLanguage, String, String, [String])] = [
            (.english, "5h", "Reserve", ["unit not reported", "reading available", "check read access in settings"]),
            (.chinese, "5时额", "储备", ["未报告单位", "已读到用量", "在设置检查读取权限"]),
        ]
        for (language, quotaLabel, reserveLabel, forbidden) in cases {
            _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(language))
            interaction.refresh()
            elapsed += 0.301
            interaction.refresh()
            XCTAssertFalse(dock.card.isHidden)
            let visible = textFields(dock.card).filter { !$0.isHiddenOrHasHiddenAncestor }
            func text(_ field: String) -> String? {
                visible.first { $0.accessibilityIdentifier() == "dock.card.text." + field }?.stringValue
            }
            XCTAssertNil(text("row.quota:" + session + ".label"))
            XCTAssertNil(text("row.quota:" + session + ".value"))
            XCTAssertEqual(text("legend.quota"), language == .english ? "quota left 42%" : "额度剩 42%")
            XCTAssertEqual(try dock.cardContent(for: id)?.rows.first { $0.id == "quota:" + session }?.label, quotaLabel)
            XCTAssertEqual(text("row.reserve.label"), reserveLabel)
            XCTAssertEqual(text("row.reserve.value"), "123")
            let texts = visible.map(\.stringValue)
            for phrase in forbidden { XCTAssertFalse(texts.contains { $0.localizedCaseInsensitiveContains(phrase) }, "Diagnostic copy must not appear on the card") }
        }
        await app.composition.stop()
    }
}
