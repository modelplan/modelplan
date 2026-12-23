// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit
import MetalKit
import ModelPlanShellInterface
import ModelPlanTEShellVisuals

/// A TE shell in a paused MTKView. It asks for redraws as state changes and while its own transitions are active.
public final class TEShellView: MTKView, MTKViewDelegate {
  public private(set) var scene: TEShellScene
  private let renderer: TEShellRenderer
  private let surface: TELayout.Surface?
  private let animator: TEShellAnimator
  private var frameState = TEShellAnimator.Frame.rest
  private var ticker: Timer?
  private var tickerInterval = 0.0
  private var occlusionObserver: NSObjectProtocol?
  private let brandMarks: [String: NSImage]?
  private let brandMark = NSImageView(frame: .zero)

  public init(scene: TEShellScene, device: MTLDevice? = MTLCreateSystemDefaultDevice(),
              layout: TELayout.Surface? = nil, clock: TEControlClock = TESystemClock(),
              brandMarks: [String: NSImage]? = nil) throws {
    self.scene = scene
    self.brandMarks = brandMarks
    surface = layout
    animator = TEShellAnimator(clock: clock)
    // On screen the drawable is BGRA; still a non-sRGB format, so the shader's sRGB-encoded values pass through as is.
    renderer = try TEShellRenderer(device: device, pixelFormat: .bgra8Unorm)
    let c = scene.canvasPoints
    super.init(frame: NSRect(x: 0, y: 0, width: c.width, height: c.height), device: renderer.device)
    colorPixelFormat = .bgra8Unorm
    colorspace = CGColorSpace(name: CGColorSpace.sRGB)
    framebufferOnly = true
    isPaused = true
    enableSetNeedsDisplay = true
    autoResizeDrawable = true
    layer?.isOpaque = false   // the plate is drawn premultiplied over a transparent pad; the window server composites it
    delegate = self
    if markRect != nil {
      brandMark.imageScaling = .scaleProportionallyUpOrDown
      brandMark.setAccessibilityElement(false)
      addSubview(brandMark)
      loadBrandMark()
      guard brandMark.image != nil else { throw CocoaError(.fileNoSuchFile) }
    }
  }

  @available(*, unavailable) required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

  public func show(_ scene: TEShellScene) {
    let finishChanged = self.scene.theme != scene.theme
    self.scene = scene
    if finishChanged { loadBrandMark() }
    needsLayout = true
    needsDisplay = true
  }

  private var markRect: TELayout.Rect? {
    surface?.parts.first { $0.id == "wordmark-logo" }?.rect
  }

  private func loadBrandMark() {
    guard let rect = markRect, let points = Int(exactly: rect.w) else { return }
    brandMark.image = brandMarks?[scene.theme] ?? Self.brandMark(scene.theme, points: points)
  }

  /// The ring mark beside the wordmark; nil when its file is missing or unreadable.
  public static func brandMark(_ theme: String, points: Int, main: Bundle = .main) -> NSImage? {
    TEShellVisuals.ringMarkURL(finish: theme, points: points, main: main).flatMap { NSImage(contentsOf: $0) }
  }

  public override func layout() {
    super.layout()
    guard let mark = markRect else { return }
    let canvas = scene.canvasPoints
    let scale = bounds.width / CGFloat(canvas.width)
    let origin = scene.uniforms["uOrigin"]
    let x = origin?.first ?? (canvas.width - (surface?.width ?? canvas.width)) / 2
    let y = origin?.dropFirst().first ?? (canvas.height - (surface?.height ?? canvas.height)) / 2
    let left = CGFloat(x + mark.x) * scale
    let top = CGFloat(y + mark.y) * scale
    let height = CGFloat(mark.h) * scale
    let bottom = isFlipped ? top : bounds.height - top - height
    brandMark.frame = NSRect(x: left, y: bottom, width: CGFloat(mark.w) * scale, height: height)
  }

  deinit {
    ticker?.invalidate()
    if let occlusionObserver { NotificationCenter.default.removeObserver(occlusionObserver) }
  }

  public func apply(pressed: [String: TEPressKind], lamps: [String: TEShellAnimator.LampColor],
                    knobAngle: Double?, leverPosition: Double?, focus: String?, reduceMotion: Bool) {
    animator.reduceMotion = reduceMotion
    animator.setControls(pressed: pressed, knobAngle: knobAngle, leverPosition: leverPosition, focus: focus)
    animator.setLamps(lamps)
    sampleFrame()
  }

  public func apply(hardware: HardwareFrame, pressed: [String: TEPressKind], knobAngle: Double?,
                    leverPosition: Double?, focus: String?, reduceMotion: Bool, blankKeys: Set<String> = []) {
    animator.reduceMotion = reduceMotion
    animator.setControls(pressed: pressed, knobAngle: knobAngle, leverPosition: leverPosition, focus: focus)
    animator.setHardwareLamps(hardware.lamps, disabled: Set(hardware.disabled.map(\.partId)), blank: blankKeys)
    sampleFrame()
  }

  public override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let occlusionObserver { NotificationCenter.default.removeObserver(occlusionObserver) }
    occlusionObserver = window.map { window in
      NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification,
                                             object: window, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.sampleFrame() }
      }
    }
    sampleFrame()
  }

  /// Tests of the breathing lamp state whether the view is seen (nil asks the window) and read the redraw timer.
  var seenForTests: Bool?
  var isTickingForTests: Bool { ticker != nil }

  private func sampleFrame() {
    if let next = animator.nextFrame() {
      frameState = next
      needsDisplay = true
    }
    let transitioning = animator.isAnimating
    let breathing = animator.isBreathing && (seenForTests ?? (window?.occlusionState.contains(.visible) == true))
    guard transitioning || breathing, window != nil else {
      ticker?.invalidate()
      ticker = nil
      return
    }
    // Breathing alone redraws at the widget lamp's 30 fps.
    let interval = transitioning ? 1.0 / 60 : 1.0 / 30
    guard ticker == nil || tickerInterval != interval else { return }
    ticker?.invalidate()
    tickerInterval = interval
    let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.sampleFrame() }
    }
    ticker = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  public func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) { needsDisplay = true }

  /// Re-grab from the last presentation. A detached view has only its sampled frame.
  private var presentation: (time: Double, angle: Double)?
  public var displayedKnobAngle: Double? { presentation?.angle ?? frameState.knobAngle }
  public private(set) var drawCount = 0
  public func draw(in view: MTKView) {
    guard let pass = currentRenderPassDescriptor, let drawable = currentDrawable,
          let cb = renderer.queue.makeCommandBuffer() else { return }
    let dpr = Double(drawableSize.width) / scene.canvasPoints.width
    do { try renderer.encode(scene, dpr: dpr, into: pass, commandBuffer: cb, frame: frameState, layout: surface) }
    catch { assertionFailure(String(describing: error)); return }
    drawCount += 1
    let angle = frameState.knobAngle ?? 0
    drawable.addPresentedHandler { [weak self] shown in
      let time = shown.presentedTime
      guard time > 0 else { return }
      Task { @MainActor [weak self] in
        guard let self, time > (self.presentation?.time ?? 0) else { return }
        self.presentation = (time, angle)
      }
    }
    cb.present(drawable)
    cb.commit()
  }
}
#endif
