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

  init(_ image: TEShellImage, scale: Int, scene: TEShellScene, flat: TEShellImage) throws {
    func green(_ x: Int, _ y: Int) -> Double { Double(image.pixel(x, y).g) }
    let key = Self.key, left = (64 + key.x) * scale, top = (64 + key.y) * scale
    let right = left + key.w * scale, bottom = top + key.h * scale
    let midX = (left + right) / 2, midY = (top + bottom) / 2
    /// Mean over 20 pt along the side; depth 0 is the first pixel outside the cap, -1 the first one inside.
    func profile(_ side: String, _ depth: Int, _ other: TEShellImage? = nil) -> Double {
      func green(_ x: Int, _ y: Int) -> Double { Double((other ?? image).pixel(x, y).g) }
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
    let tone = try XCTUnwrap(scene.uniforms["uSeamLight"])[1]
    slot = Self.sides.map { side in
      // The slot ends inside the first point, so the next pixels show the plate at its mouth.
      let mouth = profile(side, scale)
      return (0..<scale).reduce(0.0) { $0 + (mouth - profile(side, $1)) / (mouth - tone) } / Double(scale)
    }
    // The approved face itself changes from top to bottom. Measure the bevel against the
    // matching flat face, including the same grain, so the ramp cannot count as shoulder.
    shoulder = Self.sides.map { side in
      var width = 0
      for depth in 0..<2 * scale {
        let difference = abs(profile(side, -1 - depth) - profile(side, -1 - depth, flat))
        if difference > 0.5 { width = depth + 1 }
      }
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

/// The approved metal of the Deck, Glance and the edge widget. The mean colours are in TEShellRenderTests; these are the rules behind them.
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
      let scene = try TEShellScene.bundled(theme)
      let width = try XCTUnwrap(scene.params["keySlot.width"])
      // Isolate geometry from the lower lip, reflected light and the cast shadow.
      for scale in [1, 2] {
        let name = "\(theme) \(scale)x"
        r.parameterOverrides = ["shadow.key.alpha": 0, "lip.alpha": 0, "seam.bounce": 0]
        let image = try r.render(scene, dpr: Double(scale))
        r.parameterOverrides["key.bevelAlpha"] = 0
        let flat = try r.render(scene, dpr: Double(scale))
        let measured = try TEDeckMeasure(image, scale: scale, scene: scene, flat: flat)
        XCTAssertEqual(measured.cap.w, 76, name)
        XCTAssertEqual(measured.cap.h, 40, name)
        XCTAssertEqual(measured.pitch, 48, name)
        for (side, value) in zip(TEDeckMeasure.sides, measured.slot) {
          XCTAssertGreaterThan(value, width - 0.05, "\(name) slot \(side)")
          XCTAssertLessThan(value, width + 0.25, "\(name) slot \(side)")
        }
        let spread = try XCTUnwrap(measured.slot.max()) - XCTUnwrap(measured.slot.min())
        print("TESHELL-SLOT \(name) without the key shadow: spread \(String(format: "%.3f", spread)) \(measured.line)")
        XCTAssertLessThan(spread, 0.08, "\(name): one slot width")
        // The shoulder is 0.7 pt with one soft pixel edge: one whole point at both scales.
        for (side, value) in zip(TEDeckMeasure.sides, measured.shoulder) { XCTAssertEqual(value, 1, "\(name) shoulder \(side)") }
      }
    }
  }

  /// Isolate width from length and the lit wall. Only the five labelled directions gain ink.
  func testFiveMainTicksAreWiderThanTheMinorTicks() throws {
    let r = try renderer()
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      r.parameterOverrides = ["tick.wall": 0]
      let actual = try r.render(scene)
      r.parameterOverrides["tick.major"] = try XCTUnwrap(scene.params["tick.minor"])
      let thin = try r.render(scene)
      var extra = Array(repeating: 0, count: 30)
      for y in -65..<65 {
        for x in -65..<65 {
          let dx = Double(x) + 0.5, dy = Double(y) + 0.5
          guard (58...62).contains(hypot(dx, dy)) else { continue }
          let index = (Int((atan2(dx, -dy) * 15 / .pi).rounded()) + 30) % 30
          // Around the approved knob centre (496, 472).
          let a = Int(actual.pixel((496 + 64) * 2 + x, (472 + 64) * 2 + y).g)
          let b = Int(thin.pixel((496 + 64) * 2 + x, (472 + 64) * 2 + y).g)
          extra[index] += theme == "black" ? a - b : b - a
        }
      }
      for (index, gain) in extra.enumerated() {
        if [0, 5, 10, 20, 25].contains(index) {
          XCTAssertGreaterThan(gain, 100, "\(theme) tick \(index)")
        } else {
          XCTAssertEqual(gain, 0, "\(theme) tick \(index)")
        }
      }
    }
  }

  /// The pointer turns, the lamp does not: the shaded wall of its slot is the one on the lamp side at every angle.
  func testPointerShadowAndCutMarksStayLitFromTheOneLamp() throws {
    let r = try renderer(), layout = try deck()
    let tuning = r.parameterOverrides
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
            let p = image.pixel((496 + 64) * 2 + column, (472 + 64) * 2 + row)
            if (24...34).contains(hypot(x, y)) { outside += [p.r, p.g, p.b] }
            let across = cos(angle) * x + sin(angle) * y, along = -sin(angle) * x + cos(angle) * y + 14
            guard hypot(across, max(abs(along) - 4.8, 0)) <= 0.95 else { continue }
            let shade = 255 - Double(p.g)
            weight += shade
            // Offset from the middle of the pointer, along the direction to the lamp (-.42, -.907).
            towardsLamp -= shade * (0.42 * (x - 14 * sin(angle)) + 0.907 * (y + 14 * cos(angle)))
          }
        }
        XCTAssertGreaterThan(weight, 20, "\(name): the slot has a shaded wall")
        XCTAssertGreaterThan(towardsLamp / weight, 0.4, "\(name): the shaded wall is on the lamp side")
        // The marks belong to the fixed ring: nothing on it moves with the knob.
        if let ring { XCTAssertEqual(outside, ring, name) } else { ring = outside }
        // Top and bottom mark: the wall that looks left, to the lamp, is the lit one. The grain is fixed to the window, not
        // to the knob, and in silver it is stronger than the bottom wall: measure without it, against the marks with no lit wall.
        r.parameterOverrides = tuning.merging(["grain.sigma": 0]) { $1 }
        let clean = try r.render(scene, frame: frame, layout: layout)
        r.parameterOverrides["tick.wall"] = 0
        let unlit = try r.render(scene, frame: frame, layout: layout)
        r.parameterOverrides = tuning
        for y in [472 - 31, 472 + 30] {
          let at = (y + 64) * 2
          let walls = [[(495 + 64) * 2, at, 1, 2], [(496 + 64) * 2 + 1, at, 1, 2]]
          let left = mean(clean, walls[0]), right = mean(clean, walls[1])
          XCTAssertGreaterThan(right[1], left[1], "\(name): mark at y \(y)")
          XCTAssertEqual(left, mean(unlit, walls[0]), "\(name): the wall away from the lamp at y \(y) catches no light")
          let gain = zip(right, mean(unlit, walls[1])).reduce(0) { $0 + $1.0 - $1.1 }
          XCTAssertGreaterThan(gain, 3, "\(name): the lit wall at y \(y), red, green and blue together")
        }
      }
    }
  }

  /// Printed text on the plate and the keys keeps the 4.5:1 floor on its own ground. A key that cannot be pressed is dimmed on purpose.
  @MainActor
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
        ("selected range", dark ? Ink.Black.rangeSelected : Ink.Silver.rangeSelected, [278, 26, 10, 6]),
        ("grey key", dark ? Ink.Black.grey : Ink.Silver.grey, [26, 376, 10, 6]),
        ("number key", dark ? Ink.Black.number : Ink.Silver.number, [26, 250, 10, 6]),
        ("page key", dark ? Ink.Black.page : Ink.Silver.page, [26, 426, 10, 6]),
        ("tier M", tier, [450, 440, 6, 4]), ("tier XH", tier, [546, 440, 6, 4]), ("tier MAX", tier, [548, 498, 6, 4]),
      ]
      for label in labels {
        let ground = mean(image, [(label.ground[0] + 64) * 2, (label.ground[1] + 64) * 2, label.ground[2] * 2, label.ground[3] * 2])
        let a = luminance(label.ink) + 0.05, b = luminance(ground) + 0.05
        XCTAssertGreaterThanOrEqual(max(a / b, b / a), 4.5, "\(theme) \(label.name) on \(ground)")
      }
      // Glance's page writes the names of its two keys on the caps drawn here.
      let glance = try TECompactPlate.render(glancePlate(dark: dark), using: r), ink = luminance(dark ? Ink.Black.grey : Ink.Silver.grey) + 0.05
      for x in [396, 572, 692] {
        XCTAssertGreaterThanOrEqual(ink / (luminance(mean(glance, [x, 44, 10, 12])) + 0.05), 4.5, "\(theme) Glance key at \(x)")
      }
    }
  }

  /// #4036: faces now take the same local light at every position, with a brighter top bevel.
  func testEqualKeysShareTheSameLocalLight() throws {
    let r = try renderer()
    for theme in TEShellScene.themes {
      let image = try r.render(TEShellScene.bundled(theme))
      func key(_ x: Int, _ y: Int, _ offset: Int) -> Double {
        mean(image, [(x + 6 + 64) * 2, (y + 64) * 2 + offset, 40, 3])[1]
      }
      for (x, y) in [(20, 52), (20, 372), (20, 420), (272, 420)] {
        XCTAssertGreaterThan(key(x, y, 0), key(x, y, 77) + 10, theme)
      }
      XCTAssertEqual(key(20, 372, 60), key(20, 52, 60), accuracy: 0.7, theme)
      XCTAssertEqual(key(272, 420, 60), key(20, 420, 60), accuracy: 0.7, theme)
    }
  }

  /// Compare the production paths at equal fractions of differently sized windows. Remove
  /// controls and screens so each probe reads exposed metal, including the centre.
  @MainActor
  func testOneAluminiumAcrossWindows() throws {
    let r = try renderer()
    for theme in TEShellScene.themes {
      let source = try TEShellScene.bundled(theme)
      var uniforms = source.uniforms
      uniforms["uNB"] = [0]; uniforms["uNW"] = [0]; uniforms["uKnob"] = [-10000, -10000, 0, 0]
      let deck = TEShellScene(theme: theme, source: source.source, browser: source.browser, size: source.size,
                              pixels: source.pixels, dpr: source.dpr, uniforms: uniforms, params: source.params)
      let dark = theme == "black"
      let windows: [(TECompactPlate.Surface, CGSize, CGFloat)] = [
        (.glance, glancePlate(dark: dark).size, 12),
        (.widget(dockedTo: nil), widgetPlate(dark: dark, dockedTo: nil).size, 9),
        (.card, CGSize(width: 240, height: 180), 12),
      ]
      var plates = [(try r.render(deck), 128)]
      for (surface, size, radius) in windows {
        let request = TECompactPlate.Request(surface: surface, size: size, radius: radius, dark: dark,
                                             scale: 2, keys: [], glass: nil, cells: [])
        plates.append((try TECompactPlate.render(request, using: r), 0))
      }
      // The bare widget exposes the straight cut that the readout cells cover.
      // Average depths 0.5 and 1.5 px at mid-height. For f = 0.42, add rollShade
      // * 0.9*f*exp(-depth/3.4), mix toward cutShade by 0.55*f^0.7*[1,0.6],
      // then toward cutLit by reflA*f^0.6*[0.5,0]. Grain averages to zero.
      let widget = plates[2].0
      XCTAssertEqual(mean(widget, [widget.width - 2, widget.height / 2 - 24, 2, 48])[1],
                     dark ? 44.26 : 202.52, accuracy: 1.5, "floating cut, \(theme)")
      for x in [0.18, 0.5, 0.82] {
        for y in [0.06, 0.5, 0.94] {
          let samples = plates.map { image, pad in
            let left = Int((Double(image.width - 2 * pad) * x).rounded()) + pad - 8
            let top = Int((Double(image.height - 2 * pad) * y).rounded()) + pad - 8
            return mean(image, [left, top, 16, 16])
          }
          for channel in 0..<3 {
            let values = samples.map { $0[channel] }
            let spread = try XCTUnwrap(values.max()) - XCTUnwrap(values.min())
            XCTAssertLessThanOrEqual(spread, 1.5, "\(theme) (\(x), \(y)) channel \(channel): \(values)")
          }
        }
      }
      let image = plates[0].0
      let top = mean(image, [140, 140, 40, 16])[1], bottom = mean(image, [1240, 1150, 16, 16])[1]
      XCTAssertEqual(top - bottom, dark ? 11.3 : 3.95, accuracy: 0.5, theme)
      // The upper-left lift must not raise the mean. Equal-area grid, clear of the turned edge.
      var green = 0.0
      for y in 0..<16 {
        for x in 0..<16 {
          green += mean(image, [128 + (2 * x + 1) * 1160 / 32 - 8, 128 + (2 * y + 1) * 1056 / 32 - 8, 16, 16])[1]
        }
      }
      XCTAssertEqual(green / 256, dark ? 49 : 215.25, accuracy: 0.15, theme)
    }
  }

  /// A key is low: its shadow hugs the foot, still shows two points below the key and is gone 4 points below it. The knob
  /// cap stands higher and throws a longer one.
  func testKeyShadowIsShortAndTheKnobShadowIsNot() throws {
    let r = try renderer()
    for theme in TEShellScene.themes {
      let image = try r.render(TEShellScene.bundled(theme))
      // The plate between two number keys, from the lower edge of the upper one at y 504 (2x).
      let foot = mean(image, [188, 505, 72, 2])[1], two = mean(image, [188, 508, 72, 1])[1]
      let near = mean(image, [188, 512, 72, 2])[1], open = mean(image, [188, 514, 72, 2])[1]
      XCTAssertLessThan(foot, 0.8 * open, "\(theme): the foot of the key is dark")
      XCTAssertLessThan(two, 0.96 * open, "\(theme): the shadow still shows two points below the key")
      XCTAssertEqual(near, open, accuracy: 2, "\(theme): the plate is clear 4 points below the key")
      let ring = mean(image, [1064, 1104, 16, 16])[1], under = mean(image, [1110, 1120, 16, 6])[1]
      XCTAssertLessThan(under, 0.8 * ring, "\(theme): the ring lies in the shadow of the cap")
    }
  }

  /// The large screen lies below the plate: its wall under the lamp is dark, the opposite one catches the light. The small
  /// model screen is flat behind one thin outline.
  func testLargeScreenIsRecessedAndTheSmallOneIsFlatInBothFinishes() throws {
    let r = try renderer()
    for theme in TEShellScene.themes {
      let image = try r.render(TEShellScene.bundled(theme))
      func green(_ box: [Int]) -> Double { mean(image, box)[1] }
      let left = (102 + 64) * 2, top = (50 + 64) * 2, right = left + 920, bottom = top + 728
      XCTAssertGreaterThan(green([right - 4, 588, 3, 40]), green([left + 1, 588, 3, 40]) + 25, "\(theme): right wall against left")
      XCTAssertGreaterThan(green([800, bottom - 4, 40, 3]), green([800, top + 1, 40, 3]) + 25, "\(theme): lower wall against upper")
      let small = (354 + 64) * 2
      XCTAssertGreaterThan(green([small + 159, 1050, 1, 20]), green([small, 1050, 1, 20]) + 50, "\(theme): the outline is lit away from the lamp")
      XCTAssertEqual(green([small + 2, 1050, 4, 20]), green([small + 154, 1050, 4, 20]), accuracy: 1, "\(theme): no wall inside the outline")
    }
  }

  @MainActor
  private func glancePlate(dark: Bool) -> TECompactPlate.Request {
    .init(surface: .glance, size: CGSize(width: 368, height: 424), radius: 12, dark: dark, scale: 2,
          keys: [CGRect(x: 196, y: 20, width: 76, height: 24), CGRect(x: 280, y: 20, width: 76, height: 24)],
          glass: CGRect(x: 10, y: 50, width: 348, height: 364), cells: [])
  }

  @MainActor
  private func widgetPlate(dark: Bool, dockedTo edge: CGRectEdge?, side: Int = 56) -> TECompactPlate.Request {
    // Four cells, and the foot of 6, 8 and 10 points of the three sizes.
    .init(surface: .widget(dockedTo: edge), size: CGSize(width: side, height: 26 + 4 * side + 6 + side / 4 - 6), radius: 9, dark: dark, scale: 2,
          keys: [CGRect(x: 4, y: 4, width: side - 8, height: 18)], glass: nil,
          cells: (0..<4).map { CGRect(x: 0, y: 26 + (side + 2) * $0, width: side, height: side) })
  }

  @MainActor
  func testWidgetGlassReachesBothEndsOfEachCell() throws {
    let r = try renderer()
    for dark in [false, true] {
      let request = widgetPlate(dark: dark, dockedTo: nil)
      let image = try TECompactPlate.render(request, using: r)
      for (index, cell) in request.cells.enumerated() {
        let glass = mean(image, [20, Int(cell.midY * 2), 60, 1])
        for y in [Int(cell.minY * 2) + (index == 0 ? 1 : 0), Int(cell.maxY * 2) - (index == request.cells.count - 1 ? 2 : 1)] {
          XCTAssertEqual(mean(image, [20, y, 60, 1]), glass, "glass at row \(y), dark=\(dark)")
        }
      }
      XCTAssertGreaterThan(mean(image, [20, Int(request.cells[0].minY * 2), 60, 1])[1], 23)
      XCTAssertGreaterThan(mean(image, [20, Int(request.cells.last!.maxY * 2) - 1, 60, 1])[1], 39)
    }
  }

  @MainActor
  func testWidgetSeparatorsKeepEveryRowOfBareAluminium() throws {
    let r = try renderer()
    for dark in [false, true] {
      let request = widgetPlate(dark: dark, dockedTo: nil)
      let image = try TECompactPlate.render(request, using: r)
      let bare = TECompactPlate.Request(surface: request.surface, size: request.size, radius: request.radius,
                                        dark: dark, scale: request.scale, keys: request.keys, glass: nil, cells: [])
      let plate = try TECompactPlate.render(bare, using: r)
      for (above, below) in zip(request.cells, request.cells.dropFirst()) {
        for y in Int(above.maxY * 2)..<Int(below.minY * 2) {
          let row = [20, y, 60, 1]
          // Allow sub-level rounding at the boundary of the antialiasing footprint.
          for (shown, expected) in zip(mean(image, row), mean(plate, row)) {
            XCTAssertEqual(shown, expected, accuracy: 0.1, "separator at row \(y), dark=\(dark)")
          }
        }
      }
    }
  }

  /// #4036, original 2x patches. CPU references include the new seam, cut and reflected lip.
  @MainActor
  func testGlanceAndTheWidgetMatchTheApprovedMaterial() throws {
    let r = try renderer()
    typealias Patch = (box: [Int], silver: [Double], black: [Double])
    let glance: [Patch] = [
      ([20, 8, 40, 16], [215.33, 217.33, 219.33], [55.57, 56.57, 59.57]),
      ([632, 36, 60, 12], [108.83, 110.01, 113.33], [66.61, 67.46, 70.92]),
      ([394, 90, 80, 4], [193.97, 195.66, 197.33], [40.89, 41.67, 44.05]),
      ([300, 0, 60, 3], [239.64, 240.43, 241.33], [111.24, 112.76, 116.83]),
      ([2, 300, 3, 60], [216.01, 217.9, 219.83], [55.45, 56.49, 59.56]),
      ([729, 300, 3, 60], [212.13, 214.13, 216.13], [46.7, 47.7, 50.7]),
      ([672, 832, 40, 8], [211.73, 213.73, 215.73], [44.82, 45.82, 48.82]),
    ]
    let widget: [Patch] = [
      ([30, 14, 40, 10], [89.99, 90.99, 94.99], [78.6, 79.6, 83.6]),
      ([50, 2, 12, 2], [221.21, 222.92, 224.71], [62.21, 63.21, 66.5]),
      ([20, 165, 60, 2], [213.62, 215.62, 217.62], [48.99, 49.99, 52.99]),
      ([40, 516, 30, 6], [211.03, 213.03, 215.03], [44.85, 45.85, 48.85]),
      ([40, 0, 30, 3], [239.43, 240.23, 241.08], [110.88, 112.39, 116.48]),
    ]
    for dark in [false, true] {
      for (name, request, patches) in [("glance", glancePlate(dark: dark), glance), ("widget", widgetPlate(dark: dark, dockedTo: nil), widget)] {
        let image = try TECompactPlate.render(request, using: r)
        for patch in patches {
          for (shown, approved) in zip(mean(image, patch.box), dark ? patch.black : patch.silver) {
            XCTAssertEqual(shown, approved, accuracy: 1.5, "\(name) \(dark ? "black" : "silver") \(patch.box)")
          }
        }
      }
    }
  }

  /// Docked, the body goes on past the screen: no corner and no cut edge on that side, and every other side as when it floats.
  @MainActor
  func testDockedWidgetHasNoEdgeOnTheScreenSide() throws {
    let r = try renderer()
    let corners: [CGRectEdge: [Int]] = [.minXEdge: [0, 2], .maxXEdge: [1, 3], .minYEdge: [0, 1], .maxYEdge: [2, 3]]
    for dark in [false, true] {
      let floating = try TECompactPlate.render(widgetPlate(dark: dark, dockedTo: nil), using: r)
      let places = [(0, 0), (floating.width - 1, 0), (0, floating.height - 1), (floating.width - 1, floating.height - 1)]
      XCTAssertEqual(places.map { floating.pixel($0.0, $0.1).a }, [0, 0, 0, 0], "a floating body is rounded all round")
      for (edge, square) in corners {
        let docked = try TECompactPlate.render(widgetPlate(dark: dark, dockedTo: edge), using: r)
        for (index, place) in places.enumerated() {
          XCTAssertEqual(docked.pixel(place.0, place.1).a, square.contains(index) ? 255 : 0, "\(edge) dark \(dark) corner \(index)")
        }
      }
      let docked = try TECompactPlate.render(widgetPlate(dark: dark, dockedTo: .maxXEdge), using: r)
      let plate = mean(docked, [90, 516, 12, 6])[1]
      XCTAssertEqual(mean(docked, [104, 516, 8, 6])[1], plate, accuracy: 3, "dark \(dark): plain plate up to the screen edge")
      // At 2x the 9 pt corner is centred at (94,510). For each pixel centre take
      // depth = 18 - distance to centre and coverage = clamp(depth + 0.5) (mean 0.574).
      // Apply the approved roll, cut shade and reflection along the radial normal, mix
      // in the uncovered rim, then average coverage * green (zero-mean grain).
      XCTAssertEqual(mean(floating, [106, 516, 6, 6])[1], dark ? 23.02 : 113.26, accuracy: 1.5, "floating corner, dark=\(dark)")
      XCTAssertEqual(mean(docked, [40, 0, 30, 3])[1], mean(floating, [40, 0, 30, 3])[1], accuracy: 1.5, "the free sides stay as they are")
    }
  }

  /// #3272: small and large are the same metal as medium, neither scaled nor stretched: the corners, the lit edge, the cap
  /// and the foot keep their measures in points, floating and docked.
  @MainActor
  func testSmallAndLargeWidgetsKeepTheMediumMetal() throws {
    let r = try renderer(), corner = 24
    for dark in [false, true] {
      for edge in [nil, CGRectEdge.maxXEdge, .minXEdge] {
        let medium = try TECompactPlate.render(widgetPlate(dark: dark, dockedTo: edge), using: r)
        for side in [48, 64] {
          let name = "\(side) \(dark ? "black" : "silver") \(edge.map { "docked \($0.rawValue)" } ?? "floating")"
          let request = widgetPlate(dark: dark, dockedTo: edge, side: side)
          let plate = try TECompactPlate.render(request, using: r)
          XCTAssertEqual([plate.width, plate.height], [side * 2, Int(request.size.height) * 2], name)
          var differing = 0
          for y in 0..<corner {
            for x in 0..<corner {
              for (right, bottom) in [(false, false), (true, false), (false, true), (true, true)] {
                func alpha(_ image: TEShellImage) -> Int {
                  Int(image.pixel(right ? image.width - 1 - x : x, bottom ? image.height - 1 - y : y).a)
                }
                if abs(alpha(plate) - alpha(medium)) > 2 { differing += 1 }
              }
            }
          }
          XCTAssertEqual(differing, 0, "\(name): the corners have one radius")
          // From the left and top edges in device pixels: the lit edge, the plate over the cap, and the cap.
          for box in [[40, 0, 30, 3], [50, 2, 12, 2], [30, 14, 40, 10]] {
            for (shown, expected) in zip(mean(plate, box), mean(medium, box)) {
              XCTAssertEqual(shown, expected, accuracy: 4, "\(name) \(box)")
            }
          }
        }
      }
    }
  }
}
