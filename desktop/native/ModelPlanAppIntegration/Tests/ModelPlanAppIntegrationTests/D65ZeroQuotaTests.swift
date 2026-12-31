// SPDX-License-Identifier: MIT
import AppKit
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

private actor D65Engine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "d65", floor: .init(storeEpoch: "d65", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion {
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return .init(requestID: .string("d65-rows"))
    }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class D65NoWindowSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}

/// D65 (owner 11-08, option B), re-graded by D667 (owner 2026-12-09): a window at 0 % draws its ring track dimmed
/// (a faint neutral, no red), shades the nozzle face (no red tint) and dims the vendor mark, and its centre says when it
/// comes back instead of a red 0 %; the card adds "5-hour quota used up · resets in 3h 18m"
/// (5 小时额度已用完 · 3 小时 18 分后重置). Reference: handoffs/shared/zero-quota-options-1108.md and
/// evidence/zero-quota-options @ 7de7acaa (the option B overlay this ports: track #9c3427 .95,
/// face #df604c .20, mark #0b0f13 .45).
@MainActor final class D65ZeroQuotaTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))

    /// Two OpenAI rows with the same vendor mark: 5-hour at 0 % and at 1 %, weekly 76 % for both.
    private func rows() throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let account = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let window = try XCTUnwrap((account["windows"] as? [[String: Any]])?.first)
        let stamp = { (d: Date) in ISO8601DateFormatter().string(from: d) }
        projection["rows"] = [("empty", 0.0), ("one", 1.0)].enumerated().map { order, item -> [String: Any] in
            var row = template
            row["id"] = item.0; row["order"] = order + 1; row["vendorKey"] = "openai"
            row["name"] = ["en": "Codex " + item.0, "zh": "Codex " + item.0]
            row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]; row["expiresAt"] = "2099-01-01T00:00:00Z"
            var a = account
            a["subscriptionRef"] = String(format: "%016x", order + 1); a["valueState"] = "current"; a["freshUntil"] = "2099-01-01T00:00:00Z"
            a["route"] = "runtime_rpc"; a["observedAt"] = stamp(base.addingTimeInterval(-60))
            a["windows"] = [0, 1].map { n -> [String: Any] in
                var w = window
                w["id"] = n == 0 ? "short" : "week"; w["role"] = n == 0 ? "session" : "weekly"
                w["durationSeconds"] = n == 0 ? 18000 : 604800; w["limitKey"] = n == 0 ? "five_hour" : "weekly"; w["poolKey"] = "main"
                w["remainingPercent"] = n == 0 ? item.1 : 76.0; w["current"] = true; w["observedAt"] = stamp(base.addingTimeInterval(-60))
                w["resetsAt"] = stamp(base.addingTimeInterval(n == 0 ? 198 * 60 : 5 * 86400)); w["validUntil"] = w["resetsAt"]
                w.removeValue(forKey: "modelScope")
                return w
            }
            row["accounts"] = [a]
            return row
        }
        projection["resetEvents"] = []
        json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func launch(language: SettingsLanguage = .english) async throws -> (EngineDockMenuApplication, DockInstrumentView) {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("d65-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in
            p.showDock = true; p.autoHide = false; p.dockEdge = .right; p.size = .medium; p.showPercentages = true; p.language = language
            for _ in 0..<16 { p.onboarding.next() }
        }
        let snapshot = try rows()
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            makeClient: { _, target in D65Engine(store: target, rows: snapshot) }, makeSettingsSurface: { _ in D65NoWindowSurface() },
            isolatedResetNotificationLedger: profile.appendingPathComponent("reset-notifications.json"), activateSettings: {})
        app.makeFirstRunSurface = { _ in D65NoWindowSurface() }
        addTeardownBlock { @MainActor in await app.stopLifecycle(); app.composition.dock.close() }
        try teAnswerCards(app.composition, ["native-empty", "native-one"])
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        let view = app.composition.dock.dockView
        for _ in 0..<1000 {
            if !app.lifecyclePaused, view.presentedReadingsForChecks.count == 2 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        return (app, view)
    }

    /// The normal-entry TE card states exhaustion and the reset in both languages.
    func testD65CardSaysTheWindowIsUsedUpAndWhenItResets() async throws {
        for (language, conclusion, usedWord) in [
            (SettingsLanguage.english, "5-hour used up, back in 3h 18m", "used"),
            (.chinese, "5时额已用完，3时18分后恢复", "用完"),
        ] {
            let (app, view) = try await launch(language: language)
            let ids = Dictionary(uniqueKeysWithValues: view.presentedReadingsForChecks.map { ($0.value.name, $0.key) })
            let dock = app.composition.dock
            let empty = try XCTUnwrap(ids["Codex empty"])
            let card = try XCTUnwrap(dock.cardContent(for: empty, at: base))
            XCTAssertEqual(card.rows.first?.id, "te.conclusion")
            XCTAssertEqual(card.rows.filter { $0.value == conclusion }.count, 1)
            XCTAssertNil(card.rows.first { $0.id == "te.basis" })
            XCTAssertFalse(card.rows.contains { $0.kind == .alert })
            XCTAssertEqual(card.rows.first { $0.id == "quota:short" }?.value, usedWord, "the window's row says the word, not 0%")
            XCTAssertFalse(card.rows.contains { $0.id == "te.availability" }, "no seven-day strip")
            let one = try XCTUnwrap(ids["Codex one"])
            XCTAssertEqual(view.presentedReadingsForChecks[empty]?.inner?.fraction, 0, "D399: the 5-hour window is the inner ring")
            XCTAssertEqual(view.presentedReadingsForChecks[one]?.readout, "1%")
            XCTAssertNil(view.presentedReadingsForChecks[one]?.restoreReadout)
            let other = try XCTUnwrap(dock.cardContent(for: one, at: base))
            XCTAssertFalse(other.rows.contains { $0.value == conclusion })
        }
    }
}
