// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanWire
@testable import ModelPlanAppIntegration

final class ProviderDiagnosticSummaryTests: XCTestCase {
    @MainActor func testUnconfirmedCountsExcludeRecordsWithoutSessions() throws {
        let imported = try JSONDecoder().decode(WireCockpitUsageBinding.self, from: Data("""
        {"source":"codex","state":"unbound","sessions":0,"reason":"imported_without_session",
         "tokens":{"input":0,"output":1,"total":1,"cacheRead":0,"cacheWrite":0,"complete":true},"pricedTokens":0}
        """.utf8))
        let review = try WireCockpitUsageBinding(source: imported.source, state: .unbound, sessions: 0,
                                                  tokens: imported.tokens, pricedTokens: 0)
        XCTAssertTrue(TEDiagnosticsSection.sessionCounts([imported]).isEmpty)
        XCTAssertTrue(TEDiagnosticsSection.sessionCounts([review]).isEmpty)
        let session = try WireCockpitUsageBinding(source: imported.source, state: .unbound, reason: .beforeCutoff,
                                                   sessions: 1, tokens: imported.tokens, pricedTokens: 0)
        XCTAssertEqual(TEDiagnosticsSection.sessionCounts([imported, session, review]), ["Codex": ["before_cutoff": 1]])
    }

    @MainActor func testUnconfirmedSessionCountsUseOnlyRegisteredToolsAndKnownReasons() throws {
        let decoder = JSONDecoder()
        let binding = try decoder.decode(WireCockpitUsageBinding.self, from: Data("""
        {"source":"codex","state":"unbound","sessions":3,"reason":"before_cutoff",
         "tokens":{"input":0,"output":1,"total":1,"cacheRead":0,"cacheWrite":0,"complete":true},"pricedTokens":0}
        """.utf8))
        let signedOut = try WireCockpitUsageBinding(source: binding.source, state: .unbound,
                                                     reason: .signedOutAtRead, sessions: 2, tokens: binding.tokens, pricedTokens: 0)
        let verified = try WireCockpitUsageBinding(source: binding.source, subscriptionRef: "1234567890abcdef",
                                                    state: .bound, sessions: 10, tokens: binding.tokens, pricedTokens: 0)
        let unknown = try WireCockpitUsageBinding(source: "unknown", state: .unbound, sessions: 4,
                                                   tokens: binding.tokens, pricedTokens: 0)
        let counts = TEDiagnosticsSection.sessionCounts([binding, signedOut, verified, unknown, binding])
        XCTAssertEqual(counts, ["Codex": ["before_cutoff": 6, "signed_out_at_read": 2]])
    }

    /// Issue #4574: records made while the app was not running are counted apart, and every label is a fixed one.
    @MainActor func testSessionCountsKeepTheAppNotRunningReasonApart() throws {
        let absent = try JSONDecoder().decode(WireCockpitUsageBinding.self, from: Data("""
        {"source":"codex","state":"unbound","sessions":2,"reason":"app_not_running",
         "tokens":{"input":0,"output":1,"total":1,"cacheRead":0,"cacheWrite":0,"complete":true},"pricedTokens":0}
        """.utf8))
        let before = try WireCockpitUsageBinding(source: absent.source, state: .unbound, reason: .beforeCutoff,
                                                  sessions: 1, tokens: absent.tokens, pricedTokens: 0)
        let later = try WireCockpitUsageBinding(source: absent.source, state: .unbound, reason: .unknown("a_later_reason"),
                                                 sessions: 4, tokens: absent.tokens, pricedTokens: 0)
        let counts = TEDiagnosticsSection.sessionCounts([absent, before, later])
        XCTAssertEqual(counts, ["Codex": ["app_not_running": 2, "before_cutoff": 1, "other": 4]])
        XCTAssertTrue(Set(counts.values.flatMap(\.keys)).isSubset(of: TEDiagnosticsSection.sessionReasons))
    }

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
