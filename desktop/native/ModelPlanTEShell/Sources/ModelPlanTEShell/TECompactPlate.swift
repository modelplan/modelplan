// SPDX-License-Identifier: MIT
import AppKit

/// The Deck's metal for the small surfaces: plate, outer edge, key caps and glass. The surface draws its words, marks and
/// lamps on top. Geometry is in top-left panel points.
@MainActor public final class TECompactPlate {
  /// A docked widget names the side that touches the screen edge: the body goes on there without an edge or corners.
  public enum Surface: Equatable {
    case glance
    case card
    case widget(dockedTo: CGRectEdge?, horizontal: Bool = false)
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

  /// The renderer and its scene cache belong exclusively to this serial queue.
  private final class Worker: @unchecked Sendable {
    let queue = DispatchQueue(label: String(reflecting: Worker.self), qos: .userInitiated)
    lazy var renderer = try? TEShellRenderer()
    var templates: [Bool: TEShellScene] = [:]

    func submit(dark: Bool, prepare: @escaping @Sendable (TEShellScene) throws -> (TEShellScene, [Float]?),
                completion: @escaping @Sendable (TEShellImage?) -> Void) {
      queue.async {
        do {
          guard let renderer = self.renderer else { completion(nil); return }
          let template = try self.templates[dark] ?? TEShellScene.bundled(dark ? "black" : "silver")
          self.templates[dark] = template
          let (scene, overlay) = try prepare(template)
          try renderer.submit(scene, compact: overlay, completion: completion)
        } catch { completion(nil) }
      }
    }
  }

  private static let worker = Worker()
  private static weak var drawingView: NSView?
  private static var capturing = false
  private static let captureRenderer = try? TEShellRenderer()
  private static var captureTemplates: [Bool: TEShellScene] = [:]
  private weak var owner: NSView?
  private var previous: Request?
  private var raster: NSImage?
  private var generation = 0
  private var finished = false
  @_spi(DockResourceChecks) public var onRedrawRequested: ((NSView) -> Void)?
  typealias Submit = (Request, @escaping @MainActor (NSImage?) -> Void) -> Void
  private let submit: Submit

  public init() {
    submit = { request, completed in
      Self.worker.submit(dark: request.dark, prepare: { (try Self.scene(request, template: $0), nil) }) { picture in
        let image = try? picture?.cgImage()
        Task { @MainActor in completed(image.map { NSImage(cgImage: $0, size: request.size) }) }
      }
    }
  }

  @_spi(DockResourceChecks) public init(submit: @escaping (CGSize, @escaping @MainActor (NSImage?) -> Void) -> Void) {
    self.submit = { request, completed in submit(request.size, completed) }
  }

  /// Associate redraws with the actual view, including lamps drawn by its nested tile painters.
  public func draw(in view: NSView, _ paint: () -> Void) {
    owner = view
    let previous = Self.drawingView
    Self.drawingView = view
    defer { Self.drawingView = previous }
    paint()
  }

  /// Synchronous offscreen snapshots have no display cycle to invalidate.
  public static func withFinishedPictures<T>(_ capture: () throws -> T) rethrows -> T {
    let previous = capturing
    capturing = true
    defer { capturing = previous }
    return try capture()
  }

  // The Deck's dark subscription key is the widget's launch key. The grey key is used on Glance.
  private struct Lamp: Hashable {
    let color: TEShellAnimator.LampColor?
    let dark: Bool
    let greyKey: Bool
    let scale: CGFloat
    let offsetX: CGFloat
    let offsetY: CGFloat
  }
  private static var lamps: [Lamp: NSImage] = [:]
  private static var pendingLamps: [Lamp: NSHashTable<NSView>] = [:]
  public var hasPendingPicture: Bool { previous != nil && !finished }
  public static var hasPendingLamps: Bool { !pendingLamps.isEmpty }

  /// Cache the full-strength lens and both glows together. A heartbeat only changes the opacity
  /// of that one composite. Keep the centre on its original subpixel phase at each backing scale.
  public static func drawLamp(at center: CGPoint, color: TEShellAnimator.LampColor?, dark: Bool,
                              greyKey: Bool = false, opacity: Double = 1) {
    guard let context = NSGraphicsContext.current?.cgContext else { return }
    let scale = abs(context.ctm.a)
    guard scale > 0 else { return }
    let radius = CGFloat(TEDesignParams.LampInk.radii.last ?? 8) + 1
    let origin = CGPoint(x: floor((center.x - radius) * scale) / scale, y: floor((center.y - radius) * scale) / scale)
    let key = Lamp(color: color, dark: dark, greyKey: greyKey, scale: scale,
                   offsetX: center.x - origin.x, offsetY: center.y - origin.y)
    if lamps[key] == nil {
      if capturing {
        if let renderer = captureRenderer, let template = try? captureTemplate(dark),
           let (scene, overlay) = try? lampScene(key, radius: radius, template: template),
           let image = try? renderer.render(scene, compact: overlay).cgImage() {
          cacheLamp(key, image, radius: radius)
        }
      } else if let view = drawingView {
        if let pending = pendingLamps[key] { pending.add(view); return }
        let pending = NSHashTable<NSView>.weakObjects()
        pending.add(view)
        pendingLamps[key] = pending
        worker.submit(dark: dark, prepare: { lampScene(key, radius: radius, template: $0) }) { picture in
          let image = try? picture?.cgImage()
          Task { @MainActor in
            guard let views = Self.pendingLamps.removeValue(forKey: key), let image else { return }
            Self.cacheLamp(key, image, radius: radius)
            for view in views.allObjects { view.needsDisplay = true }
          }
        }
      }
    }
    guard let image = lamps[key] else { return }
    image.draw(in: CGRect(origin: origin, size: image.size), from: .zero, operation: .sourceOver,
               fraction: CGFloat(opacity), respectFlipped: true, hints: nil)
  }

  private static func cacheLamp(_ key: Lamp, _ image: CGImage, radius: CGFloat) {
    if lamps.count >= 64 { lamps.removeAll() }
    lamps[key] = NSImage(cgImage: image, size: CGSize(width: 2 * radius, height: 2 * radius))
  }

  private static func captureTemplate(_ dark: Bool) throws -> TEShellScene {
    let template = try captureTemplates[dark] ?? TEShellScene.bundled(dark ? "black" : "silver")
    captureTemplates[dark] = template
    return template
  }

  private nonisolated static func lampScene(_ lamp: Lamp, radius: CGFloat, template: TEShellScene) -> (TEShellScene, [Float]?) {
    let side = Double(2 * radius)
    var uniforms = template.uniforms
    uniforms["uCanvas"] = [side, side]
    uniforms["uOrigin"] = [0, 0]
    let pixels = Int((side * Double(lamp.scale)).rounded())
    let scene = TEShellScene(theme: template.theme, source: template.source, browser: template.browser,
                             size: [side, side], pixels: [pixels, pixels], dpr: Double(lamp.scale),
                             uniforms: uniforms, params: template.params)
    let light = TEShellDynamicUniforms.color(lamp.color)
    var overlay = [Float](repeating: 0, count: 8 + 8 * TEShellDynamicUniforms.lampSlots)
    overlay[0] = -1
    overlay.replaceSubrange(8..<16, with: [
      Float(lamp.offsetX), Float(lamp.offsetY), 1.5, lamp.greyKey ? 0 : 1,
      light, light, light == 0 ? 0 : 1, 1,
    ])
    return (scene, overlay)
  }

  /// Cache the last raster per view. Readout, lamp and hover redraws reuse it.
  public func image(_ surface: Surface, size: CGSize, radius: CGFloat, dark: Bool, scale: CGFloat,
                    keys: [CGRect], glass: CGRect? = nil, cells: [CGRect] = [], redraw view: NSView? = nil) -> NSImage? {
    if let view { owner = view }
    guard size.width > 0, size.height > 0, scale > 0 else { return nil }
    let request = Request(surface: surface, size: size, radius: radius, dark: dark, scale: scale,
                          keys: keys, glass: glass, cells: cells)
    guard previous != request || (Self.capturing && !finished) else { return raster }
    previous = request
    generation += 1
    let ticket = generation
    finished = false
    if Self.capturing {
      if let renderer = Self.captureRenderer, let image = try? Self.render(request, using: renderer).cgImage() {
        raster = NSImage(cgImage: image, size: request.size)
      }
      finished = true
    } else {
      submit(request) { [weak self] image in
        guard let self, self.generation == ticket else { return }
        self.finished = true
        guard let image else { return }
        self.raster = image
        if let owner = self.owner {
          owner.needsDisplay = true
          self.onRedrawRequested?(owner)
        }
      }
    }
    return raster
  }

  static func render(_ request: Request, using renderer: TEShellRenderer) throws -> TEShellImage {
    try renderer.render(scene(request, template: captureTemplate(request.dark)))
  }

  private nonisolated static func scene(_ request: Request, template: TEShellScene) throws -> TEShellScene {
    let name = request.dark ? "black" : "silver"
    let size = [Double(request.size.width), Double(request.size.height)]
    let scale = Double(request.scale)
    var uniforms = template.uniforms
    uniforms["uCanvas"] = size
    uniforms["uDevice"] = size
    uniforms["uOrigin"] = [0, 0]
    uniforms["uPlateR"] = [Double(request.radius)]
    if case .widget(let edge?, _) = request.surface { uniforms["uDock"] = Self.step(to: edge) }
    // Compact surfaces have no knob: park it out of reach.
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
    // Square, flush glass with no recessed wall.
    let cells = Array(request.cells.prefix(TEShellUniforms.partSlots - profiles.count / 4))
    for (index, cell) in cells.enumerated() {
      wells += box(cell)
      var ends = 0
      // Every cell in a horizontal strip touches both the upper and lower edges.
      if case .widget(_, let horizontal) = request.surface {
        if horizontal || index == 0 { ends += 1 }
        if horizontal || index == cells.count - 1 { ends += 2 }
      }
      profiles += [0, Double(ends), 7, 1]
    }
    uniforms["uNW"] = [Double(profiles.count / 4)]
    uniforms["uW"] = wells
    uniforms["uWP"] = profiles
    let scene = TEShellScene(theme: name, source: template.source, browser: template.browser, size: size,
                            pixels: size.map { Int(($0 * scale).rounded()) }, dpr: scale,
                            uniforms: uniforms, params: template.params)
    return scene
  }

  /// One step from the body to the screen edge, in top-left points.
  private nonisolated static func step(to edge: CGRectEdge) -> [Double] {
    switch edge {
    case .minXEdge: return [-1, 0]
    case .maxXEdge: return [1, 0]
    case .minYEdge: return [0, -1]
    case .maxYEdge: return [0, 1]
    }
  }

  private nonisolated static func box(_ rect: CGRect) -> [Double] {
    [Double(rect.minX), Double(rect.minY), Double(rect.width), Double(rect.height)]
  }

  private nonisolated static func profile(_ name: String, in scene: TEShellScene,
                              matching: ([Double]) -> Bool) throws -> [Double] {
    let values = scene.uniforms[name] ?? []
    for start in stride(from: 0, to: values.count - 3, by: 4) {
      let fields = Array(values[start..<start + 4])
      if matching(fields) { return fields }
    }
    throw TEShellError.encode("missing Deck profile in \(name)")
  }
}
