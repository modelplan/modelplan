// SPDX-License-Identifier: MIT
import AppKit

/// A Deck hull raster for an AppKit surface that draws its own controls. Geometry is in top-left panel points.
@MainActor public final class TECompactPlate {
  struct Request: Equatable {
    let size: CGSize
    let radius: CGFloat
    let reflectionHeight: CGFloat
    let dark: Bool
    let scale: CGFloat
    let keys: [CGRect]
    let glass: CGRect?
    let cells: [CGRect]
  }

  private static let renderer = try? TEShellRenderer()
  private static var templates: [Bool: TEShellScene] = [:]
  private var previous: Request?
  private var raster: NSImage?

  public init() {}

  /// Cache the last raster per view. Readout, lamp and hover redraws reuse it.
  public func image(size: CGSize, radius: CGFloat, dark: Bool, scale: CGFloat,
                    keys: [CGRect], glass: CGRect? = nil, cells: [CGRect] = [], reflectionHeight: CGFloat? = nil) -> NSImage? {
    guard size.width > 0, size.height > 0, scale > 0 else { return nil }
    let request = Request(size: size, radius: radius, reflectionHeight: reflectionHeight ?? size.height,
                          dark: dark, scale: scale, keys: keys, glass: glass, cells: cells)
    if previous != request {
      previous = request
      if let renderer = Self.renderer, let image = try? Self.render(request, using: renderer).cgImage() {
        raster = NSImage(cgImage: image, size: request.size)
      } else {
        raster = nil
      }
    }
    return raster
  }

  static func render(_ request: Request, using renderer: TEShellRenderer) throws -> TEShellImage {
    let name = request.dark ? "black" : "silver"
    let template = try templates[request.dark] ?? TEShellScene.bundled(name)
    templates[request.dark] = template
    let size = [Double(request.size.width), Double(request.size.height)]
    let scale = Double(request.scale)
    // The Deck's aluminium stays on the Deck: this surface keeps its own hull finish.
    guard let finish = template.compact, !finish.isEmpty else { throw TEShellError.encode("scene \(name) lacks the compact finish") }
    var uniforms = template.uniforms.merging(finish) { _, small in small }
    uniforms["uCanvas"] = size
    uniforms["uDevice"] = size
    uniforms["uOrigin"] = [0, 0]
    uniforms["uPlateR"] = [Double(request.radius)]
    uniforms["uPlateRR"] = [Double(request.radius)]
    uniforms["uCompactPlate"] = [Double(request.reflectionHeight)]
    let displayCount = request.cells.count + (request.glass == nil ? 0 : 1)
    let keys = request.keys.prefix(max(0, TEShellUniforms.partSlots - displayCount))
    let key = try profile("uBP", in: template) { $0[2] == 2 }
    let pit = try profile("uWP", in: template) { $0[2] == 12 && $0[0] == key[0] + 2 }
    let rim = CGFloat(pit[0] - key[0])
    uniforms["uNB"] = [Double(keys.count)]
    uniforms["uB"] = keys.flatMap(box)
    uniforms["uBP"] = keys.flatMap { _ in key }

    var wells = keys.flatMap { box($0.insetBy(dx: -rim, dy: -rim)) }
    var profiles = keys.flatMap { _ in pit }
    if let glass = request.glass {
      uniforms["uMxFlush"] = [0]
      wells += box(glass)
      profiles += try profile("uWP", in: template) { $0[2] == 7 && $0[3] == 4 }
    }
    // Frozen prototype: square glass, two-point lip, display material, edge-to-edge cell.
    for cell in request.cells.prefix(TEShellUniforms.partSlots - profiles.count / 4) {
      wells += box(cell)
      profiles += [0, 2, 7, 1]
    }
    uniforms["uNW"] = [Double(profiles.count / 4)]
    uniforms["uW"] = wells
    uniforms["uWP"] = profiles
    let scene = TEShellScene(theme: name, source: template.source, browser: template.browser, size: size,
                            pixels: size.map { Int(($0 * scale).rounded()) }, dpr: scale,
                            uniforms: uniforms, params: template.params)
    return try renderer.render(scene)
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
