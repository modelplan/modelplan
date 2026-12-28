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

  /// The shader with every lamp term of #2083 taken out again: the text that was on main before it.
  private func fixedLightSource() throws -> String {
    var source = TEShellVisuals.shaderSource
    let terms = [
      ("q = abs(max(p / DECK, 0.) - lampFoot(C)), go = (LAMP_REST - uRecLamp.xy) / 100.;", "q = max(p / DECK, 0.);"),
      ("  float tone = 1. + go.x * (P[249] + P[251] * go.x + P[252] * go.y) + go.y * (P[250] + P[253] * go.y);\n", ""),
      ("(1. - exp(-pow(away, P[139])))) * tone);", "(1. - exp(-pow(away, P[139])))));"),
      ("length(p - lampFoot(C) * uDevice)", "length(p)"),
    ]
    for (term, before) in terms {
      XCTAssertEqual(source.components(separatedBy: term).count, 2, "fixture: \(term)")
      source = source.replacingOccurrences(of: term, with: before)
    }
    XCTAssertEqual(source.components(separatedBy: "lampFoot(C)").count, 1, "fixture: no other lamp term")
    return source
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
  /// left, lower right) and of the metal along the four sides. Reference: the approved formula at 1x, computed on a CPU.
  private static let approved: [(black: Bool, x: CGFloat, y: CGFloat, corners: [Double], metal: Double)] = [
    (false, 0, 0, [216.57, 186.20, 188.40, 171.06], 193.44),
    (false, -0.75, 0, [215.89, 192.56, 185.41, 172.54], 194.21),
    (false, 0.5, 0.5, [217.13, 183.83, 189.56, 170.66], 193.16),
    (false, 0, 1, [216.84, 187.84, 187.40, 171.55], 193.65),
    (false, -1, 1, [215.99, 194.48, 184.47, 173.01], 194.43),
    (false, 1, 0, [216.96, 181.47, 191.12, 170.08], 192.86),
    (true, 0, 0, [62.02, 36.68, 34.78, 33.17], 41.47),
    (true, -0.75, 0, [61.78, 38.29, 34.42, 33.07], 41.78),
    (true, 0.5, 0.5, [62.23, 36.36, 35.12, 33.44], 41.35),
    (true, 0, 1, [62.09, 37.27, 34.95, 33.48], 41.60),
    (true, -1, 1, [61.80, 38.53, 34.62, 33.36], 41.83),
    (true, 1, 0, [62.01, 35.77, 35.12, 33.28], 41.17),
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
