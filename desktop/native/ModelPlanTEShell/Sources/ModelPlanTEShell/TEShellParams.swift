// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanTEShellVisuals

/// The material parameter table (D833): every light, shadow and finish constant of the frozen D26 shader, by name.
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
