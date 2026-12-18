// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// The live porthole's native side (owner D644 / D631, design porthole-3d-1208 sections 3.6, 3.7, 4.2): the page's scene
// message, the render policy (closed = no renderer; paused, still or a capped frame rate otherwise), the baked fleet
// geometry file and the fixed porthole camera. Pure value types: no Metal here, so the rules are unit-tested on any Mac.
import CoreGraphics
import Foundation
import simd

public enum PortholeVehicle: String, CaseIterable, Sendable {
  case falcon9, falconHeavy, newGlenn, vulcan, cz2f, cz5, cz3b, heavy
  /// The fleet round-four albedo atlas the official build ships under assets/art/rockets/.
  var atlas: String {
    switch self {
    case .falcon9: "falcon9"
    case .falconHeavy: "falcon-heavy"
    case .newGlenn: "new-glenn"
    case .vulcan: "vulcan"
    case .cz2f: "long-march-2f"
    case .cz5: "long-march-5"
    case .cz3b: "long-march-3b"
    case .heavy: "starship"
    }
  }
}

public struct PortholeRocket: Equatable, Sendable {
  public var id: String, vehicle: PortholeVehicle, position: SIMD3<Float>, head: SIMD3<Float>, period: Float
}
public struct PortholeOrbit: Equatable, Sendable { public var y: Float, body: String? }
/// Where the page's porthole background sits (viewport points) and the port it is clipped to.
public struct PortholeBackplate: Equatable, Sendable { public var path: String, frame: CGRect, clip: CGRect, dim: Double }
public struct PortholeSceneSpec: Equatable, Sendable {
  public var seq: Int, rect: CGRect, rocketPoints: Double, reduceMotion: Bool
  public var rockets: [PortholeRocket], orbits: [PortholeOrbit], backplate: PortholeBackplate?
}
public enum PortholePageMessage: Equatable, Sendable { case loaded, stop, scene(PortholeSceneSpec) }

/// Page CSS pixels (top-left origin) to web view points. The cockpit lays its page out at 636 CSS px and renders it at
/// the web view's pageZoom (CockpitShellLayout fit.scale, e.g. 0.9 on a short display or at the 90 % size), so every page
/// rectangle the porthole receives is scaled by that zoom before it becomes a view frame or a drawable size.
public struct PortholePageMap: Equatable, Sendable {
  public var zoom: CGFloat
  public init(zoom: CGFloat) { self.zoom = zoom > 0 && zoom.isFinite ? zoom : 1 }
  public func view(_ r: CGRect) -> CGRect { r.applying(CGAffineTransform(scaleX: zoom, y: zoom)) }
  /// `r` relative to `origin`'s top-left corner, in view points.
  public func local(_ r: CGRect, in origin: CGRect) -> CGRect { view(r.offsetBy(dx: -origin.minX, dy: -origin.minY)) }
  public func drawable(_ r: CGRect, backing: CGFloat) -> CGSize {
    CGSize(width: (r.width * zoom * backing).rounded(), height: (r.height * zoom * backing).rounded())
  }
}

/// The page's `porthole` messages, strictly: public model ids, at most eight rockets, finite numbers in the field's ranges.
public enum PortholeWire {
  public static let maxRockets = 8
  static let bodies: Set<String> = ["moon", "mars", "jupiter", "saturn"]
  static let backplatePath = try! NSRegularExpression(pattern: "^runtime/porthole-stills/assets/(projected/[0-9a-f]{12}-background|background-(night|day)-[0-9]{3}-(short|tall)-2x)\\.png$")

  public static func parse(_ raw: String) -> PortholePageMessage? {
    guard raw.utf8.count <= 16_384, let data = raw.data(using: .utf8),
      let m = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let type = m["type"] as? String else { return nil }
    switch type {
    case "loaded": return m.count == 1 ? .loaded : nil
    case "stop": return m.count == 1 ? .stop : nil
    case "scene": return scene(m).map(PortholePageMessage.scene)
    default: return nil
    }
  }
  static func number(_ v: Any?, _ range: ClosedRange<Double>) -> Double? {
    guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    return d.isFinite && range.contains(d) ? d : nil
  }
  static func rect(_ v: Any?) -> CGRect? {
    guard let r = v as? [String: Any], let x = number(r["x"], -8000...8000), let y = number(r["y"], -8000...8000),
      let w = number(r["w"], 1...8000), let h = number(r["h"], 1...8000) else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
  }
  public static func colour(_ hex: String) -> SIMD3<Float>? {
    guard hex.count == 7, hex.first == "#", let v = UInt32(hex.dropFirst(), radix: 16) else { return nil }
    return SIMD3(Float((v >> 16) & 255), Float((v >> 8) & 255), Float(v & 255)) / 255
  }
  static func scene(_ m: [String: Any]) -> PortholeSceneSpec? {
    let allowed: Set<String> = ["type", "seq", "rect", "rocketPt", "reduceMotion", "rockets", "orbits", "backplate"]
    guard Set(m.keys).isSubset(of: allowed), let seq = number(m["seq"], 0...1e9).map(Int.init),
      let rect = rect(m["rect"]), rect.width >= 8, rect.height >= 8,
      let pt = number(m["rocketPt"], 12...96), let reduce = m["reduceMotion"] as? Bool,
      let rawRockets = m["rockets"] as? [[String: Any]], rawRockets.count <= maxRockets,
      let rawOrbits = m["orbits"] as? [[String: Any]], rawOrbits.count <= 2 else { return nil }
    var rockets: [PortholeRocket] = [], seen = Set<String>()
    for r in rawRockets {
      guard Set(r.keys) == ["id", "vehicle", "x", "y", "z", "head", "period"], let id = r["id"] as? String,
        CockpitBridgeState.isPublicModelID(id), seen.insert(id).inserted,
        let vehicle = (r["vehicle"] as? String).flatMap(PortholeVehicle.init(rawValue:)),
        let x = number(r["x"], -12...12), let y = number(r["y"], 0...24), let z = number(r["z"], -12...6),
        let head = (r["head"] as? String).flatMap(colour), let period = number(r["period"], 0.2...1.5) else { return nil }
      rockets.append(PortholeRocket(id: id, vehicle: vehicle, position: SIMD3(Float(x), Float(y), Float(z)), head: head, period: Float(period)))
    }
    var orbits: [PortholeOrbit] = []
    for o in rawOrbits {
      guard Set(o.keys) == ["y", "body"], let y = number(o["y"], 0...24) else { return nil }
      let body = o["body"] as? String
      guard o["body"] is NSNull || (body.map(bodies.contains) ?? false) else { return nil }
      orbits.append(PortholeOrbit(y: Float(y), body: body))
    }
    var backplate: PortholeBackplate?
    if let b = m["backplate"] {
      guard let b = b as? [String: Any], Set(b.keys) == ["path", "frame", "clip", "dim"], let path = b["path"] as? String,
        backplatePath.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil,
        let frame = Self.rect(b["frame"]), let clip = Self.rect(b["clip"]), let dim = number(b["dim"], 0...0.5) else { return nil }
      backplate = PortholeBackplate(path: path, frame: frame, clip: clip, dim: dim)
    }
    return PortholeSceneSpec(seq: seq, rect: rect, rocketPoints: pt, reduceMotion: reduce, rockets: rockets, orbits: orbits, backplate: backplate)
  }
}

/// What may draw now (design 3.7). The page's wish comes first: closed or hidden page = no renderer at all (D631).
public struct PortholeConditions: Equatable, Sendable {
  public var pageWants = false, visible = false, fieldOpen = false, screensAsleep = false, sessionActive = true
  public var lowPower = false, thermal: ProcessInfo.ThermalState = .nominal, reduceMotion = false, onBattery = false
  public init() {}
}
public enum PortholeMode: Equatable, Sendable {
  /// No renderer, no display link, no GPU resources.
  case off
  /// Keep the last frame, no display link (hidden, covered, asleep, Model Map open).
  case paused
  /// Draw one frame, then stop (Low Power Mode, Reduce Motion, serious or critical heat).
  case still
  /// Flames flicker at this preferred rate (12; 10 on battery; 8 when the system is fair-warm).
  case running(fps: Int)

  public static func of(_ c: PortholeConditions) -> PortholeMode {
    if !c.pageWants { return .off }
    if !c.visible || c.fieldOpen || c.screensAsleep || !c.sessionActive { return .paused }
    if c.lowPower || c.reduceMotion || c.thermal == .serious || c.thermal == .critical { return .still }
    if c.thermal == .fair { return .running(fps: 8) }
    return .running(fps: c.onBattery ? 10 : 12)
  }
}

/// One vehicle of runtime/porthole-3d/porthole-fleet.bin (format in that directory's README): interleaved position,
/// normal, uv and head flag (36-byte stride), u32 triangle indices, in the Model Map's scene units.
public struct PortholeMesh: Sendable {
  public var vehicle: PortholeVehicle, vertexCount: Int, indexCount: Int, vertices: Data, indices: Data
  public var noseY: Float, nozzleY: Float, headBaseY: Float, badgeY: Float, radius: Float, reach: Float
  public static let stride = 36
}
public enum PortholeFleetFile {
  public enum Failure: Error, Equatable { case header, vehicle(Int), bounds(Int) }
  public static let magic = Array("MPPF0001".utf8)
  public static func parse(_ data: Data) throws -> [PortholeVehicle: PortholeMesh] {
    let bytes = [UInt8](data)
    guard bytes.count >= 16, Array(bytes[0..<8]) == magic else { throw Failure.header }
    func u32(_ at: Int) -> Int { Int(UInt32(bytes[at]) | UInt32(bytes[at + 1]) << 8 | UInt32(bytes[at + 2]) << 16 | UInt32(bytes[at + 3]) << 24) }
    func f32(_ at: Int) -> Float { Float(bitPattern: UInt32(u32(at))) }
    let count = u32(8)
    guard count == PortholeVehicle.allCases.count, bytes.count >= 16 + count * 64 else { throw Failure.header }
    var out: [PortholeVehicle: PortholeMesh] = [:]
    for i in 0..<count {
      let h = 16 + i * 64
      let name = String(decoding: bytes[h..<h + 16].prefix { $0 != 0 }, as: UTF8.self)
      guard let vehicle = PortholeVehicle(rawValue: name), out[vehicle] == nil else { throw Failure.vehicle(i) }
      let vc = u32(h + 16), ic = u32(h + 20), vo = u32(h + 24), io = u32(h + 28)
      guard vc > 0, ic > 0, ic % 3 == 0, vo % 4 == 0, io % 4 == 0, vo + vc * PortholeMesh.stride <= bytes.count,
        io + ic * 4 <= bytes.count else { throw Failure.bounds(i) }
      let indices = data.subdata(in: data.startIndex + io..<data.startIndex + io + ic * 4)
      let maxIndex = indices.withUnsafeBytes { $0.bindMemory(to: UInt32.self).max() ?? 0 }
      guard Int(maxIndex) < vc else { throw Failure.bounds(i) }
      out[vehicle] = PortholeMesh(vehicle: vehicle, vertexCount: vc, indexCount: ic,
        vertices: data.subdata(in: data.startIndex + vo..<data.startIndex + vo + vc * PortholeMesh.stride), indices: indices,
        noseY: f32(h + 32), nozzleY: f32(h + 36), headBaseY: f32(h + 40), badgeY: f32(h + 44), radius: f32(h + 48), reach: f32(h + 52))
    }
    return out
  }
}

/// The porthole's fixed view: the Model Map's home angle (launchField.js HOME yaw -0.26, pitch 0.12, target (0, 10, -2.4),
/// 30° field of view) framed like its fit(): the deck's front edge and every rocket fill the scene rectangle.
public struct PortholeCamera: Sendable {
  public static let yaw: Float = -0.26, pitch: Float = 0.12, target = SIMD3<Float>(0, 10, -2.4), fov: Float = 30 * .pi / 180
  public static let deck = (x0: Float(-9), x1: Float(9), zf: Float(3.2), zb: Float(-8.5))
  public var view: simd_float4x4, projection: simd_float4x4, size: CGSize
  public var viewProjection: simd_float4x4 { projection * view }

  static func perspective(_ fovY: Float, _ aspect: Float, _ near: Float, _ far: Float) -> simd_float4x4 {
    let ys = 1 / tan(fovY / 2), xs = ys / aspect, zs = far / (near - far)
    return simd_float4x4(columns: (SIMD4(xs, 0, 0, 0), SIMD4(0, ys, 0, 0), SIMD4(0, 0, zs, -1), SIMD4(0, 0, zs * near, 0)))
  }
  static func lookAt(_ eye: SIMD3<Float>, _ target: SIMD3<Float>) -> simd_float4x4 {
    let z = simd_normalize(eye - target), x = simd_normalize(simd_cross(SIMD3<Float>(0, 1, 0), z)), y = simd_cross(z, x)
    return simd_float4x4(columns: (SIMD4(x.x, y.x, z.x, 0), SIMD4(x.y, y.y, z.y, 0), SIMD4(x.z, y.z, z.z, 0),
      SIMD4(-simd_dot(x, eye), -simd_dot(y, eye), -simd_dot(z, eye), 1)))
  }
  static func eye(_ d: Float) -> SIMD3<Float> {
    target + SIMD3(d * sin(yaw) * cos(pitch), d * sin(pitch), d * cos(yaw) * cos(pitch))
  }
  /// Top-left-origin point in the scene rectangle for a scene-space point.
  public func project(_ p: SIMD3<Float>) -> CGPoint {
    let c = viewProjection * SIMD4(p, 1), w = max(c.w, 1e-4)
    return CGPoint(x: Double((c.x / w * 0.5 + 0.5)) * size.width, y: Double(1 - (c.y / w * 0.5 + 0.5)) * size.height)
  }
  /// Frames the deck's front edge and the given points (rocket tops and pads) into `size` with a few points to spare.
  public static func fit(points: [SIMD3<Float>], size: CGSize, inset: CGFloat = 6) -> PortholeCamera {
    let aspect = Float(max(size.width, 1) / max(size.height, 1)), proj = perspective(fov, aspect, 0.1, 400)
    let corners = [SIMD3(deck.x0, 0, deck.zf), SIMD3(deck.x1, 0, deck.zf)] + points
    let rw = max(size.width - 2 * inset, 1), rh = max(size.height - 2 * inset, 1)
    var d: Float = 40, box = CGRect.zero
    for _ in 0..<6 {
      let cam = PortholeCamera(view: lookAt(eye(d), target), projection: proj, size: size)
      let ps = corners.map(cam.project)
      let xs = ps.map(\.x), ys = ps.map(\.y)
      box = CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
      d *= Float(max(box.width / rw, box.height / rh)) * 1.02
    }
    let cam = PortholeCamera(view: lookAt(eye(d), target), projection: proj, size: size)
    let ps = corners.map(cam.project), xs = ps.map(\.x), ys = ps.map(\.y)
    // The Model Map's view offset: shift the window so the framed box sits centred in the rectangle.
    let ox = (xs.min()! + xs.max()!) / 2 - size.width / 2, oy = (ys.min()! + ys.max()!) / 2 - size.height / 2
    var shift = matrix_identity_float4x4
    shift.columns.3 = SIMD4(Float(-2 * ox / size.width), Float(2 * oy / size.height), 0, 1)
    return PortholeCamera(view: cam.view, projection: shift * proj, size: size)
  }
}

/// The scene laid out for one rectangle: camera, rocket scale and the anchors the page lays the name chips out from.
public struct PortholeLayout: Sendable {
  public var camera: PortholeCamera, scale: Float
  public var anchors: [(id: String, nose: CGPoint, box: CGRect)]
  public var planets: [CGRect]
  /// Rocket height in scene units at scale 1 (tip 1.6, nozzle exit -1.24) and the pad below the nozzle.
  public static let height: Float = 2.84, tip: Float = 1.6, nozzle: Float = -1.24

  public static func make(_ spec: PortholeSceneSpec, meshes: [PortholeVehicle: PortholeMesh]) -> PortholeLayout {
    let size = spec.rect.size
    func points(_ s: Float) -> [SIMD3<Float>] {
      spec.rockets.flatMap { [$0.position + SIMD3(0, tip * s, 0), SIMD3($0.position.x, 0, $0.position.z)] }
    }
    var scale: Float = 1.24
    var camera = PortholeCamera.fit(points: points(scale), size: size)
    // Size the rockets to the design's height for this count (40 / 36 / 32 pt), measured at the fleet's mean depth.
    if !spec.rockets.isEmpty {
      let mean = spec.rockets.map(\.position).reduce(SIMD3<Float>(repeating: 0), +) / Float(spec.rockets.count)
      let unit = abs(camera.project(mean + SIMD3(0, tip, 0)).y - camera.project(mean + SIMD3(0, nozzle, 0)).y)
      if unit > 0.5 { scale = Float(spec.rocketPoints / unit) }
      camera = PortholeCamera.fit(points: points(scale), size: size)
    }
    let anchors = spec.rockets.map { r -> (id: String, nose: CGPoint, box: CGRect) in
      let mesh = meshes[r.vehicle], reach = (mesh?.reach ?? 0.3) * scale
      let top = (mesh?.noseY ?? tip) * scale, bottom = (mesh?.nozzleY ?? nozzle) * scale
      var ps: [CGPoint] = []
      for dx in [-reach, reach] { for dz in [-reach, reach] { for y in [top, bottom] { ps.append(camera.project(r.position + SIMD3(dx, y, dz))) } } }
      let xs = ps.map(\.x), ys = ps.map(\.y)
      return (r.id, camera.project(r.position + SIMD3(0, top, 0)), CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!))
    }
    let planets = spec.orbits.compactMap { o -> CGRect? in
      guard o.body != nil else { return nil }
      let c = camera.project(PortholeScene.planetCentre(o)), r = 6.0
      return CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)
    }
    return PortholeLayout(camera: camera, scale: scale, anchors: anchors, planets: planets)
  }

  /// The anchors as the page's `modelPlanPorthole.anchors` JSON.
  public func anchorsJSON(seq: Int) -> String {
    func n(_ v: CGFloat) -> Double { (Double(v) * 10).rounded() / 10 }
    let rockets: [[String: Any]] = anchors.map { ["id": $0.id, "nose": [n($0.nose.x), n($0.nose.y)], "box": [n($0.box.minX), n($0.box.minY), n($0.box.maxX), n($0.box.maxY)]] }
    let body: [String: Any] = ["seq": seq, "rockets": rockets, "planets": planets.map { [n($0.minX), n($0.minY), n($0.maxX), n($0.maxY)] }]
    let data = (try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])) ?? Data("{}".utf8)
    return String(decoding: data, as: UTF8.self)
  }
}

enum PortholeScene {
  static func planetCentre(_ o: PortholeOrbit) -> SIMD3<Float> { SIMD3(PortholeCamera.deck.x1 + 0.8, o.y, -2.4) }
}
