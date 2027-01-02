// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import ModelPlanWire

/// Shows `TEGlanceFace` in `TEGlanceWindow`: the engine's current rows, the alerts, and the presses on them. It keeps rows
/// only while the Glance is on screen.
@MainActor final class TEGlanceNativeContent: TEGlanceContent {
    struct Environment {
        /// The rows as they may be shown now (`TEEngineSurfaces.display`).
        var display: @MainActor () -> (surface: WireSurface, countsUsed: Bool)
        /// The usable area of the display the Glance stands on; nil once it is closed.
        var want: @MainActor (CGRect?) -> Void
        /// The unread alerts. The names are those of the rows, by subscription.
        var alerts: @MainActor (_ names: [String: String], _ now: Date, _ chinese: Bool, _ countsUsed: Bool) -> TEGlanceAlerts
        /// Marks as read: the ids of unread records, and an app update.
        var acknowledge: @MainActor ([String], UUID?) -> Void
        var chinese: @MainActor () -> Bool
        var dark: @MainActor () -> Bool
        var zaiMarkEnabled: Bool
        var now: @MainActor () -> Date
        var retiredReset: @MainActor (WireSurfaceSubject, Date) -> Bool = { _, _ in false }
        var addSubscription: @MainActor () -> Void
        var manageSubscriptions: @MainActor () -> Void
        var reviewConsent: @MainActor (String) -> Void
        var viewUpdate: @MainActor (UUID) -> Void = { _ in }
        var deckPlace: @MainActor () -> CGPoint? = { nil }
    }

    /// D935: the same word whether the Deck is open or closed.
    static func panelWord(chinese: Bool) -> String { chinese ? "完整面板" : "Full panel" }

    let environment: Environment
    var route: ((TEEntry) -> Void)?
    var panelPress: ((Bool) -> Void)?
    private var holdingPanel = false
    var onViewChanged: (() -> Void)?
    var enabled = false {
        didSet { if !enabled { didHide() } }
    }
    let drawsPlate = true
    var view: NSView? { face }
    /// Esc first ends a press, then closes the alerts; after that it is the window's.
    var takesEscape: Bool { interaction.isPressing || opened != nil }

    private let face = TEGlanceFaceView(frame: CGRect(origin: .zero, size: TEGlanceFace.size))
    private(set) var interaction = TEGlanceInteraction()
    private var shown = false
    private var ready: (@MainActor () -> Void)?
    /// What was unread when the alerts were opened; nil while they are closed.
    private var opened: (ids: [String], update: UUID?)?

    init(environment: Environment) {
        self.environment = environment
        face.content = self
    }

    // MARK: From the window

    func willShow(offersDeck: Bool, ready: @escaping @MainActor () -> Void) {
        // A Glance that opens again during its own close keeps what it showed.
        if !shown { opened = nil }
        shown = true
        self.ready = ready
        environment.want((face.window?.screen ?? NSScreen.main)?.visibleFrame ?? .zero)
        refresh()
    }

    func didHide() {
        endPanelPress()
        shown = false
        ready = nil
        opened = nil
        interaction = TEGlanceInteraction()
        environment.want(nil)
        face.show(nil)
    }

    func finishDidChange() { refresh() }
    func applySettings(_ value: SettingsApplication) { refresh() }

    func inputDidChange(enabled: Bool) {
        interaction.setEnabled(enabled)
        redraw()
    }

    func pressCancelled() {
        if interaction.cancelPress() { redraw() }
    }

    /// The rows, the alerts or a setting read differently now.
    func refresh() {
        guard shown else { return }
        let surface = redraw()
        guard surface.state != .loading, let ready else { return }
        self.ready = nil
        ready()
    }

    @discardableResult private func redraw() -> WireSurface {
        let display = environment.display()
        let surface = display.surface
        guard shown else { return surface }
        let chinese = environment.chinese(), now = environment.now()
        var names: [String: String] = [:]
        for row in surface.rows where !row.memberId.isEmpty { names[row.memberId] = chinese ? row.name.zh : row.name.en }
        var alerts = environment.alerts(names, now, chinese, display.countsUsed)
        if let opened {
            alerts.hasNewerAlerts = !Set(alerts.ids).isSubset(of: opened.ids)
                || (alerts.update != nil && alerts.update != opened.update)
        }
        var next = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: environment.dark(),
                                zaiMarkEnabled: environment.zaiMarkEnabled, panelWord: Self.panelWord(chinese: chinese),
                                countsUsed: display.countsUsed, unread: alerts.count > 0, alerts: opened == nil ? nil : alerts)
        if let subject = surface.subject { next.retiredReset = environment.retiredReset(subject, now) }
        interaction.show(next.elements.compactMap { element in
            element.action.map { TEGlanceInteraction.Control(target: element.target, action: $0) }
        })
        next.deckPlace = environment.deckPlace()
        next.hovered = interaction.hovered
        next.pressed = interaction.pressed
        if holdingPanel, next.pressed != .panelKey { endPanelPress() }
        next.focused = interaction.focused
        face.show(next)
        return surface
    }

    // MARK: From the view

    private func target(at point: CGPoint) -> TEGlanceTarget? {
        face.face?.elements.first { $0.action != nil && $0.frame.contains(point) }?.target
    }

    func hover(at point: CGPoint?) {
        let before = interaction.hovered
        interaction.hover(point.flatMap(target))
        if interaction.hovered != before { redraw() }
    }

    func down(at point: CGPoint, primary: Bool) {
        interaction.down(target(at: point), at: point, primary: primary)
        if interaction.pressed == .panelKey, !holdingPanel {
            holdingPanel = true
            panelPress?(true)
        }
        redraw()
    }

    private func endPanelPress() {
        guard holdingPanel else { return }
        holdingPanel = false
        panelPress?(false)
    }

    func drag(to point: CGPoint) {
        let before = interaction.pressed
        interaction.drag(target(at: point), to: point)
        if interaction.pressed != before { redraw() }
    }

    func up(at point: CGPoint) {
        let action = interaction.up(target(at: point), at: point)
        if action == .route(.glanceToDeck) { holdingPanel = false }
        redraw()
        if let action { perform(action) }
    }

    func key(_ key: TEGlanceInteraction.Key, isRepeat: Bool) {
        let action = interaction.key(key, isRepeat: isRepeat)
        redraw()
        if let action { perform(action) }
    }

    func escape() {
        if !interaction.cancelPress() { opened = nil }
        redraw()
    }

    func perform(_ action: TEGlanceAction) {
        switch action {
        case .route(let entry): route?(entry)
        case .viewUpdate(let id): environment.viewUpdate(id)
        case .toggleAlerts:
            if let read = opened {
                opened = nil
                environment.acknowledge(read.ids, read.update)
            } else {
                let unread = environment.alerts([:], environment.now(), environment.chinese(), environment.display().countsUsed)
                opened = (unread.ids, unread.update)
            }
            redraw()
        case .addSubscription, .manageSubscriptions:
            // Settings takes the keyboard: the Glance leaves first, so that it hands it to nobody else.
            route?(.glanceDismiss)
            if action == .manageSubscriptions { environment.manageSubscriptions() }
            else { environment.addSubscription() }
        case .reviewConsent(let tool):
            environment.reviewConsent(tool)
            route?(.menuOpenDeck)
        }
    }
}

/// The view of the native Glance. It draws one face and passes the events on.
@MainActor final class TEGlanceFaceView: NSView {
    fileprivate weak var content: TEGlanceNativeContent?
    private(set) var face: TEGlanceFace?
    private let plate = TECompactPlate()
    var isWaitingForTEPlate: Bool { plate.hasPendingPicture }
    private var spoken: [TEGlanceSpokenElement] = []
    private(set) var tips: [NSView.ToolTipTag: String] = [:]
    private var tracking: NSTrackingArea?

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    fileprivate func show(_ next: TEGlanceFace?) {
        let changed = face?.elements != next?.elements || face?.summary != next?.summary
        face = next
        needsDisplay = true
        guard changed else { return }
        spoken = []
        removeAllToolTips()
        tips = [:]
        for element in next?.elements ?? [] {
            if let tooltip = element.tooltip, !tooltip.isEmpty { tips[addToolTip(element.frame, owner: self, userData: nil)] = tooltip }
        }
        // A conclusion without a subject has no control, so no element carries its tooltip.
        if let words = next?.conclusionTip { tips[addToolTip(TEGlanceFace.summaryFrame, owner: self, userData: nil)] = words }
        NSAccessibility.post(element: self, notification: .layoutChanged)
    }

    override func draw(_ dirtyRect: NSRect) {
        plate.draw(in: self) {
            face?.draw(plate: plate, scale: window?.backingScaleFactor ?? 2)
        }
    }

    /// Named as NSViewToolTipOwner asks for it.
    @objc func view(_ view: NSView, stringForToolTip tag: NSView.ToolTipTag, point: NSPoint, userData data: UnsafeMutableRawPointer?) -> String {
        tips[tag] ?? ""
    }

    /// The Glance opens over another app, which stays the active one.
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        window?.allowsToolTipsWhenApplicationIsInactive = true
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        needsDisplay = true
    }

    // MARK: Pointer

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        // Only its own: the tooltips have areas here too.
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
        addTrackingArea(area)
        tracking = area
    }

    private func point(_ event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) }

    override func mouseEntered(with event: NSEvent) { content?.hover(at: point(event)) }
    override func mouseMoved(with event: NSEvent) { content?.hover(at: point(event)) }
    override func mouseExited(with event: NSEvent) { content?.hover(at: nil) }
    override func mouseDown(with event: NSEvent) {
        content?.down(at: point(event), primary: !event.modifierFlags.contains(.control))
    }
    override func rightMouseDown(with event: NSEvent) { content?.down(at: point(event), primary: false) }
    override func otherMouseDown(with event: NSEvent) { content?.down(at: point(event), primary: false) }
    override func mouseDragged(with event: NSEvent) { content?.drag(to: point(event)) }
    override func mouseUp(with event: NSEvent) { content?.up(at: point(event)) }

    // MARK: Keyboard

    override func keyDown(with event: NSEvent) {
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        switch (event.keyCode, flags) {
        case (48, []): content?.key(.tab, isRepeat: event.isARepeat)
        case (48, .shift): content?.key(.backTab, isRepeat: event.isARepeat)
        case (36, []), (76, []): content?.key(.enter, isRepeat: event.isARepeat)
        case (49, []): content?.key(.space, isRepeat: event.isARepeat)
        case (53, []): content?.escape()
        default: super.keyDown(with: event)
        }
    }

    // MARK: VoiceOver

    override func isAccessibilityElement() -> Bool { false }
    override func accessibilityChildren() -> [Any]? {
        guard let face else { return [] }
        if spoken.isEmpty {
            spoken = face.elements.map { element in
                TEGlanceSpokenElement(in: self, frame: element.frame, label: element.spoken, help: element.tooltip, press: element.action.map { action in
                    { [weak self] in self?.content?.perform(action) }
                })
            }
            if !face.summary.isEmpty {
                spoken.insert(TEGlanceSpokenElement(in: self, frame: TEGlanceFace.summaryFrame, label: face.summary, help: nil, press: nil),
                              at: face.elements.filter { !$0.target.isKey && !$0.target.isAlert && $0.target != .conclusion }.count)
            }
        }
        return spoken
    }
}

/// One row, key or line of the face for VoiceOver.
private final class TEGlanceSpokenElement: NSAccessibilityElement {
    private weak var view: NSView?
    private let frame: CGRect
    private let press: (@MainActor () -> Void)?

    @MainActor init(in view: NSView, frame: CGRect, label: String, help: String?, press: (@MainActor () -> Void)?) {
        self.view = view
        self.frame = frame
        self.press = press
        super.init()
        setAccessibilityParent(view)
        setAccessibilityRole(press == nil ? .staticText : .button)
        setAccessibilityLabel(label)
        if let help { setAccessibilityHelp(help) }
        if press == nil { setAccessibilityValue(label) }
    }

    override func accessibilityFrame() -> NSRect {
        MainActor.assumeIsolated {
            guard let view, let window = view.window else { return .zero }
            return window.convertToScreen(view.convert(frame, to: nil))
        }
    }

    override func accessibilityPerformPress() -> Bool {
        MainActor.assumeIsolated { press?() }
        return press != nil
    }
}
