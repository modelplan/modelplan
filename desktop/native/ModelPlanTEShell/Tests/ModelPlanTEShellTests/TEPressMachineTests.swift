// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanTEShell

/// P2-16 press / commit / cancel (D26 §7.1, merged spec 三·2): primary button only, 80 ms from press-down, 2 pt
/// slide-out, eight shared cancel sources. Every time is an injected clock.
final class TEPressMachineTests: XCTestCase {
  private var clock: TEManualClock!
  private var press: TEPressMachine!
  private let close = TEPressControl(id: "key-close", kind: .grey, activation: .onRelease)
  private let plate = TEPressControl(id: "plate", kind: .light, activation: .onRelease, cancelTravelPt: 6)
  private let sub = TEPressControl(id: "key-sub-1", kind: .dark, activation: .onPress)

  override func setUp() {
    clock = TEManualClock()
    press = TEPressMachine(clock: clock)
  }

  private func advance(_ ms: Double) {
    clock.advance(ms)
    press.poll()
  }

  func testOnlyThePrimaryButtonOfARealPointerPresses() {
    XCTAssertEqual(press.pointerDown(close, button: .secondary, pointerId: 1, at: .zero), [.ignored(.notPrimaryButton)])
    XCTAssertEqual(press.pointerDown(close, button: .other, pointerId: 1, at: .zero), [.ignored(.notPrimaryButton)])
    XCTAssertEqual(press.pointerDown(close, button: .primary, pointerId: 2, at: .zero, isPrimaryPointer: false), [.ignored(.notPrimaryButton)])
    XCTAssertEqual(press.pointerDown(close, button: .primary, pointerId: 1, at: .zero, trusted: false), [.ignored(.synthetic)])
    XCTAssertFalse(press.isPressed("key-close"))
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [.ignored(.noPress)], "a right click never activates")
  }

  func testDisabledControlsDoNotPress() {
    XCTAssertEqual(press.pointerDown(close, button: .primary, pointerId: 1, at: .zero, enabled: false), [.ignored(.disabled)])
    XCTAssertFalse(press.isPressed("key-close"))
    XCTAssertEqual(press.keyActivate(close, isRepeat: false, enabled: false), [.ignored(.disabled)])
  }

  func testPressedLookLastsEightyMillisecondsFromPressDown() {
    press.pointerDown(sub, button: .primary, pointerId: 1, at: .zero)
    advance(40)
    press.pointerUp(pointerId: 1, outsideDistance: 0)
    XCTAssertTrue(press.isPressed("key-sub-1"), "released at 40 ms: still pressed until 80 ms from press-down")
    XCTAssertEqual(press.nextDeadlineMs, 80)
    advance(39)
    XCTAssertTrue(press.isPressed("key-sub-1"))
    advance(1)
    XCTAssertFalse(press.isPressed("key-sub-1"))

    press.pointerDown(sub, button: .primary, pointerId: 1, at: .zero)
    advance(120)
    press.pointerUp(pointerId: 1, outsideDistance: 0)
    XCTAssertFalse(press.isPressed("key-sub-1"), "held past 80 ms: released at once, no extra dwell at the bottom")
  }

  func testViewKeysActAtPressDownCommitControlsOnRelease() {
    XCTAssertEqual(press.pointerDown(sub, button: .primary, pointerId: 1, at: .zero), [.pressed("key-sub-1"), .activated("key-sub-1")])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [])
    XCTAssertEqual(press.pointerDown(close, button: .primary, pointerId: 1, at: .zero), [.pressed("key-close")])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [.activated("key-close")])
  }

  func testEveryCancelSourceDropsTheCommit() {
    XCTAssertEqual(TECancelSource.allCases.count, 8)
    for source in TECancelSource.allCases {
      setUp()
      press.pointerDown(close, button: .primary, pointerId: 1, at: .zero)
      XCTAssertEqual(press.cancel(source, pointerId: 1, controlId: "key-close"), [.cancelled("key-close", source)], source.rawValue)
      XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [.ignored(.noPress)], source.rawValue)
      if source == .controlRemoved {
        XCTAssertFalse(press.isPressed("key-close"))
      } else {
        XCTAssertTrue(press.isPressed("key-close"), "\(source.rawValue): the rebound still waits out 80 ms from press-down")
        advance(80)
        XCTAssertFalse(press.isPressed("key-close"), source.rawValue)
      }
    }
  }

  func testCancelsMeantForAnotherPointerOrControlAreIgnored() {
    press.pointerDown(close, button: .primary, pointerId: 1, at: .zero)
    XCTAssertEqual(press.cancel(.pointerCancel, pointerId: 2), [])
    XCTAssertEqual(press.cancel(.lostCapture, controlId: "knob"), [], "only this key's own capture counts")
    XCTAssertEqual(press.cancel(.controlDisabled, controlId: "key-all"), [])
    XCTAssertEqual(press.pointerUp(pointerId: 2, outsideDistance: 0), [.ignored(.otherPointer)])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [.activated("key-close")])
  }

  func testSlidingTwoPointsOffCancelsForGood() {
    press.pointerDown(close, button: .primary, pointerId: 1, at: .zero)
    XCTAssertEqual(press.pointerMove(pointerId: 1, to: TEPoint(30, 0), outsideDistance: 1.9), [])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 1.9), [.activated("key-close")], "under 2 pt outside still commits")

    press.pointerDown(close, button: .primary, pointerId: 1, at: .zero)
    XCTAssertEqual(press.pointerMove(pointerId: 1, to: TEPoint(31, 0), outsideDistance: 2), [.commitDropped("key-close", .slidOff)])
    XCTAssertEqual(press.pointerMove(pointerId: 1, to: TEPoint(0, 0), outsideDistance: 0), [])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [], "sliding back in does not revive it")
  }

  func testPlatesAlsoCancelAfterSixPointsOfTravel() {
    press.pointerDown(plate, button: .primary, pointerId: 1, at: .zero)
    XCTAssertEqual(press.pointerMove(pointerId: 1, to: TEPoint(6, 0), outsideDistance: 0), [])
    XCTAssertEqual(press.pointerMove(pointerId: 1, to: TEPoint(6.1, 0), outsideDistance: 0), [.commitDropped("plate", .travelled)])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [])
  }

  func testReleaseRechecksTargetButtonEnabledFormAndObject() {
    func run(_ up: () -> [TEPressEvent]) -> [TEPressEvent] {
      press.pointerDown(close, button: .primary, pointerId: 1, at: .zero, objectToken: "page-1", formToken: "deck")
      return up()
    }
    XCTAssertEqual(run { press.pointerUp(pointerId: 1, outsideDistance: 5, objectToken: "page-1", formToken: "deck") },
                   [.commitDropped("key-close", .releasedOutside)])
    XCTAssertEqual(run { press.pointerUp(pointerId: 1, button: .secondary, outsideDistance: 0, objectToken: "page-1", formToken: "deck") },
                   [.commitDropped("key-close", .wrongButton)])
    XCTAssertEqual(run { press.pointerUp(pointerId: 1, outsideDistance: 0, enabled: false, objectToken: "page-1", formToken: "deck") },
                   [.commitDropped("key-close", .disabled)])
    XCTAssertEqual(run { press.pointerUp(pointerId: 1, outsideDistance: 0, objectToken: "page-1", formToken: "glance") },
                   [.commitDropped("key-close", .formChanged)])
    XCTAssertEqual(run { press.pointerUp(pointerId: 1, outsideDistance: 0, objectToken: "page-2", formToken: "deck") },
                   [.commitDropped("key-close", .objectChanged)])
    XCTAssertEqual(run { press.pointerUp(pointerId: 1, outsideDistance: 0, objectToken: "page-1", formToken: "deck") },
                   [.activated("key-close")])
  }

  func testANewerPressReplacesThePendingOne() {
    press.pointerDown(close, button: .primary, pointerId: 1, at: .zero)
    XCTAssertEqual(press.pointerDown(sub, button: .primary, pointerId: 1, at: .zero),
                   [.superseded("key-close"), .pressed("key-sub-1"), .activated("key-sub-1")])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [], "the old commit never fires")
  }

  /// macrevb-1820-3: a keyboard activation is a newer press too; the held pointer commit can no longer fire.
  func testKeyboardActivationSupersedesAHeldPointerCommit() {
    press.pointerDown(close, button: .primary, pointerId: 1, at: .zero)
    XCTAssertEqual(press.keyActivate(sub, isRepeat: false), [.superseded("key-close"), .pressed("key-sub-1"), .activated("key-sub-1")])
    XCTAssertEqual(press.pointerUp(pointerId: 1, outsideDistance: 0), [.ignored(.noPress)], "only the newer action ran")
  }

  func testKeyboardActivationIgnoresAutoRepeat() {
    XCTAssertEqual(press.keyActivate(close, isRepeat: false), [.pressed("key-close"), .activated("key-close")])
    XCTAssertTrue(press.isPressed("key-close"))
    XCTAssertEqual(press.keyActivate(close, isRepeat: true), [.ignored(.keyRepeat)])
    advance(80)
    XCTAssertFalse(press.isPressed("key-close"))
  }
}
