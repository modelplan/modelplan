// SPDX-License-Identifier: MIT
import AppKit

/// A Deck hull raster for an AppKit surface that draws its own controls. Geometry is in top-left panel points.
@MainActor public final class TECompactPlate {
  public enum Key: Int, Equatable {
    case function = 5
    case alert = 2
  }

  public struct KeyFootprint: Equatable {
    let rect: CGRect
    let profile: Key

    public init(_ rect: CGRect, profile: Key) {
      self.rect = rect
      self.profile = profile
    }
  }

  private struct Request: Equatable {
    let size: CGSize
    let radius: CGFloat
    let dark: Bool
    let scale: CGFloat
    let keys: [KeyFootprint]
    let glass: CGRect?
  }

  private static let renderer = try? TEShellRenderer()
  private static var templates: [Bool: TEShellScene] = [:]
  private var previous: Request?
  private var raster: NSImage?

  public init() {}

  /// Cache the last raster per view. Readout, lamp and hover redraws reuse it.
  public func image(size: CGSize, radius: CGFloat, dark: Bool, scale: CGFloat,
                    keys: [KeyFootprint], glass: CGRect? = nil) -> NSImage? {
    guard size.width > 0, size.height > 0, scale > 0 else { return nil }
    let request = Request(size: size, radius: radius, dark: dark, scale: scale, keys: keys, glass: glass)
    if previous != request {
      previous = request
      raster = try? Self.render(request)
    }
    return raster
  }

  private static func render(_ request: Request) throws -> NSImage {
    guard let renderer else { throw TEShellError.noMetalDevice }
    let name = request.dark ? "black" : "silver"
    let template = try templates[request.dark] ?? TEShellScene.bundled(name)
    templates[request.dark] = template
    let size = [Double(request.size.width), Double(request.size.height)]
    let scale = Double(request.scale)
    let heightScale = size[1] / template.size[1]
    var uniforms = template.uniforms
    uniforms["uCanvas"] = size
    uniforms["uDevice"] = size
    uniforms["uOrigin"] = [0, 0]
    uniforms["uPlateR"] = [Double(request.radius)]
    uniforms["uPlateRR"] = [Double(request.radius)]
    uniforms["uCompactScale"] = [heightScale]
    if let recorderScale = uniforms["uRecK"]?.first {
      uniforms["uRecK"] = [recorderScale / heightScale]
    }
    let keys = request.keys.prefix(TEShellUniforms.partSlots)
    uniforms["uNB"] = [Double(keys.count)]
    uniforms["uB"] = keys.flatMap { box($0.rect) }
    uniforms["uBP"] = try keys.flatMap { key in
      try profile("uBP", in: template) { $0[2] == Double(key.profile.rawValue) }
    }
    if let glass = request.glass {
      uniforms["uMxFlush"] = [0]
      uniforms["uNW"] = [1]
      uniforms["uW"] = box(glass)
      uniforms["uWP"] = try profile("uWP", in: template) { $0[2] == 7 && $0[3] == 4 }
    } else {
      uniforms["uNW"] = [0]
    }
    let scene = TEShellScene(theme: name, source: template.source, browser: template.browser, size: size,
                            pixels: size.map { Int(($0 * scale).rounded()) }, dpr: scale,
                            uniforms: uniforms, params: template.params)
    let image = try renderer.render(scene).cgImage()
    return NSImage(cgImage: image, size: request.size)
  }

  private static func box(_ rect: CGRect) -> [Double] {
    [Double(rect.minX), Double(rect.minY), Double(rect.width), Double(rect.height)]
  }

  private static func profile(_ name: String, in scene: TEShellScene,
                              matching: ([Double]) -> Bool) throws -> [Double] {
    let values = scene.uniforms[name] ?? []
    for start in stride(from: 0, to: values.count - 3, by: 4) {
      let fields = Array(values[start..<start + 4])
      if matching(fields) { return fields }
    }
    throw TEShellError.encode("missing Deck profile in \(name)")
  }
}
