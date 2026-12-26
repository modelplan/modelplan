// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanWire
@testable import ModelPlanAppIntegration

final class ProviderDiagnosticSummaryTests: XCTestCase {
    private func rows() throws -> [String: RowsRow] {
        let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures", isDirectory: true).standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures.appendingPathComponent("WireRowsSnapshot.json"))) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        func row(_ id: String, state: String, code: String, accounts: [[String: Any]]) -> [String: Any] {
            var value = template
            value["id"] = id; value["vendorKey"] = id; value["name"] = ["en": id, "zh": id]
            value["state"] = state; value["consent"] = "implicit"; value["surfaces"] = ["menu", "settings"]
            value["accounts"] = accounts
            value["reason"] = ["code": code, "text": ["en": "engine text", "zh": "engine text"]]
            value["expiresAt"] = "2099-01-01T00:00:00Z"; value.removeValue(forKey: "stateAfterExpiry"); value.removeValue(forKey: "nextStep")
            return value
        }
        let account = try XCTUnwrap(((template["accounts"] as? [[String: Any]]) ?? []).first)
        projection["rows"] = [row("kiro", state: "failed", code: "read_failed", accounts: []),
                              row("codex", state: "fresh", code: "ok", accounts: [account]),
                              row("codex-failed", state: "failed", code: "read_failed", accounts: [])]
        json["projection"] = projection
        let snapshot = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
        return Dictionary(uniqueKeysWithValues: snapshot.projection.rows.map { ($0.id, $0) })
    }

    /// D636: a tool that never produced a good reading is not "read before"; one that did is.
    func testD636ReadHistoryRemembersOnlyToolsThatProducedAReading() throws {
        let all = try rows()
        var history = ProviderReadHistory()
        history.observe([try XCTUnwrap(all["kiro"])])
        XCTAssertFalse(history.hasRead("kiro"), "A failing tool with no reading stays Settings-only")
        history.observe([try XCTUnwrap(all["codex"])])
        XCTAssertTrue(history.hasRead("codex"))
        history.observe([try XCTUnwrap(all["kiro"])])
        XCTAssertFalse(history.hasRead("kiro"))
        history.reset()
        XCTAssertFalse(history.hasRead("codex"), "Forget clears the history")
    }

    func testOnlyProblemsAppearAndEachProviderHasOneLine() {
        let facts: [ProviderDiagnosticFact] = [
            .init(providerID: "a", name: "Codex", condition: .normal),
            .init(providerID: "b", name: "Other", condition: .loading),
            .init(providerID: "a", name: "Codex", condition: .stale),
            .init(providerID: "a", name: "Codex", condition: .failed),
            .init(providerID: "a", name: "Codex", condition: .permission),
        ]
        XCTAssertTrue(ProviderDiagnosticSummary.lines(Array(facts.prefix(2)), english: true).isEmpty)
        XCTAssertEqual(ProviderDiagnosticSummary.lines(facts, english: true), ["Codex: Permission needed · Details…"])
        XCTAssertEqual(ProviderDiagnosticSummary.lines(facts, english: false), ["Codex：需要读取权限 · 查看…"])
        XCTAssertEqual(ProviderDiagnosticSummary.lines([facts[2]], english: true), ["Codex: Reading stale · Details…"])
        XCTAssertEqual(ProviderDiagnosticSummary.lines([facts[3]], english: false), ["Codex：读取失败 · 查看…"])
        // #3313: the answer to a press is newer than the failure; a missing permission stays the thing to do.
        XCTAssertEqual(ProviderDiagnosticSummary.lines([facts[3]], answers: ["a": "Retries at 14:06"], english: true), ["Codex: Retries at 14:06"])
        XCTAssertEqual(ProviderDiagnosticSummary.lines([facts[3]], answers: ["a": "14:06 自动重试"], english: false), ["Codex：14:06 自动重试"])
        XCTAssertEqual(ProviderDiagnosticSummary.lines([facts[4]], answers: ["a": "Retries at 14:06"], english: true), ["Codex: Permission needed · Details…"])
    }
}
