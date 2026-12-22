// SPDX-License-Identifier: MIT
import Foundation
import Metal
import XCTest
@testable import ModelPlanTEShell

/// Measures the drawn key geometry of a Deck render: the first page key, whose face has no window, and the key
/// one row below it for the pitch.
struct TEDeckMeasure {
  static let sides = ["left", "top", "right", "bottom"]
  static let key = (x: 20, y: 420, w: 76, h: 40)
  let cap: (w: Double, h: Double)
  let pitch: Double
  /// Points per side, in the order of `sides`.
  let slot: [Double]
  let shoulder: [Double]

  init(_ image: TEShellImage, scale: Int, scene: TEShellScene) throws {
    func green(_ x: Int, _ y: Int) -> Double { Double(image.pixel(x, y).g) }
    let key = Self.key, left = (64 + key.x) * scale, top = (64 + key.y) * scale
    let right = left + key.w * scale, bottom = top + key.h * scale
    let midX = (left + right) / 2, midY = (top + bottom) / 2
    /// Mean over 20 pt along the side; depth 0 is the first pixel outside the cap, -1 the first one inside.
    func profile(_ side: String, _ depth: Int) -> Double {
      var sum = 0.0
      for along in -10 * scale..<10 * scale {
        switch side {
        case "left": sum += green(left - 1 - depth, midY + along)
        case "right": sum += green(right + depth, midY + along)
        case "top": sum += green(midX + along, top - 1 - depth)
        default: sum += green(midX + along, bottom + depth)
        }
      }
      return sum / Double(20 * scale)
    }
    let face = profile("left", -5 * scale)
    let plate = try XCTUnwrap(scene.uniforms["uRecPlate"])[1] * 255
    let outer = try XCTUnwrap(scene.params["deck.slot.top"]), root = try XCTUnwrap(scene.params["deck.slot.root"])
    let tone = plate * (outer + root) / 2
    slot = Self.sides.map { side in
      // The slot ends inside the first point, so the next pixels show the plate at its mouth.
      let mouth = profile(side, scale)
      return (0..<scale).reduce(0.0) { $0 + (mouth - profile(side, $1)) / (mouth - tone) } / Double(scale)
    }
    shoulder = Self.sides.map { side in
      var width = 0
      while abs(profile(side, -1 - width) - face) > 2 { width += 1 }
      return Double(width) / Double(scale)
    }
    func run(_ from: Int, _ step: Int, _ value: (Int) -> Double) -> Int {
      let edge = 0.6 * value(from)
      var at = from
      while value(at + step) > edge { at += step }
      return at
    }
    let row: (Int) -> Double = { green($0, midY) }, column: (Int) -> Double = { green(midX, $0) }
    let first = run(midY, -1, column)
    cap = (Double(run(midX, 1, row) - run(midX, -1, row) + 1) / Double(scale), Double(run(midY, 1, column) - first + 1) / Double(scale))
    // Start 3 pt inside the lower key, above its window.
    pitch = Double(run(top + 51 * scale, -1, column) - first) / Double(scale)
  }

  var line: String {
    func list(_ values: [Double]) -> String { zip(Self.sides, values).map { "\($0) \(String(format: "%.2f", $1))" }.joined(separator: " ") }
    return "cap \(cap.w)x\(cap.h) pitch \(pitch) slot[\(list(slot))] shoulder[\(list(shoulder))]"
  }
}

/// The approved aluminium of the Deck. The mean colours are in TEShellRenderTests; these are the rules behind them.
final class TEDeckAluminiumTests: XCTestCase {
  private func renderer() throws -> TEShellRenderer {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    return try TEShellRenderer(device: device)
  }

  private func deck() throws -> TELayout.Surface {
    var desktop = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { desktop.deleteLastPathComponent() }
    let data = try Data(contentsOf: desktop.appendingPathComponent("shared/te/layout/deck.layout.json"))
    return try XCTUnwrap(TELayout.decode(data).surfaces.first { $0.id == "range-lever" })
  }

  private func mean(_ image: TEShellImage, _ box: [Int]) -> [Double] {
    var sum = [0.0, 0.0, 0.0]
    for y in box[1]..<box[1] + box[3] {
      for x in box[0]..<box[0] + box[2] {
        let p = image.pixel(x, y)
        sum[0] += Double(p.r); sum[1] += Double(p.g); sum[2] += Double(p.b)
      }
    }
    return sum.map { $0 / Double(box[2] * box[3]) }
  }

  func testCapPitchSlotAndShoulderAreTheSameOnAllFourSides() throws {
    let r = try renderer()
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme), width = try XCTUnwrap(scene.params["deck.slot.width"])
      for scale in [1, 2] {
        let name = "\(theme) \(scale)x"
        let measured = try TEDeckMeasure(r.render(scene, dpr: Double(scale)), scale: scale, scene: scene)
        XCTAssertEqual(measured.cap.w, 76, name)
        XCTAssertEqual(measured.cap.h, 40, name)
        XCTAssertEqual(measured.pitch, 48, name)
        for (side, value) in zip(TEDeckMeasure.sides, measured.slot) { XCTAssertEqual(value, width, accuracy: 0.05, "\(name) slot \(side)") }
        // The shoulder is 0.8 pt and one soft pixel edge: one whole point at both scales.
        for (side, value) in zip(TEDeckMeasure.sides, measured.shoulder) { XCTAssertEqual(value, 1, "\(name) shoulder \(side)") }
      }
    }
  }

  /// The pointer turns, the lamp does not: the shaded wall of its slot is the one on the lamp side at every angle.
  func testPointerShadowAndCutMarksStayLitFromTheOneLamp() throws {
    let r = try renderer(), layout = try deck()
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      var ring: [UInt8]?
      for degrees in stride(from: -120.0, through: 120, by: 30) {
        let name = "\(theme) at \(degrees)"
        let frame = TEShellAnimator.Frame(lamps: [:], pressDepth: [:], knobAngle: degrees, leverPosition: nil, focus: nil,
                                          visibleLamps: nil, disabledLampParents: [])
        let image = try r.render(scene, frame: frame, layout: layout)
        let angle = degrees * .pi / 180
        var weight = 0.0, towardsLamp = 0.0, outside: [UInt8] = []
        for row in -70..<70 {
          for column in -70..<70 {
            let x = (Double(column) + 0.5) / 2, y = (Double(row) + 0.5) / 2
            let p = image.pixel((500 + 64) * 2 + column, (472 + 64) * 2 + row)
            if (24...34).contains(hypot(x, y)) { outside += [p.r, p.g, p.b] }
            let across = cos(angle) * x + sin(angle) * y, along = -sin(angle) * x + cos(angle) * y + 14
            guard hypot(across, max(abs(along) - 4.8, 0)) <= 0.95 else { continue }
            let shade = 255 - Double(p.g)
            weight += shade
            // Offset from the middle of the pointer, along the direction to the lamp (-.6, -.8).
            towardsLamp -= shade * (0.6 * (x - 14 * sin(angle)) + 0.8 * (y + 14 * cos(angle)))
          }
        }
        XCTAssertGreaterThan(weight, 20, "\(name): the slot has a shaded wall")
        XCTAssertGreaterThan(towardsLamp / weight, 0.4, "\(name): the shaded wall is on the lamp side")
        // The marks belong to the fixed ring: nothing on it moves with the knob.
        if let ring { XCTAssertEqual(outside, ring, name) } else { ring = outside }
        // Top and bottom mark: the wall that looks left, to the lamp, is the lit one.
        for y in [472 - 31, 472 + 31] {
          let at = (y + 64) * 2
          let left = mean(image, [(499 + 64) * 2, at, 1, 2])[1], right = mean(image, [(500 + 64) * 2 + 1, at, 1, 2])[1]
          XCTAssertGreaterThan(right, left + 3, "\(name): mark at y \(y)")
        }
      }
    }
  }

  /// Printed text on the plate and the keys keeps the 4.5:1 floor on its own ground. A key that cannot be pressed is dimmed on purpose.
  func testPrintedLabelsKeepTheirContrastFloor() throws {
    typealias Ink = TEDesignParams.DeckPrint
    let r = try renderer()
    func luminance(_ rgb: [Double]) -> Double {
      let c = rgb.map { $0 / 255 <= 0.04045 ? $0 / 255 / 12.92 : pow(($0 / 255 + 0.055) / 1.055, 2.4) }
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    }
    for theme in TEShellScene.themes {
      let dark = theme == "black", image = try r.render(TEShellScene.bundled(theme))
      let range = dark ? Ink.Black.range : Ink.Silver.range, tier = dark ? Ink.Black.tier : Ink.Silver.tier
      // Points: x, y, width, height of plain ground beside the label.
      let labels: [(name: String, ink: [Double], ground: [Int])] = [
        ("wordmark", dark ? Ink.Black.brand : Ink.Silver.brand, [110, 30, 10, 6]),
        ("first range", range, [200, 26, 6, 8]), ("last range", range, [400, 26, 6, 8]),
        ("selected range", Ink.white, [278, 26, 10, 6]),
        ("grey key", dark ? Ink.Black.grey : Ink.Silver.grey, [26, 376, 10, 6]),
        ("number key", dark ? Ink.Black.number : Ink.Silver.number, [26, 250, 10, 6]),
        ("page key", dark ? Ink.Black.page : Ink.Silver.page, [26, 426, 10, 6]),
        ("tier M", tier, [454, 440, 6, 4]), ("tier XH", tier, [550, 440, 6, 4]), ("tier MAX", tier, [552, 498, 6, 4]),
      ]
      for label in labels {
        let ground = mean(image, [(label.ground[0] + 64) * 2, (label.ground[1] + 64) * 2, label.ground[2] * 2, label.ground[3] * 2])
        let a = luminance(label.ink) + 0.05, b = luminance(ground) + 0.05
        XCTAssertGreaterThanOrEqual(max(a / b, b / a), 4.5, "\(theme) \(label.name) on \(ground)")
      }
    }
  }

  /// Glance and the edge widget share the hull code and keep their own finish: mean colours of main before the Deck changed.
  @MainActor
  func testSmallSurfacesKeepTheirFinish() throws {
    let r = try renderer()
    let expected: [String: [[Double]]] = [
      "silver": [[223.64, 223.64, 223.64], [43.65, 43.65, 43.65], [153.26, 153.26, 153.26],
                 [241.79, 241.79, 241.79], [230.57, 230.57, 230.57], [202.01, 202.01, 202.01]],
      "black": [[73.82, 73.82, 74.82], [17.94, 17.94, 18.16], [58.37, 58.37, 58.98],
                 [132.02, 132.02, 132.75], [87.65, 87.65, 88.60], [48.04, 48.04, 49.04]],
    ]
    let boxes = [[20, 8, 40, 16], [600, 20, 60, 12], [362, 74, 80, 4], [300, 0, 60, 3], [2, 300, 3, 60], [697, 300, 3, 60]]
    for theme in TEShellScene.themes {
      let image = try TECompactPlate.render(
        .init(size: CGSize(width: 352, height: 396), radius: 12, reflectionHeight: 352, dark: theme == "black", scale: 2,
              keys: [CGRect(x: 180, y: 12, width: 76, height: 24), CGRect(x: 264, y: 12, width: 76, height: 24)],
              glass: CGRect(x: 10, y: 42, width: 332, height: 344), cells: []), using: r)
      for (box, colour) in zip(boxes, try XCTUnwrap(expected[theme])) {
        for (shown, before) in zip(mean(image, box), colour) { XCTAssertEqual(shown, before, accuracy: 0.6, "\(theme) \(box)") }
      }
    }
  }
}
