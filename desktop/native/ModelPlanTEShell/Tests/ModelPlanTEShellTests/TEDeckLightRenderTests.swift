// SPDX-License-Identifier: MIT
import AppKit
import Metal
import ModelPlanTEShellVisuals
import XCTest
@testable import ModelPlanTEShell

/// #2083 in Metal: a lamp at rest draws the picture the shader drew before it could move, and a moved one the approved light.
final class TEDeckLightRenderTests: XCTestCase {
  private func metal() throws -> MTLDevice {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    return device
  }

  /// Compare with an independently fixed direction, bypassing the experimental lamp rotation entirely.
  private func fixedLightSource() throws -> String {
    let source = TEShellVisuals.shaderSource
    let start = try XCTUnwrap(source.range(of: "static float2 lampTurn("))
    let end = try XCTUnwrap(source.range(of: "static float2 sun89("))
    return source.replacingCharacters(in: start.lowerBound..<end.lowerBound,
      with: "static float2 lampTurn(thread Ctx& C, float2 v) { return v; }\n")
  }

  private func changed(_ a: TEShellImage, _ b: TEShellImage) -> Int {
    XCTAssertEqual([a.width, a.height], [b.width, b.height])
    return stride(from: 0, to: a.rgba.count, by: 4).filter { a.rgba[$0..<$0 + 4] != b.rgba[$0..<$0 + 4] }.count
  }

  @MainActor func testAtRestNoPixelOfTheDeckGlanceAndWidgetChanges() throws {
    let device = try metal()
    let now = try TEShellRenderer(device: device), before = try TEShellRenderer(device: device, source: fixedLightSource())
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme), black = theme == "black"
      for scale in [1, 2] {
        XCTAssertEqual(changed(try now.render(scene, dpr: Double(scale), lamp: .rest), try before.render(scene, dpr: Double(scale))), 0, "Deck \(theme) \(scale)x")
        let surfaces: [(TECompactPlate.Surface, CGSize, [CGRect])] = [
          (.glance, CGSize(width: 368, height: 424), [CGRect(x: 196, y: 20, width: 76, height: 24)]),
          (.widget(dockedTo: nil), CGSize(width: 64, height: 300), [CGRect(x: 10, y: 10, width: 44, height: 30)]),
          (.widget(dockedTo: .maxXEdge), CGSize(width: 64, height: 300), []),
        ]
        for (surface, size, keys) in surfaces {
          let request = TECompactPlate.Request(surface: surface, size: size, radius: 12, dark: black, scale: CGFloat(scale), keys: keys, glass: nil, cells: [])
          XCTAssertEqual(changed(try TECompactPlate.render(request, using: now), try TECompactPlate.render(request, using: before)), 0,
                         "\(surface) \(theme) \(scale)x")
        }
      }
    }
  }

  /// Finish, share of the way right and down, the mean of a 12 pt box in each corner (upper left, upper right, lower
  /// left, lower right) and of the metal along the four sides. Reference: the #4036 centred slope and corner lift at 1x, computed on a CPU.
  private static let approved: [(black: Bool, x: CGFloat, y: CGFloat, corners: [Double], metal: Double)] = [
    (false, 0, 0, [217.12, 215.94, 213.97, 213.69], 215.23),
    (false, -0.75, 0, [216.95, 217.23, 212.65, 213.87], 215.21),
    (false, 0.5, 0.5, [217.1, 215.49, 214.41, 213.7], 215.24),
    (false, 0, 1, [217.09, 216.32, 213.59, 213.69], 215.22),
    (false, -1, 1, [216.81, 217.68, 212.24, 214.0], 215.20),
    (false, 1, 0, [217.03, 214.92, 215.01, 213.79], 215.25),
    (true, 0, 0, [57.17, 49.64, 47.07, 46.13], 49.45),
    (true, -0.75, 0, [57.08, 50.64, 46.06, 46.2], 49.43),
    (true, 0.5, 0.5, [57.17, 49.33, 47.35, 46.13], 49.46),
    (true, 0, 1, [57.17, 50.04, 46.65, 46.13], 49.44),
    (true, -1, 1, [57.06, 50.79, 45.89, 46.24], 49.43),
    (true, 1, 0, [57.09, 48.78, 47.9, 46.19], 49.46),
  ]

  func testTheMovedLampDrawsTheApprovedLight() throws {
    let renderer = try TEShellRenderer(device: metal())
    let frame = CGRect(x: 0, y: 0, width: 1512, height: 982), usable = CGRect(x: 0, y: 0, width: 1512, height: 949)
    // The middle of the way is an opening place from which every share can be reached.
    let opening = CGRect(x: 932, y: 949 - 528, width: 580, height: 528)
    let display = TEDeckLight.Display(frame: frame, usable: usable, opening: opening)
    for row in Self.approved {
      let window = opening.offsetBy(dx: row.x * 932, dy: -row.y * 421)
      let lamp = TEDeckLight.lamp(window: window, on: display, black: row.black)
      let image = try renderer.render(TEShellScene.bundled(row.black ? "black" : "silver"), dpr: 1, lamp: lamp)
      func sum(_ box: CGRect) -> Double {
        var sum = 0.0
        for y in Int(box.minY) + 64..<Int(box.maxY) + 64 {
          for x in Int(box.minX) + 64..<Int(box.maxX) + 64 {
            let p = image.pixel(x, y)
            sum += (Double(p.r) + Double(p.g) + Double(p.b)) / 3
          }
        }
        return sum
      }
      let corners = [(6, 6), (562, 6), (6, 510), (562, 510)].map { sum(CGRect(x: $0.0, y: $0.1, width: 12, height: 12)) / 144 }
      let sides = [CGRect(x: 4, y: 60, width: 10, height: 440), CGRect(x: 566, y: 60, width: 10, height: 440),
                   CGRect(x: 60, y: 4, width: 460, height: 10), CGRect(x: 60, y: 514, width: 460, height: 10)]
      let metal = sides.map(sum).reduce(0, +) / Double(2 * 4400 + 2 * 4600)
      let name = "\(row.black ? "black" : "silver") \(row.x) \(row.y)"
      print("TEDECKLIGHT \(name) corners \(corners) metal \(metal)")
      for (got, expected) in zip(corners, row.corners) { XCTAssertEqual(got, expected, accuracy: 1, "\(name) corner") }
      XCTAssertEqual(metal, row.metal, accuracy: 0.5, "\(name) metal")
    }
  }

  @MainActor private func mounted() throws -> (TEShellView, NSWindow) {
    _ = NSApplication.shared
    let view = try TEShellView(scene: TEShellScene.bundled("silver"), device: metal())
    let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    try XCTUnwrap(window.contentView).addSubview(view)
    return (view, window)
  }

  @MainActor func testAtRestTheViewHasNoTimerAndAsksForNoDraw() throws {
    let (view, window) = try mounted()
    defer { view.removeFromSuperview(); window.close() }
    for motion in [TEDeckLight.Motion.jump, .settle, .follow] {
      view.moveLight(to: .rest, motion)
      XCTAssertFalse(view.isLightTickingForTests, "\(motion)")
    }
    XCTAssertEqual(view.lightDrawRequests, 0)
  }

  @MainActor func testTheTimerRunsOnlyWhileTheLampGoesToItsPlace() throws {
    let (view, window) = try mounted()
    defer { view.removeFromSuperview(); window.close() }
    let far = TEDeckLight.Lamp(left: 520, up: 540)
    view.moveLight(to: far, .follow)
    XCTAssertEqual(view.lightDrawRequests, 1)
    XCTAssertFalse(view.isLightTickingForTests, "a drag has no timer of its own")
    view.moveLight(to: .rest, .settle)
    XCTAssertTrue(view.isLightTickingForTests)
    let deadline = Date().addingTimeInterval(5)
    while view.isLightTickingForTests, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    XCTAssertFalse(view.isLightTickingForTests, "stopped at the end")
    XCTAssertEqual(view.light.drawn, .rest)
    let draws = view.lightDrawRequests
    XCTAssertLessThanOrEqual(draws, 20)
    RunLoop.main.run(until: Date().addingTimeInterval(0.1))
    XCTAssertEqual(view.lightDrawRequests, draws, "and nothing after it")
    // Seen by nobody or with Reduce Motion: there at once.
    view.moveLight(to: far, .jump)
    XCTAssertFalse(view.isLightTickingForTests)
    XCTAssertEqual(view.light.drawn, far)
  }
}
