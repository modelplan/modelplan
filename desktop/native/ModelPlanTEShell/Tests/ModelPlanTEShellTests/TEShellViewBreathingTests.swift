// SPDX-License-Identifier: MIT
import AppKit
import Metal
import ModelPlanShellInterface
import XCTest
@testable import ModelPlanTEShell

/// #2608 line 1: the paused view keeps redrawing while a running lamp breathes and can be seen.
@MainActor final class TEShellViewBreathingTests: XCTestCase {
  func testABreathingLampKeepsTheViewDrawingOnlyWhileSeen() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    _ = NSApplication.shared
    let clock = TEManualClock()
    let view = try TEShellView(scene: TEShellScene.bundled("silver"), device: device, clock: clock)
    let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    try XCTUnwrap(window.contentView).addSubview(view)
    defer { view.removeFromSuperview() }
    func apply(breathing: Bool) {
      let frame = HardwareFrame(context: "breath", viewRevision: 1,
                                lamps: [HardwareLamp(partId: "key-sub-1-lamp", state: .white, breathing: breathing)],
                                disabled: [], a11ySummary: "")
      view.apply(hardware: frame, pressed: [:], knobAngle: nil, leverPosition: nil, focus: nil, reduceMotion: false)
    }
    view.seenForTests = true
    apply(breathing: true)
    clock.advance(1_000) // the lamp's own switch-on glow has ended
    apply(breathing: true)
    XCTAssertTrue(view.isTickingForTests, "a seen breathing lamp keeps drawing")
    view.seenForTests = false
    apply(breathing: true)
    XCTAssertFalse(view.isTickingForTests, "paused while unseen")
    view.seenForTests = true
    apply(breathing: true)
    XCTAssertTrue(view.isTickingForTests)
    apply(breathing: false)
    XCTAssertFalse(view.isTickingForTests, "a lamp that stops running stops the drawing")
  }
}
