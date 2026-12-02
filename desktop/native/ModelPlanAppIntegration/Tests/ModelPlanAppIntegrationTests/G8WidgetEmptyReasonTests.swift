// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// G8 (owner b8-owner-58, macrevb-1407-1): the widget's empty-ring footer, as EngineDockMenuComposition wires it
/// (`dock.emptyStationReason` -> `WidgetEmptyReason.text`), says the same cause as the cockpit overview
/// (g8-reader-causes.test.mjs) for every provider result in desktop/tests/shared/reader-causes.json.
final class G8WidgetEmptyReasonTests: XCTestCase {
    private struct Both: Decodable { let en: String; let zh: String }
    private struct Case: Decodable { let name: String; let tool: String; let toolName: String; let rowCode: String; let cause: Both }
    private struct OtherModel: Decodable { let en: String; let zh: String; let shortEn: String; let shortZh: String }
    private struct Fixture: Decodable { let cases: [Case]; let otherModel: [OtherModel] }

    private func here() -> URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent() }
    private func rows(_ c: Case) throws -> [RowsRow] {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: here().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var value = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        value["id"] = c.tool; value["vendorKey"] = c.tool; value["name"] = ["en": c.toolName, "zh": c.toolName]
        value["state"] = "needs_action"; value["consent"] = "implicit"; value["surfaces"] = ["menu", "settings"]; value["accounts"] = [[String: Any]]()
        value["reason"] = ["code": c.rowCode, "text": ["en": "engine text", "zh": "engine text"]]
        value["expiresAt"] = "2099-01-01T00:00:00Z"; value.removeValue(forKey: "stateAfterExpiry"); value.removeValue(forKey: "nextStep")
        projection["rows"] = [value]
        json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json)).projection.rows
    }

    func testEmptyWidgetFooterSaysTheSharedCause() throws {
        let url = here().appendingPathComponent("../../../../tests/shared/reader-causes.json").standardizedFileURL
        let f = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertGreaterThanOrEqual(f.cases.count, 4)
        for c in f.cases {
            let r = try rows(c)
            XCTAssertEqual(WidgetEmptyReason.text(status: .ready, rows: r, language: .english), "\(c.toolName) no reading · \(c.cause.en)", c.name)
            XCTAssertEqual(WidgetEmptyReason.text(status: .ready, rows: r, language: .chinese), "\(c.toolName) 读不到 · \(c.cause.zh)", c.name)
        }
    }

    /// G8 (D516): the card's six-character column shows an unreviewed model quota as the fixture's short form, the same
    /// as the cockpit's `otherModelShort`.
    @MainActor func testOtherModelShortLabelsMatchTheFixture() throws {
        let url = here().appendingPathComponent("../../../../tests/shared/reader-causes.json").standardizedFileURL
        let f = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertGreaterThanOrEqual(f.otherModel.count, 3)
        for o in f.otherModel {
            XCTAssertEqual(EngineDockContentProvider.rowLabel(role: .other, limitKey: "other", scoped: true, name: o.en, english: true), o.shortEn)
            XCTAssertEqual(EngineDockContentProvider.rowLabel(role: .other, limitKey: "other", scoped: true, name: o.zh, english: false), o.shortZh)
        }
    }
}
