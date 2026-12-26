// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// D563 (coordinator ruling A, 2026-12-04): an Antigravity reading the agy CLI answered keeps route runtime_rpc, so the
/// member is the same account as a language-server reading; only the source label changes ("agy CLI", as Pulse names
/// the program; Token Monitor's source + sourceDetail two-level label).
/// @MainActor: EngineDockContentProvider.sourceName is main-actor isolated.
@MainActor
final class AntigravityAgySourceDetailTests: XCTestCase {
    private func row(_ tool: String, detail: String?) throws -> RowsRow {
        let detailField = detail.map { #""sourceDetail":""# + $0 + #"","# } ?? ""
        let json = #"{"id":""# + tool + #"","kind":"tool","order":1,"name":{"en":"Antigravity","zh":"Antigravity"},"vendorKey":null,"surfaces":["menu","settings"],"consent":"allowed","state":"pending","reason":{"code":"not_read_yet","text":{"en":"x","zh":"x"}},"nextStep":{"action":"none","text":{"en":"x","zh":"x"}},"accounts":[{"route":"runtime_rpc","# + detailField + #""subscriptionRef":null,"accountLocator":null,"plan":{"id":"antigravity","name":{"en":"Antigravity","zh":"Antigravity"}},"beta":true,"credits":null,"valueState":"current","observedAt":"2026-12-04T16:00:00Z","freshUntil":"2026-12-04T16:10:00Z","lastFailure":null,"windows":[]}],"expiresAt":null,"stateAfterExpiry":null}"#
        return try JSONDecoder().decode(RowsRow.self, from: Data(json.utf8))
    }

    func testMemberIDStaysRuntimeRPCAcrossLanguageServerAndAgyReadings() throws {
        let server = EngineAccountMemberCatalogue(rows: [try row("antigravity", detail: nil)]).members
        let agy = EngineAccountMemberCatalogue(rows: [try row("antigravity", detail: "cli")]).members
        XCTAssertEqual(server.map(\.id), ["antigravity#runtime_rpc"])
        XCTAssertEqual(agy.map(\.id), ["antigravity#runtime_rpc"], "the CLI lane must not change the account's identity")
        XCTAssertEqual(agy.first?.account.sourceDetail, .cli)
    }

    func testSourceLabelNamesTheAgyCLI() throws {
        let agy = try XCTUnwrap(row("antigravity", detail: "cli").accounts.first)
        XCTAssertEqual(EngineDockContentProvider.sourceName(agy, tool: "antigravity", english: true), "agy CLI")
        XCTAssertEqual(EngineDockContentProvider.sourceName(agy, tool: "antigravity", english: false), "agy CLI")
        XCTAssertEqual(EngineDockContentProvider.sourceName(agy, tool: "kiro", english: true), "Tool CLI")
        XCTAssertEqual(EngineDockContentProvider.sourceName(agy, tool: "kiro", english: false), "工具命令行")
        let server = try XCTUnwrap(row("antigravity", detail: nil).accounts.first)
        XCTAssertEqual(EngineDockContentProvider.sourceName(server, tool: "antigravity", english: true), "Tool runtime")
        XCTAssertEqual(EngineDockContentProvider.sourceName(server, tool: "antigravity", english: false), "工具自带接口")
    }
}
