// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanAppIntegration

/// D696 / designer ruling: detent haptics at most every 40 ms, extra ones dropped (not queued), the resting detent always fires.
final class TEDetentGateTests: XCTestCase {
    func testD696DetentsInsideTheIntervalAreDroppedNotQueued() {
        var gate = TEDetentGate()
        // A fast spin: a detent every 10 ms for 100 ms.
        let fired = stride(from: 0 as UInt64, through: 100, by: 10).filter { gate.detent(atMs: 1_000 + $0) }
        XCTAssertEqual(fired, [0, 40, 80], "one haptic per 40 ms; the others are dropped")
        // Nothing queued: a settle fires at most the one resting detent, never the dropped backlog.
        XCTAssertTrue(gate.settle(atMs: 1_140))
        XCTAssertFalse(gate.settle(atMs: 1_200))
    }
    func testD696TheRestingDetentAlwaysFires() {
        var gate = TEDetentGate()
        XCTAssertTrue(gate.detent(atMs: 0))
        XCTAssertFalse(gate.detent(atMs: 15), "inside the interval: dropped")
        XCTAssertTrue(gate.settle(atMs: 55), "the knob came to rest on the dropped detent: it fires")
        XCTAssertFalse(gate.detent(atMs: 70), "the settle counts as the last haptic")
        XCTAssertTrue(gate.detent(atMs: 95))
    }
    func testD696ARestingDetentThatAlreadyFiredDoesNotFireTwice() {
        var gate = TEDetentGate()
        XCTAssertTrue(gate.detent(atMs: 0))
        XCTAssertFalse(gate.settle(atMs: 40))
        XCTAssertTrue(gate.detent(atMs: 500), "a slow turn: every detent fires")
        XCTAssertTrue(gate.detent(atMs: 540))
    }
}
