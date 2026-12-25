// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanTEShellVisuals

public enum TEShellError: Error, CustomStringConvertible {
  case noMetalDevice
  case unknownUniform(String)
  case unknownParameter(String)
  case missingParameter(String)
  case missingScene(String)
  case shader(String)
  case encode(String)

  public var description: String {
    switch self {
    case .noMetalDevice: return "no Metal device"
    case .unknownUniform(let n): return "scene has a uniform the Metal block does not know: \(n)"
    case .unknownParameter(let n): return "scene has a parameter the shader does not read: \(n)"
    case .missingParameter(let n): return "scene lacks shader parameter \(n)"
    case .missingScene(let n): return "no scene named \(n)"
    case .shader(let m): return "shader: \(m)"
    case .encode(let m): return "encode: \(m)"
    }
  }
}

/// A static Deck shell scene captured from the frozen D26 prototype (tools/capture-reference.mjs): the exact uniform
/// values its WebGL2 material layer draws with (geometry in uB / uW), plus the shader's material parameter table.
public struct TEShellScene: Codable, Sendable {
  public let theme: String
  public let source: String
  public let browser: String
  /// Deck size in CSS px (the plate).
  public let size: [Double]
  /// Canvas size in device px at `dpr` (plate plus a 64 px pad on every side).
  public let pixels: [Int]
  public let dpr: Double
  public let uniforms: [String: [Double]]
  /// Material parameters (D833): every light, shadow and finish constant of the shader, by name.
  public let params: [String: Double]
  /// What Glance ("glance"), the edge widget ("widget") and the Settings windows ("window") change in `params`.
  public var surfaces: [String: [String: Double]]?

  /// The material of one of those surfaces: the Deck's values with its own on top, nothing else.
  func params(of surface: String) throws -> [String: Double] {
    guard let values = surfaces?[surface], !values.isEmpty else {
      throw TEShellError.encode("scene \(theme) lacks the values of the \(surface)")
    }
    return params.merging(values) { _, own in own }
  }

  /// Canvas size in CSS px (uCanvas).
  public var canvasPoints: (width: Double, height: Double) {
    let c = uniforms["uCanvas"] ?? [size[0] + 128, size[1] + 128]
    return (c[0], c[1])
  }

  public static let themes = TEShellVisuals.themes

  public static func bundled(_ theme: String, main: Bundle = .main) throws -> TEShellScene {
    guard let url = TEShellVisuals.sceneURL(theme, main: main) else {
      throw TEShellError.missingScene(theme)
    }
    return try load(url)
  }

  /// Throws if the renderer could not draw the scene: a draw that fails leaves the view empty.
  public func checkDrawable() throws {
    // pack() zero-fills a missing uniform, so every uniform the shader reads must be complete here: a zero size or
    // scale leaves the hull undrawn instead of refusing the scene.
    for (name, slot) in TEShellUniforms.layout where !TEShellUniforms.unset.contains(name) {
      guard let values = uniforms[name], values.count == slot.stride * slot.count,
            values.allSatisfy({ Float($0).isFinite })
      else { throw TEShellError.encode("incomplete scene uniform \(name)") }
    }
    for name in ["uCanvas", "uDevice", "uDpr", "uRecK"] where uniforms[name]?.allSatisfy({ Float($0) > 0 }) != true {
      throw TEShellError.encode("invalid scene geometry \(name)")
    }
    _ = try TEShellUniforms.pack(uniforms)
    _ = try TEShellParams.pack(params)
  }

  public static func load(_ url: URL) throws -> TEShellScene {
    try JSONDecoder().decode(TEShellScene.self, from: Data(contentsOf: url))
  }
}
