// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanTEShell

/// P2-16 time-range lever (D26 §7.1 时间拨杆, merged spec 四): 3 pt drag threshold, 0.55 / 0.45 catch, 96 / 148 / 182 ms
/// settle that seats the last ≤0.35 pt, one haptic when a drag lands. Injected clock.
final class TELeverMachineTests: XCTestCase {
  private var clock: TEManualClock!
  private var lever: TELeverMachine!
  private let width = 240.0

  override func setUp() {
    clock = TEManualClock()
    lever = TELeverMachine(selected: 0, clock: clock)
  }

  private func advance(_ ms: Double) {
    clock.advance(ms)
    lever.poll()
  }

  func testAPressPicksTheThirdItLandsIn() {
    XCTAssertEqual(lever.pointerDown(x: 120, trackWidth: width, button: .primary, pointerId: 1), [])
    XCTAssertEqual(lever.pointerUp(pointerId: 1), [.select(1)], "no drag: no haptic")
    XCTAssertEqual(lever.selected, 1)
    XCTAssertEqual(lever.nextDeadlineMs, 148, "one detent: 148 ms")
    advance(148)
    XCTAssertEqual(lever.position, 1)
  }

  /// Design review #2479 B1: the handle follows a widened preview, so a press on the lit cell must reach the page,
  /// which keeps that range as the user's own.
  func testAPressOnTheSeatedCellStillPicksIt() {
    lever.setSelected(1)
    advance(148)
    XCTAssertEqual(lever.pointerDown(x: 120, trackWidth: width, button: .primary, pointerId: 1), [])
    XCTAssertEqual(lever.pointerUp(pointerId: 1), [.select(1)])
    XCTAssertEqual(lever.selected, 1)
  }

  func testDragCatchChangesPastPoint55AndBackBelowPoint45() {
    lever.pointerDown(x: 40, trackWidth: width, button: .primary, pointerId: 1)
    XCTAssertEqual(lever.pointerMove(x: 42, pointerId: 1), [])
    XCTAssertEqual(lever.position, 0, "under 3 pt the handle stays")
    XCTAssertEqual(lever.pointerMove(x: 40 + 45, pointerId: 1), [.detentCrossed(1)], "0.5625 of a detent")
    XCTAssertEqual(lever.position, 0.5625, accuracy: 1e-9, "the handle follows the hand")
    XCTAssertEqual(lever.pointerMove(x: 40 + 37, pointerId: 1), [], "0.4625: still in 1's catch")
    XCTAssertEqual(lever.pointerMove(x: 40 + 35, pointerId: 1), [.detentCrossed(0)], "below 0.45: back")
    XCTAssertEqual(lever.pointerUp(pointerId: 1), [.haptic], "landing where it started: one haptic, no range change")
    XCTAssertEqual(lever.nextDeadlineMs, 96, "under 0.6 of a detent: 96 ms")
  }

  /// macrevb-1820-4: one coalesced sample crosses only the boundaries it passed (0.55 / 1.55 forward, 1.45 back).
  func testCoalescedMoveRespectsEveryCatchBoundary() {
    lever.pointerDown(x: 40, trackWidth: width, button: .primary, pointerId: 1)
    XCTAssertEqual(lever.pointerMove(x: 40 + 1.52 * 80, pointerId: 1), [.detentCrossed(1)])
    XCTAssertEqual(lever.pointerUp(pointerId: 1), [.haptic, .select(1)], "7 days, not 30")

    setUp()
    lever.pointerDown(x: 40, trackWidth: width, button: .primary, pointerId: 1)
    XCTAssertEqual(lever.pointerMove(x: 40 + 1.56 * 80, pointerId: 1), [.detentCrossed(2)])

    setUp()
    lever = TELeverMachine(selected: 2, clock: clock)
    lever.pointerDown(x: 200, trackWidth: width, button: .primary, pointerId: 1)
    XCTAssertEqual(lever.pointerMove(x: 200 - 0.54 * 80, pointerId: 1), [], "1.46: still 2")
    XCTAssertEqual(lever.pointerMove(x: 200 - 0.56 * 80, pointerId: 1), [.detentCrossed(1)], "1.44: back to 1")
  }

  func testDragReleaseLandsInItsCatch() {
    lever.pointerDown(x: 40, trackWidth: width, button: .primary, pointerId: 1)
    lever.pointerMove(x: 40 + 56, pointerId: 1)
    XCTAssertEqual(lever.pointerUp(pointerId: 1), [.haptic, .select(1)])
    XCTAssertEqual(lever.nextDeadlineMs, 96, "0.3 of a detent left: 96 ms")
    advance(96)
    XCTAssertEqual(lever.position, 1)
  }

  func testSettleTimesAndSeat() {
    XCTAssertEqual(lever.settleMs(distance: 0.59), 96)
    XCTAssertEqual(lever.settleMs(distance: 0.6), 148)
    XCTAssertEqual(lever.settleMs(distance: 1), 148)
    XCTAssertEqual(lever.settleMs(distance: -2), 182)
    XCTAssertEqual(lever.keyDown(.end), [.select(2)])
    XCTAssertEqual(lever.nextDeadlineMs, 182)
    advance(164)
    let gapPt = (2 - lever.position) * lever.params.pitchPt
    XCTAssertGreaterThan(gapPt, 0)
    XCTAssertLessThanOrEqual(gapPt, 0.35 + 1e-9, "the last 10 % only seats ≤ 0.35 pt")
    advance(18)
    XCTAssertEqual(lever.position, 2)
  }

  func testCancelReturnsToTheCommittedRange() {
    for source in TECancelSource.allCases {
      setUp()
      lever.pointerDown(x: 40, trackWidth: width, button: .primary, pointerId: 1)
      lever.pointerMove(x: 40 + 70, pointerId: 1)
      XCTAssertEqual(lever.cancel(source, pointerId: 1), [], source.rawValue)
      XCTAssertEqual(lever.selected, 0)
      XCTAssertEqual(lever.pointerUp(pointerId: 1), [], "\(source.rawValue): nothing commits after a cancel")
      advance(200)
      XCTAssertEqual(lever.position, 0)
    }
  }

  func testKeysStepWithoutWrapping() {
    XCTAssertEqual(lever.keyDown(.left), [])
    XCTAssertEqual(lever.keyDown(.right), [.select(1)])
    XCTAssertEqual(lever.keyDown(.end), [.select(2)])
    XCTAssertEqual(lever.keyDown(.right), [])
    XCTAssertEqual(lever.keyDown(.home), [.select(0)])
  }

  func testOnlyThePrimaryButtonOfAnEnabledLever() {
    XCTAssertEqual(lever.pointerDown(x: 200, trackWidth: width, button: .secondary, pointerId: 1), [.ignored(.notPrimaryButton)])
    XCTAssertEqual(lever.pointerDown(x: 200, trackWidth: width, button: .primary, pointerId: 1, enabled: false), [.ignored(.locked)])
    XCTAssertEqual(lever.pointerUp(pointerId: 1), [])
    XCTAssertEqual(lever.selected, 0)
  }

  func testReduceMotionPaintsTheCatchAndSettlesAtOnce() {
    lever.reduceMotion = true
    lever.pointerDown(x: 40, trackWidth: width, button: .primary, pointerId: 1)
    lever.pointerMove(x: 40 + 45, pointerId: 1)
    XCTAssertEqual(lever.position, 1)
    lever.pointerUp(pointerId: 1)
    XCTAssertNil(lever.nextDeadlineMs)
    XCTAssertEqual(lever.position, 1)
  }
}
