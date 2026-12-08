// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Owner D624 (AUD-03): a retained reading whose account could not be confirmed carries accountUnconfirmed on the wire,
/// and the widget card's reason line says "Last reading · account not confirmed" (zh "上次读数 · 账号未确认").
final class AUD03UnconfirmedReadingTests: XCTestCase {
    private func here() -> URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent() }

    func testWireCarriesTheUnconfirmedMarkOnARetainedAccount() throws {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: here().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        XCTAssertFalse(accounts.isEmpty)
        accounts[0]["valueState"] = "retained"
        accounts[0]["accountUnconfirmed"] = true
        rows[0]["accounts"] = accounts
        projection["rows"] = rows
        json["projection"] = projection
        let decoded = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(decoded.projection.rows[0].accounts[0].accountUnconfirmed, true)
    }

    @MainActor func testCardReasonWording() {
        XCTAssertEqual(EngineDockContentProvider.accountUnconfirmedText(english: true), "Last reading · account not confirmed")
        XCTAssertEqual(EngineDockContentProvider.accountUnconfirmedText(english: false), "上次读数 · 账号未确认")
    }
}
