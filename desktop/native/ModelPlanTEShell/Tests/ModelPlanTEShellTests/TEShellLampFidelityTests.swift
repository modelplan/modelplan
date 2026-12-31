// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
import ModelPlanTEShell
import XCTest

final class TEShellLampFidelityTests: XCTestCase {
  func testD839OneWheelNotchSamplesTheNeedleAt40And116Milliseconds() {
    let clock = TEManualClock()
    let knob = TEKnobMachine(real: .high, clock: clock)
    _ = knob.scrollNotches(1)
    XCTAssertEqual(knob.needleAngle, 0, accuracy: 0.001)
    clock.advance(40)
    XCTAssertEqual(knob.needleAngle, 50.9, accuracy: 0.15)
    clock.advance(76)
    XCTAssertEqual(knob.needleAngle, 60, accuracy: 0.001)
  }

  func testD873HardwareLampSnapshotDistinguishesOffFromAnEmptySlot() throws {
    let clock = TEManualClock()
    let animator = TEShellAnimator(clock: clock)
    animator.reduceMotion = true
    animator.setHardwareLamps([
      HardwareLamp(partId: "tier-lamp-h", state: .orange),
      HardwareLamp(partId: "tier-lamp-xh", state: .white),
      HardwareLamp(partId: "tier-lamp-max", state: .off),
    ], disabled: ["key-next"])
    let frame = try XCTUnwrap(animator.nextFrame())
    XCTAssertEqual(frame.lamps["tier-lamp-h"]?.core, .orange)
    XCTAssertEqual(frame.lamps["tier-lamp-xh"]?.core, .white)
    XCTAssertEqual(frame.visibleLamps, ["tier-lamp-h", "tier-lamp-xh", "tier-lamp-max"])
    XCTAssertEqual(frame.disabledLampParents, ["key-next"])
  }
}

extension TEShellLampFidelityTests {
  func testD873AllFiveTierLampsUseTheFrozenPositions() throws {
    let layout = try deck()
    let lamps = layout.parts.filter { $0.lampStyle == .tier }
    XCTAssertEqual(lamps.map(\.id), ["tier-lamp-l", "tier-lamp-m", "tier-lamp-h", "tier-lamp-xh", "tier-lamp-max"])
    // #4273: the approved knob centre is (496, 472); its scale moved with it, 4 pt left. Heights and sizes stay.
    XCTAssertEqual(lamps.map { [$0.rect.x, $0.rect.y, $0.rect.w, $0.rect.h] },
      [[458, 490, 5, 5], [458, 449, 5, 5], [493.5, 428.5, 5, 5], [529, 449, 5, 5], [529, 490, 5, 5]])
  }

  func testD833WriteAbsoluteLampFramesWhenRequested() throws {
    guard let path = ProcessInfo.processInfo.environment["TESHELL_LAMP_ROUND2_OUTPUT"] else {
      throw XCTSkip("Set TESHELL_LAMP_ROUND2_OUTPUT to capture the light-matching matrix")
    }
    let out = URL(fileURLWithPath: path, isDirectory: true)
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    let renderer = try TEShellRenderer()
    let layout = try deck()
    let ids = ["key-sub-2-lamp", "key-all-lamp", "key-page-quota-lamp", "key-model-1-lamp"]
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      for state in [HardwareLampState.orange, .white, .off] {
        let animator = TEShellAnimator(clock: TEManualClock())
        animator.reduceMotion = true
        animator.setHardwareLamps(ids.map { HardwareLamp(partId: $0, state: state) }, disabled: [])
        let frame = try XCTUnwrap(animator.nextFrame())
        let image = try renderer.render(scene, frame: frame, layout: layout)
        try image.pngData().write(to: out.appendingPathComponent("\(theme)-\(state.rawValue).png"))
      }
    }
  }

  private func deck() throws -> TELayout.Surface {
    let desktop = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let path = desktop.appendingPathComponent("shared/te/layout/deck.layout.json")
    return try XCTUnwrap(TELayout.decode(Data(contentsOf: path)).surfaces.first { $0.id == "range-lever" })
  }
}

extension TEShellLampFidelityTests {
  func testD873WriteTierLampProofWhenRequested() throws {
    guard let path = ProcessInfo.processInfo.environment["TESHELL_TIER_LAMP_OUTPUT"] else {
      throw XCTSkip("Set TESHELL_TIER_LAMP_OUTPUT to capture H current and XH preview")
    }
    let out = URL(fileURLWithPath: path, isDirectory: true)
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    let renderer = try TEShellRenderer()
    let layout = try deck()
    let animator = TEShellAnimator(clock: TEManualClock())
    animator.reduceMotion = true
    animator.setHardwareLamps([
      HardwareLamp(partId: "tier-lamp-l", state: .off),
      HardwareLamp(partId: "tier-lamp-m", state: .off),
      HardwareLamp(partId: "tier-lamp-h", state: .orange),
      HardwareLamp(partId: "tier-lamp-xh", state: .white),
      HardwareLamp(partId: "tier-lamp-max", state: .off),
    ], disabled: [])
    let frame = try XCTUnwrap(animator.nextFrame())
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let image = try renderer.render(scene, frame: frame, layout: layout)
      try image.pngData().write(to: out.appendingPathComponent(theme + ".png"))
    }
  }
}
