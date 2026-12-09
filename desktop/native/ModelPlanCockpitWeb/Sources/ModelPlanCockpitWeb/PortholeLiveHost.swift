// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan.
// The live porthole's native host (owner D644 / D631, design porthole-3d-1208 sections 3.6, 3.7, 4.2, 5.2). A layer-backed
// view under the cockpit's web view: the porthole backplate (the night stills' background, placed where the page put it)
// and a transparent CAMetalLayer over the scene rectangle. The page above stays clear there and draws the frame, the HUD and
// the name chips. Closed porthole or hidden page: no view, no renderer, no display link (D631). Official edition only: the
// community bundle has no runtime/porthole-3d/, so the page keeps its 2D stills.
import AppKit
import Foundation
import IOKit.ps
import Metal
import QuartzCore
import WebKit

@MainActor final class PortholeSceneView: NSView {
  let metal = CAMetalLayer()
  let backplate = CALayer(), dim = CALayer()
  override init(frame: NSRect) {
    super.init(frame: frame)
    // Layer-hosting with a top-left origin, so sublayers are placed in the page's own coordinates.
    let host = CALayer()
    host.isGeometryFlipped = true; host.masksToBounds = true
    layer = host; wantsLayer = true
    backplate.contentsGravity = .resize
    dim.backgroundColor = NSColor.black.cgColor
    metal.pixelFormat = .bgra8Unorm; metal.framebufferOnly = false; metal.isOpaque = false
    metal.maximumDrawableCount = 2; metal.presentsWithTransaction = false
    for l in [backplate, dim, metal] { l.actions = ["bounds": NSNull(), "position": NSNull(), "contents": NSNull(), "opacity": NSNull()]; host.addSublayer(l) }
  }
  required init?(coder: NSCoder) { nil }
  override var isFlipped: Bool { true }
  /// Clicks belong to the page above (the chips and the port's own click to open the Model Map).
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor final class PortholeLiveHost: NSObject {
  private let fleetData: () -> Data?, atlasData: (PortholeVehicle) -> Data?, backplateData: (String) -> Data?
  private weak var web: WKWebView?
  private weak var root: NSView?
  private var fleet: [PortholeVehicle: PortholeMesh]?
  private var view: PortholeSceneView?
  private var renderer: PortholeRenderer?
  private var link: CADisplayLink?
  private var spec: PortholeSceneSpec?
  private var layout: PortholeLayout?
  private var backplatePath: String?
  private var destroy: DispatchWorkItem?
  private var observers: [(NotificationCenter, NSObjectProtocol)] = []
  private let started = CACurrentMediaTime()
  private var conditions = PortholeConditions()
  private var frameLog: FileHandle?, logged = (at: CACurrentMediaTime(), frames: 0)
  /// Test hooks (design 5.2): the policy now, whether GPU resources exist, frames drawn and the last frame's commands.
  private(set) var mode: PortholeMode = .off
  var rendererAlive: Bool { renderer != nil }
  var framesDrawn: Int { renderer?.framesDrawn ?? 0 }
  var lastDrawCalls: Int { renderer?.lastDrawCalls ?? 0 }

  init(fleet: @escaping () -> Data?, atlas: @escaping (PortholeVehicle) -> Data?, backplate: @escaping (String) -> Data?) {
    fleetData = fleet; atlasData = atlas; backplateData = backplate
    super.init()
    let info = ProcessInfo.processInfo
    conditions.lowPower = info.isLowPowerModeEnabled; conditions.thermal = info.thermalState
    conditions.onBattery = Self.onBattery()
    let center = NotificationCenter.default, workspace = NSWorkspace.shared.notificationCenter
    func watch(_ c: NotificationCenter, _ name: Notification.Name, _ change: @escaping @MainActor (PortholeLiveHost) -> Void) {
      observers.append((c, c.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { guard let self else { return }; change(self); self.apply() }
      }))
    }
    watch(center, .NSProcessInfoPowerStateDidChange) { $0.conditions.lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled; $0.conditions.onBattery = Self.onBattery() }
    watch(center, ProcessInfo.thermalStateDidChangeNotification) { $0.conditions.thermal = ProcessInfo.processInfo.thermalState }
    watch(workspace, NSWorkspace.screensDidSleepNotification) { $0.conditions.screensAsleep = true }
    watch(workspace, NSWorkspace.screensDidWakeNotification) { $0.conditions.screensAsleep = false }
    watch(workspace, NSWorkspace.sessionDidResignActiveNotification) { $0.conditions.sessionActive = false }
    watch(workspace, NSWorkspace.sessionDidBecomeActiveNotification) { $0.conditions.sessionActive = true }
    if let path = ProcessInfo.processInfo.environment["MODELPLAN_PORTHOLE_FRAMES_LOG"], !path.isEmpty {
      FileManager.default.createFile(atPath: path, contents: nil)
      frameLog = FileHandle(forWritingAtPath: path)
    }
  }
  deinit { for (c, o) in observers { c.removeObserver(o) } }

  /// Running on battery (design 3.7: 10 fps), read again on every policy change.
  static func onBattery() -> Bool {
    guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
      let type = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() else { return false }
    return (type as String) == "Battery Power"
  }

  /// Official edition with Metal: the fleet file is in the bundle and parses, and a device exists.
  private lazy var hasDevice = MTLCreateSystemDefaultDevice() != nil
  var available: Bool {
    if fleet == nil, let data = fleetData() { fleet = try? PortholeFleetFile.parse(data) }
    return fleet != nil && hasDevice
  }

  func attach(web: WKWebView, root: NSView) { self.web = web; self.root = root }

  func receive(_ raw: String) {
    switch PortholeWire.parse(raw) {
    case .loaded?:
      spec = nil; conditions.pageWants = false; apply()
      guard available, let web else { return }
      web.callAsyncJavaScript("return window.modelPlanPorthole?.live(raw)", arguments: ["raw": "{\"available\":true}"], in: nil, in: .page) { _ in }
    case .stop?:
      conditions.pageWants = false; apply()
    case .scene(let next)?:
      guard available else { return }
      spec = next; conditions.pageWants = true; conditions.reduceMotion = next.reduceMotion
      apply(rebuild: true)
    case nil: return
    }
  }
  func setVisible(_ visible: Bool) { guard conditions.visible != visible else { return }; conditions.visible = visible; apply() }
  func setFieldOpen(_ open: Bool) { guard conditions.fieldOpen != open else { return }; conditions.fieldOpen = open; apply() }
  /// The cockpit's page zoom or window changed: the same scene, re-placed and re-drawn at the new size.
  func layoutChanged() { guard renderer != nil else { return }; compose(); drawFrame() }
  func discard() { conditions.pageWants = false; spec = nil; apply() }

  private func apply(rebuild: Bool = false) {
    conditions.onBattery = Self.onBattery()
    let next = PortholeMode.of(conditions)
    mode = next
    switch next {
    case .off:
      tearDown()
    case .paused:
      stopLink()
      // Hidden or covered: keep the last frame a little while, then give the GPU resources back (design 3.7: 10 s).
      if !conditions.visible, destroy == nil {
        let work = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.tearDown(); self?.destroy = nil } }
        destroy = work; DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: work)
      }
      // Never build GPU resources for a porthole nobody can see; an existing one takes the new scene.
      if rebuild, renderer != nil { compose() }
    case .still:
      cancelDestroy(); stopLink(); if rebuild || renderer == nil { compose() }; drawFrame()
    case .running(let fps):
      cancelDestroy(); if rebuild || renderer == nil { compose(); drawFrame() }
      startLink(fps)
    }
  }
  private func cancelDestroy() { destroy?.cancel(); destroy = nil }

  private func ensureView() -> PortholeSceneView? {
    if let view { return view }
    guard let root, let web else { return nil }
    let v = PortholeSceneView(frame: .zero)
    root.addSubview(v, positioned: .below, relativeTo: web)
    view = v
    return v
  }

  /// Page viewport points to the root view's coordinates.
  private var pageMap: PortholePageMap { PortholePageMap(zoom: web?.pageZoom ?? 1) }
  private func rootRect(_ page: CGRect) -> CGRect {
    guard let web, let root else { return page }
    let r = pageMap.view(page)
    let inWeb = web.isFlipped ? r : CGRect(x: r.minX, y: web.bounds.height - r.maxY, width: r.width, height: r.height)
    return web.convert(inWeb, to: root)
  }

  private func compose() {
    guard let spec, let fleet, let v = ensureView() else { return }
    if renderer == nil { renderer = PortholeRenderer(atlas: atlasData, fleet: fleet) }
    guard let renderer else { tearDown(); return }
    // The page sends CSS pixels (top-left origin); the map scales them by the page zoom into view points. The view covers the
    // port, its sublayers sit where the page put them.
    let pageClip = spec.backplate?.clip ?? spec.rect, map = pageMap
    v.frame = rootRect(pageClip)
    let scale = v.window?.backingScaleFactor ?? 2
    CATransaction.begin(); CATransaction.setDisableActions(true)
    let local = { (r: CGRect) -> CGRect in map.local(r, in: pageClip) }
    if let b = spec.backplate {
      if backplatePath != b.path, let data = backplateData(b.path), let image = NSImage(data: data) {
        v.backplate.contents = image.cgImage(forProposedRect: nil, context: nil, hints: nil); backplatePath = b.path
      }
      v.backplate.frame = local(b.frame); v.dim.frame = local(b.frame); v.dim.opacity = Float(b.dim)
    }
    v.metal.device = renderer.device
    v.metal.contentsScale = scale
    v.metal.frame = local(spec.rect)
    let drawable = map.drawable(spec.rect, backing: scale), width = Int(drawable.width), height = Int(drawable.height)
    v.metal.drawableSize = drawable
    CATransaction.commit()
    let next = PortholeLayout.make(spec, meshes: fleet)
    layout = next
    renderer.compose(spec, layout: next, width: width, height: height)
    // The page lays the name chips out once per scene, from these projected points (design 3.4).
    web?.callAsyncJavaScript("return window.modelPlanPorthole?.anchors(raw)", arguments: ["raw": next.anchorsJSON(seq: spec.seq)], in: nil, in: .page) { _ in }
  }

  private func drawFrame() {
    guard let renderer, let v = view else { return }
    _ = renderer.draw(into: v.metal, time: Float(CACurrentMediaTime() - started))
    logFrames()
  }
  @objc private func tick(_ link: CADisplayLink) { drawFrame() }

  private func startLink(_ fps: Int) {
    guard let v = view else { return }
    if link == nil {
      let l = v.displayLink(target: self, selector: #selector(tick(_:)))
      l.add(to: .main, forMode: .common)
      link = l
    }
    link?.preferredFrameRateRange = CAFrameRateRange(minimum: 8, maximum: 15, preferred: Float(fps))
  }
  private func stopLink() { link?.invalidate(); link = nil }

  private func tearDown() {
    cancelDestroy(); stopLink()
    renderer = nil; layout = nil; backplatePath = nil
    view?.removeFromSuperview(); view = nil
    logFrames(force: true); logged.frames = 0
  }

  private func logFrames(force: Bool = false) {
    guard let frameLog else { return }
    let now = CACurrentMediaTime()
    guard force || now - logged.at >= 1 else { return }
    let frames = framesDrawn
    let state: String
    switch mode {
    case .off: state = "off"
    case .paused: state = "paused"
    case .still: state = "still"
    case .running(let f): state = "running\(f)"
    }
    let line = "{\"t\":\(Int(Date().timeIntervalSince1970 * 1000)),\"frames\":\(max(0, frames - logged.frames)),\"draws\":\(lastDrawCalls),\"state\":\"\(state)\"}\n"
    frameLog.write(Data(line.utf8))
    logged = (now, frames)
  }
}
