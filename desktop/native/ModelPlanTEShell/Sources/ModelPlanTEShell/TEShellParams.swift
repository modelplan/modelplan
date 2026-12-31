// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
import ModelPlanTEShellVisuals

/// The material parameter table (D833): every light, shadow and finish constant of the native shell, by name.
/// The scene file is the single source of the values; the shader reads them from buffer(1) in
/// `TEShellVisuals.parameterNames` order. Tuning changes parameters only, never the shader.
public enum TEShellParams {
  public static var names: [String] { TEShellVisuals.parameterNames }

  /// Packs named values in shader order. A missing or unknown name is an error, so the table and the shader cannot drift.
  public static func pack(_ params: [String: Double], overrides: [String: Double] = [:]) throws -> [Float] {
    let merged = params.merging(overrides, uniquingKeysWith: { _, new in new })
    let known = Set(names)
    if let extra = merged.keys.sorted().first(where: { !known.contains($0) }) { throw TEShellError.unknownParameter(extra) }
    return try names.map { name in
      guard let v = merged[name] else { throw TEShellError.missingParameter(name) }
      return Float(v)
    }
  }

  /// Debug-build tuning hook: TESHELL_PARAMS=<file.json> ({"name": value, ...}) overrides parameters at render time,
  /// so a designer can try values without a rebuild. Release builds ignore it.
  static func debugOverrides() -> [String: Double] {
    #if DEBUG
    guard let path = ProcessInfo.processInfo.environment["TESHELL_PARAMS"], !path.isEmpty,
          let data = FileManager.default.contents(atPath: path),
          let values = try? JSONDecoder().decode([String: Double].self, from: data) else { return [:] }
    return values
    #else
    return [:]
    #endif
  }
}

/// Generated alongside the Metal scenes, available even when a GPU or scene bundle is missing.
public typealias TEAluminium = ModelPlanTEShellVisuals.TEAluminium

public extension TEOuterShadowPanel.Cast {
  static func window(dark: Bool) -> Self {
    let metal = TEAluminium.finish(dark: dark)
    func layer(_ cast: TEAluminium.Shadow) -> Layer {
      Layer(x: cast.x, y: cast.y, sigma: cast.sigma, opacity: Float(cast.alpha))
    }
    let rim = TEAluminium.rimGain.map { metal.rim.withAlphaComponent(metal.rim.alphaComponent * $0) }
    return Self(contact: layer(metal.contact), ambient: layer(metal.ambient), rim: rim)
  }
}
