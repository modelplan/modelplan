// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
import XCTest
@testable import ModelPlanTEShell

/// P2-16 tier knob (adopted addendum b14-owner-99, D839; D26 §7.1). Every time is an injected clock; positions are pt
/// from the knob centre, y down; rim angles are 12 o'clock 0°, clockwise positive.
final class TEKnobMachineTests: XCTestCase {
  private var clock: TEManualClock!

  override func setUp() { clock = TEManualClock() }

  private func knob(_ real: TEEffortLevel = .high, enabled: Bool = true) -> TEKnobMachine {
    TEKnobMachine(real: real, enabled: enabled, clock: clock)
  }

  private func rim(_ deg: Double, r: Double = 24) -> TEPoint {
    let a = deg * Double.pi / 180
    return TEPoint(r * sin(a), -r * cos(a))
  }

  /// Moves along the rim in 1° steps (excluding the start angle).
  @discardableResult
  private func turn(_ k: TEKnobMachine, from: Double, to: Double, r: Double = 24) -> [TEKnobEvent] {
    var events: [TEKnobEvent] = []
    let dir = to >= from ? 1.0 : -1.0
    var a = from
    while (to - a) * dir > 1e-9 {
      a += dir * Swift.min(1, abs(to - a))
      events += k.pointerMove(to: rim(a, r: r), pointerId: 1)
    }
    return events
  }

  private func advance(_ k: TEKnobMachine, _ ms: Double) {
    clock.advance(ms)
    k.poll()
  }

  private func shownEvents(_ events: [TEKnobEvent]) -> [TEEffortLevel] {
    events.compactMap { e -> TEEffortLevel? in
      if case .shown(let l) = e { return l }
      return nil
    }
  }

  private func endStops(_ events: [TEKnobEvent]) -> [Int] {
    events.compactMap { e -> Int? in
      if case .endStop(let d) = e { return d }
      return nil
    }
  }

  // MARK: parameters

  func testD845_D837_D833_ParameterTableMatchesTheFrozenSpec() {
    let p = TEControlParameters.d26
    XCTAssertEqual(p.knob.backAt, 1 - p.knob.changeAt, accuracy: 1e-12, "the way back is the same boundary from the new centre")
    XCTAssertEqual(p.lever.backAt, 1 - p.lever.changeAt, accuracy: 1e-12)
    XCTAssertEqual(p.knob.changeAt * p.knob.degreesPerLevel, 33.6, accuracy: 1e-9)
    XCTAssertEqual(p.knob.changeAt * p.knob.capPtPerLevel, 14.56, accuracy: 1e-9)
    XCTAssertEqual(p.knob.endStopPushDegrees / p.knob.degreesPerCapPt, 6.24, accuracy: 1e-9)
    XCTAssertEqual(1000 / p.knob.keyRepeatMinMs, 8, "keyboard at most 8 levels a second")
    XCTAssertEqual([p.knob.scrollFirstPt, p.knob.scrollNextPt, p.knob.scrollGapMs], [36, 112, 155])
    XCTAssertEqual(p.knob.abHoldMs, 260)
    XCTAssertEqual([p.lever.shortMs, p.lever.adjacentMs, p.lever.twoMs], [96, 148, 182])
    XCTAssertEqual(p.press.minHoldFromDownMs, 80)
    XCTAssertEqual(p.press.slideOutPt, 2)
    XCTAssertEqual(TEEffortLevel.allCases.map { p.knob.angle(of: $0) }, [-120, -60, 0, 60, 120])
  }

  func testD839_HysteresisChangesAtPoint56AndComesBackAtPoint44() {
    let k = knob()
    XCTAssertEqual(k.selection(from: .high, angle: 33), .high)
    XCTAssertEqual(k.selection(from: .high, angle: 34), .xhigh)
    XCTAssertEqual(k.selection(from: .xhigh, angle: 29), .xhigh)
    XCTAssertEqual(k.selection(from: .xhigh, angle: 26), .high)
    XCTAssertEqual(k.selection(from: .low, angle: 120), .max, "one step may cross several levels")
    XCTAssertEqual(k.selection(from: .max, angle: 86.4), .xhigh)
    XCTAssertEqual(k.selection(from: .max, angle: 86.5), .max)
  }

  // MARK: rim drag

  func testUnmarkedLastTierDragsBackToXHighAndReturns() {
    let extra = TEEffortLevel.unmarked(index: 4, label: "EXTR", angle: 120)
    let k = knob()
    k.resetSubject(real: extra, enabled: true, offered: [.low, .medium, .high, .xhigh, extra])
    XCTAssertEqual(k.needleAngle, 120)
    k.pointerDown(at: TEPoint(0, 0), button: .primary, pointerId: 1)
    XCTAssertEqual(shownEvents(k.pointerMove(to: TEPoint(0, 26), pointerId: 1)), [.xhigh])
    XCTAssertEqual(k.needleAngle, 60, accuracy: 1e-9)
    let back = k.pointerMove(to: TEPoint(0, 0), pointerId: 1)
    XCTAssertEqual(shownEvents(back), [extra])
    XCTAssertEqual(TEKnobInputs.events(for: back, cause: .drag(pointerGen: 1, mode: .capCentre)),
                   [.knobDrag(.init(partId: "knob", pointerGen: 1, mode: .capCentre, phase: .changed,
                                    ladderIndex: 4, tier: .unmarked))])
    k.pointerUp(pointerId: 1)
    XCTAssertEqual(k.shown, extra)
    XCTAssertEqual(k.needleAngle, 120)
  }

  func testUnmarkedStepBeyondMaxKeepsTheNeedleAtTheStop() {
    let extra = TEEffortLevel.unmarked(index: 5, label: "EXTR", angle: 180)
    let k = knob()
    k.resetSubject(real: extra, enabled: true, offered: TEEffortLevel.allCases + [extra])
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    XCTAssertEqual(shownEvents(k.pointerMove(to: TEPoint(0, 26), pointerId: 1)), [.max])
    XCTAssertEqual(k.needleAngle, 120)
    XCTAssertEqual(shownEvents(k.pointerMove(to: .zero, pointerId: 1)), [extra])
    XCTAssertEqual(k.needleAngle, 120)
  }

  func testRimDragFollowsThePointerAngleFromAnyGrip() {
    let k = knob()
    XCTAssertEqual(k.pointerDown(at: rim(90), button: .primary, pointerId: 1), [])
    XCTAssertEqual(k.dragMode, .rim)
    XCTAssertEqual(k.needleAngle, 0, "the line does not jump under the pointer")
    XCTAssertEqual(shownEvents(turn(k, from: 90, to: 150)), [.xhigh], "clockwise down the right side raises")
    XCTAssertEqual(k.needleAngle, 60, accuracy: 1e-9, "the line is the hand's position, no lag")
    XCTAssertEqual(shownEvents(turn(k, from: 150, to: 90)), [.high])
    k.pointerUp(pointerId: 1)

    setUp()
    let left = knob()
    left.pointerDown(at: rim(270), button: .primary, pointerId: 1)
    XCTAssertEqual(shownEvents(turn(left, from: 270, to: 330)), [.xhigh], "held at 9 o'clock and turned up: the same result")
  }

  func testTheFirstFourPointsAreMadeUpWhenTheDragStarts() {
    let k = knob()
    k.pointerDown(at: rim(90), button: .primary, pointerId: 1)
    turn(k, from: 90, to: 99)
    XCTAssertFalse(k.dragging, "under 4 pt: still a press")
    XCTAssertEqual(k.needleAngle, 0)
    turn(k, from: 99, to: 100)
    XCTAssertTrue(k.dragging)
    XCTAssertEqual(k.needleAngle, 10, accuracy: 1e-9, "the travel from the press point is not lost")
    XCTAssertTrue(k.capPressed, "the drag lifts the press, but the cap rebounds 80 ms after press-down at the earliest")
    advance(k, 80)
    XCTAssertFalse(k.capPressed)
  }

  func testThirtyThreeDegreesSnapsBackThirtyFourSelects() {
    let k = knob()
    k.pointerDown(at: rim(90), button: .primary, pointerId: 1)
    XCTAssertEqual(shownEvents(turn(k, from: 90, to: 123)), [])
    k.pointerUp(pointerId: 1)
    XCTAssertEqual(k.shown, .high)
    advance(k, 200)
    XCTAssertEqual(k.needleAngle, 0, "released short of the boundary: the line goes home")

    k.pointerDown(at: rim(90), button: .primary, pointerId: 1)
    XCTAssertEqual(shownEvents(turn(k, from: 90, to: 124)), [.xhigh])
    XCTAssertEqual(shownEvents(turn(k, from: 124, to: 119)), [], "back to 29°: still XH")
    XCTAssertEqual(shownEvents(turn(k, from: 119, to: 116)), [.high], "26°: back to H")
  }

  func testReleaseSnapsToTheSelectedLevelIn116Ms() {
    let k = knob()
    k.pointerDown(at: rim(90), button: .primary, pointerId: 1)
    turn(k, from: 90, to: 124)
    k.pointerUp(pointerId: 1)
    XCTAssertEqual(k.shown, .xhigh)
    XCTAssertEqual(k.needleAngle, 34, accuracy: 1e-9)
    advance(k, 58)
    XCTAssertGreaterThan(k.needleAngle, 34)
    XCTAssertLessThan(k.needleAngle, 60)
    advance(k, 58)
    XCTAssertEqual(k.needleAngle, 60, accuracy: 1e-9)

    setUp()
    let rm = knob()
    rm.reduceMotion = true
    rm.pointerDown(at: rim(90), button: .primary, pointerId: 1)
    turn(rm, from: 90, to: 124)
    rm.pointerUp(pointerId: 1)
    XCTAssertEqual(rm.needleAngle, 60, "Reduce Motion: straight to the level")
  }

  func testD839_TwoTurnsStopAtMaxWithOneEndStopAndReverseAtOnce() {
    let k = knob(.low)
    k.pointerDown(at: rim(0), button: .primary, pointerId: 1)
    var events = turn(k, from: 0, to: 240)
    XCTAssertEqual(k.shown, .max)
    events += turn(k, from: 240, to: 720)
    XCTAssertEqual(k.shown, .max, "the empty bottom 120° never leads to L")
    XCTAssertFalse(shownEvents(events).contains(.low))
    XCTAssertEqual(endStops(events), [1], "MAX is hit once, however far the hand goes on")
    XCTAssertEqual(shownEvents(turn(k, from: 720, to: 719)), [])
    XCTAssertEqual(k.needleAngle, 119, accuracy: 1e-9, "1° back moves the line 1° at once: the overrun was never banked")
    XCTAssertEqual(shownEvents(turn(k, from: 719, to: 686)), [.xhigh], "34° back: XH")
    k.pointerUp(pointerId: 1)

    setUp()
    let down = knob(.max)
    down.pointerDown(at: rim(0), button: .primary, pointerId: 1)
    var back = turn(down, from: 0, to: -600)
    XCTAssertEqual(down.shown, .low)
    back += turn(down, from: -600, to: -566)
    XCTAssertEqual(endStops(back), [-1])
    XCTAssertEqual(down.shown, .medium, "reversed from L: M")
  }

  func testCentreCrossingFreezesTheAngle() {
    let k = knob()
    k.pointerDown(at: TEPoint(20, 0), button: .primary, pointerId: 1)
    XCTAssertEqual(k.dragMode, .rim)
    XCTAssertEqual(k.pointerMove(to: TEPoint(-20, 0), pointerId: 1), [], "straight through the centre: no 180° jump")
    XCTAssertEqual(k.needleAngle, 0, accuracy: 1e-9)
    k.pointerMove(to: rim(-80, r: 20), pointerId: 1)
    XCTAssertEqual(k.needleAngle, 10, accuracy: 1e-6, "the chord already left the dead centre")
    k.pointerMove(to: .zero, pointerId: 1)
    k.pointerMove(to: rim(90, r: 8), pointerId: 1)
    k.pointerMove(to: rim(110, r: 20), pointerId: 1)
    XCTAssertEqual(k.needleAngle, 10, accuracy: 1e-6, "the first sample beyond 10 pt only rebases")
    k.pointerMove(to: rim(120, r: 20), pointerId: 1)
    XCTAssertEqual(k.needleAngle, 20, accuracy: 1e-6)
  }

  // MARK: cap-centre drag

  func testCapCentreDragUsesVerticalTravelOnly() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    XCTAssertEqual(k.dragMode, .capCentre)
    XCTAssertEqual(shownEvents(k.pointerMove(to: TEPoint(30, -26), pointerId: 1)), [.xhigh], "26 pt up with 30 pt sideways: one level")
    XCTAssertEqual(k.shown, .xhigh)

    setUp()
    let a = knob()
    a.pointerDown(at: .zero, button: .primary, pointerId: 1)
    a.pointerMove(to: TEPoint(0, -14.5), pointerId: 1)
    XCTAssertEqual(a.shown, .high)
    a.pointerMove(to: TEPoint(0, -14.56), pointerId: 1)
    XCTAssertEqual(a.shown, .xhigh, "0.56 of 26 pt")
  }

  func testCapCentreEndStopNeedsSixPointTwoFourPastTheStop() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    var events = k.pointerMove(to: TEPoint(0, -52), pointerId: 1)
    XCTAssertEqual(k.shown, .max)
    XCTAssertEqual(endStops(events), [])
    events = k.pointerMove(to: TEPoint(0, -58.2), pointerId: 1)
    XCTAssertEqual(endStops(events), [], "6.2 pt past: not yet")
    events = k.pointerMove(to: TEPoint(0, -58.3), pointerId: 1)
    XCTAssertEqual(endStops(events), [1])
    events = k.pointerMove(to: TEPoint(0, -90), pointerId: 1)
    events += k.pointerMove(to: TEPoint(0, -89), pointerId: 1)
    events += k.pointerMove(to: TEPoint(0, -110), pointerId: 1)
    XCTAssertEqual(endStops(events), [], "pushing on, easing off and pushing again without leaving MAX: no repeat")
    events = k.pointerMove(to: TEPoint(0, -110 + 14.6), pointerId: 1)
    XCTAssertEqual(k.shown, .xhigh, "back one level unlocks the next end stop")
    events += k.pointerMove(to: TEPoint(0, -110 + 14.6 - 14.6 - 6.3), pointerId: 1)
    XCTAssertEqual(endStops(events), [1])
  }

  func testEndStopBouncesThreeDegreesOutAndBackUnlessReduceMotion() {
    let k = knob(.max)
    XCTAssertEqual(endStops(k.scrollNotches(1)), [1])
    advance(k, 65)
    XCTAssertGreaterThan(k.needleAngle, 120)
    XCTAssertLessThanOrEqual(k.needleAngle, 123)
    advance(k, 65)
    XCTAssertEqual(k.needleAngle, 120, accuracy: 1e-9)

    setUp()
    let rm = knob(.max)
    rm.reduceMotion = true
    XCTAssertEqual(endStops(rm.scrollNotches(1)), [1])
    advance(rm, 65)
    XCTAssertEqual(rm.needleAngle, 120)
  }

  // MARK: press, hold, cancel

  func testWholeCapShortPressReturnsToCurrent() {
    let k = knob()
    k.scrollNotches(1)
    XCTAssertEqual(k.shown, .xhigh)
    advance(k, 200)
    k.pointerDown(at: rim(90, r: 30), button: .primary, pointerId: 1)
    XCTAssertTrue(k.capPressed)
    advance(k, 50)
    XCTAssertEqual(k.pointerUp(pointerId: 1), [.shown(.high), .previewEnded], "the ring is the cap: back to current")
    XCTAssertTrue(k.capPressed, "pressed look until 80 ms from press-down")
    advance(k, 30)
    XCTAssertFalse(k.capPressed)

    advance(k, 200)
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    XCTAssertEqual(k.pointerUp(pointerId: 1), [], "already current: press feedback only")
  }

  func testHoldShowsCurrentThenReleaseRestoresTheSamePreview() {
    let k = knob()
    k.scrollNotches(1)
    advance(k, 200)
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    advance(k, 259)
    XCTAssertFalse(k.comparing)
    clock.advance(1)
    XCTAssertEqual(k.poll(), [], "at the deadline itself a drag may still win")
    XCTAssertEqual(k.nextDeadlineMs, 460.0.nextUp)
    clock.set(460.0.nextUp)
    XCTAssertEqual(k.poll(), [.compareStarted, .shown(.high)])
    clock.advance(1)
    XCTAssertEqual(k.pointerMove(to: TEPoint(0, -40), pointerId: 1), [], "the pair is locked while held")
    XCTAssertEqual(k.shown, .high)
    XCTAssertEqual(k.pointerUp(pointerId: 1), [.compareEnded, .shown(.xhigh)])
    XCTAssertTrue(k.previewActive)
  }

  func testDragBeforeTheHoldWinsAndAtTheSameMomentToo() {
    let k = knob()
    k.scrollNotches(1)
    advance(k, 200)
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    advance(k, 200)
    k.pointerMove(to: TEPoint(0, -5), pointerId: 1)
    XCTAssertTrue(k.dragging)
    advance(k, 200)
    XCTAssertFalse(k.comparing, "a drag cancels the hold")
    k.pointerUp(pointerId: 1)

    advance(k, 300)
  }

  /// macrevb-1820-2: a 4 pt crossing at the very A/B deadline is a drag in either event order, and no comparison or
  /// real-level event is ever published for it.
  func testD839_DragAtTheHoldDeadlinePublishesNoComparisonInEitherOrder() {
    for pollFirst in [true, false] {
      setUp()
      let k = knob()
      k.scrollNotches(1)
      advance(k, 200)
      k.pointerDown(at: .zero, button: .primary, pointerId: 1)
      clock.advance(260)
      var events: [TEKnobEvent] = []
      if pollFirst { events += k.poll() }
      events += k.pointerMove(to: TEPoint(0, -5), pointerId: 1)
      if !pollFirst { events += k.poll() }
      XCTAssertFalse(events.contains(.compareStarted), "pollFirst \(pollFirst)")
      XCTAssertFalse(events.contains(.compareEnded), "pollFirst \(pollFirst)")
      XCTAssertFalse(events.contains(.shown(.high)), "pollFirst \(pollFirst)")
      XCTAssertTrue(k.dragging)
      XCTAssertFalse(k.comparing)
      advance(k, 500)
      XCTAssertFalse(k.comparing)
    }
  }

  /// macrevb-1820-1: a clear reverse right after a step (acc already zero) starts over at 36 pt; the gap still holds.
  func testD839_TrackpadReverseAfterAStepStartsAtTheFirstThreshold() {
    let k = knob()
    XCTAssertEqual(shownEvents(k.scrollContinuous(dx: 0, dy: 40, phase: .began)), [.xhigh])
    clock.set(16)
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: 20, phase: .changed), [], "inside the 155 ms gap: dropped")
    clock.set(100)
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: -40, phase: .changed), [], "reverse inside the gap: no step yet")
    clock.set(160)
    XCTAssertEqual(shownEvents(k.scrollContinuous(dx: 0, dy: -36, phase: .changed)), [.high], "36 pt back after the gap: one level")
    clock.set(180)
    XCTAssertEqual(shownEvents(k.scrollContinuous(dx: 0, dy: -100, phase: .changed)), [], "then 112 pt and the gap again")
  }

  func testNoHoldWithoutADifferentPreview() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    advance(k, 1000)
    XCTAssertFalse(k.comparing)
    k.pointerMove(to: TEPoint(0, -30), pointerId: 1)
    XCTAssertTrue(k.dragging, "with no B a long rest can still start a drag")
  }

  func testRealChangeDuringHoldEndsItWithoutReviving() {
    let k = knob()
    k.scrollNotches(1)
    advance(k, 200)
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    advance(k, 300)
    XCTAssertTrue(k.comparing)
    XCTAssertEqual(k.setReal(.medium), [.compareEnded, .shown(.medium), .previewEnded])
    XCTAssertEqual(k.pointerUp(pointerId: 1), [.ignored(.noGesture)])
    XCTAssertEqual(k.shown, .medium, "release does not bring the old B back")
  }

  func testCancelRestoresThePreviewFromBeforeThePress() {
    for source in [TECancelSource.escape, .windowResignedKey, .pointerCancel, .systemSleep] {
      setUp()
      let k = knob()
      k.scrollNotches(1)
      advance(k, 200)
      k.pointerDown(at: .zero, button: .primary, pointerId: 1)
      k.pointerMove(to: TEPoint(0, -30), pointerId: 1)
      XCTAssertEqual(k.shown, .max)
      XCTAssertEqual(k.cancel(source, pointerId: 1), [.shown(.xhigh)], source.rawValue)
      XCTAssertTrue(k.previewActive)
      XCTAssertEqual(k.pointerUp(pointerId: 1), [.ignored(.noGesture)], "\(source.rawValue): no short press after a cancel")
    }
    setUp()
    let plain = knob()
    plain.pointerDown(at: .zero, button: .primary, pointerId: 1)
    plain.pointerMove(to: TEPoint(0, -30), pointerId: 1)
    XCTAssertEqual(plain.cancel(.escape), [.shown(.high), .previewEnded])
  }

  func testGrabbingMidSettleTakesOverFromTheLinesActualAngle() {
    let k = knob()
    k.labelDown(.max, button: .primary, pointerId: 1)
    k.labelUp(pointerId: 1, insideSameLabel: true)
    advance(k, 40)
    let a = k.needleAngle
    XCTAssertGreaterThan(a, 0)
    XCTAssertLessThan(a, 120)
    k.pointerDown(at: rim(90), button: .primary, pointerId: 1)
    advance(k, 100)
    XCTAssertEqual(k.needleAngle, a, accuracy: 1e-9, "the settle stops where the hand caught it")
    XCTAssertEqual(k.shown, .max, "the selected level holds until the next boundary")
  }

  func testRestingBackOnCurrentKeepsTheComparisonFourSeconds() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    k.pointerMove(to: TEPoint(0, -30), pointerId: 1)
    k.pointerMove(to: TEPoint(0, 0), pointerId: 1)
    XCTAssertEqual(k.shown, .high)
    k.pointerUp(pointerId: 1)
    XCTAssertTrue(k.previewActive)
    advance(k, 3999)
    XCTAssertTrue(k.previewActive)
    clock.advance(1)
    XCTAssertEqual(k.poll(), [.previewEnded])
  }

  func testPageArrowReturnArmsTheCurrentPreviewDeadlineOnce() {
    let k = knob()
    k.reconcile(preview: .xhigh)
    XCTAssertEqual(k.shown, .xhigh)
    XCTAssertTrue(k.previewActive)
    advance(k, 200)
    XCTAssertNil(k.nextDeadlineMs)

    k.reconcile(preview: .high)
    let expiry = clock.nowMs + 4000
    XCTAssertEqual(k.shown, .high)
    XCTAssertTrue(k.previewActive)
    advance(k, 3999)
    k.reconcile(preview: .high)
    XCTAssertTrue(k.previewActive)
    XCTAssertEqual(k.nextDeadlineMs, expiry)
    clock.advance(1)
    XCTAssertEqual(k.poll(), [.previewEnded])
    XCTAssertFalse(k.previewActive)
    XCTAssertNil(k.nextDeadlineMs)
  }

  func testCurrentPreviewEchoAndRefreshKeepTheReleaseDeadline() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    k.pointerMove(to: TEPoint(0, 30), pointerId: 1)
    XCTAssertEqual(k.shown, .medium)
    k.pointerMove(to: .zero, pointerId: 1)
    XCTAssertEqual(k.shown, .high)
    clock.advance(500)
    k.pointerUp(pointerId: 1)
    let expiry = clock.nowMs + 4000
    k.reconcile(preview: .high)
    XCTAssertTrue(k.previewActive)
    advance(k, 3999)
    k.reconcile(preview: .high)
    XCTAssertTrue(k.previewActive)
    XCTAssertEqual(k.nextDeadlineMs, expiry)
    clock.advance(1)
    k.reconcile(preview: .high)
    let events = k.poll()
    XCTAssertEqual(events, [.previewEnded])
    XCTAssertEqual(TEKnobInputs.events(for: events, cause: .step), [.knobPreviewExit(.init(partId: "knob"))])
    XCTAssertFalse(k.previewActive)
    k.reconcile(preview: .high)
    XCTAssertFalse(k.previewActive)
    XCTAssertEqual(k.poll(), [])
  }

  func testTurningThroughCurrentAndContinuingCancelsTheOldExpiry() {
    let k = knob()
    k.scrollNotches(-1)
    k.scrollNotches(1)
    k.reconcile(preview: .high)
    advance(k, 3999)
    k.keyDown(.right, isRepeat: false)
    k.keyUp(.right)
    k.reconcile(preview: .xhigh)
    clock.advance(1)
    XCTAssertEqual(k.poll(), [])
    XCTAssertEqual(k.shown, .xhigh)
    XCTAssertTrue(k.previewActive)
    advance(k, 200)
    XCTAssertNil(k.nextDeadlineMs)
  }

  func testCurrentPreviewEndsOnOmissionSubjectResetAndShortPress() {
    let k = knob()
    k.scrollNotches(1)
    k.scrollNotches(-1)
    k.reconcile(preview: nil)
    XCTAssertFalse(k.previewActive)
    k.scrollNotches(1)
    k.scrollNotches(-1)
    k.reconcile(preview: .high)
    k.resetSubject(real: .high, enabled: true)
    XCTAssertFalse(k.previewActive)
    k.scrollNotches(1)
    k.scrollNotches(-1)
    k.reconcile(preview: .high)
    k.pointerDown(at: .zero, button: .primary, pointerId: 1, displayedTier: .high)
    XCTAssertEqual(k.pointerUp(pointerId: 1), [.previewEnded])
    XCTAssertFalse(k.previewActive)
    advance(k, 4000)
    XCTAssertNil(k.nextDeadlineMs)
  }

  func testCancellingAReturnToCurrentRestoresTheStartingState() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    k.pointerMove(to: TEPoint(0, 30), pointerId: 1)
    k.pointerMove(to: .zero, pointerId: 1)
    XCTAssertTrue(k.previewActive)
    XCTAssertEqual(k.cancel(.pointerCancel, pointerId: 1), [.previewEnded])
    k.reconcile(preview: nil)
    XCTAssertFalse(k.previewActive)
    advance(k, 4000)
    XCTAssertNil(k.nextDeadlineMs)
  }

  // MARK: labels

  func testLabelJumpsOnReleaseInOneMove() {
    let k = knob()
    k.labelDown(.max, button: .primary, pointerId: 1)
    XCTAssertEqual(k.shown, .high, "nothing on press")
    XCTAssertEqual(k.labelUp(pointerId: 1, insideSameLabel: true), [.shown(.max), .haptic(.detent)], "one result, no lamp per level")
    advance(k, 58)
    XCTAssertGreaterThan(k.needleAngle, 0)
    advance(k, 58)
    XCTAssertEqual(k.needleAngle, 120, accuracy: 1e-9)
    k.labelDown(.max, button: .primary, pointerId: 1)
    XCTAssertEqual(k.labelUp(pointerId: 1, insideSameLabel: true), [], "the selected white lamp stays")
    k.labelDown(.low, button: .primary, pointerId: 1)
    XCTAssertEqual(k.labelUp(pointerId: 1, insideSameLabel: false), [], "released elsewhere: nothing")
    k.labelDown(.high, button: .primary, pointerId: 1)
    XCTAssertEqual(k.labelUp(pointerId: 1, insideSameLabel: true), [.shown(.high), .previewEnded], "the orange lamp returns to current")
    XCTAssertEqual(k.labelDown(.low, button: .secondary, pointerId: 1), [.ignored(.notPrimaryButton)])
  }

  // MARK: wheel and trackpad

  func testNotchedWheelOneNotchOneLevelFinalOnly() {
    let k = knob()
    XCTAssertEqual(k.scrollNotches(2), [.shown(.max), .haptic(.detent)], "two notches in one event: two levels, one result")
    XCTAssertEqual(endStops(k.scrollNotches(1)), [1])
    XCTAssertEqual(endStops(k.scrollNotches(1)), [], "held against the stop: no repeat")
    advance(k, 151)
    XCTAssertEqual(endStops(k.scrollNotches(1)), [1], "a new wheel gesture may hit it again")
    XCTAssertEqual(shownEvents(k.scrollNotches(-1)), [.xhigh])
  }

  func testTrackpadThirtySixThenOneTwelveAtLeast155MsApart() {
    let k = knob()
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: 20, phase: .began), [])
    clock.set(16)
    XCTAssertEqual(shownEvents(k.scrollContinuous(dx: 0, dy: 20, phase: .changed)), [.xhigh], "first level after 36 pt")
    clock.set(32)
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: 50, phase: .changed), [], "inside 155 ms: dropped, not banked")
    clock.set(180)
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: 60, phase: .changed), [])
    clock.set(196)
    XCTAssertEqual(shownEvents(k.scrollContinuous(dx: 0, dy: 60, phase: .changed)), [.max], "then every 112 pt")
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: 300, phase: .momentum), [.ignored(.momentum)])
    clock.set(400)
    XCTAssertEqual(k.scrollContinuous(dx: 50, dy: -10, phase: .changed), [.ignored(.notVertical)])
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: -1.5, phase: .changed), [], "noise under 2 pt")
    clock.set(560)
    XCTAssertEqual(shownEvents(k.scrollContinuous(dx: 0, dy: -40, phase: .changed)), [.xhigh], "after 150 ms idle the first threshold is 36 again")
    clock.set(800)
    k.scrollContinuous(dx: 0, dy: -30, phase: .changed)
    k.scrollContinuous(dx: 0, dy: 0, phase: .ended)
    clock.set(810)
    XCTAssertEqual(shownEvents(k.scrollContinuous(dx: 0, dy: -10, phase: .changed)), [], "the end of a gesture clears the remainder")
  }

  func testOtherDevicesAreIgnoredWhileDraggingOrComparing() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    k.pointerMove(to: TEPoint(0, -30), pointerId: 1)
    XCTAssertEqual(k.scrollNotches(-1), [.ignored(.busy)])
    XCTAssertEqual(k.keyDown(.left, isRepeat: false).events, [.ignored(.busy)])
    XCTAssertEqual(k.shown, .xhigh)
  }

  // MARK: keyboard

  func testKeyboardStepsAtMostEightLevelsASecondAndStopsOnce() {
    let k = knob()
    XCTAssertEqual(shownEvents(k.keyDown(.right, isRepeat: false).events), [.xhigh], "the first press is immediate")
    clock.set(50)
    XCTAssertEqual(k.keyDown(.right, isRepeat: true).events, [.ignored(.keyRepeat)])
    clock.set(125)
    XCTAssertEqual(shownEvents(k.keyDown(.right, isRepeat: true).events), [.max])
    clock.set(250)
    XCTAssertEqual(endStops(k.keyDown(.right, isRepeat: true).events), [1])
    clock.set(375)
    XCTAssertEqual(k.keyDown(.right, isRepeat: true).events, [], "held at the end: one feedback")
    k.keyUp(.right)
    clock.set(500)
    XCTAssertEqual(endStops(k.keyDown(.up, isRepeat: false).events), [1])
    XCTAssertEqual(shownEvents(k.keyDown(.home, isRepeat: false).events), [.low], "Home straight to L")
    XCTAssertEqual(shownEvents(k.keyDown(.end, isRepeat: false).events), [.max])
    let esc = k.keyDown(.escape, isRepeat: false)
    XCTAssertTrue(esc.handled)
    XCTAssertEqual(esc.events, [.shown(.high), .previewEnded], "Esc with no gesture leaves the preview")
    XCTAssertFalse(k.keyDown(.escape, isRepeat: false).handled, "nothing to leave: Esc routes on")
    XCTAssertFalse(k.keyDown(.enter, isRepeat: false).handled, "Enter keeps the page's own action")
  }

  func testSpaceShortReturnsHeldCompares() {
    let k = knob()
    k.keyDown(.right, isRepeat: false)
    k.keyUp(.right)
    advance(k, 200)
    k.keyDown(.space, isRepeat: false)
    advance(k, 100)
    XCTAssertEqual(k.keyUp(.space).events, [.shown(.high), .previewEnded])

    k.keyDown(.right, isRepeat: false)
    k.keyUp(.right)
    advance(k, 200)
    k.keyDown(.space, isRepeat: false)
    XCTAssertEqual(k.keyDown(.space, isRepeat: true).events, [.ignored(.keyRepeat)])
    clock.advance(260)
    XCTAssertEqual(k.poll(), [])
    clock.advance(1)
    XCTAssertEqual(k.poll(), [.compareStarted, .shown(.high)])
    XCTAssertEqual(k.keyUp(.space).events, [.compareEnded, .shown(.xhigh)])
  }

  // MARK: never writes

  func testD679_TheKnobNeverChangesTheRealLevel() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    k.pointerMove(to: TEPoint(0, -60), pointerId: 1)
    k.pointerUp(pointerId: 1)
    k.scrollNotches(-3)
    k.keyDown(.end, isRepeat: false)
    k.labelDown(.low, button: .primary, pointerId: 1)
    k.labelUp(pointerId: 1, insideSameLabel: true)
    XCTAssertEqual(k.shown, .low)
    XCTAssertEqual(k.real, .high, "every input only changes the comparison")
    k.setReal(.medium)
    XCTAssertEqual(k.real, .medium)
    XCTAssertEqual(k.shown, .medium)
  }

  // MARK: lock and haptics

  func testLockedKnobTakesNoInput() {
    let k = knob(enabled: false)
    XCTAssertEqual(k.pointerDown(at: .zero, button: .primary, pointerId: 1), [.ignored(.locked)])
    XCTAssertFalse(k.capPressed)
    XCTAssertEqual(k.scrollNotches(1), [.ignored(.locked)])
    XCTAssertEqual(k.scrollContinuous(dx: 0, dy: 50, phase: .changed), [.ignored(.locked)])
    XCTAssertFalse(k.keyDown(.right, isRepeat: false).handled)
    XCTAssertEqual(k.labelDown(.max, button: .primary, pointerId: 1), [.ignored(.locked)])
    XCTAssertEqual(k.shown, .high)
  }

  func testLockingMidDragEndsTheGesture() {
    let k = knob()
    k.pointerDown(at: .zero, button: .primary, pointerId: 1)
    k.pointerMove(to: TEPoint(0, -30), pointerId: 1)
    XCTAssertEqual(k.setEnabled(false), [.shown(.high), .previewEnded])
    XCTAssertFalse(k.dragging)
    XCTAssertEqual(k.pointerUp(pointerId: 1), [.ignored(.noGesture)])
  }

  func testHapticsMergeWithinEightyMilliseconds() {
    let k = knob()
    XCTAssertTrue(k.scrollNotches(1).contains(.haptic(.detent)))
    clock.set(50)
    XCTAssertFalse(k.scrollNotches(-1).contains(.haptic(.detent)))
    clock.set(80)
    XCTAssertTrue(k.scrollNotches(1).contains(.haptic(.detent)))
    clock.set(100)
    let stop = k.scrollNotches(5)
    XCTAssertEqual(endStops(stop), [1])
    XCTAssertFalse(stop.contains(.haptic(.endStop)), "an end stop within 80 ms of a detent gives one haptic in all")
  }

  func testOtherButtonsAndPointsOutsideAreIgnored() {
    let k = knob()
    XCTAssertEqual(k.pointerDown(at: .zero, button: .secondary, pointerId: 1), [.ignored(.notPrimaryButton)])
    XCTAssertEqual(k.pointerDown(at: TEPoint(40, 0), button: .primary, pointerId: 1), [.ignored(.outside)])
    XCTAssertFalse(k.capPressed)
  }

  // MARK: screen reader

  func testScreenReaderSpeaksOnlyLevelChangesFromTheStringTable() {
    let k = knob()
    XCTAssertEqual(TEControlStrings.knobLabel(.zh), TEControlStrings.table["knob.label"]?.zh)
    XCTAssertEqual(TEControlStrings.knobValue(shown: .high, real: .high, enabled: true, .en), "Current H")
    XCTAssertEqual(TEControlStrings.knobValue(shown: .xhigh, real: .high, enabled: true, .zh), "预演 XH，当前 H")
    XCTAssertEqual(TEControlStrings.knobValue(shown: .high, real: .high, enabled: false, .zh), "同意读取后才显示")
    let events = k.scrollNotches(1)
    XCTAssertEqual(events.compactMap { TEControlStrings.announcement(for: $0, knob: k, .en) }, ["Preview XH, current H"])
    for level in TEEffortLevel.allCases { XCTAssertNotNil(TEControlStrings.table["level." + level.code]) }
    for i in 0..<3 { XCTAssertNotNil(TEControlStrings.table["lever.\(i)"]) }
  }
}
