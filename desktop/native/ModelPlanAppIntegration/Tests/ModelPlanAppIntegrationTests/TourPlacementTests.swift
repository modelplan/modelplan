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

    private let cockpit = CGRect(x: 100, y: 100, width: 900, height: 1100)
    func testD641RingsOnlyForControlsOnTheCockpitWindow() {
        let frames = ["window": cockpit, "cap": CGRect(x: 200, y: 400, width: 30, height: 60),
                      "shutter": CGRect(x: 300, y: 5000, width: 40, height: 20)]
        XCTAssertEqual(TourCoordinator.onCockpit(frames, "cap"), frames["cap"])
        XCTAssertNil(TourCoordinator.onCockpit(frames, "shutter"), "a control off the cockpit window gets no ring")
        XCTAssertNil(TourCoordinator.onCockpit(frames, "expand"))
        XCTAssertNil(TourCoordinator.onCockpit(["cap": frames["cap"]!], "cap"), "without the window nothing can be placed")
    }
    func testD641WidgetHiddenBubbleCentersOnTheCockpitWithNoRing() {
        // The floating widget was closed by hand and the step's controls are not on screen: no circles at all.
        let placed = TourCoordinator.bubbleTarget(circles: [], cockpitWindow: cockpit)
        XCTAssertEqual(placed?.circles.count, 0)
        XCTAssertEqual(placed?.target.midX ?? 0, cockpit.midX, accuracy: 1); XCTAssertEqual(placed?.target.midY ?? 0, cockpit.midY, accuracy: 1)
        XCTAssertNil(TourCoordinator.bubbleTarget(circles: [], cockpitWindow: nil))
    }
    func testD641DashedOnlyCircleStillAnchorsTheBubble() {
        let dashed = TourPanelModel.Circle(frame: CGRect(x: 10, y: 10, width: 20, height: 20), dashed: true)
        XCTAssertEqual(TourCoordinator.bubbleTarget(circles: [dashed], cockpitWindow: cockpit)?.target, dashed.frame)
    }
}
