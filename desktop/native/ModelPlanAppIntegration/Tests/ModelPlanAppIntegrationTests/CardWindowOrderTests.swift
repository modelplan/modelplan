// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
import ModelPlanDock
@testable import ModelPlanAppIntegration

/// #2066: the card lists quota windows in the engine's order; the ring and the shared pin keep the tightest one.
@MainActor final class CardWindowOrderTests: XCTestCase {
    private let now = ISO8601DateFormatter().date(from: "2026-10-29T11:00:00Z")!

    private func window(_ id: String, _ role: String, _ limitKey: String, _ seconds: Int, _ remaining: Double, model: String? = nil) -> [String: Any] {
        var value: [String: Any] = ["id": id, "role": role, "limitKey": limitKey, "poolKey": "main", "durationSeconds": seconds,
            "label": ["en": model ?? id, "zh": model ?? id], "resetMode": "fixed", "remainingPercent": remaining, "current": true,
            "resetsAt": "2026-10-29T12:00:00Z", "observedAt": "2026-10-29T10:59:00Z", "validUntil": "2026-10-29T12:00:00Z"]
        if let model { value["modelScope"] = ["models": [model.lowercased()]] }
        return value
    }

    /// The engine's row order: plan-wide first, short before long, then model-only windows.
    private func rows() throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock"]; rows[0]["state"] = "fresh"; rows[0]["consent"] = "allowed"
        rows[0].removeValue(forKey: "expiresAt"); rows[0].removeValue(forKey: "stateAfterExpiry")
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        accounts[0]["valueState"] = "current"; accounts[0]["freshUntil"] = "2026-10-29T12:00:00Z"
        accounts[0]["observedAt"] = "2026-10-29T10:59:00Z"
        accounts[0]["lastFailure"] = NSNull(); accounts[0].removeValue(forKey: "quotaDisplay")
        accounts[0]["windows"] = [
            window("session", "session", "five_hour", 18_000, 80),
            window("daily", "daily", "daily", 86_400, 70),
            window("weekly", "weekly", "weekly", 604_800, 30),
            window("monthly", "monthly", "monthly", 2_592_000, 60),
            window("model-weekly", "weekly", "other", 604_800, 5, model: "Fable"),
        ]
        rows[0]["accounts"] = accounts
        projection["rows"] = [rows[0]]; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    func testCardRowsFollowTheEngineOrderAndTheRingKeepsTheTightestWindow() async throws {
        let value = try rows()
        let store = EngineStore(), source = EngineDockMenuProvider(store: store), provider = EngineDockContentProvider(source: source)
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: value), delivery: context), invalidRowCount: value.projection.invalidRowCount))
        let input = try XCTUnwrap(provider.makeContentAndDeadline(.init(snapshot: nil, diagnostics: .init(), now: now)).content.snapshot.inputs.first)

        let card = try DockCardProjection.content(input: input, at: now)
        XCTAssertEqual(card.rows.map(\.id).filter { $0.hasPrefix("quota:") },
                       ["quota:session", "quota:daily", "quota:weekly", "quota:monthly", "quota:model-weekly"])

        let reading = try DockInstrumentProjection.evaluate(input, now: now)
        XCTAssertEqual(reading.selectedWindowID, "weekly", "the tightest plan-wide window, not the first row")
        XCTAssertEqual(reading.remainingPercent, 30)
    }
}
