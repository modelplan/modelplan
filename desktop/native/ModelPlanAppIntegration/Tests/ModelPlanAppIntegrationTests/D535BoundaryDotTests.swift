// SPDX-License-Identifier: MIT
import CoreGraphics
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock

/// D535: the widget ring's boundary dot (the current time position) is slightly larger and brighter; the others stay as is.
final class D535BoundaryDotTests: XCTestCase {
    func testOnlyTheLastLitDotIsTheBoundary() {
        XCTAssertFalse(DockClockBoundaryDot.isBoundary(index: 0, litCount: 0))
        XCTAssertTrue(DockClockBoundaryDot.isBoundary(index: 4, litCount: 5))
        for i in 0..<4 { XCTAssertFalse(DockClockBoundaryDot.isBoundary(index: i, litCount: 5)) }
    }
    func testBoundaryDotIsLargerAndPaintedTwice() {
        XCTAssertEqual(DockClockBoundaryDot.radius(1, index: 2, litCount: 3), 1.2, accuracy: 1e-9)
        XCTAssertEqual(DockClockBoundaryDot.radius(1, index: 1, litCount: 3), 1, accuracy: 1e-9)
        XCTAssertEqual(DockClockBoundaryDot.passes(index: 2, litCount: 3), 2)
        XCTAssertEqual(DockClockBoundaryDot.passes(index: 0, litCount: 3), 1)
    }
}
