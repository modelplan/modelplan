// SPDX-License-Identifier: MIT
import ModelPlanShellInterface
import ModelPlanTEShell
import XCTest

final class TEShellAnimatorTests: XCTestCase {
  func testOrangeCoreSwitchesImmediatelyWhileThePreviousGlowFades() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    XCTAssertNil(animator.nextFrame()?.lamps)

    animator.setLamps(["all": .orange])
    let first = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertEqual(first["all"]?.core, .orange)
    XCTAssertEqual(first["all"]?.glowOpacity, 0)
    clock.advance(40)
    let lit = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertEqual(lit["all"]?.glowOpacity, 1)

    animator.setLamps(["sub-1": .orange])
    let switched = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertNil(switched["all"]?.core)
    XCTAssertEqual(switched["all"]?.glowColor, .orange)
    XCTAssertEqual(switched["all"]?.glowOpacity, 1)
    XCTAssertEqual(switched.filter { $0.value.core == .orange }.map(\.key), ["sub-1"])

    clock.advance(20)
    let rising = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertEqual(try XCTUnwrap(rising["sub-1"]?.glowOpacity), 0.5, accuracy: 0.0001)
    let outgoing = try XCTUnwrap(rising["all"]?.glowOpacity)
    XCTAssertGreaterThan(outgoing, 0)
    XCTAssertLessThan(outgoing, 1)

    animator.setLamps(["sub-2": .orange])
    let switchedAgain = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertEqual(switchedAgain.filter { $0.value.core == .orange }.map(\.key), ["sub-2"])
    XCTAssertEqual(switchedAgain["sub-1"]?.glowOpacity, 0.5)
    clock.advance(80)
    let finishing = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertGreaterThan(try XCTUnwrap(finishing["sub-1"]?.glowOpacity), 0)
    clock.advance(80)
    let settled = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertEqual(Set(settled.keys), ["sub-2"])
    XCTAssertEqual(settled["sub-2"]?.glowOpacity, 1)

    animator.setLamps(["sub-2": .orange])
    for _ in 0..<60 {
      clock.advance(1000.0 / 60)
      XCTAssertNil(animator.nextFrame()?.lamps)
    }
  }

  func testReduceMotionSettlesBothGlowAndCoreImmediately() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.setLamps(["all": .orange])
    _ = animator.nextFrame()?.lamps
    clock.advance(20)
    animator.reduceMotion = true
    let settled = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertEqual(settled["all"]?.glowOpacity, 1)
    animator.setLamps(["sub-1": .white])
    let switched = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertNil(switched["all"])
    XCTAssertEqual(switched["sub-1"]?.core, .white)
    XCTAssertEqual(switched["sub-1"]?.glowOpacity, 1)
    clock.advance(160)
    XCTAssertNil(animator.nextFrame()?.lamps)
  }

  func testRunningLampBreathesOnTheSharedFourSecondCycle() throws {
    let clock = TEManualClock()
    var wall = 400.0
    let animator = TEShellAnimator(clock: clock, wallSeconds: { wall })
    let lamps = [HardwareLamp(partId: "key-sub-1-lamp", state: .white, breathing: true),
                 HardwareLamp(partId: "key-sub-2-lamp", state: .white)]
    animator.setHardwareLamps(lamps, disabled: [])
    clock.advance(200)
    XCTAssertTrue(animator.isBreathing)
    XCTAssertEqual(try XCTUnwrap(animator.nextFrame()?.lamps["key-sub-1-lamp"]?.opacity), 1, accuracy: 0.0001)
    wall = 402.4
    let low = try XCTUnwrap(animator.nextFrame()?.lamps)
    XCTAssertEqual(try XCTUnwrap(low["key-sub-1-lamp"]?.opacity), 0.35, accuracy: 0.0001)
    XCTAssertEqual(low["key-sub-2-lamp"]?.opacity, 1)
    wall = 400.6
    XCTAssertEqual(try XCTUnwrap(animator.nextFrame()?.lamps["key-sub-1-lamp"]?.opacity), 0.9219, accuracy: 0.0001)
    animator.reduceMotion = true
    XCTAssertFalse(animator.isBreathing)
    XCTAssertEqual(animator.nextFrame()?.lamps["key-sub-1-lamp"]?.opacity, 1)
    animator.reduceMotion = false
    animator.setHardwareLamps([HardwareLamp(partId: "key-sub-1-lamp", state: .white, breathing: false)], disabled: [])
    XCTAssertFalse(animator.isBreathing)
  }
}
