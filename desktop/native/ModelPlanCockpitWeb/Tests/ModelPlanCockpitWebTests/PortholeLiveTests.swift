// SPDX-License-Identifier: MIT
// D644 live porthole (design porthole-3d-1208 sections 3.7, 4.2, 5.2): the page's scene message is parsed strictly, the
// render policy gives "closed = no renderer" and the pause / still / capped-rate states, the baked fleet file parses, the
// fixed camera frames the scene, and an idle frame on the cached path is two GPU commands.
import AppKit
import Foundation
import Metal
import QuartzCore
import XCTest

@testable import ModelPlanCockpitWeb

final class PortholeLiveTests: XCTestCase {
  /// A synthetic porthole-fleet.bin in the baked format (runtime/porthole-3d/README.md): each vehicle a small pyramid from
  /// nozzle (-1.24) to tip (1.6). The real file is a reserved visual and stays out of the community build's tests.
  static let fleetData: Data = makeFleetData()
  static func makeFleetData() -> Data {
    func u32(_ v: Int) -> [UInt8] { withUnsafeBytes(of: UInt32(v).littleEndian) { Array($0) } }
    func f32(_ v: Float) -> [UInt8] { withUnsafeBytes(of: v.bitPattern.littleEndian) { Array($0) } }
    let verts: [[Float]] = [[0, 1.6, 0], [-0.25, -1.24, -0.25], [0.25, -1.24, -0.25], [0, -1.24, 0.3]]
    let indices: [Int] = [0, 2, 1, 0, 3, 2, 0, 1, 3, 1, 2, 3]
    var vertexBytes: [UInt8] = []
    for v in verts {
      let head: Float = v[1] > 1 ? 1 : 0
      let tail: [Float] = [0, 1, 0, 0.5, 0.5, head]
      for x in v { vertexBytes.append(contentsOf: f32(x)) }
      for x in tail { vertexBytes.append(contentsOf: f32(x)) }
    }
    var indexBytes: [UInt8] = []
    for i in indices { indexBytes.append(contentsOf: u32(i)) }
    let count: Int = PortholeVehicle.allCases.count
    let headerEnd: Int = 16 + count * 64
    var out: [UInt8] = Array("MPPF0001".utf8)
    out.append(contentsOf: u32(count)); out.append(contentsOf: u32(0))
    var body: [UInt8] = []
    for (i, vehicle) in PortholeVehicle.allCases.enumerated() {
      let vo: Int = headerEnd + body.count
      body.append(contentsOf: vertexBytes)
      let io: Int = headerEnd + body.count
      body.append(contentsOf: indexBytes)
      var name: [UInt8] = Array(vehicle.rawValue.utf8)
      name.append(contentsOf: [UInt8](repeating: 0, count: 16 - name.count))
      out.append(contentsOf: name)
      for n in [verts.count, indices.count, vo, io] { out.append(contentsOf: u32(n)) }
      let reach: Float = 0.3 + Float(i) * 0.01
      let floats: [Float] = [1.6, -1.24, 1.1, 0.9, 0.25, reach]
      for f in floats { out.append(contentsOf: f32(f)) }
      out.append(contentsOf: [UInt8](repeating: 0, count: 8))
    }
    out.append(contentsOf: body)
    return Data(out)
  }

  static func sceneJSON(rockets: Int = 3, extra: String = "", id: String = "model-") -> String {
    let rs = (0..<rockets).map { i in
      ##"{"id":"\##(id)\##(i)","vehicle":"falcon9","x":\##(Double(i) - 4),"y":\##(6 + Double(i)),"z":-1,"head":"#123456","period":0.43}"##
    }.joined(separator: ",")
    return #"{"type":"scene","seq":3,"rect":{"x":300,"y":24,"w":285,"h":201},"rocketPt":40,"reduceMotion":false,"rockets":[\#(rs)],"orbits":[{"y":12,"body":"mars"},{"y":16,"body":null}]\#(extra)}"#
  }

  func testSceneMessageParsesPublicDataOnly() throws {
    guard case .scene(let s)? = PortholeWire.parse(Self.sceneJSON()) else { return XCTFail("scene refused") }
    XCTAssertEqual(s.seq, 3); XCTAssertEqual(s.rockets.count, 3); XCTAssertEqual(s.orbits.count, 2)
    XCTAssertEqual(s.rect, CGRect(x: 300, y: 24, width: 285, height: 201))
    // The fixture's neutral "#123456" (ADR 0007: no maker colour in tests), as 0...1 channels.
    XCTAssertEqual(s.rockets[0].head.x, Float(0x12) / 255, accuracy: 1e-6)
    XCTAssertEqual(s.rockets[0].head.y, Float(0x34) / 255, accuracy: 1e-6)
    XCTAssertEqual(s.rockets[0].head.z, Float(0x56) / 255, accuracy: 1e-6)
    XCTAssertEqual(PortholeWire.parse(#"{"type":"stop"}"#), .stop)
    XCTAssertEqual(PortholeWire.parse(#"{"type":"loaded"}"#), .loaded)
    let plate = #","backplate":{"path":"runtime/porthole-stills/assets/projected/4ff2bad27654-background.png","frame":{"x":0,"y":0,"w":636,"h":244},"clip":{"x":0,"y":0,"w":636,"h":244},"dim":0.2}"#
    guard case .scene(let withPlate)? = PortholeWire.parse(Self.sceneJSON(extra: plate)) else { return XCTFail("backplate refused") }
    XCTAssertEqual(withPlate.backplate?.dim, 0.2)
  }

  func testSceneMessageRefusesWhatThePageMayNotSend() {
    XCTAssertNil(PortholeWire.parse(Self.sceneJSON(rockets: 9)), "at most eight rockets")
    XCTAssertNil(PortholeWire.parse(Self.sceneJSON(extra: #","account":"me""#)), "unknown keys")
    XCTAssertNil(PortholeWire.parse(Self.sceneJSON(extra: #","backplate":{"path":"../secret","frame":{"x":0,"y":0,"w":1,"h":1},"clip":{"x":0,"y":0,"w":1,"h":1},"dim":0}"#)))
    XCTAssertNil(PortholeWire.parse(Self.sceneJSON().replacingOccurrences(of: "falcon9", with: "saturnV")))
    XCTAssertNil(PortholeWire.parse(Self.sceneJSON().replacingOccurrences(of: #""rocketPt":40"#, with: #""rocketPt":true"#)))
    XCTAssertNil(PortholeWire.parse(Self.sceneJSON().replacingOccurrences(of: "#123456", with: "red")))
    XCTAssertNil(PortholeWire.parse(Self.sceneJSON(id: "a\u{7f}")), "control characters are not a public model id")
    XCTAssertNil(PortholeWire.parse(#"{"type":"stop","x":1}"#))
  }

  /// ghglm-1623-1: page CSS pixels become view points at the page zoom (the cockpit renders at fit.scale, 0.9 at the 90 % size).
  func testPageRectsScaleWithThePageZoom() {
    let scene = CGRect(x: 300, y: 24, width: 285, height: 201), clip = CGRect(x: 24, y: 12, width: 588, height: 217)
    let full = PortholePageMap(zoom: 1), small = PortholePageMap(zoom: 0.9)
    XCTAssertEqual(full.view(scene), scene)
    XCTAssertEqual(small.view(scene).minX, 270, accuracy: 1e-9); XCTAssertEqual(small.view(scene).width, 256.5, accuracy: 1e-9)
    XCTAssertEqual(small.local(scene, in: clip).minX, (300 - 24) * 0.9, accuracy: 1e-9)
    XCTAssertEqual(small.local(scene, in: clip).minY, (24 - 12) * 0.9, accuracy: 1e-9)
    XCTAssertEqual(small.drawable(scene, backing: 2), CGSize(width: 513, height: 362))
    XCTAssertEqual(PortholePageMap(zoom: 0).zoom, 1, "a missing zoom maps 1:1")
    // The same transform the shell uses for every other page rect (CockpitShellLayout.windowRect: scale, then lift).
    XCTAssertEqual(small.view(scene).size, scene.applying(CGAffineTransform(scaleX: 0.9, y: 0.9)).size)
  }

  func testRenderPolicy() {
    var c = PortholeConditions()
    XCTAssertEqual(PortholeMode.of(c), .off, "closed porthole: no renderer (D631)")
    c.pageWants = true
    XCTAssertEqual(PortholeMode.of(c), .paused, "not visible yet")
    c.visible = true
    XCTAssertEqual(PortholeMode.of(c), .running(fps: 12))
    c.onBattery = true; XCTAssertEqual(PortholeMode.of(c), .running(fps: 10))
    c.thermal = .fair; XCTAssertEqual(PortholeMode.of(c), .running(fps: 8))
    c.thermal = .serious; XCTAssertEqual(PortholeMode.of(c), .still)
    c.thermal = .nominal; c.lowPower = true; XCTAssertEqual(PortholeMode.of(c), .still)
    c.lowPower = false; c.reduceMotion = true; XCTAssertEqual(PortholeMode.of(c), .still)
    c.reduceMotion = false
    var d = c; d.fieldOpen = true; XCTAssertEqual(PortholeMode.of(d), .paused, "Model Map open")
    d = c; d.screensAsleep = true; XCTAssertEqual(PortholeMode.of(d), .paused)
    d = c; d.sessionActive = false; XCTAssertEqual(PortholeMode.of(d), .paused)
    d = c; d.visible = false; XCTAssertEqual(PortholeMode.of(d), .paused)
    c.pageWants = false; c.fieldOpen = true
    XCTAssertEqual(PortholeMode.of(c), .off)
  }

  func testFleetFileParsesAndRefusesDamage() throws {
    let data = Self.fleetData
    let fleet = try PortholeFleetFile.parse(data)
    XCTAssertEqual(Set(fleet.keys), Set(PortholeVehicle.allCases))
    for mesh in fleet.values {
      XCTAssertEqual(mesh.vertices.count, mesh.vertexCount * PortholeMesh.stride)
      XCTAssertGreaterThan(mesh.noseY, mesh.nozzleY)
    }
    var bad = data; bad[bad.startIndex] = 0x58
    XCTAssertThrowsError(try PortholeFleetFile.parse(bad))
    XCTAssertThrowsError(try PortholeFleetFile.parse(data.prefix(200)))
  }

  func testCameraFramesTheSceneAndSizesRockets() throws {
    guard case .scene(let s)? = PortholeWire.parse(Self.sceneJSON()) else { return XCTFail("scene refused") }
    let fleet = try PortholeFleetFile.parse(Self.fleetData)
    let layout = PortholeLayout.make(s, meshes: fleet)
    XCTAssertEqual(layout.anchors.map(\.id), ["model-0", "model-1", "model-2"])
    let bounds = CGRect(origin: .zero, size: s.rect.size).insetBy(dx: -2, dy: -2)
    for a in layout.anchors { XCTAssertTrue(bounds.contains(a.nose), "nose \(a.nose) inside the scene") }
    let heights: [CGFloat] = layout.anchors.map { $0.box.height }
    let h: CGFloat = heights.reduce(CGFloat(0), +) / CGFloat(heights.count)
    XCTAssertEqual(h, 40, accuracy: 8, "design 3.1: three rockets fly about 40 pt tall")
    XCTAssertEqual(layout.planets.count, 1)
    let json = try JSONSerialization.jsonObject(with: Data(layout.anchorsJSON(seq: 3).utf8)) as? [String: Any]
    XCTAssertEqual(json?["seq"] as? Int, 3)
  }

  @MainActor func testIdleFrameIsTwoCommandsAndStopReleasesEverything() throws {
    guard MTLCreateSystemDefaultDevice() != nil else { throw XCTSkip("no Metal device on this runner") }
    let fleetData = Self.fleetData, fleet = try PortholeFleetFile.parse(fleetData)
    guard case .scene(let s)? = PortholeWire.parse(Self.sceneJSON(rockets: 8)) else { return XCTFail("scene refused") }
    let renderer = try XCTUnwrap(PortholeRenderer(atlas: { _ in nil }, fleet: fleet))
    let layer = CAMetalLayer(); layer.device = renderer.device; layer.pixelFormat = .bgra8Unorm; layer.framebufferOnly = false
    layer.drawableSize = CGSize(width: 570, height: 402)
    renderer.compose(s, layout: PortholeLayout.make(s, meshes: fleet), width: 570, height: 402)
    XCTAssertTrue(renderer.draw(into: layer, time: 0.1))
    XCTAssertEqual(renderer.lastDrawCalls, 2, "design 5.2: cached copy + flames")
    XCTAssertEqual(renderer.framesDrawn, 1)

    let host = PortholeLiveHost(fleet: { fleetData }, atlas: { _ in nil }, backplate: { _ in nil })
    host.receive(Self.sceneJSON())
    host.setVisible(true)
    XCTAssertNotEqual(host.mode, .off); XCTAssertNotEqual(host.mode, .paused)
    host.setFieldOpen(true); XCTAssertEqual(host.mode, .paused)
    host.setFieldOpen(false)
    host.receive(#"{"type":"stop"}"#)
    XCTAssertEqual(host.mode, .off); XCTAssertFalse(host.rendererAlive); XCTAssertEqual(host.framesDrawn, 0)
  }
}

