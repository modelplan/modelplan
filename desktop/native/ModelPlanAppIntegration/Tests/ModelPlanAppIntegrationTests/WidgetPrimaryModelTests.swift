// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// The widget's main-model line comes from one cockpit reply, which the widget can hold for days.
final class WidgetPrimaryModelTests: XCTestCase {
    private func ranking(coverage: String) throws -> WireCockpitMainModel {
        try WireCockpitMainModel(model: "a", name: "Model A", effort: "high", recommended: true,
                                 sessionCount: 1, totalTokens: 10, windowSessionCount: coverage == "complete" ? 1 : 2,
                                 tokenSessionCount: 1, basis: "total-tokens", coverage: coverage,
                                 validUntil: WireTimestamp("2026-12-20T12:00:00.5Z"))
    }

    func testWinnerExpiresWithItsSevenDayWindow() throws {
        let until = Date(timeIntervalSince1970: 1_797_768_000.5)
        let model = try ranking(coverage: "complete")
        XCTAssertEqual(EngineDockMenuComposition.primaryModel(model, now: until.addingTimeInterval(-1))?.value, "Model A ★H")
        XCTAssertNil(EngineDockMenuComposition.primaryModel(model, now: until.addingTimeInterval(1)))
    }

    func testPartialCoverageIsCarriedToTheCard() throws {
        let now = Date(timeIntervalSince1970: 1_797_000_000)
        XCTAssertEqual(EngineDockMenuComposition.primaryModel(try ranking(coverage: "partial"), now: now)?.partial, true)
        XCTAssertEqual(EngineDockMenuComposition.primaryModel(try ranking(coverage: "complete"), now: now)?.partial, false)
    }
}
