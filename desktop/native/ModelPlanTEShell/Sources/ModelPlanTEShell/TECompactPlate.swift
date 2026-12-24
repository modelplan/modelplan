// SPDX-License-Identifier: MIT
import AppKit

/// The Deck's metal for the small surfaces: plate, outer edge, key caps and glass. The surface draws its words, marks and
/// lamps on top. Geometry is in top-left panel points.
@MainActor public final class TECompactPlate {
  /// A docked widget names the side that touches the screen edge: the body goes on there without an edge or corners.
  public enum Surface: Equatable {
    case glance
    case widget(dockedTo: CGRectEdge?)
  }
  struct Request: Equatable {
    let surface: Surface
    let size: CGSize
    let radius: CGFloat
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
  public func image(_ surface: Surface, size: CGSize, radius: CGFloat, dark: Bool, scale: CGFloat,
                    keys: [CGRect], glass: CGRect? = nil, cells: [CGRect] = []) -> NSImage? {
    guard size.width > 0, size.height > 0, scale > 0 else { return nil }
    let request = Request(surface: surface, size: size, radius: radius, dark: dark, scale: scale,
                          keys: keys, glass: glass, cells: cells)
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
    // The surface changes values of the Deck's metal, nothing else.
    guard let values = template.surfaces?[request.surface == .glance ? "glance" : "widget"], !values.isEmpty else {
      throw TEShellError.encode("scene \(name) lacks the values of a small surface")
    }
    var uniforms = template.uniforms
    uniforms["uCanvas"] = size
    uniforms["uDevice"] = size
    uniforms["uOrigin"] = [0, 0]
    uniforms["uPlateR"] = [Double(request.radius)]
    if case .widget(let edge?) = request.surface { uniforms["uDock"] = Self.step(to: edge) }
    // Neither surface has a knob: park it out of reach.
    uniforms["uKnob"] = [-10_000, -10_000, 0, 0]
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
                            uniforms: uniforms, params: template.params.merging(values) { _, small in small })
    return try renderer.render(scene)
  }

  /// One step from the body to the screen edge, in top-left points.
  private static func step(to edge: CGRectEdge) -> [Double] {
    switch edge {
    case .minXEdge: return [-1, 0]
    case .maxXEdge: return [1, 0]
    case .minYEdge: return [0, -1]
    case .maxYEdge: return [0, 1]
    }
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
