// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import ModelPlanTEShell

/// #4273: the knob sinks and rises as the launch button. The times and shares are the approved ones.
final class TELaunchMotionTests: XCTestCase {
  private typealias Motion = TELaunchMotion

  private func turning(at t: Double = 0, ready: Double? = 0, reduced: Bool = false) -> Motion {
    var state = Motion()
    state.setReady(since: ready)
    return state.reversed(at: t, reduced: reduced)
  }

  func testTheApprovedTimesAndShares() {
    XCTAssertEqual(Motion.Tune.there.total, 420)
    XCTAssertEqual(Motion.Tune.back.total, 320)
    XCTAssertEqual([Motion.Tune.there.down, Motion.Tune.there.hold, Motion.Tune.there.up], [170, 30, 220])
    XCTAssertEqual([Motion.Tune.back.down, Motion.Tune.back.hold, Motion.Tune.back.up], [120, 20, 180])
    let there = turning()
    for (ms, sunk) in [(50.0, 0.18), (100, 0.65), (150, 0.97)] {
      XCTAssertEqual(2 * there.turn(at: ms), sunk, accuracy: 0.005, "\(ms) ms down")
    }
    for ms in [170.0, 185, 200] { XCTAssertEqual(there.turn(at: ms), 0.5, "\(ms) ms on the seat") }
    for (ms, risen) in [(250.0, 0.18), (300, 0.60), (350, 0.88)] {
      XCTAssertEqual(2 * there.turn(at: ms) - 1, risen, accuracy: 0.005, "\(ms) ms up")
    }
    XCTAssertEqual(there.turn(at: 0), 0)
    XCTAssertEqual(there.turn(at: 420), 1)
  }

  func testTheFacesAndTheSmallDisplayChangeTogetherOnTheSeat() {
    let there = turning()
    for (ms, button) in [(184.0, false), (186, true)] {
      let frame = there.frame(.silver, at: ms, reduced: false)
      XCTAssertEqual(frame.turn, 0.5)
      XCTAssertEqual(frame.button, button)
      XCTAssertEqual(frame.display, button ? .waiting : .normal)
      XCTAssertEqual(frame.arcs, 0, "the light comes with the rise")
    }
    XCTAssertEqual(there.frame(.silver, at: 35, reduced: false).print, 0.5)
    XCTAssertEqual(there.frame(.silver, at: 70, reduced: false).print, 0)
    let back = there.reversed(at: 1000, reduced: false)
    XCTAssertTrue(back.frame(.silver, at: 1129, reduced: false).button)
    let knob = back.frame(.silver, at: 1131, reduced: false)
    XCTAssertFalse(knob.button)
    XCTAssertEqual(knob.display, .normal)
    XCTAssertEqual(back.frame(.silver, at: 1230, reduced: false).print, 0)
    XCTAssertEqual(back.frame(.silver, at: 1320, reduced: false).print, 1)
    XCTAssertTrue(back.isResting(at: 1320, reduced: false))
    XCTAssertFalse(back.isResting(at: 1319, reduced: false))
  }

  func testAReversalContinuesFromThePresentDepthPrintAndLight() {
    for finish in Motion.Finish.allCases {
      for first in stride(from: 0.0, through: 440, by: 5) {
        let there = turning()
        let before = there.frame(finish, at: first, reduced: false)
        let back = there.reversed(at: first, reduced: false)
        let after = back.frame(finish, at: first, reduced: false)
        XCTAssertEqual(after.turn, before.turn, accuracy: 1e-9, "\(first) ms")
        XCTAssertEqual(after.button, before.button, "\(first) ms")
        XCTAssertEqual(after.print, before.print, accuracy: 1e-9, "\(first) ms")
        XCTAssertEqual(after.arcs, before.arcs, accuracy: 1e-9, "\(first) ms")
        for second in stride(from: 0.0, through: 330, by: 15) {
          let t = first + second
          let old = back.frame(finish, at: t, reduced: false)
          let new = back.reversed(at: t, reduced: false).frame(finish, at: t, reduced: false)
          XCTAssertEqual(new.turn, old.turn, accuracy: 1e-9, "\(first) + \(second) ms")
          XCTAssertEqual(new.button, old.button, "\(first) + \(second) ms")
          XCTAssertEqual(new.print, old.print, accuracy: 1e-9, "\(first) + \(second) ms")
          // Turned round twice in the same moment, the standing button starts its breath again.
          if second > 0 || first < 420 { XCTAssertEqual(new.arcs, old.arcs, accuracy: 1e-9, "\(first) + \(second) ms") }
        }
      }
    }
  }

  func testAPressDuringTheRiseWaitsUntilTheButtonStands() {
    let pressed = turning().capPressed(at: 300)
    XCTAssertNil(pressed.settled(at: 419).pressedAt)
    XCTAssertEqual(pressed.settled(at: 700).pressedAt, 420, "it counts at the end of the rise, also when seen later")
    XCTAssertEqual(pressed.frame(.black, at: 420, reduced: false).display, .waiting)
    // Models takes the press back with the button.
    XCTAssertNil(pressed.reversed(at: 350, reduced: false).settled(at: 5000).pressedAt)
  }

  func testAPressOfTheStandingButtonCountsAtOnceAndLeavesItReady() {
    let still = turning()
    var pressed = still.capPressed(at: 900)
    XCTAssertEqual(pressed.pressedAt, 900)
    XCTAssertTrue(pressed.takePress())
    XCTAssertFalse(pressed.takePress(), "one press is reported once")
    XCTAssertEqual(pressed.capPressed(at: 950).pressedAt, 950)
    // No countdown exists yet: a press starts none and says nothing of a cancel.
    for reduced in [false, true] {
      for ms in [900.0, 1900, 2900, 4300] {
        XCTAssertEqual(pressed.frame(.silver, at: ms, reduced: reduced), still.frame(.silver, at: ms, reduced: reduced), "\(ms) ms")
        XCTAssertEqual(pressed.frame(.silver, at: ms, reduced: reduced).display, .waiting)
      }
    }
    XCTAssertTrue(pressed.isBreathing(at: 900, reduced: false))
    XCTAssertNil(Motion().capPressed(at: 10).pressedAt, "the knob is no button")
  }

  func testALatePictureStandsDarkThenLightsWithinItsOwnTime() {
    var state = turning(ready: nil)
    XCTAssertEqual(state.frame(.silver, at: 420, reduced: false).display, .preparing)
    XCTAssertEqual(state.frame(.silver, at: 700, reduced: false).arcs, 0)
    var ignored = state.capPressed(at: 700)
    ignored.setReady(since: 800)
    XCTAssertNil(ignored.settled(at: 900).pressedAt, "the dark button does nothing")
    state = state.capPressed(at: 100)
    XCTAssertNil(state.settled(at: 799).pressedAt)
    state.setReady(since: 800)
    XCTAssertEqual(state.settled(at: 800).pressedAt, 800, "the kept press counts when the picture is there")

    var quiet = turning(ready: nil)
    quiet.setReady(since: 800)
    XCTAssertEqual(quiet.frame(.silver, at: 800, reduced: false).display, .waiting)
    XCTAssertEqual(quiet.frame(.silver, at: 860, reduced: false).arcs, 0.44, accuracy: 1e-9)
    XCTAssertEqual(quiet.frame(.silver, at: 920, reduced: false).arcs, 0.88, accuracy: 1e-9)
    XCTAssertTrue(quiet.isMoving(at: 900, reduced: false))
    XCTAssertFalse(quiet.isMoving(at: 920, reduced: false))
  }

  func testTheArcsBreatheBetweenTheLevelsOfTheFinish() {
    for (finish, low, high) in [(Motion.Finish.silver, 0.53, 0.88), (.black, 0.46, 0.79)] {
      XCTAssertEqual(Motion.breath(finish, 0), high)
      XCTAssertEqual(Motion.breath(finish, 2400), low, accuracy: 1e-9)
      XCTAssertEqual(Motion.breath(finish, 4000), high, accuracy: 1e-9)
      XCTAssertEqual(turning().frame(finish, at: 420, reduced: false).arcs, high, accuracy: 1e-9)
    }
  }

  func testReduceMotionFadesOneFaceOutAndTheOtherInWithoutTravel() {
    let there = turning(reduced: true)
    func frame(_ t: Double) -> Motion.Frame { there.frame(.silver, at: t, reduced: true) }
    XCTAssertEqual(frame(0).fade, 1)
    XCTAssertEqual(frame(30).fade, 0.5)
    XCTAssertFalse(frame(59).button)
    XCTAssertTrue(frame(60).button)
    XCTAssertEqual(frame(60).fade, 0)
    XCTAssertEqual(try XCTUnwrap(frame(105).fade), 0.5, accuracy: 1e-9)
    XCTAssertEqual(frame(150).fade, 1)
    for ms in stride(from: 0.0, through: 200, by: 10) { XCTAssertEqual(frame(ms).turn, frame(ms).button ? 1 : 0) }
    XCTAssertFalse(there.isMoving(at: 150, reduced: true))
    XCTAssertFalse(there.isBreathing(at: 150, reduced: true))
    for ms in stride(from: 0.0, through: 160, by: 5) {
      let before = frame(ms), after = there.reversed(at: ms, reduced: true).frame(.silver, at: ms, reduced: true)
      XCTAssertEqual(try XCTUnwrap(after.fade), try XCTUnwrap(before.fade), accuracy: 1e-9, "\(ms) ms")
      if before.fade != 0 { XCTAssertEqual(after.button, before.button, "\(ms) ms") }
    }
  }

  // MARK: the animator, with its own clock

  func testTheAnimatorReturnsToTheFrameOfTheRestingKnob() throws {
    let clock = TEManualClock(startMs: 5000)
    let animator = TEShellAnimator(clock: clock)
    XCTAssertNil(animator.nextFrame(), "nothing to draw but the resting knob")
    animator.setLaunchReady(true)
    animator.setLaunchButton(true)
    clock.advance(100)
    XCTAssertEqual(try XCTUnwrap(animator.nextFrame()?.launch).turn, 0.324, accuracy: 0.003)
    XCTAssertTrue(animator.isLaunchMoving)
    XCTAssertFalse(animator.isBreathing && !animator.isAnimating)
    clock.advance(320)
    XCTAssertEqual(animator.nextFrame()?.launch?.turn, 1)
    XCTAssertFalse(animator.isLaunchMoving)
    XCTAssertTrue(animator.isBreathing)
    animator.setLaunchButton(false)
    clock.advance(319)
    XCTAssertNotNil(animator.nextFrame()?.launch)
    clock.advance(1)
    XCTAssertEqual(animator.nextFrame(), .rest)
    XCTAssertFalse(animator.isAnimating)
    XCTAssertFalse(animator.isBreathing)
    XCTAssertNil(animator.nextFrame())
  }

  func testTheAnimatorReportsEveryCountedPressOnce() {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.setLaunchReady(true)
    animator.pressLaunch()
    XCTAssertFalse(animator.takeLaunch(), "the knob is no button")
    animator.setLaunchButton(true)
    clock.advance(200)
    animator.pressLaunch()
    _ = animator.nextFrame()
    XCTAssertFalse(animator.takeLaunch())
    clock.advance(220)
    _ = animator.nextFrame()
    XCTAssertTrue(animator.takeLaunch())
    XCTAssertFalse(animator.takeLaunch())
    animator.setLaunchButton(false, animated: false)
    XCTAssertNil(animator.nextFrame()?.launch)
    animator.setLaunchButton(true, animated: false)
    XCTAssertEqual(animator.nextFrame()?.launch?.turn, 1)
    XCTAssertFalse(animator.takeLaunch())
    animator.pressLaunch()
    XCTAssertTrue(animator.takeLaunch())
  }

  func testANewViewWithTheSameFaceDropsThePressAndTheChangeOfTheOldOne() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.setLaunchReady(true)
    animator.setLaunchButton(true)
    clock.advance(300)
    animator.pressLaunch()
    animator.setLaunchButton(true, animated: false)
    XCTAssertEqual(animator.nextFrame()?.launch?.turn, 1, "the new view shows its face at once")
    XCTAssertFalse(animator.isLaunchMoving)
    clock.advance(1000)
    _ = animator.nextFrame()
    XCTAssertFalse(animator.takeLaunch(), "the press belonged to the old view")

    // The button stands and waits for its picture: nothing moves, but a kept press is still the old view's.
    animator.setLaunchButton(false, animated: false)
    animator.setLaunchReady(false)
    animator.setLaunchButton(true)
    clock.advance(300)
    animator.pressLaunch()
    clock.advance(700)
    _ = animator.nextFrame()
    animator.setLaunchButton(true, animated: false)
    animator.setLaunchReady(true)
    _ = animator.nextFrame()
    XCTAssertFalse(animator.takeLaunch())

    // Without a change or a press the breath goes on.
    clock.advance(1500)
    let arcs = try XCTUnwrap(animator.nextFrame()?.launch).arcs
    animator.setLaunchButton(true, animated: false)
    clock.advance(1)
    XCTAssertEqual(try XCTUnwrap(animator.nextFrame()?.launch).arcs, arcs, accuracy: 0.01)
  }

  func testAReversalInsideTheAnimatorHasNoJump() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.setLaunchReady(true)
    animator.setLaunchButton(true)
    clock.advance(260)
    let before = try XCTUnwrap(animator.nextFrame()?.launch)
    animator.setLaunchButton(false)
    let same = animator.nextFrame()?.launch ?? before
    XCTAssertEqual(same.turn, before.turn, accuracy: 1e-9)
    XCTAssertEqual(same.arcs, before.arcs, accuracy: 1e-9)
    XCTAssertEqual(same.button, before.button)
    clock.advance(1)
    let after = try XCTUnwrap(animator.nextFrame()?.launch)
    XCTAssertEqual(after.turn, before.turn, accuracy: 0.01)
  }
}
