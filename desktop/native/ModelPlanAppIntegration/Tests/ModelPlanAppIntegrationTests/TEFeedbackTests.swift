// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// D696 (TE motion table): knob detent = haptic (+ "嗒" when 按键声音 is on), key press = key sound only, sounds off by
/// default, rate-limited, TE skin only; the launch self-test plays once per surface and only at launch.
@MainActor final class TEFeedbackTests: XCTestCase {
    private func feedback(haptics: Bool = true, keySound: Bool = false, enabled: Bool = true,
                          clock: @escaping @MainActor () -> UInt64) -> (TEFeedback, () -> [String]) {
        var log: [String] = []
        let value = TEFeedback(enabled: { enabled }, policy: { TEFeedbackPolicy(haptics: haptics, keySound: keySound) }, now: clock)
        value.performHaptic = { log.append("haptic") }
        value.playSound = { log.append("sound:\($0.rawValue)") }
        return (value, { log })
    }

    func testD696DefaultsADetentIsAHapticOnlyAndAKeyPressIsSilent() {
        var t: UInt64 = 1000
        let (value, log) = feedback(clock: { t })
        value.play(.detent); t += 100; value.play(.press)
        XCTAssertEqual(log(), ["haptic"])
    }
    func testD696KeySoundOnTicksTheKnobAndClicksTheKeys() {
        var t: UInt64 = 1000
        let (value, log) = feedback(keySound: true, clock: { t })
        value.play(.detent); t += 100; value.play(.press)
        XCTAssertEqual(log(), ["haptic", "sound:tick", "sound:key"])
    }
    func testD696HapticsOffLeavesTheSoundChoiceAlone() {
        var t: UInt64 = 1000
        let (value, log) = feedback(haptics: false, keySound: true, clock: { t })
        value.play(.detent); t += 100
        XCTAssertEqual(log(), ["sound:tick"])
    }
    func testD696AFastSpinIsRateLimitedPerKind() {
        var t: UInt64 = 1000
        let (value, log) = feedback(clock: { t })
        for _ in 0..<10 { value.play(.detent); t += 10 }
        // 10 detents in 100 ms with a 30 ms floor: 0, 30, 60, 90.
        XCTAssertEqual(log().count, 4)
    }
    func testD696OtherSkinsGetNothing() {
        let (value, log) = feedback(keySound: true, enabled: false, clock: { 0 })
        XCTAssertNil(value.play(.detent)); XCTAssertNil(value.play(.press))
        XCTAssertEqual(log(), [])
    }
    func testD696SelfTestOnlyAtLaunchOncePerSurface() {
        var gate = TELaunchSelfTest(launchedAtMs: 5000)
        XCTAssertTrue(gate.shouldPlay(.widget, atMs: 5200, enabled: true, reduceMotion: false, onboarded: true))
        XCTAssertFalse(gate.shouldPlay(.widget, atMs: 5300, enabled: true, reduceMotion: false, onboarded: true), "once per launch")
        // The Deck opened long after launch: no self-test, and none later either.
        XCTAssertFalse(gate.shouldPlay(.deck, atMs: 5000 + TELaunchSelfTest.windowMs + 1, enabled: true, reduceMotion: false, onboarded: true))
        XCTAssertFalse(gate.shouldPlay(.deck, atMs: 5100, enabled: true, reduceMotion: false, onboarded: true))
    }
    func testD696SelfTestRespectsTheSettingReduceMotionAndFirstRun() {
        for (enabled, reduce, onboarded) in [(false, false, true), (true, true, true), (true, false, false)] {
            var gate = TELaunchSelfTest(launchedAtMs: 0)
            XCTAssertFalse(gate.shouldPlay(.deck, atMs: 10, enabled: enabled, reduceMotion: reduce, onboarded: onboarded))
        }
    }
}
