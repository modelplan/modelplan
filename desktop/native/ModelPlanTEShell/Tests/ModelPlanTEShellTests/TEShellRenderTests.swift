// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanTEShellVisuals
import Metal
import XCTest
@testable import ModelPlanTEShell

/// Spike checks for the Metal Deck shell. The pixel comparison against WebKit runs on Linux (tools/compare.mjs) from
/// the raw render this test prints (TESHELL-RAW lines: raw-deflate, base64), because the WebKit reference is not
/// committed (several MB per theme).
final class TEShellRenderTests: XCTestCase {
  private func renderer() throws -> TEShellRenderer {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    return try TEShellRenderer(device: device)
  }

  func testUniformBlockMatchesShader() throws {
    let r = try renderer()
    XCTAssertEqual(r.uniformBufferSize, TEShellUniforms.byteCount, "Swift packing and the MSL TEUniforms struct disagree")
  }

  /// D833: every light, shadow and material constant is a scene parameter; the table and the shader cannot drift.
  func testD833EveryShaderParameterComesFromTheScene() throws {
    XCTAssertEqual(Set(TEShellVisuals.parameterNames).count, TEShellVisuals.parameterNames.count, "duplicate parameter name")
    for theme in TEShellScene.themes {
      let s = try TEShellScene.bundled(theme)
      XCTAssertEqual(Set(s.params.keys), Set(TEShellVisuals.parameterNames), theme)
      XCTAssertEqual(try TEShellParams.pack(s.params).count, TEShellVisuals.parameterNames.count, theme)
    }
    // The source reads parameters only through P[i] with i inside the table.
    let src = TEShellVisuals.shaderSource
    let re = try NSRegularExpression(pattern: #"P\[(\d+)\]"#)
    let ns = src as NSString
    let used = Set(re.matches(in: src, range: NSRange(location: 0, length: ns.length)).compactMap { Int(ns.substring(with: $0.range(at: 1))) })
    // Shadows follow the height of the part: the old key, slider and knob shadow values keep their index and their value in the
    // scene files, and nothing reads them. Every other parameter is read.
    let retired = Set([23] + Array(82...88) + Array(132...139) + Array(171...177))
    XCTAssertEqual([23, 82, 88, 132, 139, 171, 177].map { TEShellVisuals.parameterNames[$0] },
                   ["pocket.cast", "cast.disabledWeight", "cast.fade1", "slot.contact", "slot.soft1", "knob.castLength", "knob.seat"])
    XCTAssertTrue(used.isDisjoint(with: retired), "a retired parameter is read again")
    XCTAssertEqual(used, Set(0..<TEShellVisuals.parameterNames.count).subtracting(retired))
  }

  /// The aluminium hull is drawn only when slot 17 of the block holds uMetal; a zero there falls back to the D26 plate.
  func testPackedUniformBlockHoldsTheHullMaterial() throws {
    let expected: [String: [Float]] = ["silver": [0.4, 27, 1.45, 0.87], "black": [0.41, 39, 1.45, 0.87]]
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let packed = try TEShellUniforms.pack(scene.uniforms)
      XCTAssertEqual(packed.count * MemoryLayout<Float>.stride, TEShellUniforms.byteCount, theme)
      XCTAssertEqual(Array(packed[68..<72]), try XCTUnwrap(expected[theme]), theme)
      let plain = try TEShellUniforms.pack(scene.uniforms, overrides: ["uMetal": [0, 0, 0, 0]])
      XCTAssertEqual(packed.indices.filter { packed[$0] != plain[$0] }, [68, 69, 70, 71], theme)
    }
  }

  /// Mean colour of small areas of the hull, knob ring, LCD edge and a key pocket against the approved finish drawn by
  /// WebKit (capture-reference.mjs). The lit cut of the outer hull (D910: narrower, and softer on black and silver) is
  /// measured on the top and left edges; the shadowed bottom cut keeps the earlier cut. Four areas sit in shadows that follow
  /// the height of the part: the knob ring below the cap, the plate between two key pockets, the top of the LCD glass and the
  /// top of the slider track. The whole-image comparison stays in tools/compare.mjs.
  func testHullMaterialMatchesTheApprovedFinish() throws {
    let r = try renderer()
    // Device pixels of the canvas at DPR 2: x, y, width, height, then the mean R, G, B.
    let areas: [String: [(name: String, box: [Int], mean: [Double])]] = [
      "silver": [
        ("face left", [136, 700, 16, 16], [224.52, 224.52, 224.52]),
        ("face right", [1250, 700, 16, 16], [200.77, 200.77, 200.77]),
        ("face lower right", [1240, 1150, 16, 16], [198.48, 198.48, 198.48]),
        ("knob ring", [1072, 1104, 16, 16], [160.66, 161.46, 162.29]),
        ("LCD edge", [1248, 500, 8, 64], [185.13, 185.13, 185.13]),
        ("key pocket", [188, 226, 40, 8], [114.10, 114.35, 114.87]),
        ("lit top cut", [600, 128, 16, 3], [240.13, 240.13, 240.13]),
        ("lit left cut", [128, 700, 3, 16], [233.54, 233.54, 233.54]),
        ("shadowed bottom cut", [600, 1181, 16, 3], [154.31, 154.31, 154.31]),
        ("knob ring below the cap", [1118, 1120, 16, 6], [157.76, 158.60, 159.46]),
        ("plate below a key", [188, 509, 32, 6], [207.77, 207.77, 207.77]),
        ("LCD glass top", [736, 228, 64, 4], [96.77, 96.77, 96.77]),
        ("slider track top", [572, 164, 64, 4], [172.81, 172.81, 172.81]),
      ],
      "black": [
        ("face left", [136, 700, 16, 16], [77.26, 77.26, 78.26]),
        ("face right", [1250, 700, 16, 16], [52.02, 52.02, 52.96]),
        ("face lower right", [1240, 1150, 16, 16], [42.75, 42.75, 43.75]),
        ("knob ring", [1072, 1104, 16, 16], [35.33, 36.96, 40.29]),
        ("LCD edge", [1248, 500, 8, 64], [59.17, 59.17, 59.92]),
        ("key pocket", [188, 226, 40, 8], [47.28, 47.79, 49.18]),
        ("lit top cut", [600, 128, 16, 3], [123.48, 123.48, 124.23]),
        ("lit left cut", [128, 700, 3, 16], [107.56, 107.56, 108.42]),
        ("shadowed bottom cut", [600, 1181, 16, 3], [28.19, 28.19, 28.92]),
        ("knob ring below the cap", [1118, 1120, 16, 6], [34.43, 35.93, 39.00]),
        ("plate below a key", [188, 509, 32, 6], [67.20, 67.20, 68.12]),
        ("LCD glass top", [736, 228, 64, 4], [22.65, 22.65, 22.91]),
        ("slider track top", [572, 164, 64, 4], [29.36, 31.36, 34.36]),
      ],
    ]
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let img = try r.render(scene)
      for area in try XCTUnwrap(areas[theme]) {
        let (x, y, w, h) = (area.box[0], area.box[1], area.box[2], area.box[3])
        var sum = [0.0, 0.0, 0.0]
        for row in y..<(y + h) {
          for column in x..<(x + w) {
            let p = img.pixel(column, row)
            sum[0] += Double(p.r); sum[1] += Double(p.g); sum[2] += Double(p.b)
          }
        }
        for channel in 0..<3 {
          XCTAssertEqual(sum[channel] / Double(w * h), area.mean[channel], accuracy: 1.5, "\(theme) \(area.name) channel \(channel)")
        }
      }
      var uniforms = scene.uniforms
      uniforms["uMetal"] = [0, 0, 0, 0]
      let plain = try r.render(TEShellScene(theme: scene.theme, source: scene.source, browser: scene.browser, size: scene.size,
                                            pixels: scene.pixels, dpr: scene.dpr, uniforms: uniforms, params: scene.params))
      XCTAssertEqual(plain.pixel(plain.width / 2, plain.height / 2).a, 255, "\(theme): the D26 plate still draws")
      XCTAssertNotEqual(plain.rgba, img.rgba, theme)
    }
  }

  func testOverrideChangesOnlyItsParameter() throws {
    let s = try TEShellScene.bundled("silver")
    let base = try TEShellParams.pack(s.params)
    let moved = try TEShellParams.pack(s.params, overrides: ["lcd.wall": 3.0])
    let i = TEShellVisuals.parameterNames.firstIndex(of: "lcd.wall")!
    XCTAssertEqual(moved[i], 3.0)
    XCTAssertEqual(zip(base, moved).filter { $0 != $1 }.count, 1)
    XCTAssertThrowsError(try TEShellParams.pack(s.params, overrides: ["no.such.param": 1]))
  }

  func testScenesUseOnlyKnownUniforms() throws {
    for theme in TEShellScene.themes {
      let s = try TEShellScene.bundled(theme)
      XCTAssertNoThrow(try TEShellUniforms.pack(s.uniforms), theme)
      XCTAssertEqual(s.dpr, 2, theme)
    }
  }

  /// A decodable scene that lacks geometry is refused: TEShellUniforms.pack zero-fills a missing uniform, which would
  /// mount a deck whose plate has zero device size and leave the hull undrawn.
  func testCheckDrawableRefusesAnIncompleteScene() throws {
    for theme in TEShellScene.themes {
      let s = try TEShellScene.bundled(theme)
      XCTAssertNoThrow(try s.checkDrawable(), theme)
      for name in TEShellUniforms.layout.keys where !TEShellUniforms.unset.contains(name) {
        var uniforms = s.uniforms
        XCTAssertNotNil(uniforms.removeValue(forKey: name), "\(theme) sets \(name)")
        let incomplete = TEShellScene(theme: s.theme, source: s.source, browser: s.browser, size: s.size, pixels: s.pixels,
                                      dpr: s.dpr, uniforms: uniforms, params: s.params)
        XCTAssertThrowsError(try incomplete.checkDrawable(), "\(theme) without \(name)")
      }
      let invalid: [String: [Double]] = ["uDevice": [0, 528], "uRecK": [0], "uDpr": [1e-100], "uOrigin": [64]]
      for (name, values) in invalid {
        var flat = s.uniforms
        flat[name] = values
        XCTAssertThrowsError(try TEShellScene(theme: s.theme, source: s.source, browser: s.browser, size: s.size, pixels: s.pixels,
                                              dpr: s.dpr, uniforms: flat, params: s.params).checkDrawable(), "\(theme) \(name) \(values)")
      }
    }
  }

  func testD822RendersStaticShellAtPrototypeSize() throws {
    let r = try renderer()
    var stats: [String] = []
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let started = Date()
      let img = try r.render(scene)
      let ms = Int(Date().timeIntervalSince(started) * 1000)
      XCTAssertEqual([img.width, img.height], scene.pixels, theme)
      // Plate centre is opaque; the pad corner outside the plate is empty.
      let c = img.pixel(img.width / 2, img.height / 2)
      XCTAssertEqual(c.a, 255, theme)
      XCTAssertEqual(img.pixel(0, 0).a, 0, theme)
      // Plate G near the top-left corner patch (Astra's four-corner metric at DPR 2).
      let pad = Int((64 * scene.dpr).rounded())
      var sum = 0
      for y in 0..<11 { for x in 0..<72 { sum += Int(img.pixel(pad + 43 + x, pad + 15 + y).g) } }
      let g = Double(sum) / Double(72 * 11)
      stats.append("TESHELL-STAT \(theme) \(img.width)x\(img.height) \(ms) ms device=\(r.device.name) topLeftG=\(String(format: "%.2f", g))")
      if theme == "silver" { XCTAssert((200...250).contains(g), "silver plate G \(g)") } else { XCTAssert(g < 90, "black plate G \(g)") }
      try dump(theme, img)
    }
    // After the dumps: mac-compile shows only the last 60 lines of the test log.
    stats.forEach { emit($0) }
  }

  /// These offscreen frames use the production material path with the two Glance keys and four populated widget cells.
  /// Keep the capture late in this class so the hosted test-log tail includes every part.
  @MainActor
  func testWriteCompactMetalFrames() async throws {
    let r = try renderer()
    let glanceSize = CGSize(width: 352, height: 396)
    let glanceKeys = [
      CGRect(x: 180, y: 12, width: 76, height: 24),
      CGRect(x: 264, y: 12, width: 76, height: 24),
    ]
    let glanceGlass = CGRect(x: 10, y: 42, width: 332, height: 344)
    for theme in TEShellScene.themes {
      for scale in [CGFloat(1), 2] {
        let glance = TECompactPlate.Request(size: glanceSize, radius: 12, reflectionHeight: 352,
                                            dark: theme == "black", scale: scale,
                                            keys: glanceKeys, glass: glanceGlass, cells: [])
        try capture("glance", theme, glance, using: r)
        for (width, footer) in [(48, 6), (56, 8), (64, 10)] {
          let side = CGFloat(width)
          let cells = (0..<4).map { index in
            CGRect(x: 0, y: 26 + CGFloat(index) * (side + 2), width: side, height: side)
          }
          let height = cells[3].maxY + CGFloat(footer)
          let widget = TECompactPlate.Request(size: CGSize(width: side, height: height), radius: 9,
                                             reflectionHeight: height, dark: theme == "black", scale: scale,
                                             keys: [CGRect(x: 4, y: 4, width: side - 8, height: 18)],
                                             glass: nil, cells: cells)
          try capture("widget_\(width)", theme, widget, using: r)
        }
      }
    }
  }

  @MainActor
  private func capture(_ surface: String, _ theme: String, _ request: TECompactPlate.Request,
                       using renderer: TEShellRenderer) throws {
    let name = "\(surface)_\(theme)_\(Int(request.scale))x"
    let img = try TECompactPlate.render(request, using: renderer)
    XCTAssertEqual(img.width, Int(request.size.width * request.scale), name)
    XCTAssertEqual(img.height, Int(request.size.height * request.scale), name)
    XCTAssertEqual(img.pixel(img.width / 2, img.height / 2).a, 255, name)
    XCTAssertEqual(img.pixel(0, 0).a, 0, name)
    try dump(name, img)
  }

  /// One unbuffered write per line: print() is block-buffered when the log is a file, and XCTest's own lines then land in
  /// the middle of a dump line (seen in the first hosted run).
  private func emit(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
  }

  /// Prints the raw premultiplied render for the Linux comparison.
  private func dump(_ theme: String, _ img: TEShellImage) throws {
    let z = try (Data(img.rgba) as NSData).compressed(using: .zlib) as Data
    let b64 = z.base64EncodedString()
    // Few long lines: mac-compile prints only the last 60 lines of the test log.
    let chunk = 48_000
    let n = (b64.count + chunk - 1) / chunk
    var i = 0, idx = b64.startIndex
    while idx < b64.endIndex {
      let end = b64.index(idx, offsetBy: chunk, limitedBy: b64.endIndex) ?? b64.endIndex
      emit("TESHELL-RAW \(theme) \(img.width)x\(img.height) \(i)/\(n) \(b64[idx..<end])")
      i += 1; idx = end
    }
  }
}
