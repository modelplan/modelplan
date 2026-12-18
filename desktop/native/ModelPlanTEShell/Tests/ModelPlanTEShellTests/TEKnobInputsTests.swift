// SPDX-License-Identifier: MIT
import ModelPlanShellInterface
import XCTest
@testable import ModelPlanTEShell

/// P2-22: the page's inputs for what the real knob machine reports (#1857, guarantee 8).
final class TEKnobInputsTests: XCTestCase {
  private var clock: TEManualClock!
  override func setUp() { clock = TEManualClock() }

  /// Current H, preview XH, pressed in the middle.
  private func pressedOnAPreview() -> TEKnobMachine {
    let knob = TEKnobMachine(real: .high, clock: clock)
    knob.scrollNotches(1)
    clock.advance(200)
    knob.poll()
    knob.pointerDown(at: .zero, button: .primary, pointerId: 1)
    return knob
  }
  private func inputs(_ batch: [TEKnobEvent], _ cause: TEKnobInputs.Cause) -> [HardwareInputEvent] {
    XCTAssertFalse(batch.isEmpty, "the machine reported nothing")
    return TEKnobInputs.events(for: batch, cause: cause)
  }
  private let held = HardwareInputEvent.knobHold(.init(partId: "knob", phase: .started))
  private let released = HardwareInputEvent.knobHold(.init(partId: "knob", phase: .ended))

  func testAHoldSendsNoTierAtEitherEnd() {
    let knob = pressedOnAPreview()
    clock.advance(261)
    let start = knob.poll()
    XCTAssertEqual(start, [.compareStarted, .shown(.high)])
    XCTAssertEqual(inputs(start, .step), [held])
    let end = knob.pointerUp(pointerId: 1)
    XCTAssertEqual(end, [.compareEnded, .shown(.xhigh)])
    XCTAssertEqual(inputs(end, .step), [released])
  }

  func testACancelSendsNoTierButEndsAHold() {
    let drag = pressedOnAPreview()
    drag.pointerMove(to: TEPoint(0, -30), pointerId: 1)
    XCTAssertEqual(inputs(drag.cancel(.escape), .cancel), [])

    let first = TEKnobMachine(real: .high, clock: clock)
    first.pointerDown(at: .zero, button: .primary, pointerId: 1)
    first.pointerMove(to: TEPoint(0, -30), pointerId: 1)
    let batch = first.cancel(.windowResignedKey)
    XCTAssertEqual(batch, [.shown(.high), .previewEnded])
    XCTAssertEqual(inputs(batch, .cancel), [])

    let hold = pressedOnAPreview()
    clock.advance(261)
    hold.poll()
    XCTAssertEqual(inputs(hold.cancel(.escape), .cancel), [released])
  }

  func testFollowingAFrameSendsNoTierButEndsAHold() {
    let knob = TEKnobMachine(real: .high, clock: clock)
    knob.scrollNotches(1)
    XCTAssertEqual(inputs(knob.resetSubject(real: .medium, enabled: true), .frame), [])

    let hold = pressedOnAPreview()
    clock.advance(261)
    hold.poll()
    let batch = hold.setReal(.medium)
    XCTAssertEqual(batch, [.compareEnded, .shown(.medium), .previewEnded])
    XCTAssertEqual(inputs(batch, .frame), [released])
  }

  func testATurnByTheUserIsSentAsWhatItWas() {
    let wheel = TEKnobMachine(real: .high, clock: clock)
    XCTAssertEqual(inputs(wheel.scrollNotches(1), .scroll(.wheel)), [.knobScroll(.init(partId: "knob", source: .wheel, tier: .xh))])
    let drag = pressedOnAPreview()
    XCTAssertEqual(inputs(drag.pointerMove(to: TEPoint(0, -30), pointerId: 1), .drag(pointerGen: 7, mode: .capCentre)),
                   [.knobDrag(.init(partId: "knob", pointerGen: 7, mode: .capCentre, phase: .changed, tier: .max))])
    let press = pressedOnAPreview()
    XCTAssertEqual(inputs(press.pointerUp(pointerId: 1), .step),
                   [.knobStep(.init(partId: "knob", tier: .h)), .knobPreviewExit(.init(partId: "knob"))])
    let stop = TEKnobMachine(real: .max, clock: clock)
    XCTAssertEqual(inputs(stop.scrollNotches(1), .scroll(.wheel)), [.knobEndStop(.init(partId: "knob", direction: .increase))])
    XCTAssertEqual(TEEffortLevel.allCases.map(\.hardwareTier.rawValue), TEEffortLevel.allCases.map(\.code))
  }
}
