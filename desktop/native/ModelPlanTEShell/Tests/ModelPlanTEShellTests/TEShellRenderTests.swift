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
    let retired = Set([23] + Array(62...68) + Array(100...107) + Array(133...139))
    XCTAssertEqual([23, 62, 68, 100, 107, 133, 139].map { TEShellVisuals.parameterNames[$0] },
                   ["pocket.cast", "cast.disabledWeight", "cast.fade1", "slot.contact", "slot.soft1", "knob.castLength", "knob.seat"])
    XCTAssertTrue(used.isDisjoint(with: retired), "a retired parameter is read again")
    XCTAssertEqual(used, Set(0..<TEShellVisuals.parameterNames.count).subtracting(retired))
  }

  /// The aluminium hull reads its lobe from slot 17 of the block (uMetal).
  func testPackedUniformBlockHoldsTheHullMaterial() throws {
    let expected: [String: [Float]] = ["silver": [0.4, 7, 1.45, 0.9], "black": [0.41, 7, 1.35, 0.9]]
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let packed = try TEShellUniforms.pack(scene.uniforms)
      XCTAssertEqual(packed.count * MemoryLayout<Float>.stride, TEShellUniforms.byteCount, theme)
      XCTAssertEqual(Array(packed[68..<72]), try XCTUnwrap(expected[theme]), theme)
      let plain = try TEShellUniforms.pack(scene.uniforms, overrides: ["uMetal": [0, 0, 0, 0]])
      XCTAssertEqual(packed.indices.filter { packed[$0] != plain[$0] }, [68, 69, 70, 71], theme)
    }
  }

  /// Mean colour of small areas of the hull, knob ring, LCD frame and a key slot against the approved aluminium reference of
  /// each finish drawn by WebKit (capture-reference.mjs). The whole-image comparison stays in tools/compare.mjs.
  func testHullMaterialMatchesTheApprovedFinish() throws {
    let r = try renderer()
    // Device pixels of the canvas at DPR 2: x, y, width, height, then the mean R, G, B.
    let areas: [String: [(name: String, box: [Int], mean: [Double])]] = [
      "silver": [
        ("face left", [136, 700, 16, 16], [209.36, 210.36, 211.36]),
        ("face right", [1250, 700, 16, 16], [199.77, 200.73, 201.69]),
        ("face lower right", [1240, 1150, 16, 16], [207.44, 208.44, 209.44]),
        ("knob ring", [1072, 1104, 16, 16], [196.24, 197.21, 199.02]),
        ("LCD edge", [1248, 500, 8, 64], [147.41, 148.13, 148.84]),
        ("key pocket", [188, 226, 40, 8], [149.04, 149.90, 150.78]),
        ("lit top cut", [600, 128, 16, 3], [218.77, 219.81, 220.85]),
        ("lit left cut", [128, 700, 3, 16], [216.52, 217.56, 218.60]),
        ("shadowed bottom cut", [600, 1181, 16, 3], [155.79, 156.60, 157.27]),
        ("knob ring below the cap", [1118, 1120, 16, 6], [138.89, 139.55, 140.90]),
        ("plate below a key", [188, 509, 32, 6], [191.33, 192.22, 193.14]),
        ("LCD glass top", [736, 228, 64, 4], [44.57, 44.75, 44.96]),
        ("slider track top", [572, 164, 64, 4], [160.45, 161.45, 162.45]),
      ],
      "black": [
        ("face left", [136, 700, 16, 16], [54.64, 55.64, 57.64]),
        ("face right", [1250, 700, 16, 16], [52.95, 53.93, 55.92]),
        ("face lower right", [1240, 1150, 16, 16], [52.91, 53.91, 55.91]),
        ("knob ring", [1072, 1104, 16, 16], [49.75, 50.71, 53.57]),
        ("LCD edge", [1248, 500, 8, 64], [42.33, 43.13, 44.70]),
        ("key pocket", [188, 226, 40, 8], [52.03, 52.86, 55.12]),
        ("lit top cut", [600, 128, 16, 3], [84.56, 86.10, 89.21]),
        ("lit left cut", [128, 700, 3, 16], [81.23, 82.62, 85.83]),
        ("shadowed bottom cut", [600, 1181, 16, 3], [40.08, 40.90, 42.44]),
        ("knob ring below the cap", [1118, 1120, 16, 6], [25.78, 26.33, 27.80]),
        ("plate below a key", [188, 509, 32, 6], [49.14, 50.04, 51.85]),
        ("LCD glass top", [736, 228, 64, 4], [13.44, 13.68, 14.17]),
        ("slider track top", [572, 164, 64, 4], [12.15, 13.15, 15.15]),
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
    }
    stats.forEach { emit($0) }
  }

  /// These offscreen frames use the production material path with the two Glance keys and four populated widget cells.
  /// This capture and the next one run last in this class, so the hosted test-log tail includes every part.
  @MainActor
  func testWriteCompactMetalFrames() async throws {
    let r = try renderer()
    let glanceSize = CGSize(width: 368, height: 424)
    let glanceKeys = [
      CGRect(x: 196, y: 20, width: 76, height: 24),
      CGRect(x: 280, y: 20, width: 76, height: 24),
    ]
    let glanceGlass = CGRect(x: 10, y: 50, width: 348, height: 364)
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

  /// The Deck in both finishes at 2x (the size of the WebKit reference) and 1x.
  func testWriteDeckMetalFrames() throws {
    let r = try renderer()
    var lines: [String] = []
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      for (name, dpr) in [(theme, 2.0), (theme + "_1x", 1.0)] {
        let img = try r.render(scene, dpr: dpr)
        XCTAssertEqual(img.width, Int(708 * dpr), name)
        XCTAssertEqual(img.pixel(img.width / 2, img.height / 2).a, 255, name)
        try dump(name, img)
        let gpu = String(format: "%.3f", try gpuMilliseconds(r, scene, dpr))
        lines.append("TESHELL-DECK \(name) \(try TEDeckMeasure(img, scale: Int(dpr), scene: scene).line) gpu \(gpu) ms, median of 50 (\(r.device.name))")
      }
    }
    lines.forEach { emit($0) }
  }

  /// Median GPU time of one draw into an offscreen target. It depends on the Mac, so it is printed, not asserted.
  private func gpuMilliseconds(_ r: TEShellRenderer, _ scene: TEShellScene, _ dpr: Double) throws -> Double {
    let target = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: TEShellRenderer.pixelFormat, width: Int(708 * dpr),
                                                          height: Int(656 * dpr), mipmapped: false)
    target.usage = [.renderTarget]
    target.storageMode = .private
    let texture = try XCTUnwrap(r.device.makeTexture(descriptor: target))
    var times: [Double] = []
    for round in 0..<60 {
      let pass = MTLRenderPassDescriptor()
      pass.colorAttachments[0].texture = texture
      let buffer = try XCTUnwrap(r.queue.makeCommandBuffer())
      try r.encode(scene, dpr: dpr, into: pass, commandBuffer: buffer)
      buffer.commit()
      buffer.waitUntilCompleted()
      if round >= 10 { times.append((buffer.gpuEndTime - buffer.gpuStartTime) * 1000) }
    }
    return times.sorted()[times.count / 2]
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
    // Few long lines: mac-compile prints only the last 60 lines of the test log. Read them from the raw job log:
    // `gh run view --log` stops at a line this long.
    let chunk = 200_000
    let n = (b64.count + chunk - 1) / chunk
    var i = 0, idx = b64.startIndex
    while idx < b64.endIndex {
      let end = b64.index(idx, offsetBy: chunk, limitedBy: b64.endIndex) ?? b64.endIndex
      emit("TESHELL-RAW \(theme) \(img.width)x\(img.height) \(i)/\(n) \(b64[idx..<end])")
      i += 1; idx = end
    }
  }
}
