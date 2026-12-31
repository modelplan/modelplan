// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
@testable import ModelPlanTEShell
import XCTest

final class TEShellAnimatorTests: XCTestCase {
  func testUsageStrokeHasOneHeightForProjectionAndBothShadows() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    let id = TEKeyTravel.pilot
    func press(_ down: Bool) {
      animator.setControls(pressed: down ? [id: .light] : [:], knobAngle: nil, leverPosition: nil, focus: nil)
    }
    press(true)
    XCTAssertNil(animator.nextFrame(), "the initial sample is still at rest")
    XCTAssertTrue(animator.isAnimating)
    clock.advance(29)
    let half = try XCTUnwrap(animator.nextFrame()?.pressDepth[id])
    XCTAssertEqual(half, 0.5)
    XCTAssertEqual(TEKeyTravel.pose(half).cast, 0.3, accuracy: 0.00001)
    XCTAssertEqual(TEKeyTravel.pose(half).wall, 0)
    clock.advance(29)
    XCTAssertEqual(animator.nextFrame()?.pressDepth[id], 1)
    XCTAssertFalse(animator.isAnimating)
    let stop = TEKeyTravel.pose(1)
    XCTAssertEqual(stop.cast, 0)
    XCTAssertEqual(stop.wall, 1)
    XCTAssertEqual(76 * Double(1 - stop.scale), 76 * 3.5 / (400 * 76 / 15 + 1), accuracy: 0.00001)
    press(false)
    clock.advance(25)
    XCTAssertEqual(try XCTUnwrap(animator.nextFrame()?.pressDepth[id]), 0.3247183, accuracy: 0.000001)
    press(true)
    XCTAssertNil(animator.nextFrame(), "a second press starts at the current height")
    animator.reduceMotion = true
    XCTAssertEqual(animator.nextFrame()?.pressDepth[id], 1)
    press(false)
    XCTAssertEqual(animator.nextFrame(), .rest)
    XCTAssertFalse(animator.isAnimating)
    XCTAssertNil(animator.nextFrame())
  }

  func testModelsPresentationSurvivesHardwareFrameRoundTrip() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    func apply(_ lamp: String) throws -> TEShellAnimator.Frame {
      let json = """
        {"context":"deck-1","viewRevision":3,"lamps":[\(lamp),
          {"partId":"key-sub-1-lamp","state":"white","breathing":false}],
          "disabled":[],"a11ySummary":""}
        """
      let frame = try JSONDecoder().decode(HardwareFrame.self, from: Data(json.utf8))
      let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(frame)) as? NSDictionary
      XCTAssertEqual(encoded, try JSONSerialization.jsonObject(with: Data(json.utf8)) as? NSDictionary)
      animator.setHardwareLamps(frame.lamps, disabled: [])
      return try XCTUnwrap(animator.nextFrame())
    }
    let flat = #"{"partId":"key-page-models-lamp","state":"orange"}"#
    let steady = #"{"partId":"key-page-models-lamp","state":"orange","breathing":false}"#
    let off = #"{"partId":"key-page-models-lamp","state":"off"}"#
    XCTAssertEqual(try apply(flat).modelsLower, 0)
    XCTAssertTrue(animator.isBreathing)
    clock.advance(600)
    XCTAssertEqual(try apply(steady).modelsLower, 1)
    XCTAssertFalse(animator.isBreathing)
    XCTAssertEqual(try apply(flat).modelsLower, 0)
    XCTAssertFalse(animator.isBreathing)
    XCTAssertEqual(try apply(steady).modelsLower, 1)
    XCTAssertEqual(try apply(off).modelsLower, 1)
    clock.advance(160)
    XCTAssertEqual(animator.nextFrame()?.modelsLower, 0)
  }

  func testModelsBreathIsContinuousAtDisplayCadenceForThreeCycles() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    let id = "key-page-models-lamp"
    let lamps = [HardwareLamp(partId: id, state: .orange)]
    var previous = 0.0
    for tick in 0...432 {
      // Repeated snapshots must leave the phase alone.
      animator.setHardwareLamps(lamps, disabled: [])
      let frame = try XCTUnwrap(animator.nextFrame())
      let expected = 0.55 * (1 - cos(2 * .pi * Double(tick) / 144)) / 2
      XCTAssertEqual(frame.lamps[id]?.core, .orange)
      XCTAssertEqual(frame.modelsLower, expected, accuracy: 1e-9)
      XCTAssertLessThanOrEqual(abs(frame.modelsLower - previous), 0.55 * sin(.pi / 144) + 1e-9)
      XCTAssertEqual(animator.isBreathing, tick < 432)
      previous = frame.modelsLower
      clock.set(Double(tick + 1) * 1000 / 60)
    }
    XCTAssertNil(animator.nextFrame())
    XCTAssertFalse(animator.isAnimating)
  }

  func testModelsExitStartsAtCurrentLevelAndReentryStartsAtZero() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    let id = "key-page-models-lamp"
    animator.setLamps([id: .orange])
    clock.advance(600)
    let before = try XCTUnwrap(animator.nextFrame())
    XCTAssertEqual(before.modelsLower, 0.275, accuracy: 1e-9)
    animator.setLamps(["key-page-usage-lamp": .orange])
    let exit = try XCTUnwrap(animator.nextFrame())
    XCTAssertEqual(exit.modelsLower, before.modelsLower)
    XCTAssertFalse(animator.isBreathing)
    XCTAssertTrue(animator.isAnimating)
    clock.advance(80)
    let fading = try XCTUnwrap(animator.nextFrame()).modelsLower
    XCTAssertGreaterThan(fading, 0)
    XCTAssertLessThan(fading, before.modelsLower)
    clock.advance(80)
    XCTAssertEqual(animator.nextFrame()?.modelsLower, 0)
    XCTAssertFalse(animator.isAnimating)
    animator.setLamps([id: .orange])
    XCTAssertEqual(animator.nextFrame()?.modelsLower, 0)
    XCTAssertTrue(animator.isBreathing)
  }

  func testModelsReduceMotionAndOpening3DStopBreathing() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    let lamps = ["key-page-models-lamp": TEShellAnimator.LampColor.orange]
    animator.setLamps(lamps)
    clock.advance(1200)
    XCTAssertEqual(try XCTUnwrap(animator.nextFrame()).modelsLower, 0.55, accuracy: 1e-9)
    animator.reduceMotion = true
    XCTAssertEqual(animator.nextFrame()?.modelsLower, 0)
    XCTAssertFalse(animator.isBreathing)
    animator.setLamps([:])
    animator.setLamps(lamps)
    XCTAssertFalse(animator.isBreathing)
    animator.reduceMotion = false
    animator.setLamps(lamps, models3D: true)
    XCTAssertEqual(animator.nextFrame()?.modelsLower, 1)
    XCTAssertFalse(animator.isBreathing)
    animator.setLamps(lamps)
    let lastDrawn = try XCTUnwrap(animator.nextFrame())
    animator.setLamps([:])
    animator.setLamps(lamps)
    clock.advance(1200)
    XCTAssertNil(animator.nextFrame(), "Reentry leaves the last drawn frame intact")
    XCTAssertEqual(lastDrawn.modelsLower, 0)
    XCTAssertFalse(animator.isBreathing)
  }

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
