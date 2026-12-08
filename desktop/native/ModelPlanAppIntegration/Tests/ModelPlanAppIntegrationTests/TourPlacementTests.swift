// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanAppIntegration

@MainActor final class TourPlacementTests: XCTestCase {
    private let visible = CGRect(x: 0, y: 0, width: 1440, height: 860)
    private let size = CGSize(width: 360, height: 140)

    func testBubbleHangsBelowATargetThatHasRoomUnderIt() {
        let target = CGRect(x: 600, y: 700, width: 40, height: 40)
        let frame = TourPresenter.placement(target: target, size: size, visible: visible)
        XCTAssertLessThan(frame.maxY, target.minY)
        XCTAssertFalse(frame.intersects(target)); XCTAssertTrue(visible.contains(frame))
    }
    func testBubbleGoesAboveWhenThereIsNoRoomBelow() {
        let target = CGRect(x: 600, y: 40, width: 40, height: 40)
        let frame = TourPresenter.placement(target: target, size: size, visible: visible)
        XCTAssertGreaterThan(frame.minY, target.maxY)
        XCTAssertTrue(visible.contains(frame))
    }
    func testBubbleStaysOnScreenAtTheEdgeAndNeverCoversTheTarget() {
        let target = CGRect(x: 1400, y: 400, width: 30, height: 120)
        let frame = TourPresenter.placement(target: target, size: size, visible: visible)
        XCTAssertTrue(visible.contains(frame)); XCTAssertFalse(frame.intersects(target))
    }
    func testBubbleIsNoWiderThanDesignAllows() {
        XCTAssertLessThanOrEqual(TourBubbleView.width, 360)
    }
}
