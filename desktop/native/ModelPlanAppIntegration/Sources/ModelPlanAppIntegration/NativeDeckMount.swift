// SPDX-License-Identifier: MIT
import AppKit
import Metal
import ModelPlanCockpitWeb
import ModelPlanShellInterface
import ModelPlanTEShell
import QuartzCore
import WebKit

@MainActor final class NativeDeckMount: NSView, CockpitDeckMount {
    private let resources: NativeDeckResources
    var layout: ShellLayout { resources.layout }
    let surface: ShellLayout.Surface
    let metal: TEShellView
    var shadowHull: (frame: CGRect, radius: CGFloat)? {
        let scene = metal.scene
        guard let content = window?.contentView, let device = scene.uniforms["uDevice"], device.count == 2,
              let radius = scene.uniforms["uPlateR"]?.first, metal.frame.width > 0 else { return nil }
        let scale = metal.frame.width / scene.canvasPoints.width
        // place() offsets the padded Metal canvas so the hull begins at the mount's origin.
        let hull = CGRect(x: 0, y: 0, width: device[0] * scale, height: device[1] * scale)
        let visible = hull.intersection(bounds)
        guard !visible.isEmpty else { return nil }
        let frame = convert(visible, to: nil).intersection(content.convert(content.bounds, to: nil))
        guard !frame.isEmpty else { return nil }
        return (frame, convert(CGSize(width: radius * scale, height: 0), to: nil).width)
    }
    let lcd: LCDHostView
    let controls = TEControlLayer()
    let tourOverlay: DeckTourOverlay
    var onInput: ((HardwareInput) -> Void)?
    var nextPointer: () -> Int = { 0 }
    lazy var input = DeckInput(deck: self)
    lazy var launch = DeckLaunch(deck: self)
    var ownsDeckInput: Bool { input.ownsDeckInput }
    func routeKey(_ event: NSEvent) -> Bool {
        if event.type == .keyDown { dismissKnobHint() }
        if event.type == .keyDown, event.keyCode == 53, launch.escape() { return true }
        return input.route(event)
    }
    func setInputSuspended(_ suspended: Bool) {
        if suspended { dismissKnobHint() }
        tourOverlay.isHidden = suspended
        input.setSuspended(suspended)
        launch.setSuspended(suspended)
    }
    func routeScroll(_ event: NSEvent) { input.routeScroll(event) }
    func pointerPressed() { input.pointerPressed() }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window { input.attach(to: window) }
        else if lastFrame != nil {
            launch.endFlight()
            input.cancel(.controlRemoved)
        }
    }
    private var knobTracking: NSTrackingArea?
    private var knobHintTask: Task<Void, Never>?
    private var knobHintTarget: KnobHintTarget?
    private var knobHintPanel: HelpOverlayPanel?
    private var knobLearned = false
    private enum KnobHintTarget: Equatable { case cap, tier(TEEffortLevel) }
    private(set) var lastFrame: HardwareFrame?
    private(set) var presentation: CockpitAppearance
    var surfaceBounds: CGRect { CGRect(x: 0, y: 0, width: surface.width, height: surface.height) }
    override var isFlipped: Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let knobTracking { removeTrackingArea(knobTracking) }
        let area = NSTrackingArea(rect: .zero, options: [.inVisibleRect, .mouseEnteredAndExited,
            .mouseMoved, .activeInKeyWindow], owner: self)
        addTrackingArea(area)
        knobTracking = area
    }

    var allowsKnobHint: Bool { lastFrame?.tour == nil && input.knob.enabled && !launch.showsButton }

    override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
    override func mouseExited(with event: NSEvent) {
        input.hoverTier(at: nil)
        dismissKnobHint()
    }
    override func mouseMoved(with event: NSEvent) {
        guard NSEvent.pressedMouseButtons == 0, allowsKnobHint, let knob = input.parts["knob"] else {
            input.hoverTier(at: nil)
            dismissKnobHint()
            return
        }
        let point = controls.layoutPoint(inParent: convert(event.locationInWindow, from: nil))
        input.hoverTier(at: point)
        let target: KnobHintTarget?
        if let tier = input.tier(at: point) { target = .tier(tier) }
        else {
            let rect = knob.part.rect
            target = hypot(point.x - (rect.x + rect.w / 2), point.y - (rect.y + rect.h / 2)) <= rect.w / 2 ? .cap : nil
        }
        guard target != knobHintTarget else { return }
        dismissKnobHint()
        guard let target else { return }
        knobHintTarget = target
        typealias Timing = TEDesignParams.KnobAddendum.Values
        let delay = target == .cap && knobLearned ? Timing.hintLaterMs : Timing.hintFirstMs
        knobHintTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(delay)))
            guard !Task.isCancelled, let self, self.knobHintTarget == target,
                  self.allowsKnobHint, let window = self.window, window.isKeyWindow else { return }
            self.showKnobHint(self.knobHintText(target, english: self.presentation.locale == .en), in: window)
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            self.hideKnobHintPanel()
        }
    }

    private func knobHintText(_ target: KnobHintTarget, english: Bool) -> String {
        switch target {
        case .cap:
            if lastFrame?.previewLevel != nil {
                return english ? "Hold to see current, release to compare · Click to return" : "按住看当前，松开继续比较 · 点一下回当前"
            }
            if knobLearned { return english ? "Turn the edge or scroll to try a tier" : "沿边转或滚动试档" }
            return english ? "Turn the edge or drag the center vertically. Click a tier to jump." : "沿边转，中心上下拖 · 点档位可直跳"
        case .tier(let tier):
            let current = lastFrame?.currentTier?.rawValue == tier.code
            let recommended = lastFrame?.recommendedTier?.rawValue == tier.code
            let action = current ? (english ? "current (click to return)" : "当前（点一下回到当前）")
                : (english ? "click to preview" : "点一下预演")
            return ([tier.code, TEControlStrings.levelName(tier, english ? .en : .zh)] +
                (recommended ? [english ? "★ recommended" : "★ 推荐"] : []) + [action]).joined(separator: " · ")
        }
    }

    static func knobHintFrame(chassis: CGRect, size: CGSize) -> CGRect {
        CGRect(x: chassis.maxX - 20 - size.width, y: chassis.minY - 8 - size.height,
               width: size.width, height: size.height)
    }

    private func showKnobHint(_ text: String, in window: NSWindow) {
        let label = NSTextField(labelWithString: text)
        label.font = StaticDockPreviewHost.teWidgetFont(11, .medium)
        label.textColor = NSColor(calibratedRed: 242/255, green: 242/255, blue: 238/255, alpha: 1)
        label.setAccessibilityElement(false)
        let size = label.intrinsicContentSize
        let frame = Self.knobHintFrame(chassis: window.convertToScreen(convert(bounds, to: nil)),
                                      size: CGSize(width: size.width + 16, height: size.height + 8))
        let panel = HelpOverlayPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                                     backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        panel.sharingType = window.sharingType
        panel.collectionBehavior = window.collectionBehavior
        let background = NSView(frame: CGRect(origin: .zero, size: frame.size))
        background.wantsLayer = true
        background.layer?.cornerRadius = 5
        background.layer?.backgroundColor = NSColor(calibratedRed: 28/255, green: 28/255, blue: 30/255, alpha: 0.9).cgColor
        label.frame = CGRect(origin: CGPoint(x: 8, y: 4), size: size)
        background.addSubview(label)
        panel.contentView = background
        window.addChildWindow(panel, ordered: .above)
        panel.orderFront(nil)
        knobHintPanel = panel
    }

    private func hideKnobHintPanel() {
        guard let panel = knobHintPanel else { return }
        panel.parent?.removeChildWindow(panel)
        panel.orderOut(nil)
        knobHintPanel = nil
    }

    func dismissKnobHint() {
        knobHintTask?.cancel()
        knobHintTask = nil
        knobHintTarget = nil
        hideKnobHintPanel()
    }

    /// Throws when this Mac or this package cannot draw the deck; the window then keeps the web shell.
    init(appearance: CockpitAppearance, bundle: VerifiedCockpitBundle? = nil, resources main: Bundle = .main,
         device: MTLDevice? = MTLCreateSystemDefaultDevice(), clock: TEControlClock = TESystemClock()) throws {
        let resources = try NativeDeckResources(main: main)
        self.resources = resources
        let deck = resources.surface
        surface = deck
        presentation = appearance
        guard let device else { throw NativeDeckResources.Failure.device }
        guard let shell = try? TEShellView(scene: resources.scene(appearance.theme), device: device,
                                           layout: deck, clock: clock, brandMarks: resources.marks)
        else { throw NativeDeckResources.Failure.shader }
        metal = shell
        lcd = LCDHostView(surface: deck)
        tourOverlay = DeckTourOverlay(surface: deck, hullRadius: shell.scene.uniforms["uPlateR"]?.first ?? 15)
        super.init(frame: .zero)
        wantsLayer = true
        layer?.masksToBounds = true
        metal.wantsLayer = true
        lcd.wantsLayer = true
        controls.wantsLayer = true
        // Control frames are fixed in layout points; the parent supplies the scale.
        controls.autoresizesSubviews = false
        addSubview(metal)
        addSubview(lcd)
        addSubview(controls)
        tourOverlay.wantsLayer = true
        addSubview(tourOverlay)
        controls.bundle = bundle
        controls.surface = deck
        controls.presentation = appearance
        metal.drawKeyPrint = { [weak controls] box, ctx in controls?.drawUsagePrint(box, ctx) }
        metal.onKeyPrintMoved = { [weak controls] moving in controls?.setMovingPrint(moving) }
        controls.onPrintChanged = { [weak metal] in metal?.invalidateKeyPrint() }
        metal.increaseContrast = appearance.teContrast
        controls.tierAtPoint = { [weak self] point in
            guard let self, self.input.parts["knob"]?.enabled == true else { return nil }
            return self.input.tier(at: point)
        }
        controls.missingTierAtPoint = { [weak self] point in
            guard let self, self.input.parts["knob"]?.enabled == true else { return nil }
            return self.input.missingTier(at: point)
        }
        paintWithoutFrame()
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func install(_ web: WKWebView, in root: NSView) {
        if superview !== root { root.addSubview(self) }
        lcd.attach(web)
    }

    func place(in bounds: CGRect, scale: CGFloat) {
        if frame != bounds { dismissKnobHint() }
        frame = bounds
        let canvas = metal.scene.canvasPoints
        let origin = metal.scene.uniforms["uOrigin"] ?? []
        guard origin.count == 2 else { return }
        metal.frame = CGRect(x: -origin[0] * scale, y: -origin[1] * scale,
                             width: canvas.width * scale, height: canvas.height * scale)
        if let screenScale = window?.backingScaleFactor {
            metal.layer?.contentsScale = screenScale
        }
        if metal.drawCount == 0 { metal.needsDisplay = true }
        lcd.place(scale: scale)
        controls.frame = self.bounds
        controls.bounds = surfaceBounds
        tourOverlay.frame = self.bounds
        tourOverlay.bounds = surfaceBounds
    }

    func update(_ appearance: CockpitAppearance) {
        if appearance != presentation { launch.endFlight() }
        if appearance.theme != presentation.theme { metal.show(resources.scene(appearance.theme)) }
        presentation = appearance
        controls.presentation = appearance
        metal.increaseContrast = appearance.teContrast
        input.setKeySounds(appearance.teKeySounds)
        input.knob.reduceMotion = appearance.reduceMotion
        input.lever.reduceMotion = input.knob.reduceMotion
        if let lastFrame { paint(lastFrame) }
    }

    func moveLight(to lamp: TEDeckLight.Lamp, _ motion: TEDeckLight.Motion) { metal.moveLight(to: lamp, motion) }

    func clear() {
        // Cancelling input repaints the old frame. Drop its queued press before that can sample the clock.
        launch.clear()
        input.clear()
        lastFrame = nil
        tourOverlay.tour = nil
        controls.printed = nil
        controls.range = nil
        controls.paintRangePreview(nil, lever: 0, reduceMotion: true)
        controls.clearAlertPulse()
        controls.currentTier = nil
        controls.recommendedTier = nil
        controls.disabled = TEControlLayer.disabledWithoutFrame
        paintWithoutFrame()
    }

    /// The plate without a frame: every lamp is off, and the lens of Next is dimmed as in the page's own frame.
    private func paintWithoutFrame() {
        let lamps = surface.parts.filter { $0.kind == .lamp }.map { HardwareLamp(partId: $0.id, state: .off) }
        let hardware = HardwareFrame(context: "", viewRevision: 0, lamps: lamps,
                                     disabled: controls.disabled.map { .init(partId: $0, reason: "") }, a11ySummary: "")
        metal.apply(hardware: hardware, pressed: [:], knobAngle: nil, leverPosition: nil, focus: nil, reduceMotion: true)
    }

    func apply(_ frame: HardwareFrame) {
        let previous = lastFrame
        if let previous, previous.context != frame.context || previous.viewRevision != frame.viewRevision {
            launch.clear()
            input.clear()
            controls.printed = nil
        }
        if frame.tour != previous?.tour || frame.currentLevel != previous?.currentLevel || frame.previewLevel != previous?.previewLevel ||
            frame.recommendedTier != previous?.recommendedTier || frame.fallbackTier != previous?.fallbackTier ||
            frame.disabled != previous?.disabled { dismissKnobHint() }
        knobLearned = knobLearned || frame.previewLevel != nil
        lastFrame = frame
        tourOverlay.tour = frame.tour
        if let legends = frame.legends { controls.printed = legends }
        controls.currentTier = frame.currentTier
        controls.disabled = Set(frame.disabled.map(\.partId))
        controls.recommendedTier = controls.disabled.contains("knob") ? nil : frame.recommendedTier
        launch.frameApplied(previous: previous)
        input.update(frame, previous: previous)
        if let previous, previous.context == frame.context, previous.viewRevision == frame.viewRevision,
           previous.lamps.first(where: { $0.partId == "key-alert-lamp" })?.state == .off,
           frame.lamps.first(where: { $0.partId == "key-alert-lamp" })?.state == .white,
           !controls.disabled.contains("key-alert"), window?.isVisible == true,
           !presentation.reduceMotion {
            controls.pulseAlert()
        }
    }

    func paint(_ frame: HardwareFrame) {
        var lamps = frame.lamps.filter { !$0.partId.hasPrefix("tier-lamp-") }
        // The scale fades with the knob; its lamps and pointer do not change on the way.
        let hasScale = input.knob.enabled || launch.showsButton
        let showsPreview = hasScale || input.knob.previewActive
        for level in TEEffortLevel.allCases {
            let code = level.code
            let current = frame.currentTier?.rawValue == code
            let preview = showsPreview && frame.previewTier?.rawValue == code && input.knob.offered.contains(level)
            lamps.append(.init(partId: "tier-lamp-" + code.lowercased(),
                               state: current ? .orange : (preview ? .white : .off)))
        }
        // Main tracks the presented knob angle. With no known current effort the needle follows the preview
        // or the published resting detent.
        let known = frame.currentLevel != nil
        let fallback = hasScale && frame.fallbackTier?.rawValue == input.knob.real.code ? input.knob.real : nil
        let displayed = frame.previewLevel ?? frame.recommendedTier.flatMap { TEEffortLevel(code: $0.rawValue) } ?? fallback
        let level = known ? input.knob.shown : displayed
        let local = input.knob.enabled && (input.knob.dragMode != nil || input.knob.nextDeadlineMs != nil)
        let scale = TEControlParameters.d26.knob
        let angle = local || (input.knob.enabled && level == input.knob.shown)
            ? input.knob.needleAngle : level.map { min(scale.maxAngle, max(scale.minAngle, scale.angle(of: $0))) }
        let hardware = HardwareFrame(context: frame.context, viewRevision: frame.viewRevision, lamps: lamps,
                                     disabled: frame.disabled, a11ySummary: frame.a11ySummary)
        controls.range = frame.sliderPosition
        controls.paintRangePreview(frame.sliderPreview, lever: input.lever.position,
                                   reduceMotion: presentation.reduceMotion)
        metal.apply(hardware: hardware, pressed: input.pressed, knobAngle: angle,
                    leverPosition: input.lever.position, focus: input.focusRing,
                    reduceMotion: presentation.reduceMotion, blankKeys: blankModelKeys)
    }

    // A physical model key is empty only when the page marks it unavailable and supplies no legend.
    var blankModelKeys: Set<String> {
        let printed = Set(controls.legends.map(\.partId))
        return Set(controls.disabled.filter { $0.hasPrefix("key-model-") && !printed.contains($0) })
    }
}

private final class RangePreviewMark: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor final class TEControlLayer: NSView {
    var surface: ShellLayout.Surface?
    var bundle: VerifiedCockpitBundle?
    /// The print of the page's frames. Nil before the first one and after a clear.
    var printed: [HardwareLegend]? {
        didSet {
            guard printed != oldValue else { return }
            needsDisplay = true
            if printed?.first(where: { $0.partId == TEKeyTravel.pilot }) !=
                oldValue?.first(where: { $0.partId == TEKeyTravel.pilot }) { invalidateUsagePrint() }
        }
    }
    /// Without a print from the page, only the keys whose word depends on no account and no reading carry one.
    var legends: [HardwareLegend] {
        get { printed ?? (presentation?.locale == .zhCN ? HardwareFixedLegends.zhCN : HardwareFixedLegends.en) }
        set { printed = newValue }
    }
    var recommendedTier: HardwareTier? { didSet { if recommendedTier != oldValue { needsDisplay = true } } }
    /// Until a frame reports a second page of subscriptions, the word of Next stands in the ink of an unavailable key.
    static let disabledWithoutFrame: Set<String> = ["key-next"]
    var disabled = TEControlLayer.disabledWithoutFrame { didSet { if disabled != oldValue { needsDisplay = true } } }
    /// The stop where the thumb of the drawn plate rests until a frame moves it.
    static let restingRange = 1
    var range: Int? { didSet { if range != oldValue { needsDisplay = true } } }
    var presentation: CockpitAppearance? {
        didSet {
            if presentation != oldValue { needsDisplay = true }
            if presentation?.theme != oldValue?.theme || presentation?.locale != oldValue?.locale { invalidateUsagePrint() }
        }
    }
    var onPrintChanged: (() -> Void)?
    private var usagePrint: CGImage?
    private var movingPrint = false

    private func invalidateUsagePrint() {
        usagePrint = nil
        onPrintChanged?()
    }

    func setMovingPrint(_ moving: Bool) {
        guard moving != movingPrint, let r = surface?.parts.first(where: { $0.id == TEKeyTravel.pilot })?.rect else { return }
        movingPrint = moving
        setNeedsDisplay(CGRect(x: r.x, y: r.y, width: r.w, height: r.h))
        displayIfNeeded()
    }

    /// Both the resting layer and the Metal upload blit the same Core Text pixels.
    /// A change of backing scale needs a fresh raster, never a stretched legend.
    func drawUsagePrint(_ box: CGRect, _ ctx: CGContext) {
        guard let presentation, let legend = legends.first(where: { $0.partId == TEKeyTravel.pilot }) else { return }
        let device = ctx.convertToDeviceSpace(box)
        let width = Int(device.width.rounded()), height = Int(device.height.rounded())
        guard width > 0, height > 0 else { return }
        if usagePrint?.width != width || usagePrint?.height != height {
            guard let space = CGColorSpace(name: CGColorSpace.sRGB),
                  let bitmap = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                         bytesPerRow: width * 4, space: space,
                                         bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
            bitmap.clear(CGRect(x: 0, y: 0, width: width, height: height))
            bitmap.translateBy(x: 0, y: CGFloat(height))
            bitmap.scaleBy(x: CGFloat(width) / box.width, y: -CGFloat(height) / box.height)
            preparePrint(bitmap)
            key(bitmap, legend, CGRect(origin: .zero, size: box.size),
                english: presentation.locale == .en, dark: presentation.theme == .night)
            usagePrint = bitmap.makeImage()
        }
        guard let usagePrint else { return }
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.interpolationQuality = .none
        ctx.translateBy(x: box.minX, y: box.maxY)
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(usagePrint, in: CGRect(origin: .zero, size: box.size))
    }
    private lazy var rangePreview: NSView = {
        let mark = RangePreviewMark()
        mark.wantsLayer = true
        mark.alphaValue = 0
        addSubview(mark)
        return mark
    }()
    private var previewVisible = false
    /// Opacity of the printed tiers and their star: they leave with the knob and come back with it.
    var scalePrint = 1.0 {
        didSet {
            guard scalePrint != oldValue, let knob = surface?.parts.first(where: { $0.kind == .knob })?.rect else { return }
            setNeedsDisplay(CGRect(x: knob.x, y: knob.y, width: knob.w, height: knob.h).insetBy(dx: -48, dy: -28))
        }
    }

    private func rangeInk(selected: Bool) -> [Double] {
        let dark = presentation?.theme == .night
        if selected { return dark ? B.rangeSelected : S.rangeSelected }
        if presentation?.teContrast == true { return dark ? B.rangeContrast : S.rangeContrast }
        return dark ? B.range : S.range
    }

    func paintRangePreview(_ preview: Int?, lever: Double, reduceMotion: Bool) {
        let visible = preview != nil
        guard visible || previewVisible || reduceMotion else { return }
        let mark = rangePreview
        if let preview, let slider = surface?.parts.first(where: { $0.kind == .slider }) {
            let position = Double(preview) / 1000
            let start = P.rangeFirst - P.rangePitch / 2
            let end = start + 3 * P.rangePitch
            let x = min(end - 1, max(start + 1, start + position * P.rangePitch - 0.5))
            mark.frame = CGRect(x: x, y: slider.rect.y + slider.rect.h - 6, width: 1, height: 4)
            let onThumb = position >= lever && position <= lever + 1
            mark.layer?.backgroundColor = deckColor(rangeInk(selected: onThumb))
        }
        if reduceMotion {
            mark.layer?.removeAllAnimations()
            mark.alphaValue = visible ? 0.55 : 0
        } else if visible != previewVisible {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.09
                mark.animator().alphaValue = visible ? 0.55 : 0
            }
        }
        previewVisible = visible
    }

    override var isFlipped: Bool { true }

    // Both the mount and control layer are flipped. Map the physical frame directly
    // to the design bounds, including the independently rounded canvas height.
    func layoutPoint(inParent point: CGPoint) -> CGPoint {
        guard frame.width > 0, frame.height > 0 else { return point }
        return CGPoint(x: bounds.minX + (point.x - frame.minX) * bounds.width / frame.width,
                       y: bounds.minY + (point.y - frame.minY) * bounds.height / frame.height)
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        // The printed tiers extend beyond the knob view. Resolve them in the
        // control layer before AppKit tests individual subviews.
        let local = layoutPoint(inParent: point)
        if !isHiddenOrHasHiddenAncestor, bounds.contains(local),
           tierAtPoint?(local) != nil || missingTierAtPoint?(local) != nil,
           let knob = subviews.first(where: { ($0 as? DeckPartView)?.id == "knob" }),
           !knob.isHiddenOrHasHiddenAncestor {
            return knob
        }
        let hit = super.hitTest(point)
        if let knob = hit as? DeckPartView, knob.part.kind == .knob {
            let rect = knob.part.rect
            // The enclosing responder frame also includes gaps between the printed tiers.
            // Preserve the original knob face hit region for points outside a tier.
            if !CGRect(x: rect.x, y: rect.y, width: rect.w, height: rect.h).contains(local) { return nil }
        }
        return hit === self ? nil : hit
    }

    var tierAtPoint: ((CGPoint) -> TEEffortLevel?)?
    /// A printed tier the model lacks still takes the press, to say why; it is never highlighted.
    var missingTierAtPoint: ((CGPoint) -> TEEffortLevel?)?
    private var tierTracking: NSTrackingArea?
    private var hoveredTier: TEEffortLevel? { didSet { if hoveredTier != oldValue { needsDisplay = true } } }
    private var lastAlertPulse: CFTimeInterval = -.infinity
    private var alertWakeTime: CFTimeInterval = -.infinity

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tierTracking { removeTrackingArea(tierTracking) }
        let tracking = NSTrackingArea(rect: .zero,
            options: [.inVisibleRect, .activeInKeyWindow, .mouseEnteredAndExited, .mouseMoved],
            owner: self, userInfo: nil)
        addTrackingArea(tracking)
        tierTracking = tracking
    }

    override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
    override func mouseMoved(with event: NSEvent) {
        guard let parent = superview else { return }
        hoveredTier = tierAtPoint?(layoutPoint(inParent: parent.convert(event.locationInWindow, from: nil)))
    }
    override func mouseExited(with event: NSEvent) { hoveredTier = nil }

    func suppressAlertAfterWake() { alertWakeTime = CACurrentMediaTime() }

    func clearAlertPulse() {
        layer?.sublayers?.first { $0.name == "alert-pulse" }?.removeFromSuperlayer()
    }

    func pulseAlert() {
        let now = CACurrentMediaTime()
        guard now - lastAlertPulse >= 2, now - alertWakeTime >= 10, let layer,
              let lamp = surface?.parts.first(where: { $0.id == "key-alert-lamp" }) else { return }
        lastAlertPulse = now
        let rect = lamp.rect
        let center = CGPoint(x: rect.x + rect.w / 2, y: rect.y + rect.h / 2)
        let halo = CAShapeLayer()
        halo.name = "alert-pulse"
        halo.frame = CGRect(x: center.x - 8, y: center.y - 8, width: 16, height: 16)
        halo.fillColor = NSColor.clear.cgColor
        halo.strokeColor = NSColor(white: 0.96, alpha: 0.65).cgColor
        halo.lineWidth = 1
        halo.opacity = 0
        let lens = CGRect(x: 8 - rect.w / 2, y: 8 - rect.h / 2, width: rect.w, height: rect.h)
        let spread = CABasicAnimation(keyPath: "path")
        spread.duration = 0.5
        spread.fromValue = CGPath(ellipseIn: lens, transform: nil)
        spread.toValue = CGPath(ellipseIn: lens.insetBy(dx: -7, dy: -7), transform: nil)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.duration = 0.5
        fade.fromValue = 1
        fade.toValue = 0
        let pulse = CAAnimationGroup()
        pulse.animations = [spread, fade]
        pulse.duration = 0.5
        layer.addSublayer(halo)
        CATransaction.begin()
        CATransaction.setCompletionBlock { halo.removeFromSuperlayer() }
        halo.add(pulse, forKey: "alert-pulse")
        CATransaction.commit()
    }

    var currentTier: HardwareTier? { didSet { if currentTier != oldValue { needsDisplay = true } } }
    private var marks = [String: DeckMark]()

    override func draw(_ dirtyRect: NSRect) {
        guard let surface, let presentation, let ctx = NSGraphicsContext.current?.cgContext else { return }
        let dark = presentation.theme == .night
        let english = presentation.locale == .en
        ctx.saveGState()
        defer { ctx.restoreGState() }
        preparePrint(ctx)
        for part in surface.parts {
            let r = part.rect
            let box = CGRect(x: r.x, y: r.y, width: r.w, height: r.h)
            if part.id == TEKeyTravel.pilot {
                if !movingPrint { drawUsagePrint(box, ctx) }
            } else if part.id == "wordmark" {
                DeckLine("ModelPlan", P.brandSize, P.medium, dark ? B.brand : S.brand, P.brandTracking)
                    .draw(ctx, box.minX, P.brandBaseline)
            } else if part.kind == .slider {
                // Without a frame no range is selected, but the word on the thumb still needs the ink made for it.
                let range = self.range ?? (printed == nil ? Self.restingRange : nil)
                for (i, id) in ["key-range-today", "key-range-7d", "key-range-30d"].enumerated() {
                    guard let word = legends.first(where: { $0.partId == id })?.text else { continue }
                    let color = rangeInk(selected: i == range)
                    DeckLine(word, P.rangeSize, i == range ? P.semibold : P.medium, color)
                        .draw(ctx, P.rangeFirst + Double(i) * P.rangePitch, P.rangeBaseline, align: 0.5)
                }
            } else if part.lampStyle == .tier {
                ctx.saveGState()
                defer { ctx.restoreGState() }
                ctx.setAlpha(scalePrint)
                let code = part.id.dropFirst("tier-lamp-".count).uppercased()
                guard let i = TEEffortLevel(code: code)?.rawValue else { continue }
                let current = currentTier?.rawValue == code
                let hovering = hoveredTier?.code == code && !disabled.contains("knob") &&
                    !disabled.contains("knob-tier-" + code.lowercased())
                let hoverInk: [Double] = [28, 29, 31]
                let color = hovering ? hoverInk : (dark ? (current ? B.current : B.tier) : (current ? S.current : S.tier))
                DeckLine(code, P.tierSize, P.semibold, color, P.tierTracking)
                    .draw(ctx, P.tierX[i], P.tierBaseline[i], align: P.tierAlign[i])
                if recommendedTier?.rawValue == code {
                    star(ctx, P.tierStarX[i], P.tierStarY[i], P.tierStarRadius)
                }
            } else if let legend = legends.first(where: { $0.partId == part.id }) {
                if part.id.hasPrefix("key-sub-") {
                    subscription(ctx, legend, box, dark ? B.number : S.number)
                } else if part.id.hasPrefix("key-model-") {
                    model(ctx, legend, box)
                } else {
                    key(ctx, legend, box, english: english, dark: dark)
                }
            }
        }
    }

    private func preparePrint(_ ctx: CGContext) {
        ctx.setShouldSmoothFonts(false)
        ctx.setAllowsFontSmoothing(false)
        ctx.setShouldSubpixelPositionFonts(true)
        ctx.setShouldSubpixelQuantizeFonts(false)
        ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    }

    private func subscription(_ ctx: CGContext, _ legend: HardwareLegend, _ box: CGRect, _ ink: [Double]) {
        let empty = legend.icon == nil && legend.detail == nil
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.setAlpha(empty ? P.emptyNumberOpacity : 1)
        DeckLine(legend.text ?? "", P.numberSize, P.medium, ink, P.keyTracking)
            .draw(ctx, box.minX + P.numberLeft, box.minY + P.numberBaseline)
        ctx.setAlpha(legend.dimmed == true ? P.exhaustedBrandOpacity : 1)
        if let icon = legend.icon, let bundle {
            if marks[icon] == nil { marks[icon] = DeckMark(icon, bundle: bundle) }
            marks[icon]?.draw(ctx, x: box.minX + P.markLeft, y: box.minY + P.markTop)
        } else if let detail = legend.detail {
            DeckLine(detail, P.keySize, P.medium, ink).draw(ctx, box.minX + P.initialCenter,
                                                          box.minY + P.initialBaseline, align: 0.5)
        }
    }

    private func model(_ ctx: CGContext, _ legend: HardwareLegend, _ box: CGRect) {
        let ink = disabled.contains(legend.partId) ? P.modelDisabled : P.modelInk
        let lines = (legend.text ?? "").components(separatedBy: "\n")
        let left = box.minX + P.modelLeft
        let right = box.minX + P.modelRight
        let baseline = box.minY + P.modelLower
        DeckLine(lines[0], P.modelSize, P.medium, ink, P.modelInheritedTracking).draw(ctx, left, box.minY + P.modelBaseline, limit: right - left)
        let tier = DeckLine(legend.detail ?? "", P.modelSize, P.bold, ink, P.modelInheritedTracking)
        tier.draw(ctx, right, baseline, align: 1)
        var edge = right - tier.width
        if legend.recommended == true {
            let x = edge - P.modelStarGap
            star(ctx, x, box.minY + P.modelStarY, P.modelStarRadius)
            edge = x - P.modelStarRadius
        }
        if lines.count > 1 {
            DeckLine(lines[1], P.modelSize, P.medium, ink, P.modelInheritedTracking).draw(ctx, left, baseline, limit: edge - left - P.modelGap)
        }
    }

    private func star(_ ctx: CGContext, _ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) {
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.setFillColor(deckColor(P.orange))
        ctx.setStrokeColor(deckColor(P.orange))
        ctx.setLineJoin(.round)
        ctx.setLineWidth(P.starEdge)
        for i in 0..<10 {
            let angle = CGFloat(i) * .pi / 5
            let r = i.isMultiple(of: 2) ? radius : radius * P.starRatio
            let tip = CGPoint(x: 0, y: -r).applying(CGAffineTransform(rotationAngle: angle))
            let point = CGPoint(x: x + tip.x, y: y + tip.y)
            if i == 0 { ctx.move(to: point) } else { ctx.addLine(to: point) }
        }
        ctx.closePath()
        ctx.drawPath(using: .fillStroke)
    }

    private func key(_ ctx: CGContext, _ legend: HardwareLegend, _ box: CGRect, english: Bool, dark: Bool) {
        let page = legend.partId.hasPrefix("key-page-")
        var ink = page ? (dark ? B.page : S.page) : (dark ? B.grey : S.grey)
        if legend.icon == "next", disabled.contains(legend.partId) { ink = dark ? B.nextDisabled : S.nextDisabled }
        let line = DeckLine(legend.text ?? "", P.keySize, P.medium, ink, page && english ? P.pageTrackingEN : P.keyTracking)
        var x = box.midX - line.width / 2
        // Keep all four English groups on the same centre, clear of the wider black lens.
        if page && english { x -= 5 }
        if let icon = legend.icon {
            let gap = page ? (english ? I.pageGapEN : I.pageGap) : (icon == "close" ? I.closeGap : I.smallGap)
            let size = icon == "next" ? I.nextSize : (icon == "alert" ? I.alertSize : I.pageSize)
            x -= (gap + size) / 2
            let offset = icon == "alert" || icon == "next" ? I.smallCenterOffset : 0
            drawIcon(ctx, icon, x, box.midY + offset - size / 2, size, deckColor(ink))
            x += size + gap
        }
        let baseline = page ? pageKeyBaseline(in: box, context: ctx) : box.midY + P.keyBaseline
        line.draw(ctx, x, baseline)
    }

    // The cap bitmap starts at zero while the view draws in Deck coordinates.
    // Round from the key centre so both paths resolve half-pixel ties down the page.
    func pageKeyBaseline(in box: CGRect, context: CGContext) -> CGFloat {
        let scale = context.convertToDeviceSpace(box).height / box.height
        return box.midY + (P.keyBaseline * scale).rounded() / scale
    }

    private func drawIcon(_ ctx: CGContext, _ icon: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ ink: CGColor) {
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.translateBy(x: x, y: y)
        let scale = size / (icon == "alert" || icon == "next" ? I.smallBox : I.pageSize)
        ctx.scaleBy(x: scale, y: scale)
        ctx.setStrokeColor(ink)
        ctx.setFillColor(ink)
        func stroke(_ points: [Double], _ width: Double, round: Bool = true) {
            ctx.setLineWidth(width)
            ctx.setLineCap(round ? .round : .butt)
            ctx.setLineJoin(round || icon == "models" ? .round : .miter)
            ctx.move(to: CGPoint(x: points[0], y: points[1]))
            for i in stride(from: 2, to: points.count, by: 2) {
                ctx.addLine(to: CGPoint(x: points[i], y: points[i+1]))
            }
            ctx.strokePath()
        }
        switch icon {
        case "close":
            stroke(I.closeBar, I.thin, round: false)
            stroke(I.closeArrow, I.normal)
        case "next": stroke(I.nextArrow, I.heavy)
        case "alert":
            ctx.addPath(CGPath(roundedRect: deckRect(I.alertBox), cornerWidth: I.alertRadius,
                               cornerHeight: I.alertRadius, transform: nil))
            ctx.fillPath()
            ctx.setStrokeColor(deckColor(I.alertInk))
            stroke(I.alertBar, I.heavy)
            stroke(I.alertDot, I.heavy)
        case "quota", "usage":
            let bars = icon == "quota" ? I.quotaBars : I.usageBars
            for i in stride(from: 0, to: bars.count, by: 4) { ctx.fill(deckRect(bars, i)) }
            if icon == "quota" { ctx.stroke(deckRect(I.quotaOutline), width: I.outline) }
        case "where":
            stroke(I.branchUp, I.normal)
            stroke(I.branchDown, I.normal)
        case "models":
            stroke(I.modelPath, I.thin, round: false)
            let r = I.dotRadius
            for i in stride(from: 0, to: I.modelPath.count, by: 2) {
                ctx.fillEllipse(in: CGRect(x: I.modelPath[i]-r, y: I.modelPath[i+1]-r, width: 2*r, height: 2*r))
            }
        default: break
        }
    }
}

private typealias P = TEDesignParams.DeckPrint
private typealias S = P.Silver
private typealias B = P.Black
private typealias I = P.Icons

private func deckRect(_ a: [Double], _ i: Int = 0) -> CGRect {
    CGRect(x: a[i], y: a[i+1], width: a[i+2], height: a[i+3])
}

private func deckColor(_ rgb: [Double]) -> CGColor {
    NSColor(srgbRed: rgb[0]/255, green: rgb[1]/255, blue: rgb[2]/255, alpha: 1).cgColor
}

@MainActor private struct DeckLine {
    let line: CTLine
    let attributes: [NSAttributedString.Key: Any]
    var width: CGFloat { CTLineGetTypographicBounds(line, nil, nil, nil) }

    init(_ text: String, _ size: Double, _ weight: Double, _ rgb: [Double], _ tracking: Double = 0) {
        let face = StaticDockPreviewHost.teWidgetFont(size, weight == P.bold ? .bold : weight == P.semibold ? .semibold : .medium)
        let fallback = NSFontDescriptor(name: weight == P.medium ? P.mediumFallback : P.semiboldFallback, size: size)
        let descriptor = face.fontDescriptor.addingAttributes([.cascadeList: [fallback]])
        let font = NSFont(descriptor: descriptor, size: size) ?? face
        var style: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor(cgColor: deckColor(rgb))!]
        if tracking != 0 { style[.kern] = tracking }
        attributes = style
        line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
    }

    func draw(_ ctx: CGContext, _ x: CGFloat, _ baseline: CGFloat, align: Double = 0, limit: CGFloat? = nil) {
        var output = line
        if let limit, width > limit {
            let token = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: attributes))
            guard limit > 0, let clipped = CTLineCreateTruncatedLine(line, limit, .end, token) else { return }
            output = clipped
        }
        ctx.textPosition = CGPoint(x: x - width * align, y: baseline)
        CTLineDraw(output, ctx)
    }
}

/// Cache the verified artwork's alpha bounds once, independently of its transparent canvas.
@MainActor private struct DeckMark {
    let artwork: CGImage
    let rect: CGRect

    init?(_ id: String, bundle: VerifiedCockpitBundle) {
        guard id.range(of: "^[a-z0-9-]+$", options: .regularExpression) != nil else { return nil }
        let names = ["openai": "openai-white", "zai": "zai-white", "kimi": "kimi-white"]
        let file = "assets/brands/" + (names[id] ?? id)
        // A mark ships as vector or raster; the legend names the artwork, not its file type.
        guard let data = (try? bundle.resource(path: file + ".svg")) ?? (try? bundle.resource(path: file + ".png")),
              let image = NSImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let scale = 256 / max(image.size.width, image.size.height)
        let w = Int(ceil(image.size.width * scale)), h = Int(ceil(image.size.height * scale))
        guard let bitmap = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let bytes = bitmap.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: bitmap, flipped: false)
        bitmap.interpolationQuality = .high
        let canvas = CGRect(x: 0, y: 0, width: w, height: h)
        image.draw(in: canvas)
        // Apply the white ink at source resolution. Scaling a clip mask directly loses edge coverage.
        bitmap.setBlendMode(.sourceIn)
        bitmap.setFillColor(deckColor(P.white))
        bitmap.fill(canvas)
        NSGraphicsContext.restoreGraphicsState()
        var minX = w, minY = h, maxX = -1, maxY = -1
        for y in 0..<h {
            for x in 0..<w where bytes[(y*w+x)*4+3] > 0 {
                minX = min(minX, x)
                maxX = max(maxX, x)
                minY = min(minY, y)
                maxY = max(maxY, y)
            }
        }
        guard maxX >= minX, maxY >= minY,
              let crop = bitmap.makeImage()?.cropping(to: CGRect(x: minX, y: minY, width: maxX-minX+1, height: maxY-minY+1))
        else { return nil }
        artwork = crop
        typealias M = P.Marks
        let boxes = ["openai": M.openai, "zai": M.zai, "antigravity": M.antigravity, "claude": M.claude,
                     "gemini": M.gemini, "kimi": M.kimi, "deepseek": M.deepseek]
        if let box = boxes[id] { rect = deckRect(box) }
        else {
            let ratio = P.markFallback / CGFloat(max(crop.width, crop.height))
            let size = CGSize(width: CGFloat(crop.width)*ratio, height: CGFloat(crop.height)*ratio)
            rect = CGRect(x: (P.markSize-size.width)/2, y: (P.markSize-size.height)/2, width: size.width, height: size.height)
        }
    }

    func draw(_ ctx: CGContext, x: CGFloat, y: CGFloat) {
        ctx.saveGState()
        ctx.translateBy(x: x + rect.minX, y: y + rect.maxY)
        ctx.scaleBy(x: 1, y: -1)
        let target = CGRect(origin: .zero, size: rect.size)
        ctx.interpolationQuality = .high
        ctx.draw(artwork, in: target)
        ctx.restoreGState()
    }
}
