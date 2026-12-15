// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// D504 (2026-11-30): the "resets soon, plenty left" hint. The same boundary table runs in the cockpit cell's unit test
/// (desktop/tests/cockpit/unit/master-cells.test.mjs, plentyHint): one definition, the same verdicts on both surfaces.
final class D504PlentyHintTests: XCTestCase {
    func testRuleBoundariesMatchTheCockpitCell() {
        let cases: [(String, DockQuotaPeriod, Double?, Double?, Bool, Bool)] = [
            ("weekly, 11h59m, 53 %", .week, 53, 11 * 60 + 59, false, true),
            ("monthly, 11h59m, 53 %", .month, 53, 11 * 60 + 59, false, true),
            ("exactly 12h counts", .week, 53, 720, false, true),
            ("12h01m is too far", .week, 53, 12 * 60 + 1, false, false),
            ("25 % left counts", .week, 25, 300, false, true),
            ("24.9 % left does not", .week, 24.9, 300, false, false),
            ("a run-out forecast before the reset", .week, 53, 300, true, false),
            ("5h window never", .fiveHour, 90, 30, false, false),
            ("daily window never", .day, 90, 30, false, false),
            ("unknown reset", .week, 53, nil, false, false),
            ("no reading", .week, nil, 300, false, false),
        ]
        for (name, period, remaining, minutes, runsOut, want) in cases {
            XCTAssertEqual(DockPlentyHint.applies(period: period, remainingPercent: remaining, minutesToReset: minutes, runsOutBeforeReset: runsOut), want, name)
        }
    }

    func testCopyAndTealToneInBothLanguages() {
        XCTAssertEqual(WidgetCardText.plentyHint.value(.english), "Resets soon · plenty left")
        XCTAssertEqual(WidgetCardText.plentyHint.value(.chinese), "临近重置，余量充足")
        var row = DockCardRow(id: "quota:weekly", kind: .quota, label: "Weekly", value: "53%")
        row.secondLine = WidgetCardText.plentyHint.value(.english); row.secondLinePlenty = true
        XCTAssertTrue(row.secondLinePlenty, "drawn in the cockpit teal, never red, amber or blue")
        XCTAssertEqual(row.secondLineTone, .unknown, "the hint is not a warning or critical tone")
    }
}
