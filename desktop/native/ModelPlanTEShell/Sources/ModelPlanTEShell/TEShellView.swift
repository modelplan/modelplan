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
  public var increaseContrast: Bool {
    get { renderer.increaseContrast }
    set {
      guard newValue != renderer.increaseContrast else { return }
      renderer.increaseContrast = newValue
      requestDraw()
    }
  }
  private let surface: TELayout.Surface?
  let animator: TEShellAnimator
  /// The native print hands off to the cached cap only at the ends of a stroke.
  public var drawKeyPrint: ((CGRect, CGContext) -> Void)? {
    didSet { renderer.printKey = drawKeyPrint; invalidateKeyPrint() }
  }
  public var onKeyPrintMoved: ((Bool) -> Void)?
  private var movingPrint = false

  public func invalidateKeyPrint() {
    renderer.invalidatePrint()
    requestDraw()
  }
  public var models3DSeen: Bool {
    get { animator.models3DSeen }
    set { animator.models3DSeen = newValue }
  }
  public var onFirstModels3D: (() -> Void)?
  private(set) var frameState = TEShellAnimator.Frame.rest
  private var ticker: Timer?
  private var tickerInterval = 0.0
  private(set) var redraw = TEShellRedraw()
  private var retry: Timer?
  /// Tests stand in for the window and the drawable.
  var visibilityOverride: TEShellRedraw.Visibility?
  var refusesDrawable = false
  private(set) var retryCount = 0
  /// #2083: the lamp follows the Deck's window. At rest and with the setting off it has no timer and asks for no draw.
  private(set) var light = TEDeckLightFollower()
  private var lightTimer: Timer?
  private(set) var lightDrawRequests = 0
  var isLightTickingForTests: Bool { lightTimer != nil }
  private let brandMarks: [String: NSImage]?
  private let brandMark = NSImageView(frame: .zero)

  public init(scene: TEShellScene, device: MTLDevice? = MTLCreateSystemDefaultDevice(),
              layout: TELayout.Surface? = nil, clock: TEControlClock = TESystemClock(),
              brandMarks: [String: NSImage]? = nil) throws {
    self.scene = scene
    self.brandMarks = brandMarks
    surface = layout
    animator = TEShellAnimator(clock: clock)
    animator.finish = scene.theme == "black" ? .black : .silver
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
    animator.finish = scene.theme == "black" ? .black : .silver
    if finishChanged { loadBrandMark() }
    needsLayout = true
    requestDraw()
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

  deinit { ticker?.invalidate(); retry?.invalidate(); lightTimer?.invalidate() }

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
    let seen = animator.models3DSeen
    animator.setHardwareLamps(hardware.lamps, disabled: Set(hardware.disabled.map(\.partId)), blank: blankKeys)
    if !seen && animator.models3DSeen { onFirstModels3D?() }
    sampleFrame()
  }

  /// The small display's value changed: on the frame that exchanges the faces, or when the picture gets ready.
  public var onLaunchDisplay: ((HardwareLaunchDisplayState) -> Void)?
  /// A press of the standing launch button counted.
  public var onLaunch: (() -> Void)?
  /// Opacity of what is printed around the knob: pointer, ticks, tier letters and star.
  public var onLaunchPrint: ((Double) -> Void)?
  public var launchDisplay: HardwareLaunchDisplayState { frameState.launch?.display ?? .normal }
  public var launchPrint: Double { frameState.launch?.print ?? 1 }

  /// The face the knob has or is moving to.
  public var showsLaunchButton: Bool { animator.showsLaunchButton }
  /// See `TEShellAnimator.setLaunchButton`.
  public func setLaunchButton(_ button: Bool, ready: Bool, animated: Bool = true) {
    animator.setLaunchReady(ready)
    animator.setLaunchButton(button, animated: animated)
    sampleFrame()
  }

  /// Freeze the live lamps, lever, light and finish, with the button at the bright end of its breath.
  /// The flight uses a separate RGBA target at two pixels per layout point, independent of window scale.
  public func flightPlate() async throws -> CGImage {
    let scene = self.scene, surface = self.surface, lamp = light.drawn
    let device = renderer.device, overrides = renderer.parameterOverrides, contrast = increaseContrast
    var frame = frameState
    var button = TELaunchMotion.standing(at: 0)
    button.setReady(since: -TELaunchMotion.Tune.lampsOn)
    frame.launch = button.frame(animator.finish, at: 0, reduced: false)
    let drawing = frame
    return try await Task.detached {
      let renderer = try TEShellRenderer(device: device)
      renderer.parameterOverrides = overrides
      renderer.increaseContrast = contrast
      let canvas = try renderer.render(scene, dpr: 2, frame: drawing, layout: surface, lamp: lamp).cgImage()
      guard let origin = scene.uniforms["uOrigin"], origin.count == 2, let surface,
            let plate = canvas.cropping(to: CGRect(x: origin[0] * 2, y: origin[1] * 2,
                                                   width: surface.width * 2, height: surface.height * 2))
      else { throw TEShellError.encode("Deck plate") }
      return plate
    }.value
  }

  public func pressLaunch() {
    animator.pressLaunch()
    sampleFrame()
  }

  public override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    let center = NotificationCenter.default
    center.removeObserver(self, name: NSWindow.didChangeOcclusionStateNotification, object: nil)
    if let window {
      center.addObserver(self, selector: #selector(windowVisibilityChanged), name: NSWindow.didChangeOcclusionStateNotification, object: window)
    }
    sampleFrame()
    drawIfOwed()
  }

  public override func viewDidHide() {
    super.viewDidHide()
    drawIfOwed()
  }

  public override func viewDidUnhide() {
    super.viewDidUnhide()
    drawIfOwed()
  }

  /// Occlusion starts or stops the breathing timer and draws what a hidden window missed.
  @objc private func windowVisibilityChanged(_ note: Notification) {
    sampleFrame()
    drawIfOwed()
  }

  /// Tests of the breathing lamp state whether the view is seen (nil asks the window) and read the redraw timer.
  var seenForTests: Bool?
  var isTickingForTests: Bool { ticker != nil }

  /// The launch overlay covers the whole shell. WindowServer still considers
  /// the transparent host visible, so suspend its lamp timer explicitly.
  public var coveredByFlight = false {
    didSet { if oldValue != coveredByFlight { sampleFrame() } }
  }

  func sampleFrame() {
    if let next = animator.nextFrame() {
      let display = launchDisplay, print = launchPrint
      frameState = next
      requestDraw()
      if print != launchPrint { onLaunchPrint?(launchPrint) }
      if display != launchDisplay { onLaunchDisplay?(launchDisplay) }
    }
    if animator.takeLaunch() { onLaunch?() }
    let transitioning = animator.isAnimating
    let breathing = animator.isBreathing && (seenForTests ?? (window?.occlusionState.contains(.visible) == true))
    guard !coveredByFlight, transitioning || breathing, window != nil else {
      ticker?.invalidate()
      ticker = nil
      return
    }
    // The Models bar and the knob's change follow the display cadence, the travel by elapsed time. Running status lamps
    // and the launch button's arcs alone use the widget's 30 fps.
    let interval = animator.isLaunchMoving
      ? 1.0 / Double(max(60, window?.screen?.maximumFramesPerSecond ?? 60))
      : breathing && animator.isModelsBreathing
      ? 1.0 / Double(max(1, preferredFramesPerSecond))
      : (transitioning ? 1.0 / 60 : 1.0 / 30)
    guard ticker == nil || tickerInterval != interval else { return }
    ticker?.invalidate()
    tickerInterval = interval
    let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.sampleFrame() }
    }
    ticker = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  public func moveLight(to lamp: TEDeckLight.Lamp, _ motion: TEDeckLight.Motion) {
    let now = ProcessInfo.processInfo.systemUptime
    switch motion {
    case .follow: if light.follow(lamp, at: now) { requestLightDraw() }
    case .settle: light.settle(lamp, at: now)
    case .jump: if light.set(lamp, at: now) { requestLightDraw() }
    }
    guard light.isSettling else { lightTimer?.invalidate(); lightTimer = nil; return }
    guard lightTimer == nil else { return }
    let timer = Timer(timeInterval: TEDeckLightFollower.tick, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tickLight() }
    }
    lightTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  /// One tick of the timer; a test calls it without a run loop.
  func tickLight() {
    if light.tick(at: ProcessInfo.processInfo.systemUptime) { requestLightDraw() }
    if !light.isSettling { lightTimer?.invalidate(); lightTimer = nil }
  }

  private func requestLightDraw() {
    lightDrawRequests += 1
    requestDraw()
  }

  public func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) { requestDraw() }

  private func requestDraw() {
    redraw.stateChanged()
    askForPass()
  }

  /// `draw` ends the retry when the pass comes; the retry itself asks without a further one.
  private func askForPass() {
    needsDisplay = true
    scheduleRetry(after: redraw.passAsked(visibility))
  }

  private var visibility: TEShellRedraw.Visibility {
    if let visibilityOverride { return visibilityOverride }
    guard let window, window.isVisible, !window.isMiniaturized, !isHiddenOrHasHiddenAncestor,
          drawableSize.width > 0, drawableSize.height > 0 else { return .offScreen }
    return window.occlusionState.contains(.visible) ? .visible : .covered
  }

  /// The window's visibility may have changed. On screen again: draw what it missed meanwhile, once.
  func drawIfOwed() {
    guard visibility == .visible else { redraw.wentOutOfSight(); return }
    guard redraw.cameOnScreen() else { return }
    askForPass()
  }

  /// One pending retry at most; nil leaves none. A window that went away meanwhile keeps the debt for `drawIfOwed`.
  private func scheduleRetry(after delay: TimeInterval?) {
    retry?.invalidate()
    retry = nil
    guard let delay else { return }
    let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.retry = nil
        guard self.redraw.isOwed, self.visibility != .offScreen else { return }
        self.retryCount += 1
        self.needsDisplay = true
      }
    }
    retry = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  /// Re-grab from the last presentation. A detached view has only its sampled frame.
  private(set) var presentation: (time: Double, angle: Double, keyDepth: Double)?
  public var displayedKnobAngle: Double? { presentation?.angle ?? frameState.knobAngle }
  public private(set) var drawCount = 0
  /// The cap actually encoded in the last draw, even when the display reports no timestamp.
  private(set) var submittedKeyDepth = 0.0
  public func draw(in view: MTKView) {
    guard !refusesDrawable, let pass = currentRenderPassDescriptor, let drawable = currentDrawable,
          let cb = renderer.queue.makeCommandBuffer() else {
      scheduleRetry(after: redraw.missed(visibility))
      return
    }
    let dpr = Double(drawableSize.width) / scene.canvasPoints.width
    let moving: Bool
    do {
      moving = try renderer.encode(scene, dpr: dpr, into: pass, commandBuffer: cb,
                                   frame: frameState, layout: surface, lamp: light.drawn, compact: nil)
    }
    catch { assertionFailure(String(describing: error)); return }
    drawCount += 1
    scheduleRetry(after: nil)
    let number = redraw.submitted()
    let angle = frameState.knobAngle ?? 0
    let keyDepth = moving ? (frameState.pressDepth[TEKeyTravel.pilot] ?? 0) : 0
    submittedKeyDepth = keyDepth
    drawable.addPresentedHandler { [weak self] shown in
      let time = shown.presentedTime
      guard time > 0 else {
        Task { @MainActor [weak self] in
          guard let self, let delay = self.redraw.dropped(number, self.visibility) else { return }
          self.scheduleRetry(after: delay)
        }
        return
      }
      Task { @MainActor [weak self] in
        guard let self, time > (self.presentation?.time ?? 0) else { return }
        self.presentation = (time, angle, keyDepth)
      }
    }
    if moving != movingPrint, let onKeyPrintMoved, let metalLayer = layer as? CAMetalLayer {
      // Commit the change of ownership in the same transaction as the drawable.
      metalLayer.presentsWithTransaction = true
      cb.commit()
      cb.waitUntilScheduled()
      drawable.present()
      movingPrint = moving
      onKeyPrintMoved(moving)
      metalLayer.presentsWithTransaction = false
    } else {
      cb.present(drawable)
      cb.commit()
    }
  }
}
#endif
