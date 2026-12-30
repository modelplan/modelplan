// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanOfficialDock
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

private actor B2Client: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "g1-b2", floor: .init(storeEpoch: "g1-b2", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
        return context
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("b2-rows")) }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}
@MainActor private final class B2Timer: DockEdgeScheduling {
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
    func cancel() {}
}

/// v1 gate G1, batch 2 (test-only): the open-card ring glow (PROTO-HOT-GLOW) and the card's dark plate and LCD
/// under both themes (THM-2.4-07). The Settings window leg of THM-2.4-07 is in NativeSettingsWindowTests.
@MainActor final class G1CardThemeAndGlowTests: XCTestCase {
    private func openCard(theme: SettingsTheme, tileHover: Bool = false) async throws -> (app: EngineDockMenuApplication, dock: StaticDockPreviewHost, id: String) {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("g1-b2-card-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var row = rows[0], accounts = try XCTUnwrap(row["accounts"] as? [[String: Any]])
        var account = accounts[0], windows = try XCTUnwrap(account["windows"] as? [[String: Any]])
        row["id"] = "codex"; row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock"]
        row["expiresAt"] = "2028-12-01T00:00:00Z"
        account["subscriptionRef"] = "aaaaaaaaaaaaaaaa"; account["valueState"] = "current"
        account["observedAt"] = "2026-12-01T00:00:00Z"; account["freshUntil"] = "2028-12-01T00:00:00Z"
        account["lastFailure"] = NSNull()
        windows[0].removeValue(forKey: "modelScope"); windows[0]["current"] = true
        windows[0]["observedAt"] = "2026-12-01T00:00:00Z"; windows[0]["validUntil"] = "2028-12-01T00:00:00Z"
        windows[0]["resetsAt"] = "2028-12-01T00:00:00Z"; windows[0]["remainingPercent"] = 42.0
        account["windows"] = [windows[0]]; row["accounts"] = [account]; rows[0] = row
        projection["rows"] = rows; projection.removeValue(forKey: "resetEvents"); root["projection"] = projection
        let snapshot = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { $0.theme = theme; $0.te.appearance = theme }
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-01-01T00:00:00Z"))
        let display = DockDisplayArea(id: "synthetic", frame: .init(x: 0, y: 0, width: 1440, height: 900), visibleFrame: .init(x: 0, y: 80, width: 1440, height: 820))
        var pointer = CGPoint(x: 700, y: 450), elapsed = 0.0
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: "synthetic", pointer: pointer) },
            deadlineNow: { now }, deadlineElapsed: { elapsed }, deadlineScheduling: B2Timer(),
            makeClient: { _, store in B2Client(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in app.composition.dock.close() }
        try teAnswerCards(app.composition)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock, id = "aaaaaaaaaaaaaaaa"
        if tileHover {
            let tile = try dockTileFrame(dock, id: id)
            pointer = CGPoint(x: tile.midX, y: tile.midY)
            let interaction = try XCTUnwrap(dock.interactionControllerForChecks)
            interaction.refresh()
            elapsed += 0.301
            interaction.refresh()
        } else {
            let placement = try XCTUnwrap(dock.edgePresentation?.placement), anchor = try XCTUnwrap(dock.dockView.interactionAnchor(id))
            pointer = CGPoint(x: placement.frame.minX + anchor.midX - dock.dockView.bounds.minX, y: placement.frame.maxY - anchor.midY + dock.dockView.bounds.minY)
            try XCTUnwrap(dock.dockView.nozzleEventDelegate).hoverNozzle(id)
            elapsed += 0.251; dock.interactionControllerForChecks?.refresh()
        }
        XCTAssertFalse(dock.card.isHidden)
        return (app, dock, id)
    }

    /// THM-2.4-07: both TE finishes give the real hover card dark glass and legible ink.
    func testTECardPlateStaysDarkInDayAndNightThemes() async throws {
        for theme in [SettingsTheme.day, .night] {
            let (_, dock, _) = try await openCard(theme: theme, tileHover: true)
            let card = dock.card
            XCTAssertEqual(card.bounds.width, 240)
            XCTAssertNil(card.cardCornersForChecks)
            let rep = try XCTUnwrap(card.bitmapImageRepForCachingDisplay(in: card.bounds))
            card.cacheDisplay(in: card.bounds, to: rep)
            let plate = try XCTUnwrap(rep.colorAt(x: Int(5 * CGFloat(rep.pixelsWide) / card.bounds.width),
                                                  y: rep.pixelsHigh / 2)?.usingColorSpace(.sRGB))
            XCTAssertLessThan(max(plate.redComponent, plate.greenComponent, plate.blueComponent), 0.35, "\(theme)")
            let title = try XCTUnwrap(card.subviews.compactMap { $0 as? NSTextField }
                .first { $0.accessibilityIdentifier() == "dock.card.text.name" })
            let ink = try XCTUnwrap(title.textColor?.usingColorSpace(.sRGB))
            XCTAssertGreaterThan(min(ink.redComponent, ink.greenComponent, ink.blueComponent), 0.85, "\(theme)")

            // The same card gains and loses its inner edge as the Deck crosses it.
            let dark = theme == .night
            try DesignCapture3051.checkGlass(DesignCapture3051.cardImage(card), dark: dark)
            card.setTEDeckOverlap(true)
            try DesignCapture3051.checkGlass(DesignCapture3051.cardImage(card), dark: dark, overlaps: true)
            card.setTEDeckOverlap(false)
            try DesignCapture3051.checkGlass(DesignCapture3051.cardImage(card), dark: dark)
        }
    }
}
