// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanDock
@testable import ModelPlanSettings

/// D514 (owner 2026-11-30): the run-out estimate has ONE wording. The cockpit page's formatter
/// (`desktop/tests/cockpit/unit/d514-run-out.test.mjs`) and this native one assert the same shared fixture.
final class RunOutWordingTests: XCTestCase {
    private struct Forms: Decodable { let relative: String; let short: String; let narrow: String }
    private struct Relative: Decodable { let duration: String; let en: Forms; let zh: Forms }
    private struct Stamp: Decodable { let en: String; let zh: String }
    private struct Clock: Decodable { let stamp: Stamp; let en: String; let zh: String }
    private struct Fixture: Decodable { let tone: String; let textColour: String; let relative: [Relative]; let clock: [Clock] }

    private func fixture() throws -> Fixture {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/run-out-wording.json").standardizedFileURL
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    func testRelativeFormsReadTheSharedCases() throws {
        let f = try fixture()
        XCTAssertFalse(f.relative.isEmpty)
        for c in f.relative {
            XCTAssertEqual(RunOutWording.relative(c.duration, english: true), c.en.relative)
            XCTAssertEqual(RunOutWording.short(c.duration, english: true), c.en.short)
            XCTAssertEqual(RunOutWording.narrow(c.duration, english: true), c.en.narrow)
            XCTAssertEqual(RunOutWording.relative(c.duration, english: false), c.zh.relative)
            XCTAssertEqual(RunOutWording.short(c.duration, english: false), c.zh.short)
            XCTAssertEqual(RunOutWording.narrow(c.duration, english: false), c.zh.narrow)
            // The card's second line, the alert sentence and this formatter are one wording.
            XCTAssertEqual(WidgetCardText.estimateOut(c.duration).english, c.en.relative)
            XCTAssertEqual(WidgetCardText.estimateOut(c.duration).chinese, c.zh.relative)
        }
    }

    func testClockFormReadsTheSharedCases() throws {
        for c in try fixture().clock {
            XCTAssertEqual(RunOutWording.clock(c.stamp.en, english: true), c.en)
            XCTAssertEqual(RunOutWording.clock(c.stamp.zh, english: false), c.zh)
        }
        XCTAssertEqual(RunOutWording.clock("明天 09:00", english: false), "明天 09:00 预计用完")
    }

    func testTheOneColourIsCritical() throws {
        XCTAssertEqual(RunOutWording.tone, .critical)
        XCTAssertEqual(try fixture().tone, "critical")
        XCTAssertEqual(RunOutWording.textHex, try fixture().textColour, "D519: red text under 18 px")
        XCTAssertEqual(RunOutWording.textRGB.green, 95.0 / 255.0, accuracy: 0.0001)
    }
}
