// SPDX-License-Identifier: MIT
import Foundation
import Metal
import XCTest
@testable import ModelPlanTEShell

/// #4273: what the shader draws for the knob, its lowest point and the launch button. The resting knob's approved colours
/// are measured by TEShellRenderTests.testHullMaterialMatchesTheApprovedFinish.
final class TELaunchRenderTests: XCTestCase {
  private let rest = TELaunchMotion.Frame(turn: 0, button: false, fade: nil, print: 1, arcs: 0, display: .normal)

  private func frame(_ launch: TELaunchMotion.Frame?) -> TEShellAnimator.Frame {
    var frame = TEShellAnimator.Frame.rest
    frame.launch = launch
    return frame
  }

  func testTheUniformsOfTheRestingKnobAndOfAChange() throws {
    let turn = try XCTUnwrap(TEShellUniforms.layout["uTurn"]).slot, arcs = try XCTUnwrap(TEShellUniforms.layout["uArcs"]).slot
    XCTAssertEqual([turn, arcs], [TEShellUniforms.slotCount - 2, TEShellUniforms.slotCount - 1])
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      func packed(_ launch: TELaunchMotion.Frame?) throws -> [Float] {
        try TEShellUniforms.pack(scene.uniforms, overrides:
          TEShellDynamicUniforms(scene: scene, frame: frame(launch), layout: nil, dpr: 2).overrides)
      }
      let still = try packed(nil)
      XCTAssertEqual(Array(still[(turn * 4)...]), [0, 1, 0, 0, 0, 0, 0, 0], theme)
      XCTAssertEqual(try packed(rest), still, theme)
      let fading = TELaunchMotion.Frame(turn: 1, button: true, fade: 0.25, print: 0, arcs: 0.5, display: .waiting)
      XCTAssertEqual(Array(try packed(fading)[(turn * 4)...]), [1, 0, 1, 0.75, 0.5, 0.5, 0.5, 0], theme)
      XCTAssertEqual(try packed(fading)[..<(turn * 4)], still[..<(turn * 4)], theme)
    }
  }

  func testTravelZeroIsTheRestingKnobAndTheChangeStaysInsideItsPlace() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let renderer = try TEShellRenderer(device: device)
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      func draw(_ launch: TELaunchMotion.Frame?) throws -> TEShellImage { try renderer.render(scene, frame: frame(launch), layout: nil) }
      func pixel(_ image: TEShellImage, _ x: Double, _ y: Double) -> [Int] {
        let p = image.pixel(Int((x + 64) * 2), Int((y + 64) * 2))
        return [Int(p.r), Int(p.g), Int(p.b)]
      }
      func differs(_ a: TEShellImage, _ b: TEShellImage) -> (inside: Int, outside: Int) {
        var inside = 0, outside = 0
        for y in stride(from: 0, to: 1312, by: 1) {
          for x in stride(from: 0, to: 1416, by: 1) {
            let p = a.pixel(x, y), q = b.pixel(x, y)
            guard p.r != q.r || p.g != q.g || p.b != q.b else { continue }
            if hypot(Double(x) / 2 - 64 - 496, Double(y) / 2 - 64 - 472) < 54 { inside += 1 } else { outside += 1 }
          }
        }
        return (inside, outside)
      }
      let knob = try draw(nil)
      XCTAssertTrue(differs(knob, try draw(rest)) == (0, 0), "\(theme): travel 0")
      let lowest = try draw(.init(turn: 0.5, button: true, fade: nil, print: 0, arcs: 0, display: .waiting))
      let button = try draw(.init(turn: 1, button: true, fade: nil, print: 0, arcs: 0.88, display: .waiting))
      let dark = try draw(.init(turn: 1, button: true, fade: nil, print: 0, arcs: 0, display: .preparing))
      let bare = try draw(.init(turn: 0, button: false, fade: 0, print: 0, arcs: 0, display: .normal))
      for (name, image) in [("lowest", lowest), ("button", button), ("dark", dark), ("bare", bare)] {
        let change = differs(knob, image)
        XCTAssertGreaterThan(change.inside, 1000, "\(theme) \(name)")
        XCTAssertEqual(change.outside, 0, "\(theme) \(name): only the knob's place changes")
      }
      // The cap is darkest at its lowest point and back in the light as the button.
      XCTAssertLessThan(pixel(lowest, 496, 472)[0] + 25, pixel(button, 496, 472)[0], theme)
      // The top arc lights orange; unlit it is a groove.
      let lit = pixel(button, 496, 440.5), unlit = pixel(dark, 496, 440.5)
      XCTAssertGreaterThan(lit[0], 200, theme)
      XCTAssertGreaterThan(lit[0] - lit[2], 80, theme)
      XCTAssertLessThan(unlit[0], 120, theme)
      // Between the faded faces the plate is bare: no cap, no ring.
      XCTAssertLessThan(abs(pixel(bare, 496, 472)[0] - pixel(bare, 496, 472)[2]), 20, theme)
    }
  }
}
