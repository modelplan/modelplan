// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanTEShell

private final class FakeHaptics: TEHapticPerforming {
  var performed: [TEHapticKind] = []
  func perform(_ kind: TEHapticKind) { performed.append(kind) }
}

private final class FakeSound: TESoundPlaying {
  var bundled = true
  var latencyMs = 0.0
  var played: [TESoundCue] = []
  func startLatencyMs(for cue: TESoundCue) -> Double? { bundled ? latencyMs : nil }
  func play(_ cue: TESoundCue) { played.append(cue) }
}

/// P2-25 feedback layer (merged spec 二·7 and 二·8): injected clock, fake haptic manager and fake player.
final class TEFeedbackTests: XCTestCase {
  private var clock: TEManualClock!
  private var haptics: FakeHaptics!
  private var sound: FakeSound!
  private var center: TEFeedbackCenter!

  override func setUp() {
    clock = TEManualClock()
    haptics = FakeHaptics()
    sound = FakeSound()
    center = TEFeedbackCenter(haptics: haptics, sound: sound, clock: clock)
  }

  func testDefaultsComeFromTheParameterTable() {
    XCTAssertEqual(TEFeedbackParameters().hapticCoalesceMs, 80)
    XCTAssertEqual(TEFeedbackParameters().pressSamples, 3)
    XCTAssertEqual(TEFeedbackParameters().releaseConflictMs, 30)
    XCTAssertEqual(TEFeedbackParameters().startBudgetMs, 10)
  }

  // MARK: haptics

  func testDetentsWithinEightyMillisecondsGiveOneHaptic() {
    center.handle(.haptic(.detent))
    clock.advance(79)
    center.handle(.haptic(.detent))
    XCTAssertEqual(haptics.performed, [.detent])
    clock.advance(1)
    center.handle(.haptic(.detent))
    XCTAssertEqual(haptics.performed, [.detent, .detent])
  }

  func testAnEndStopNextToADetentMergesIntoOne() {
    center.handle([.shown(.max), .haptic(.detent)])
    clock.advance(30)
    center.handle(.haptic(.endStop))
    XCTAssertEqual(haptics.performed, [.detent])
  }

  func testEndStopIsNotRepeatedWhilePushing() {
    center.handle(.haptic(.endStop))
    clock.advance(200)
    center.handle(.haptic(.endStop))
    clock.advance(200)
    center.handle(.haptic(.endStop))
    XCTAssertEqual(haptics.performed, [.endStop])
  }

  func testEndStopReArmsAfterTheNextDetentOrPushEnd() {
    center.handle(.haptic(.endStop))
    clock.advance(200)
    center.handle(.haptic(.detent))
    clock.advance(200)
    center.handle(.haptic(.endStop))
    XCTAssertEqual(haptics.performed, [.endStop, .detent, .endStop])
    clock.advance(200)
    center.endKnobPush()
    center.handle(.haptic(.endStop))
    XCTAssertEqual(haptics.performed, [.endStop, .detent, .endStop, .endStop])
  }

  func testAnEndStopDroppedByCoalescingStillVibratesOncePushContinues() {
    center.handle(.haptic(.detent))
    clock.advance(10)
    center.handle(.haptic(.endStop))
    clock.advance(100)
    center.handle(.haptic(.endStop))
    XCTAssertEqual(haptics.performed, [.detent, .endStop])
  }

  func testLeverVibratesOnlyOnTheFinalSeat() {
    center.handle(.select(1))
    center.handle(.detentCrossed(1))
    center.handle(.detentCrossed(2))
    center.handle(TELeverEvent.ignored(.busy))
    XCTAssertEqual(haptics.performed, [])
    center.handle(TELeverEvent.haptic)
    XCTAssertEqual(haptics.performed, [.leverSeat])
  }

  func testLeverWithTheRealMachineVibratesOnceOnRelease() {
    let lever = TELeverMachine(selected: 0, clock: clock)
    var events = lever.pointerDown(x: 10, trackWidth: 240, button: .primary, pointerId: 1)
    clock.advance(16)
    events += lever.pointerMove(x: 130, pointerId: 1)
    clock.advance(16)
    events += lever.pointerMove(x: 135, pointerId: 1)
    center.handle(events)
    XCTAssertEqual(haptics.performed, [], "no haptic while dragging")
    center.handle(lever.pointerUp(pointerId: 1))
    XCTAssertEqual(haptics.performed, [.leverSeat])
  }

  func testNoHapticsWhenSwitchedOff() {
    center.hapticsEnabled = false
    center.handle(.haptic(.detent))
    center.handle(TELeverEvent.haptic)
    XCTAssertEqual(haptics.performed, [])
  }

  func testKnobEventsThatAreNotHapticsDoNothing() {
    center.handle([TEKnobEvent.endStop(1), .compareStarted, .compareEnded, .ignored(.locked)])
    XCTAssertEqual(haptics.performed, [])
  }

  // MARK: sound

  func testSoundIsOffByDefault() {
    center.handle(.pressed("a"))
    center.handle(.activated("a"))
    XCTAssertEqual(sound.played, [])
    XCTAssertFalse(center.soundEnabled)
  }

  func testSilentWhenNoSamplesAreBundled() {
    sound.bundled = false
    center.soundEnabled = true
    center.handle(.pressed("a"))
    clock.advance(100)
    center.handle(.activated("a"))
    XCTAssertEqual(sound.played, [])
  }

  func testThreePressSamplesRotateInOrder() {
    center.soundEnabled = true
    for _ in 0..<4 {
      center.handle(.pressed("a"))
      clock.advance(200)
    }
    XCTAssertEqual(sound.played, [.press(0), .press(1), .press(2), .press(0)])
  }

  func testReleaseSoundIsDroppedWithinThirtyMillisecondsOfThePress() {
    center.soundEnabled = true
    center.handle(.pressed("a"))
    clock.advance(29)
    center.pressReleased("a")
    XCTAssertEqual(sound.played, [.press(0)])
    clock.advance(1)
    center.pressReleased("a")
    XCTAssertEqual(sound.played, [.press(0), .release])
  }

  /// macrevb-1840-1: the real machine, a press-down view key. Press and activation arrive together at pointer-down;
  /// the rebound follows the pointer-up, 30 ms or later, and is dropped at 29 ms.
  private func pressDownKeyRun(holdMs: Double, activation: TEActivation) -> (sound: [TESoundCue], up: [TEPressEvent], down: [TEPressEvent]) {
    center.soundEnabled = true
    let press = TEPressMachine(clock: clock)
    press.onRelease = { [center] id in center!.pressReleased(id) }
    let key = TEPressControl(id: "range-7d", kind: .grey, activation: activation)
    let down = press.pointerDown(key, button: .primary, pointerId: 1, at: .zero)
    center.handle(down)
    clock.advance(holdMs)
    let up = press.pointerUp(pointerId: 1, outsideDistance: 0)
    center.handle(up)
    return (sound.played, up, down)
  }

  func testPressDownViewKeyReboundsOnPointerUpAtThirtyMilliseconds() {
    let r = pressDownKeyRun(holdMs: 100, activation: .onPress)
    XCTAssertEqual(r.down, [.pressed("range-7d"), .activated("range-7d")])
    XCTAssertEqual(r.up, [], "the machine's returned events are unchanged")
    XCTAssertEqual(r.sound, [.press(0), .release])
    XCTAssertEqual(pressDownKeyRun2(30), [.press(0), .release], "30 ms: plays")
    XCTAssertEqual(pressDownKeyRun2(29), [.press(0)], "29 ms: the release is dropped")
  }

  private func pressDownKeyRun2(_ holdMs: Double) -> [TESoundCue] {
    setUp()
    return pressDownKeyRun(holdMs: holdMs, activation: .onPress).sound
  }

  func testReleaseActivatedKeyKeepsItsActivationTimingAndRebounds() {
    let r = pressDownKeyRun(holdMs: 100, activation: .onRelease)
    XCTAssertEqual(r.down, [.pressed("range-7d")])
    XCTAssertEqual(r.up, [.activated("range-7d")])
    XCTAssertEqual(r.sound, [.press(0), .release], "one rebound, not one per activation")
  }

  func testACancelledPressRebounds() {
    center.soundEnabled = true
    center.handle(.pressed("a"))
    clock.advance(90)
    center.handle(.cancelled("a", .escape))
    XCTAssertEqual(sound.played, [.press(0), .release])
  }

  func testACueThatCannotStartWithinTenMillisecondsIsSkipped() {
    center.soundEnabled = true
    sound.latencyMs = 10.5
    center.handle(.pressed("a"))
    XCTAssertEqual(sound.played, [])
    sound.latencyMs = 10
    center.handle(.pressed("a"))
    XCTAssertEqual(sound.played, [.press(0)], "a skipped cue does not advance the rotation")
  }

  func testIgnoredAndSupersededPressesAreSilent() {
    center.soundEnabled = true
    center.handle([TEPressEvent.ignored(.disabled), .superseded("a"), .ignored(.notPrimaryButton)])
    XCTAssertEqual(sound.played, [])
  }
}
