// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanTEShell
import QuartzCore

/// The Glance panel: borderless and nonactivating, yet key, so Esc, ⌘↩ and ⌘W reach it without activating ModelPlan
/// (Pulse PulseDragKeyPanel: a nonactivating panel that can become key). Keys and the tear-off drag go to its owner
/// first; everything else reaches the content as usual.
@MainActor final class TEGlancePanel: NSPanel {
    var onKey: ((NSEvent) -> Bool)?
    var onDismiss: (() -> Void)?
    var onDrag: ((NSEvent) -> Bool)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func performClose(_ sender: Any?) { onDismiss?() }
    /// Glance's ⌘-keys go to its owner before the main menu.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.type == .keyDown, event.modifierFlags.contains(.command), onKey?(event) == true { return true }
        return super.performKeyEquivalent(with: event)
    }
    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .keyDown: if onKey?(event) == true { return }
        case .leftMouseDown, .leftMouseDragged, .leftMouseUp: if onDrag?(event) == true { return }
        default: break
        }
        super.sendEvent(event)
    }
}

/// The body plate (spec 5). The content is installed above it in `contentHost`.
@MainActor final class TEGlanceBodyView: NSView {
    var finish: TEGlanceFinish = .silver { didSet { if finish != oldValue { needsDisplay = true } } }
    private let plate = TECompactPlate()
    var isWaitingForTEPlate: Bool { plate.hasPendingPicture }
    /// False stands in for a Mac where the Deck material cannot be drawn (no Metal, or a failed render).
    var usesMaterial = true
    override var isFlipped: Bool { false }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        // Match the face's header and the two-point margin around its screen.
        let keys = TEGlanceGeometry.keys
        let glass = CGRect(x: 10, y: 50, width: bounds.width - 20, height: bounds.height - 60)
        if usesMaterial, let image = plate.image(.glance, size: bounds.size, radius: TEGlanceGeometry.cornerRadius, dark: finish == .black,
                                                 scale: window?.backingScaleFactor ?? NSGraphicsContext.current?.cgContext.ctm.a ?? 1,
                                                 keys: keys, glass: glass, redraw: self) {
            image.draw(in: bounds, from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
        } else if let context = NSGraphicsContext.current?.cgContext {
            TEGlancePlate.draw(in: context, size: bounds.size, finish: finish, keys: keys)
            // Without the material the caps are plain faces.
            TEGlancePlate.keyFace(finish).setFill()
            for key in keys {
                let cap = CGRect(x: key.minX, y: bounds.height - key.maxY, width: key.width, height: key.height)
                NSBezierPath(roundedRect: cap, xRadius: 4, yRadius: 4).fill()
            }
        }
    }
}

/// D695 / F01: what fills `contentHost`: the native face (`TEGlanceNativeContent`).
@MainActor protocol TEGlanceContent: AnyObject {
    /// The content's view (nil while there is none: the plate alone shows).
    var view: NSView? { get }
    /// A new view replaced `view`; Glance installs it.
    var onViewChanged: (() -> Void)? { get set }
    /// The content takes Esc first: it closes its own layers (Alerts, a preview) and then asks for `glanceEscape`.
    var takesEscape: Bool { get }
    /// The plate's finish was read again while Glance is on screen (a setting, or macOS switching light or dark): the content takes the same finish.
    func finishDidChange()
    /// Glance is about to grow: show and feed the content; `ready` runs once its data is on screen (or at once without any).
    func willShow(offersDeck: Bool, ready: @escaping @MainActor () -> Void)
    /// Glance went away (closed or handed to the Deck): the content forgets what it showed.
    func didHide()
    func applySettings(_ value: SettingsApplication)
    /// The content's own entry actions (its 展开 / 到完整面板 key, its last Esc, ⌘W) go here: the entry state machine.
    var route: ((TEEntry) -> Void)? { get set }
    /// The content draws the plate too, so the body under it stays away.
    var drawsPlate: Bool { get }
    /// The app has a Glance (the TE skin): keep the content ready for it.
    var enabled: Bool { get set }
    /// The Glance is fully open: only then do its presses and keys count.
    func inputDidChange(enabled: Bool)
    /// A press will not end on the content: the pull took the pointer, or the panel lost the keyboard.
    func pressCancelled()
}

extension TEGlanceContent {
    func finishDidChange() {}
    func applySettings(_ value: SettingsApplication) {}
    var drawsPlate: Bool { false }
    func inputDidChange(enabled: Bool) {}
    func pressCancelled() {}
}

/// Glance (速览): only draws and moves. Whether it shows is decided by `TEEntryCoordinator`; every press that should
/// change that (a click away, Esc, ⌘↩, ⌘W, the tear-off drag) is sent back to it through `environment.route`.
/// Open and close are interruptible: a new move starts from the current presentation (opacity = progress).
@MainActor final class TEGlanceWindow: TEGlanceSurface {
    struct Environment {
        var reduceMotion: @MainActor () -> Bool = { false }
        var finish: @MainActor () -> TEGlanceFinish = { .silver }
        /// The mark's rect in the menu bar of `display` (nil: no drawn copy there).
        var anchor: @MainActor (TEEntryOrigin, CGRect?) -> CGRect? = { _, _ in nil }
        /// The window to watch while the menu bar has yet to place the mark.
        var unplacedMarkWindow: @MainActor () -> NSWindow? = { nil }
        /// The display whose menu bar holds this rect of the mark (nil: none does).
        var markDisplay: @MainActor (CGRect) -> CGRect? = { _ in nil }
        /// The usable area of `display` (nil display: the main one).
        var visibleFrame: @MainActor (CGRect?) -> CGRect? = { _ in nil }
        /// A press on the menu-bar mark is the mark's own click (routed as `markClick`), never a click-away.
        var isMarkPress: @MainActor (NSEvent) -> Bool = { _ in false }
        var route: @MainActor (TEEntry) -> Void = { _ in }
        /// Calls `changed` whenever macOS switches between light and dark; the returned token keeps the watch alive.
        var observeSystemAppearance: @MainActor (@escaping @MainActor () -> Void) -> Any? = { changed in
            NSApplication.shared.observe(\.effectiveAppearance, options: [.new]) { _, _ in Task { @MainActor in changed() } }
        }
        /// #3054: the step that brings the app now in front there again; nil while ModelPlan itself is in front.
        var otherAppInFront: @MainActor () -> (@MainActor () -> Void)? = {
            guard let front = NSWorkspace.shared.frontmostApplication,
                  front.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return nil }
            return { front.activate() }
        }
        /// #3054: ModelPlan is in front with no window that takes keys. A window of its own the user went to keeps them.
        var holdsKeyboardIdle: @MainActor () -> Bool = {
            NSApplication.shared.isActive && NSApplication.shared.keyWindow == nil
        }
    }
    enum Phase: Equatable { case hidden, opening, open, closing }

    static let tearOffDistance: CGFloat = 24
    /// tearAt: past 24 the Deck grows over the next 96 pt; let go past half of that and it becomes the Deck.
    static let tearOffRelease: CGFloat = 24 + 48
    static let springBackSeconds = 0.2

    var onClosed: (() -> Void)?
    var environment: Environment
    /// The review recordings' 3x slow motion (D703); 1 in the product.
    var slowFactor: Double = 1
    /// F01: what stands in `contentHost`. Without content (the plate tests) Glance grows at once.
    var content: TEGlanceContent? {
        didSet {
            content?.onViewChanged = { [weak self] in self?.mountContent() }
            mountContent()
            content?.inputDidChange(enabled: phase == .open)
        }
    }
    /// F01 (no flash of an empty plate): a fresh open waits this long at most for the page's first draw.
    static let contentWaitSeconds = 0.3
    private(set) var phase: Phase = .hidden {
        didSet { if (phase == .open) != (oldValue == .open) { content?.inputDidChange(enabled: phase == .open) } }
    }
    private(set) var offersDeck = false
    private(set) var origin: TEEntryOrigin = .mark
    private(set) var placement: TEGlanceGeometry.Placement?
    private(set) var panel: TEGlancePanel?
    private(set) var shadow: TEOuterShadowPanel?
    let body = TEGlanceBodyView(frame: CGRect(origin: .zero, size: TEGlanceGeometry.size))
    /// Where the content goes (above the plate, same bounds).
    let contentHost = NSView(frame: CGRect(origin: .zero, size: TEGlanceGeometry.size))
    private var generation = 0
    /// One token per opening. The content and animation can change generation while the mark is still parked.
    @MainActor private final class AnchorWatch {
        var observers: [NSObjectProtocol] = []
        deinit {
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
        }
    }
    private var anchorWatch: AnchorWatch?
    private var monitors: [Any] = []
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []
    private var drag: (start: CGPoint, dy: CGFloat, lifted: Bool)?
    /// #2624: Glance's frame where it was let go, only while the tear-off is routed: the Deck stands there and remembers it.
    private(set) var releasedFrame: CGRect?
    private var appearanceWatch: Any?
    /// #3054: brings back the app that had the keyboard when the Glance opened.
    private var giveKeyboardBack: (@MainActor () -> Void)?

    init(environment: Environment) { self.environment = environment }

    var isVisible: Bool { phase == .opening || phase == .open }

    func show(origin: TEEntryOrigin, offersDeck: Bool, display: CGRect?) {
        anchorWatch = nil
        self.offersDeck = offersDeck
        let anchor = environment.anchor(origin, display)
        let visible = visibleArea(display, holding: anchor) ?? .zero
        guard let place = TEGlanceGeometry.place(origin: origin, anchor: anchor, visible: visible) else { return }
        let waitingWindow = anchor == nil ? environment.unplacedMarkWindow() : nil
        let panel = self.panel ?? makePanel()
        body.finish = environment.finish()
        // A Glance closing at the same place reverses from where it is; anywhere else it starts at its new origin.
        let from = (phase != .hidden && placement == place) ? currentProgress() : 0
        self.origin = origin
        placement = place
        drag = nil
        if panel.frame != place.frame { panel.setFrame(place.frame, display: false) }
        if from == 0 { setPresentation(progress: 0) }
        mountContent()
        // Opened again during its own close: the app found then still counts, unless another one is in front by now.
        if let app = environment.otherAppInFront() { giveKeyboardBack = app } else if phase == .hidden { giveKeyboardBack = nil }
        panel.makeKeyAndOrderFront(nil)
        placeShadow()
        if let page = content?.view, page.superview === contentHost { panel.makeFirstResponder(page) }
        startWatching()
        if let waitingWindow { watchAnchor(in: waitingWindow, origin: origin, display: display) }
        guard let content, from == 0 else {
            content?.willShow(offersDeck: offersDeck, ready: {})
            animate(opening: true, from: from)
            return
        }
        // F01: the panel is on screen at opacity 0 (WebKit paints only a visible window); it grows once the page has
        // drawn its data, or after `contentWaitSeconds`, so the user never sees the plate without its readings.
        generation += 1
        let ticket = generation
        phase = .opening
        waitingForContent = ticket
        content.willShow(offersDeck: offersDeck, ready: { [weak self] in self?.grow(ticket) })
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.contentWaitSeconds * slowFactor) { [weak self] in
            MainActor.assumeIsolated { self?.grow(ticket) }
        }
    }
    /// An entry that could not name its display takes the one the mark stands on.
    private func visibleArea(_ display: CGRect?, holding anchor: CGRect?) -> CGRect? {
        environment.visibleFrame(display ?? anchor.flatMap { environment.markDisplay($0) })
    }
    private func watchAnchor(in window: NSWindow, origin: TEEntryOrigin, display: CGRect?) {
        let watch = AnchorWatch()
        anchorWatch = watch
        for name in [NSWindow.didMoveNotification, NSWindow.didResizeNotification] {
            watch.observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) {
                [weak self, weak watch] _ in
                MainActor.assumeIsolated {
                    guard let watch else { return }
                    self?.updateAnchor(watch, origin: origin, display: display)
                }
            })
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak watch] in
            if let watch, self?.anchorWatch === watch { self?.anchorWatch = nil }
        }
        // The window may have moved between the first read and subscription.
        updateAnchor(watch, origin: origin, display: display)
        // AppKit can finish laying out the mark without another move or resize notification.
        DispatchQueue.main.async { [weak self, weak watch] in
            guard let watch else { return }
            self?.updateAnchor(watch, origin: origin, display: display)
        }
    }

    private func updateAnchor(_ watch: AnchorWatch, origin: TEEntryOrigin, display: CGRect?) {
        guard anchorWatch === watch, let panel, drag == nil else { return }
        let anchor = environment.anchor(origin, display)
        guard anchor != nil || environment.unplacedMarkWindow() == nil else { return }
        anchorWatch = nil
        guard let anchor, let visible = visibleArea(display, holding: anchor),
              let place = TEGlanceGeometry.place(origin: origin, anchor: anchor, visible: visible),
              place != placement else { return }
        placement = place
        panel.setFrame(place.frame, display: false)
        placeShadow()
        (content as? TEGlanceNativeContent)?.refresh()
    }

    /// The open that waits for the page's first draw (its generation ticket); nil once it grew or was replaced.
    private(set) var waitingForContent: Int?
    private func grow(_ ticket: Int) {
        guard waitingForContent == ticket, ticket == generation, phase == .opening else { return }
        waitingForContent = nil
        animate(opening: true, from: 0)
    }

    /// Installs the content's current view in `contentHost` (above the plate, same bounds).
    func mountContent() {
        body.isHidden = content?.drawsPlate == true && content?.view != nil
        guard let page = content?.view else {
            for view in contentHost.subviews { view.removeFromSuperview() }
            return
        }
        guard page.superview !== contentHost else { return }
        for view in contentHost.subviews { view.removeFromSuperview() }
        page.frame = contentHost.bounds
        page.autoresizingMask = [.width, .height]
        contentHost.addSubview(page)
        if isVisible { panel?.makeFirstResponder(page) }
    }

    /// Re-reads the finish (a setting changed, or macOS switched while it follows the system) for the Glance on screen.
    func refreshFinish() {
        guard phase != .hidden else { return }
        body.finish = environment.finish()
        placeShadow()
        content?.finishDidChange()
    }

    func close() {
        guard isVisible else { return }
        waitingForContent = nil
        stopWatching()
        drag = nil
        animate(opening: false, from: currentProgress())
    }

    func closeAtOnce() {
        guard phase != .hidden else { return }
        vanish()
        returnKeyboard()
        onClosed?()
    }

    func handOffToDeck() {
        vanish()
        surfaceFollows()    // the Deck takes the keyboard
    }

    func surfaceFollows() { giveKeyboardBack = nil }

    /// Off the screen without a movement; whatever still ran (an open, a close, a pull, the wait for the page) is void.
    private func vanish() {
        let wasShown = phase != .hidden
        waitingForContent = nil
        stopWatching()
        generation += 1
        phase = .hidden
        drag = nil
        shadow?.detach()
        panel?.orderOut(nil)
        setPresentation(progress: 0)
        if wasShown { content?.didHide() }
    }

    /// The panel never activates ModelPlan, so macOS hands the keys back by itself when it goes. Only when ModelPlan came to
    /// the front meanwhile and has no window for the keys does the app that had them need this step. An app the user pressed
    /// to close the Glance is in front already and stays there. While another ModelPlan surface is still on its way there is
    /// no such window either; `surfaceFollows` has dropped the step then (#3188).
    private func returnKeyboard() {
        let back = giveKeyboardBack
        giveKeyboardBack = nil
        if environment.holdsKeyboardIdle() { back?() }
    }

    /// The presentation's progress (opacity), for an interrupted move.
    func currentProgress() -> CGFloat {
        guard let layer = panel?.contentView?.layer else { return 0 }
        return CGFloat((layer.presentation() ?? layer).opacity)
    }

    // MARK: motion

    private func transform(scale: CGFloat, lift: CGFloat = 0) -> CATransform3D {
        guard let layer = panel?.contentView?.layer, let grow = placement?.grow else { return CATransform3DIdentity }
        let dx = grow.x - layer.bounds.midX, dy = grow.y - layer.bounds.midY
        var value = CATransform3DMakeTranslation(dx, dy - lift, 0)
        value = CATransform3DScale(value, scale, scale, 1)
        return CATransform3DTranslate(value, -dx, -dy, 0)
    }
    private func placeShadow() {
        guard let panel else { return }
        shadow?.place(under: panel, radius: TEGlanceGeometry.cornerRadius, cast: .window(dark: body.finish == .black))
    }
    /// The body and its shadow move as one: each layer with the body's transform read about its own anchor.
    private func movingLayers() -> [(layer: CALayer, about: (CATransform3D) -> CATransform3D)] {
        guard let layer = panel?.contentView?.layer else { return [] }
        guard let under = shadow?.contentView?.layer else { return [(layer, { $0 })] }
        let margin = TEOuterShadowPanel.Cast.window(dark: false).margin
        let size = layer.bounds.size, outer = CGSize(width: size.width + 2 * margin, height: size.height + 2 * margin)
        let dx = margin + layer.anchorPoint.x * size.width - under.anchorPoint.x * outer.width
        let dy = margin + layer.anchorPoint.y * size.height - under.anchorPoint.y * outer.height
        return [(layer, { $0 }), (under, { value in
            CATransform3DConcat(CATransform3DConcat(CATransform3DMakeTranslation(-dx, -dy, 0), value),
                                CATransform3DMakeTranslation(dx, dy, 0))
        })]
    }
    private func setPresentation(progress: CGFloat) {
        let frame = TEGlanceMotion.frame(progress: progress, reduceMotion: environment.reduceMotion())
        CATransaction.begin(); CATransaction.setDisableActions(true)
        for (layer, about) in movingLayers() {
            layer.removeAllAnimations()
            layer.opacity = Float(frame.opacity)
            layer.sublayerTransform = about(transform(scale: frame.scale))
        }
        CATransaction.commit()
    }
    private func animate(opening: Bool, from: CGFloat) {
        guard panel?.contentView?.layer != nil else { return }
        generation += 1
        let ticket = generation
        phase = opening ? .opening : .closing
        let reduce = environment.reduceMotion()
        let start = TEGlanceMotion.frame(progress: from, reduceMotion: reduce)
        let end = TEGlanceMotion.frame(progress: opening ? 1 : 0, reduceMotion: reduce)
        let seconds = TEGlanceMotion.duration(opening: opening, from: from, reduceMotion: reduce, slow: slowFactor)
        let curve = opening ? TEGlanceMotion.openCurve : TEGlanceMotion.closeCurve
        let timing = reduce ? CAMediaTimingFunction(name: .linear)
            : CAMediaTimingFunction(controlPoints: Float(curve.0), Float(curve.1), Float(curve.2), Float(curve.3))
        CATransaction.begin(); CATransaction.setDisableActions(true)
        for (layer, about) in movingLayers() {
            layer.removeAllAnimations()
            layer.opacity = Float(end.opacity)
            layer.sublayerTransform = about(transform(scale: end.scale))
            guard seconds > 0 else { continue }
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = Float(start.opacity); fade.toValue = Float(end.opacity)
            let grow = CABasicAnimation(keyPath: "sublayerTransform")
            grow.fromValue = NSValue(caTransform3D: about(transform(scale: start.scale)))
            grow.toValue = NSValue(caTransform3D: about(transform(scale: end.scale)))
            for animation in [fade, grow] {
                animation.duration = seconds; animation.timingFunction = timing
                layer.add(animation, forKey: "te.glance.\(animation.keyPath ?? "")")
            }
        }
        CATransaction.commit()
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            MainActor.assumeIsolated { self?.finish(ticket) }
        }
    }
    private func finish(_ ticket: Int) {
        guard ticket == generation else { return }
        switch phase {
        case .opening: phase = .open
        case .closing:
            phase = .hidden
            shadow?.detach()
            panel?.orderOut(nil)
            content?.didHide()
            returnKeyboard()
            onClosed?()
        case .hidden, .open: break
        }
    }

    // MARK: input

    func key(_ event: NSEvent) -> Bool {
        guard isVisible else { return false }
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        // F01: with the page up, Esc goes to it first (it closes Alerts or a preview, then asks for glanceEscape).
        if event.keyCode == 53, flags.isEmpty {
            // D26 7.2: during a pull it only lets the Glance spring back.
            if drag?.lifted == true { cancelPull(); return true }
            if content?.takesEscape == true { return false }
            environment.route(.glanceEscape); return true
        }
        if flags == .command, event.keyCode == 36 || event.keyCode == 76 { environment.route(.glanceToDeck); return true }
        if flags == .command, event.charactersIgnoringModifiers?.lowercased() == "w" { dismiss(); return true }
        return false
    }

    /// The tear-off drag (spec 3): Glance follows the pointer down once it is past 24 and back up again (back to rest at or
    /// above 24, Sol G2). The release position decides: let go past 72 it becomes the Deck (through the entry state
    /// machine); anything else springs back to rest.
    func dragEvent(_ event: NSEvent) -> Bool {
        guard phase == .open, let panel else { drag = nil; return false }
        let point = panel.convertPoint(toScreen: event.locationInWindow)
        switch event.type {
        case .leftMouseDown:
            if let native = content as? TEGlanceNativeContent, let view = native.view,
               TEGlanceGeometry.keys[1].contains(view.convert(event.locationInWindow, from: nil)) {
                drag = nil
                return false
            }
            drag = (point, 0, false)
            anchorWatch = nil
            return false
        case .leftMouseDragged:
            guard var current = drag else { return false }
            current.dy = max(0, current.start.y - point.y)
            // From here on the content sees no more of this press, its end included.
            if !current.lifted, current.dy > Self.tearOffDistance { content?.pressCancelled() }
            current.lifted = current.lifted || current.dy > Self.tearOffDistance
            drag = current
            guard current.lifted, panel.contentView?.layer != nil else { return false }
            CATransaction.begin(); CATransaction.setDisableActions(true)
            for (layer, about) in movingLayers() {
                // A spring from the pull before would draw over the pointer's place.
                layer.removeAnimation(forKey: "te.glance.spring")
                layer.sublayerTransform = about(transform(scale: 1, lift: max(0, current.dy - Self.tearOffDistance)))
            }
            CATransaction.commit()
            return true
        case .leftMouseUp:
            guard var current = drag else { return false }
            drag = nil
            current.dy = max(0, current.start.y - point.y)
            guard current.lifted || current.dy > Self.tearOffDistance else { return false }
            if !current.lifted { content?.pressCancelled() }
            if current.dy >= Self.tearOffRelease {
                releasedFrame = placement?.frame.offsetBy(dx: 0, dy: Self.tearOffDistance - current.dy)
                environment.route(.glanceTearOff)
                releasedFrame = nil
            }
            springBack()
            return true
        default:
            return false
        }
    }

    /// The panel lost the keyboard or the user pressed Esc: a pull goes back to rest and hands nothing over.
    private func cancelPull() {
        let lifted = drag?.lifted == true
        drag = nil
        if lifted { springBack() }
    }

    private func springBack() {
        guard phase == .open else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        for (layer, about) in movingLayers() {
            let back = CABasicAnimation(keyPath: "sublayerTransform")
            back.fromValue = NSValue(caTransform3D: (layer.presentation() ?? layer).sublayerTransform)
            back.toValue = NSValue(caTransform3D: about(transform(scale: 1)))
            back.duration = Self.springBackSeconds * slowFactor
            back.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
            layer.sublayerTransform = about(transform(scale: 1))
            // Reduce Motion: no animation at all. One of 0 seconds would run for Core Animation's default 0.25.
            if !environment.reduceMotion() { layer.add(back, forKey: "te.glance.spring") }
        }
        CATransaction.commit()
    }

    private func dismiss() {
        if isVisible { environment.route(.glanceDismiss) }
    }
    /// A press anywhere but Glance and the mark closes it (through the state machine).
    func press(_ event: NSEvent) {
        guard isVisible else { return }
        if let panel, event.windowNumber == panel.windowNumber { return }
        if environment.isMarkPress(event) { return }
        environment.route(.glanceDismiss)
    }

    private func startWatching() {
        guard monitors.isEmpty else { return }
        let presses: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        if let local = NSEvent.addLocalMonitorForEvents(matching: presses, handler: { [weak self] event in
            MainActor.assumeIsolated { self?.press(event) }
            return event
        }) { monitors.append(local) }
        // Presses in other apps never carry our mark's window.
        if let global = NSEvent.addGlobalMonitorForEvents(matching: presses, handler: { [weak self] _ in
            MainActor.assumeIsolated { if self?.isVisible == true { self?.environment.route(.glanceDismiss) } }
        }) { monitors.append(global) }
        appearanceWatch = environment.observeSystemAppearance { [weak self] in self?.refreshFinish() }
        // A Space or display change takes Glance's place away: it closes (through the state machine).
        for (center, name) in [(NSWorkspace.shared.notificationCenter, NSWorkspace.activeSpaceDidChangeNotification),
                               (NotificationCenter.default, NSApplication.didChangeScreenParametersNotification)] {
            let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { if self?.isVisible == true { self?.environment.route(.glanceDismiss) } }
            }
            observers.append((center, token))
        }
        let token = NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification, object: panel, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.cancelPull(); self?.content?.pressCancelled() }
        }
        observers.append((NotificationCenter.default, token))
    }
    private func stopWatching() {
        anchorWatch = nil
        for monitor in monitors { NSEvent.removeMonitor(monitor) }
        monitors.removeAll()
        for (center, token) in observers { center.removeObserver(token) }
        observers.removeAll()
        appearanceWatch = nil
    }

    private func makePanel() -> TEGlancePanel {
        let frame = CGRect(origin: .zero, size: TEGlanceGeometry.size)
        let panel = TEGlancePanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = false
        panel.level = .statusBar; panel.hidesOnDeactivate = false; panel.isReleasedWhenClosed = false
        panel.isMovable = false; panel.animationBehavior = .none
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient, .ignoresCycle]
        panel.setAccessibilityIdentifier("te.glance")
        let container = NSView(frame: frame)
        container.wantsLayer = true
        body.frame = container.bounds; body.autoresizingMask = [.width, .height]
        contentHost.frame = container.bounds; contentHost.autoresizingMask = [.width, .height]
        container.addSubview(body); container.addSubview(contentHost)
        panel.contentView = container
        panel.onKey = { [weak self] event in self?.key(event) ?? false }
        panel.onDismiss = { [weak self] in self?.dismiss() }
        panel.onDrag = { [weak self] event in self?.dragEvent(event) ?? false }
        self.panel = panel
        shadow = TEOuterShadowPanel()
        return panel
    }
}

extension TEGlancePlate {
    static func keyFace(_ finish: TEGlanceFinish) -> NSColor {
        TEAluminium.finish(dark: finish == .black).grey
    }
}
