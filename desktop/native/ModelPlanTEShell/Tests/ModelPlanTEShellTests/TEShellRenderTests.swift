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
    XCTAssertEqual(used, Set(TEShellVisuals.parameterNames.indices))
  }

  /// The midtone is explicit in the new three-stop finish. No legacy specular lobe.
  func testPackedUniformBlockHoldsTheHullMaterial() throws {
    let slot = try XCTUnwrap(TEShellUniforms.layout["uMiddle"]).slot * 4
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      let packed = try TEShellUniforms.pack(scene.uniforms)
      XCTAssertEqual(packed.count * MemoryLayout<Float>.stride, TEShellUniforms.byteCount, theme)
      let expected: [Float] = theme == "silver" ? [213, 215, 217] : [48, 49, 52]
      XCTAssertEqual(Array(packed[slot..<slot + 3]), expected, theme)
      let plain = try TEShellUniforms.pack(scene.uniforms, overrides: ["uMiddle": [0, 0, 0]])
      XCTAssertEqual(packed.indices.filter { packed[$0] != plain[$0] }, Array(slot..<slot + 3), theme)
    }
  }

  /// #4036 replaces the studio lobe, key contact and knob casts. CPU samples of the approved
  /// sRGB stops, cut profile, grain and Gaussian shadows at the original 2x probes.
  func testHullMaterialMatchesTheApprovedFinish() throws {
    let r = try renderer()
    // Device pixels of the canvas at DPR 2: x, y, width, height, then the mean R, G, B.
    let areas: [String: [(name: String, box: [Int], mean: [Double])]] = [
      "silver": [
        ("face left", [136, 700, 16, 16], [213.44, 215.44, 217.44]),
        ("face right", [1250, 700, 16, 16], [210.41, 212.34, 214.26]),
        ("face lower right", [1240, 1150, 16, 16], [211.48, 213.48, 215.48]),
        ("knob ring", [1072, 1104, 16, 16], [197.77, 199.73, 201.73]),
        ("LCD edge", [1248, 500, 8, 64], [180.32, 181.91, 183.49]),
        ("key pocket", [188, 226, 40, 8], [148.04, 149.56, 152.04]),
        ("lit top cut", [600, 128, 16, 3], [239.54, 240.4, 241.31]),
        ("lit left cut", [128, 700, 3, 16], [229.56, 230.79, 231.98]),
        ("shadowed bottom cut", [600, 1181, 16, 3], [197.79, 199.69, 201.75]),
        ("knob ring below the cap", [1118, 1120, 16, 6], [152.95, 154.44, 155.72]),
        ("plate below a key", [188, 509, 32, 6], [206.11, 208.04, 209.99]),
        ("LCD glass top", [736, 228, 64, 4], [58.8, 59.34, 59.86]),
        ("slider track top", [572, 164, 64, 4], [173.62, 174.97, 177.34]),
      ],
      "black": [
        ("face left", [136, 700, 16, 16], [49.04, 50.04, 53.04]),
        ("face right", [1250, 700, 16, 16], [49.26, 50.3, 53.32]),
        ("face lower right", [1240, 1150, 16, 16], [44.67, 45.67, 48.67]),
        ("knob ring", [1072, 1104, 16, 16], [49.18, 50.10, 52.92]),
        ("LCD edge", [1248, 500, 8, 64], [49.67, 50.69, 53.41]),
        ("key pocket", [188, 226, 40, 8], [54.58, 55.37, 58.27]),
        ("lit top cut", [600, 128, 16, 3], [111.4, 112.83, 117.04]),
        ("lit left cut", [128, 700, 3, 16], [88.73, 90.1, 93.83]),
        ("shadowed bottom cut", [600, 1181, 16, 3], [41.19, 42.0, 44.88]),
        ("knob ring below the cap", [1118, 1120, 16, 6], [23.21, 23.67, 25.04]),
        ("plate below a key", [188, 509, 32, 6], [46.86, 47.76, 50.55]),
        ("LCD glass top", [736, 228, 64, 4], [12.54, 12.8, 13.53]),
        ("slider track top", [572, 164, 64, 4], [21.98, 22.57, 24.19]),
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

  /// The blasted grain is part of the approved material: a cheaper way to draw it keeps its strength. Standard deviation of
  /// the luminance of bare plate patches with the light slope taken out, in steps of 255.
  func testBlastGrainKeepsItsStrength() throws {
    let r = try renderer()
    // Device pixels: x, y, side, then the approved value of silver and of black.
    let patches: [Double: [(box: [Int], approved: [Double])]] = [
      2: [([136, 676, 24], [3.335, 1.575]), ([1240, 1150, 24], [3.194, 1.517])],
      // CPU reference at 1x: scale the unit grain by the approved picture’s 1.96 / 3.24
      // before applying each finish’s sigma, rounding RGB to bytes and detrending as below.
      1: [([108, 404, 24], [1.948, 0.946]), ([620, 572, 14], [1.877, 0.859])],
    ]
    for (finish, theme) in ["silver", "black"].enumerated() {
      let scene = try TEShellScene.bundled(theme)
      for (dpr, areas) in patches {
        let img = try r.render(scene, dpr: dpr)
        for area in areas {
          let (left, top, side) = (area.box[0], area.box[1], area.box[2])
          var values: [(x: Double, y: Double, v: Double)] = []
          for row in 0..<side {
            for column in 0..<side {
              let p = img.pixel(left + column, top + row)
              values.append((Double(column) - Double(side - 1) / 2, Double(row) - Double(side - 1) / 2,
                             0.2126 * Double(p.r) + 0.7152 * Double(p.g) + 0.0722 * Double(p.b)))
            }
          }
          let mean = values.reduce(0) { $0 + $1.v } / Double(values.count)
          let squares = values.reduce(0) { $0 + $1.x * $1.x }
          let slopeX = values.reduce(0) { $0 + $1.x * $1.v } / squares
          let slopeY = values.reduce(0) { $0 + $1.y * $1.v } / squares
          let rest = values.map { $0.v - mean - slopeX * $0.x - slopeY * $0.y }
          let deviation = (rest.reduce(0) { $0 + $1 * $1 } / Double(rest.count)).squareRoot()
          XCTAssertEqual(deviation, area.approved[finish], accuracy: 0.03 * area.approved[finish], "\(theme) \(dpr)x \(area.box)")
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
        let glance = TECompactPlate.Request(surface: .glance, size: glanceSize, radius: 12, dark: theme == "black", scale: scale,
                                            keys: glanceKeys, glass: glanceGlass, cells: [])
        try capture("glance", theme, glance, using: r)
        for (width, footer) in [(48, 6), (56, 8), (64, 10)] {
          let side = CGFloat(width)
          let cells = (0..<4).map { index in
            CGRect(x: 0, y: 26 + CGFloat(index) * (side + 2), width: side, height: side)
          }
          let height = cells[3].maxY + CGFloat(footer)
          let widget = TECompactPlate.Request(surface: .widget(dockedTo: nil), size: CGSize(width: side, height: height),
                                             radius: 9, dark: theme == "black", scale: scale,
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
        let saved = r.parameterOverrides
        r.parameterOverrides["key.bevelAlpha"] = 0
        let flat = try r.render(scene, dpr: dpr)
        r.parameterOverrides = saved
        lines.append("TESHELL-DECK \(name) \(try TEDeckMeasure(img, scale: Int(dpr), scene: scene, flat: flat).line) gpu \(gpu) ms, median of 50 (\(r.device.name))")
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
