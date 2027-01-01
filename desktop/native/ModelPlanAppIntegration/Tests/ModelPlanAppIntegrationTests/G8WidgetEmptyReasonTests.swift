// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// G8 (owner b8-owner-58, macrevb-1407-1): the widget's empty-ring footer, as EngineDockMenuComposition wires it
/// (`dock.emptyStationReason` -> `WidgetEmptyReason.text`), says the engine's cause, the same sentence as every other surface.
final class G8WidgetEmptyReasonTests: XCTestCase {
    private struct OtherModel: Decodable { let en: String; let zh: String; let shortEn: String; let shortZh: String }
    private struct Fixture: Decodable { let otherModel: [OtherModel] }

    private func here() -> URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent() }
    private func rows(_ tool: String, _ cause: ReaderCause) throws -> [RowsRow] {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: here().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var value = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        value["id"] = tool; value["vendorKey"] = tool; value["name"] = ["en": "Tool", "zh": "工具"]
        value["state"] = "needs_action"; value["consent"] = "implicit"; value["surfaces"] = ["menu", "settings"]; value["accounts"] = [[String: Any]]()
        value["reason"] = ["code": cause.code, "text": ["en": cause.reason.english, "zh": cause.reason.chinese]]
        value["expiresAt"] = "2099-01-01T00:00:00Z"; value.removeValue(forKey: "stateAfterExpiry")
        if let step = cause.nextStep {
            value["nextStep"] = ["action": "refresh", "text": ["en": step.english, "zh": step.chinese]]
        }
        projection["rows"] = [value]
        json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json)).projection.rows
    }

    func testEmptyWidgetFooterSaysTheEnginesCause() throws {
        XCTAssertGreaterThan(CauseWords.entries.count, 40)
        for entry in CauseWords.entries {
            guard let tool = entry.tools.first, !ReaderCause.notOpen(entry.code, tool: tool) else { continue }
            let r = try rows(tool, entry.cause)
            for language in [SettingsLanguage.english, .chinese] {
                let explanation = WidgetEmptyReason.explanation(status: .ready, rows: r, language: language)
                XCTAssertEqual(explanation.step, entry.cause.stepBesideReason?.value(language), entry.code)
            }
            XCTAssertEqual(WidgetEmptyReason.text(status: .ready, rows: r, language: .english), "Tool no reading · \(entry.text.en)", entry.code)
            XCTAssertEqual(WidgetEmptyReason.text(status: .ready, rows: r, language: .chinese), "工具 读不到 · \(entry.text.zh)", entry.code)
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
