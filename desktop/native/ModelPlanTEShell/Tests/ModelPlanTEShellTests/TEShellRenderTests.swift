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
    XCTAssertEqual(used, Set(0..<TEShellVisuals.parameterNames.count))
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
      dump(theme, img)
    }
    // After the dumps: mac-compile shows only the last 60 lines of the test log.
    stats.forEach { emit($0) }
  }

  /// One unbuffered write per line: print() is block-buffered when the log is a file, and XCTest's own lines then land in
  /// the middle of a dump line (seen in the first hosted run).
  private func emit(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
  }

  /// Prints the raw premultiplied render for the Linux comparison.
  private func dump(_ theme: String, _ img: TEShellImage) {
    guard let z = try? (Data(img.rgba) as NSData).compressed(using: .zlib) as Data else { return }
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
