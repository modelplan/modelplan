// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import OSLog
import CoreGraphics
import QuartzCore
import ModelPlanCore
import ModelPlanCockpitWeb
import ModelPlanShellInterface
import ModelPlanShell
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanPrimitives
import ModelPlanSettings
import ModelPlanInstruments
import ModelPlanOfficialDock
import ModelPlanDockResources
import ModelPlanCommunityHost
import ModelPlanEngineClient
import ModelPlanWire

/// Geometry returned by an injected appearance, already scaled in view-local points.
struct DockHoverStation {
    let inward: CGVector
    let pitch: CGFloat
}

public struct StaticDockGeometry {
    public var hoverRects: [CGRect]
    public var sliverLength: CGFloat
    public var sliverThickness: CGFloat
    public var sliverAlongAnchor: CGFloat?
    public var sliverImage: CGImage?
    public var sliverScale: Int
    public var consoleButton: CGRect?
    public var dragRegions: DockBackgroundDragRegions?
    /// Identity and along-strip positions supplied by the active appearance.
    public var noticeStationBySubscription: [String: String] = [:]
    public var noticeStationPositions: [String: CGFloat] = [:]
    public var noticeUnit: CGFloat = 1
    /// Normalized along-axis member pitch ranges registered by the active appearance.
    public var quotaPitchRanges: [String: ClosedRange<Double>] = [:]
    /// The same pitches before clamping to the strip: the sliver glow is laid out over the whole pitch (G3-51).
    public var quotaPitchSpans: [String: ClosedRange<Double>] = [:]
    var hoverStations: [String: DockHoverStation] = [:]
    public init(hoverRects: [CGRect], sliverLength: CGFloat = 52, sliverThickness: CGFloat = 4, consoleButton: CGRect? = nil, dragRegions: DockBackgroundDragRegions? = nil, sliverAlongAnchor: CGFloat? = nil, sliverImage: CGImage? = nil, sliverScale: Int = 1) {
        self.hoverRects = hoverRects; self.sliverLength = sliverLength; self.sliverThickness = sliverThickness
        self.consoleButton = consoleButton; self.dragRegions = dragRegions
        self.sliverAlongAnchor = sliverAlongAnchor; self.sliverImage = sliverImage; self.sliverScale = sliverScale
    }

    @MainActor public mutating func scaleRegistration(by factor: CGFloat) {
        func rect(_ r: CGRect) -> CGRect {
            .init(x: r.minX * factor, y: r.minY * factor, width: r.width * factor, height: r.height * factor)
        }
        hoverRects = hoverRects.map(rect); sliverLength *= factor; sliverThickness *= factor
        sliverAlongAnchor = sliverAlongAnchor.map { $0 * factor }; consoleButton = consoleButton.map(rect)
        if let regions = dragRegions {
            var transform = CGAffineTransform(scaleX: factor, y: factor)
            if let body = regions.body.copy(using: &transform) {
                dragRegions = .init(body: body, grips: regions.grips.compactMap { $0.copy(using: &transform) },
                                    excludedControls: regions.excludedControls.map(rect))
            }
        }
    }
    public mutating func registerSliver(hullBounds: CGRect, expandedSize: CGSize, edge: SettingsDockEdge,
                                       parameters: DockSliverParameters = .current, scale: CGFloat = 1) throws {
        guard !hullBounds.isNull, !hullBounds.isEmpty else { throw DockEdgeError.invalidGeometry }
        let metrics = try parameters.resolve(fullSpan: edge.isHorizontal ? hullBounds.width : hullBounds.height, scale: scale)
        sliverLength = metrics.length; sliverThickness = metrics.thickness
        sliverAlongAnchor = edge.isHorizontal ? hullBounds.midX : expandedSize.height - hullBounds.midY
    }
}

@MainActor private final class StaticDockContainer: NSView { override var isFlipped: Bool { true } }
/// Empty-state copy must not swallow the neutral Dock's background grab area.
@MainActor private final class StaticDockStatusLabel: NSTextField {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor private final class DockIgnitionButton: NSButton {
    var onHelpFocusChanged: (() -> Void)?
    private var keyboardFocused = false
    private var assistiveFocused = false
    // D-6 (ignition.css): the painted cap stays in the Dock image; these layers repeat it above
    // the Dock so it can lift on hover and sink on press. Nothing shows without official art.
    private let capLayer = CALayer(), innerLayer = CALayer(), guardLayer = CALayer(), trackLayer = CAShapeLayer()
    private var art: T2IgnitionArt?
    private var hovered = false, pressed = false
    private var hoverArea: NSTrackingArea?
    enum Pose: Equatable { case resting, raised, pressed }
    var poseForChecks: Pose { pose }
    var capOffsetForChecks: CGFloat { capLayer.affineTransform().ty }
    var capIsPressedArtForChecks: Bool { art != nil && capLayer.contents as AnyObject? === art?.pressed }
    var innerOpacityForChecks: Float { innerLayer.opacity }
    var trackOpacityForChecks: Float { trackLayer.opacity }
    private var pose: Pose {
        guard isEnabled else { return .resting }
        if pressed { return .pressed }
        return hovered || keyboardFocused ? .raised : .resting
    }
    func installArt(_ value: T2IgnitionArt?, guardSide: CGFloat) {
        art = value
        wantsLayer = true
        guard let root = layer, let value, guardSide > 0 else {
            [trackLayer, capLayer, innerLayer, guardLayer].forEach { $0.removeFromSuperlayer() }
            return
        }
        if capLayer.superlayer == nil { [trackLayer, capLayer, innerLayer, guardLayer].forEach(root.addSublayer) }
        CATransaction.begin(); CATransaction.setDisableActions(true); defer { CATransaction.commit() }
        let centre = CGPoint(x: bounds.midX, y: bounds.midY)
        func box(_ side: CGFloat) -> CGRect { CGRect(x: centre.x - side / 2, y: centre.y - side / 2, width: side, height: side) }
        capLayer.frame = box(guardSide * 44 / 52); innerLayer.frame = box(guardSide); guardLayer.frame = box(guardSide)
        innerLayer.contents = value.inner; guardLayer.contents = value.guardRing
        // face-view.js: r 16.7 in a 40-unit box drawn at the guard's size.
        let radius = guardSide * 16.7 / 40
        trackLayer.frame = bounds; trackLayer.fillColor = nil; trackLayer.lineWidth = guardSide * 0.65 / 40
        trackLayer.strokeColor = CGColor(srgbRed: 0xed/255, green: 0x92/255, blue: 0x70/255, alpha: 1)
        trackLayer.path = CGPath(ellipseIn: CGRect(x: centre.x - radius, y: centre.y - radius, width: 2 * radius, height: 2 * radius), transform: nil)
        updatePose(animated: false)
    }
    private func updatePose(animated: Bool = true) {
        guard let art else { return }
        let current = pose
        CATransaction.begin()
        CATransaction.setAnimationDuration(animated && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0.12 : 0)
        defer { CATransaction.commit() }
        // A resting cap is the painted one; the repeat shows only while it moves.
        let moving = current != .resting
        capLayer.isHidden = !moving; innerLayer.isHidden = !moving; guardLayer.isHidden = !moving
        capLayer.contents = current == .pressed ? art.pressed : art.idle
        let lift: CGFloat = current == .raised ? 1 : current == .pressed ? -1 : 0
        capLayer.setAffineTransform(CGAffineTransform(translationX: 0, y: isFlipped ? -lift : lift))
        innerLayer.opacity = current == .pressed ? 0.55 : 0.33
        trackLayer.opacity = moving ? 0.85 : 0.25
    }
    func setHoveredForChecks(_ value: Bool) { hovered = value; updatePose(animated: false) }
    func setPressedForChecks(_ value: Bool) { pressed = value; updatePose(animated: false) }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
        addTrackingArea(area); hoverArea = area
    }
    // G3-62: the key is its own view, so the widget's pointer tracking never sees the pointer leave it; without
    // this the key's tip stayed up after the pointer had gone.
    override func mouseEntered(with event: NSEvent) { hovered = true; updatePose(); onHelpFocusChanged?() }
    /// The Space that woke the strip may still be held when focus arrives here: its repeats must not press this key.
    override func keyDown(with event: NSEvent) { if !event.isARepeat { super.keyDown(with: event) } }
    override func mouseExited(with event: NSEvent) { hovered = false; updatePose(); onHelpFocusChanged?() }
    override func highlight(_ flag: Bool) { super.highlight(flag); pressed = flag; updatePose() }

    private var canPresentHelp: Bool { isEnabled && !isHiddenOrHasHiddenAncestor && !bounds.isEmpty }
    var hasHelpFocus: Bool { canPresentHelp && (keyboardFocused || assistiveFocused) }

    override func becomeFirstResponder() -> Bool {
        guard super.becomeFirstResponder() else { return false }
        updateHelpFocus(keyboard: canPresentHelp)
        return true
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        updateHelpFocus(keyboard: false)
        return true
    }

    override func setAccessibilityFocused(_ focused: Bool) {
        super.setAccessibilityFocused(focused)
        updateHelpFocus(assistive: focused && canPresentHelp)
    }

    override func viewDidHide() {
        clearHelpFocus()
        super.viewDidHide()
    }

    func clearHelpFocus() {
        setAccessibilityHelp(nil)
        updateHelpFocus(keyboard: false, assistive: false)
    }

    private func updateHelpFocus(keyboard: Bool? = nil, assistive: Bool? = nil) {
        let wasFocused = keyboardFocused || assistiveFocused
        if let keyboard { keyboardFocused = keyboard }
        if let assistive { assistiveFocused = assistive }
        updatePose()
        if wasFocused != (keyboardFocused || assistiveFocused) { onHelpFocusChanged?() }
    }
}

public enum DockHostPurpose: Equatable, Sendable { case production, selfTest }

struct DockHelpInteraction: Equatable {
    enum Source: Equatable { case pointer, keyboard }
    let anchor: DockRequestedHelpAnchor
    let source: Source
    let receipt = UUID()
}

/// Interactive native Dock companion shared by production and explicit self-tests.
/// The static instrument renderer does not disable native panels, edge/hide, drag/drop or menus.
/// Working effects/entrance, global hooks, reader activation and services are separate owners.
@MainActor public final class StaticDockPreviewHost: NSObject, CommunityCompanionVisibility, NSMenuDelegate, DockInteractionHostPort {
    public typealias Appearance = @MainActor (DockInstrumentView, [DockInstrumentReading], SettingsPreferences) throws -> StaticDockGeometry
    public let purpose: DockHostPurpose
    public private(set) var isVisible = false
    public private(set) var lastAppearanceError: Error?
    public var visibilityChanged: (() -> Void)?
    /// D324 / macrevb-1096-3: the widget's rings are on screen, i.e. the widget is expanded. The auto-hide sliver is
    /// ordered in (`isVisible`) but shows no ring, so it does not count: the resource sampler then drops to 60 s.
    public private(set) var isWidgetShown = false
    /// The resource sampler's widget cadence follows `isWidgetShown` (the community delegate owns `visibilityChanged`).
    public var widgetShownChanged: ((Bool) -> Void)?
    private func reportVisibility(_ visible: Bool, expanded: Bool = false) {
        reportWidgetShown(visible && expanded && panel?.occlusionState.contains(.visible) == true)
        guard visible != isVisible else { return }
        isVisible = visible; visibilityChanged?()
    }
    #if DEBUG
    /// D397: drives the hidden/occluded transition the panel's occlusion notification reports.
    func reportWidgetShownForChecks(_ shown: Bool) { reportWidgetShown(shown) }
    #endif
    private func reportWidgetShown(_ shown: Bool) {
        guard shown != isWidgetShown else { return }
        isWidgetShown = shown
        if !shown {
            workingDriver?.stop()
        } else if model?.inputs.contains(where: { $0.working != nil }) == true {
            // A hidden or collapsed surface retired its layers. Reattach only
            // when there is still admitted activity to draw.
            rebuild()
        }
        widgetShownChanged?(shown)
    }
    /// macrevb-1096-4: a plugin ring's card as it is now (rows, footer, action); nil keeps the rows of the last redraw.
    public var livePluginCard: ((String) -> DockPluginCard?)?
    /// macrevb-1096-6, D371 B4e: a plugin card's footer row ("在完整面板查看") opens that plugin's big screen. Nil opens the cockpit.
    public var pluginScreenRequested: ((String) -> Void)?
    /// D376: "Turn Off <plugin>…" on a plugin ring's and its card's right-click menu, given the ring's Dock ID
    /// ("plugin:resources"). The open card is closed first. Nil: no such item.
    public var pluginCloseRequested: ((String) -> Void)?
    /// D376: that item's title for a plugin ring's Dock ID ("关闭资源占用…"); nil when the plugin cannot be turned off now.
    public var pluginCloseTitle: ((String) -> String?)?
    /// D371 B4e: a subscription card's footer row opens the cockpit on that subscription (the ring's ID). Nil opens the cockpit.
    public var subscriptionCockpitRequested: ((String) -> Void)?
    var teWidgetEntryRequested: ((String?, CGPoint) -> Bool)?
    /// #2624: the app's one entry decision: whether pointing at this cell opens its card. Nil (no app) opens it.
    var teCardAllowed: ((String) -> Bool)?
    /// #2971: the engine's finished widget rows, which the medium face draws; nil while there are none to draw.
    var teSurface: @MainActor () -> WireSurface? = { nil }
    /// #2850: the engine's return times of the used-up tiles, by subscription. Empty without an engine.
    var teReturnTimes: @MainActor () -> [String: TEWidgetReturnTime] = { [:] }
    /// The engine's times for the Deck's previewed instant; see `TEWidgetReturnTimeFeed.preview`.
    var tePreviewReturnTimes: @MainActor (Date?, [String]) -> TEPreviewReturnTimes? = { _, _ in nil }
    public var showConsole: (() -> Void)?
    /// D204 (G3-94): the ignition's own press, with the screen point it came from. Nil falls back to `showConsole`.
    public var pressIgnition: ((CGPoint) -> Void)?
    /// Master spec §7.4 (D473): what a press does now, said only by the tooltip and the accessibility label. The app sets
    /// it on every cockpit visibility change (open, close, detach, put back).
    public var ignitionCockpitState: IgnitionCockpitState = .closed {
        didSet {
            if ignitionCockpitState != oldValue {
                applyIgnitionLabel()
                updateTEKeyLamp()
            }
        }
    }
    var teGlanceOpen = false {
        didSet { if oldValue != teGlanceOpen { updateTEKeyLamp() } }
    }
    /// The menu-bar dot's unread answer; the widget's top lamp shows the same.
    var teUnread = false {
        didSet { if oldValue != teUnread { updateTEKeyLamp() } }
    }
    /// Unread alerts, not the update reminder: the collapsed strip marks and counts them.
    var teUnreadCount = 0 {
        didSet { if oldValue != teUnreadCount, sliverPrepared { _ = try? prepareSliver(size: sliver.frame.size) } }
    }
    private var teWindowOpen: Bool { ignitionCockpitState != .closed || teGlanceOpen }
    /// #2645: whether the Deck shows, and the one subscription it shows (nil for all of them).
    func setTEDeck(showing: Bool, subscriptionID: String?) {
        for view in [dockView] + alternateViews { view.setTEWidgetDeck(showing: showing, subscriptionID: subscriptionID) }
        // The Deck now shows the subscription of the open card: that card goes.
        guard showing, let id = cardID, id == subscriptionID, teCardAllowed?(id) == false else { return }
        if let controller = interactionController, controller.isActive { controller.dismissCard() }
        dismissCard()
    }
    private func updateTEKeyLamp() {
        for view in [dockView] + alternateViews {
            view.setTEWidgetDeckOpen(teWindowOpen)
            view.setTEWidgetUnread(teUnread)
        }
    }
    private func applyIgnitionLabel() {
        let text = ignitionCockpitState.text.value(preferences.language)
        consoleButton.toolTip = text
        consoleButton.setAccessibilityLabel(text)
    }
    /// The ignition's tooltip and accessibility label now (for checks).
    var ignitionLabelForChecks: (toolTip: String?, accessibility: String?) {
        (consoleButton.toolTip, consoleButton.accessibilityLabel())
    }
    /// D204 (G3-94): the ignition's frame on screen while it is on the widget; the cockpit does not treat a press there
    /// as an outside click.
    public var ignitionScreenFrame: CGRect? {
        guard !consoleButton.isHiddenOrHasHiddenAncestor, let window = consoleButton.window,
              consoleButton.bounds.width > 0, consoleButton.bounds.height > 0 else { return nil }
        return window.convertToScreen(consoleButton.convert(consoleButton.bounds, to: nil))
    }
    /// Spec item 1 (1.7 d): the widget panel's frame on screen while it is shown. The attached cockpit decides a press
    /// there at its release, so a ring or body carry (D244) does not close it.
    public var widgetScreenFrame: CGRect? {
        guard let panel, panel.isVisible else { return nil }
        return panel.frame
    }
    private func installIgnitionArt() {
        let side = dockView.presentedSkinForChecks?.fixedLayers.first { $0.resource.contains("recessed-guard") }?.rect.width ?? 0
        consoleButton.installArt(side > 0 ? T2IgnitionArt.shared : nil, guardSide: side)
    }
    var ignitionPoseForChecks: (pose: String, capOffset: CGFloat, pressedArt: Bool, inner: Float, track: Float) {
        ("\(consoleButton.poseForChecks)", consoleButton.capOffsetForChecks, consoleButton.capIsPressedArtForChecks, consoleButton.innerOpacityForChecks, consoleButton.trackOpacityForChecks)
    }
    func hoverIgnitionForChecks(_ value: Bool) { consoleButton.setHoveredForChecks(value) }
    func pressIgnitionForChecks(_ value: Bool) { consoleButton.setPressedForChecks(value) }
    public var cockpitEntryEnabled = true {
        didSet {
            consoleButton.isEnabled = cockpitEntryEnabled
            guard oldValue != cockpitEntryEnabled else { return }
            if let presentation = edge.presentation { publishDockHelpSurface(presentation) }
            if !cockpitEntryEnabled { consoleButton.clearHelpFocus() }
        }
    }
    public var showSettings: (() -> Void)?
    /// #2976: where the empty widget leads: the consent page while a tool waits, otherwise Settings.
    public var showConsent: (() -> Void)?
    /// Widget context menu "Reset Position"; the app host supplies it.
    public var resetPosition: (() -> Void)?
    var openCardSourceURL: (URL) -> Void = { _ = NSWorkspace.shared.open($0) }
    /// G3-28: the widget menu's Auto-Collapse item. The app writes the same stored setting
    /// as Settings' auto-collapse switch; without an app the preview applies nothing.
    public var requestAutoCollapse: ((Bool) -> Void)?
    /// Set only when the member-scoped refresh adapter is actually installed.
    public var ringRefreshAvailable = false
    public var catalogueChanged: (([SettingsSubscription]) -> Void)? { didSet { catalogueReportedEmpty = false } }
    public var displayChoicesChanged: (([SettingsDisplayChoice]) -> Void)?
    public var commitDisplayPlacement: ((String, SettingsDockEdge, Double) -> Void)?
    /// A drop away from every edge (the TE widget only): the same save, with the floating spot.
    public var commitFloatingPlacement: ((String, SettingsDockEdge, Double, SettingsDockFloating) -> Void)?
    /// Only the TE widget can rest away from every edge; Settings then offers Free float.
    public var offersFreeFloat: Bool { usesTEWidget }
    public var commitPlacement: ((SettingsDockEdge, Double) -> Void)?
    /// Current resolver facts, separate from saved intent. Replacing an observer replays once.
    /// The consumer may update context, but must not persist this recovery as a preference.
    public var onPlacementObserved: ((_ placement: DockEdgePlacement?, _ recovering: Bool) -> Void)? {
        didSet {
            lastPlacementObservation = nil
            if onPlacementObserved != nil { publishPlacementObservation(edge.presentation) }
        }
    }
    private struct PlacementObservation: Equatable {
        let placement: DockEdgePlacement?
        let recovering: Bool
    }
    private var lastPlacementObservation: PlacementObservation?
    private let appearance: Appearance?
    private let usesTEWidget: Bool
    private var attention = DockAttentionState()
    /// D466 / DOCK-3.7-05: the shared news clock; the host records the first look at an item when a card that shows it
    /// opens (master spec §3.3: not on widget reveal, not on cockpit opening). The content provider owns the ticking.
    public var newsClock: DockNewsClockStore?
    private func recordNewsLook(ids: [String]) {
        guard let newsClock else { return }
        let keys = attentionSignals.filter { ids.contains($0.id) }.compactMap { $0.reset?.newsKey }
        newsClock.look(keys, at: currentDate())
    }
    private var attentionSignals: [DockSubscriptionSignal] = []
    private var attentionWasExpanded = false
    private var locateLayer: CAShapeLayer?
    private var pendingUserReveal = false
    private var pendingRevealHighlights = true
    private var locateTask: Task<Void, Never>?
    private var locating = false
    /// G3-12: a requested Help map is drawn over the expanded widget, so the widget stays
    /// expanded while the map is visible. Releasing the hold lets the normal hide resume.
    var helpMapHold = false {
        didSet {
            guard helpMapHold != oldValue, !helpMapHold else { return }
            Task { @MainActor [weak self] in
                guard let self, !self.retired, !self.helpMapHold else { return }
                self.edge.refresh()
            }
        }
    }
    /// D56 Find Quota Gauges: while the spotlight runs the widget stays expanded, may show over a
    /// full-screen app on the current Space, and offers no hint. Releasing it lets the normal
    /// auto-collapse rules apply again.
    var spotlightHold = false {
        didSet {
            guard spotlightHold != oldValue, !retired else { return }
            for window in [panel, cardPanel, overflowPanel, detachedShadow, cardShadow] { window?.collectionBehavior = panelCollectionBehavior }
            if spotlightHold { closeHeldCardEverywhere() }
            Task { @MainActor [weak self] in
                guard let self, !self.retired else { return }
                self.edge.refresh()
            }
        }
    }
    /// Where the expanded widget is on screen now, and the whole display it is on; nil while it
    /// is collapsed, hidden or withdrawn. The hull comes from the registered outline, not the panel.
    var spotlightTarget: QuotaWidgetSpotlightTarget? { spotlightGeometry()?.target }

    /// Frame and display only (cheap, polled every tick), plus how to read the widget view's pixels.
    private struct SpotlightGeometry {
        let target: QuotaWidgetSpotlightTarget
        let view: DockInstrumentView
        /// Global screen point to the view's own coordinates.
        let toLocal: (CGPoint) -> CGPoint
    }
    private func spotlightGeometry() -> SpotlightGeometry? {
        guard permitted, !retired, !retiring, preferences.showDock, let presentation = edge.presentation,
              presentation.state == .expanded, let frame = presentation.paintedFrame,
              let placement = presentation.placement,
              !createsNativePanels || panel?.isVisible == true,
              let display = topology(of: sampleEnvironment()).display(placement.displayID) else { return nil }
        var widget = frame
        let view = edgeViews[placement.edge] ?? dockView
        let local = view.registeredMoveOutlinePath?.boundingBox ?? view.bounds
        let global: CGRect
        let toLocal: (CGPoint) -> CGPoint
        if createsNativePanels, let window = view.window, window === panel {
            global = window.convertToScreen(view.convert(local, to: nil))
            toLocal = { view.convert(window.convertFromScreen(CGRect(origin: $0, size: .zero)).origin, from: nil) }
        } else {
            // Detached checks: the view sits at the container origin, which fills the painted frame.
            let y = view.isFlipped ? view.bounds.height - local.maxY : local.minY
            global = CGRect(x: frame.minX + view.frame.minX + local.minX, y: frame.minY + view.frame.minY + y,
                            width: local.width, height: local.height)
            toLocal = { (point: CGPoint) -> CGPoint in
                let x = point.x - frame.minX - view.frame.minX
                let up = point.y - frame.minY - view.frame.minY
                return CGPoint(x: x, y: view.isFlipped ? view.bounds.height - up : up)
            }
        }
        let clipped = global.intersection(frame)
        if !clipped.isNull, !clipped.isEmpty { widget = clipped }
        return SpotlightGeometry(target: .init(widget: widget, display: display.frame, displayID: placement.displayID),
                                 view: view, toLocal: toLocal)
    }

    private struct SilhouetteKey: Equatable { let widget: CGRect, displayID: String, view: ObjectIdentifier }
    private var silhouetteCache: (key: SilhouetteKey, at: Date, value: QuotaWidgetSilhouette?)?
    /// The widget's real drawn outline (painted pixels), sampled once for the target that is presented. The
    /// result is kept briefly per geometry so a repeated call for the same target costs nothing. nil: the widget
    /// is not there, nothing (or everything) is painted; the overlay then draws a padded rounded rectangle.
    func spotlightSilhouette(for target: QuotaWidgetSpotlightTarget) -> QuotaWidgetSilhouette? {
        guard let geometry = spotlightGeometry() else { return nil }
        let key = SilhouetteKey(widget: target.widget, displayID: target.displayID, view: ObjectIdentifier(geometry.view))
        if let cached = silhouetteCache, cached.key == key, Date().timeIntervalSince(cached.at) < 2 { return cached.value }
        let view = geometry.view, toLocal = geometry.toLocal
        let value = QuotaWidgetSilhouette(frame: target.widget) { (point: CGPoint) -> Bool in view.isPainted(atLocal: toLocal(point)) }
        silhouetteCache = (key, Date(), value)
        return value
    }
    /// Presentation is allowed by the lifecycle, so a Show request can make the widget visible now.
    var canPresentForHelp: Bool { permitted && !retired && !retiring }
    public private(set) var menuNotice: DockNotice?
    /// The menu owner connects DockNoticeIndicatorView; no notification ledger is duplicated here.
    public var menuNoticeDidChange: ((DockNotice?, Bool) -> Void)?
    /// The pointer dots follow the news clock's first look (master spec §5.1): applied before every attention projection.
    private func applyNewsLooks() {
        guard let newsClock else { return }
        try? attention.acknowledgeLooked(attentionSignals, looked: { newsClock.clock.hasBeenLooked($0) }, at: currentDate())
    }
    /// A look recorded elsewhere (the cockpit page's `newsLook`): the pointer dots catch up now, not at the next refresh.
    public func newsLooksChanged() {
        guard !retired else { return }
        applyNewsLooks(); publishAttention(); edge.refresh()
    }
    private func publishAttention() {
        applyNewsLooks()
        guard let projection = try? attention.project(attentionSignals, stationBySubscription: geometry.noticeStationBySubscription,
                                                       sliverAlerts: preferences.sliverAlert, at: currentDate()) else { menuNotice = nil; menuNoticeDidChange?(nil, false); return }
        menuNotice = projection.menuNotice
        if let callback = menuNoticeDidChange {
            let first = projection.menuNotice.map { attention.firstAppearance(of: $0.key, on: .menu) } ?? false
            callback(projection.menuNotice, first)
        }
    }
    private var comparisonStatuses: [String: DockQuotaStatus] = [:]
    /// Only detached synthetic hosts may match the prototype's independent fixture level.
    @_spi(DockResourceChecks) public func setComparisonStatusForChecks(id: String, status: DockQuotaStatus) {
        guard !createsNativePanels, !retired, !id.isEmpty, status != .unknown else { return }
        comparisonStatuses = [id: status]; inputGeneration &+= 1; rebuild()
    }
    private var workingSignals: [String: DockWorkingSignal] = [:]
    private var workingDriver: DockWorkingEffects?
    /// The reading that the working effects were installed with, so the lamp and the effects follow one source (#3053).
    private var systemReduceMotion: () -> Bool = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    private var workingFrameProvider: (any EffectFrameProvider)?
    private var workingInstallationError: Error?
    public private(set) var lastWorkingEffectError: Error?
    @_spi(DockResourceChecks) public var activeWorkingEffectIDs: Set<String> { workingDriver?.activeIDs ?? [] }
    @_spi(DockResourceChecks) public var rotatingWorkingEffectIDs: Set<String> { workingDriver?.rotatingIDs ?? [] }
    /// Observe real CA installation before a detached offscreen tree is flushed.
    @_spi(DockResourceChecks) public var workingEffectsDidConfigureForChecks: (() -> Void)?
    @_spi(DockResourceChecks) public var workingEffectRotationPeriodsForChecks: [String:Double] { workingDriver?.rotationPeriods ?? [:] }
    /// G3-91: the running spin animation of each ring; a refresh keeps the same object (it is never re-added).
    @_spi(DockResourceChecks) public var workingEffectRotationAnimationsForChecks: [String: CAAnimation] { workingDriver?.rotationAnimations ?? [:] }
    /// Owner build-6 item +g: each ring's flame animation and the pose order it steps through (seamless when every
    /// neighbouring pair, including last-to-first, is a captured neighbour).
    @_spi(DockResourceChecks) public var workingEffectFrameAnimationsForChecks: [String: CAKeyframeAnimation] { workingDriver?.frameAnimations ?? [:] }
    @_spi(DockResourceChecks) public var workingEffectFramePoseOrdersForChecks: [String: [Int]] { workingDriver?.framePoseOrders ?? [:] }
    @_spi(DockResourceChecks) public var workingEffectRotationBeginTimesForChecks: [String: CFTimeInterval] { workingDriver?.rotationBeginTimes ?? [:] }
    @_spi(DockResourceChecks) public var animatingWorkingEffectIDs: Set<String> { workingDriver?.animatingIDs ?? [] }
    @_spi(DockResourceChecks) public var workingEffectCycleSeconds: [String: Double] { workingDriver?.cycleSeconds ?? [:] }
    @_spi(DockResourceChecks) public func seekWorkingEffectsForChecks(_ seconds: Double) { workingDriver?.seekForCapture(seconds) }
    private let sliverParameters: DockSliverParameters
    private let currentDate: @MainActor () -> Date
    private let readerCapabilities: CommunityReaderCapabilities
    private let createsNativePanels: Bool
    private let prepareDetachedAlternateAppearances: Bool
    private let nativeEnvironment: (@MainActor () -> DockEdgeEnvironment)?
    private let elapsedClock: (() -> TimeInterval)?
    private let edgeScheduling: (any DockEdgeScheduling)?
    private let pointerSampleSource: (() -> CGPoint?)?
    private lazy var pointerSurface = makePointerSurface()
    var pointerInputView: PulsePanelPointerSurface { pointerSurface }
    var edgePresentation: DockEdgePresentation? { edge.presentation }
    var nativePanel: NSPanel? { panel }
    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    var suppressJourneyOrderIn = false
    #endif

    /// The carry sets the closed hand (DockInstrumentView.pointerDragged); a release or cancel routed through the
    /// panel never reaches the view's pointerUp, so the panel route restores the arrow itself (#960 sampling, P3).
    /// Always present: release code calls it; only the test override is DEBUG-only.
    var restorePanelMoveCursor: () -> Void = { NSCursor.arrow.set() }

    #if DEBUG
    var detachedCardForChecks: DockCardView? { !createsNativePanels && !card.isHidden ? card : nil }
    /// Render passes run, full (resting) and carried (a press's edge-view preparation), for the carry checks.
    private(set) var fullRebuildPassesForChecks = 0, carriedRebuildPassesForChecks = 0
    /// D397: in-place replacements whose reinstall equalled the last completed pass, kept without a full pass.
    private(set) var keptReplacementsForChecks = 0
    /// G3-161: plugin ring updates that repainted only the ring (no rebuild pass).
    private(set) var ringOnlyRefreshesForChecks = 0
    var applicationForChecks: SettingsApplication? { application }
    /// G3-161: official face paints across every view this host draws into.
    var officialFacePaintsForChecks: Int {
        var seen = Set<ObjectIdentifier>()
        return ([dockView] + alternateViews + Array(edgeViews.values)).reduce(0) { total, view in
            seen.insert(ObjectIdentifier(view)).inserted ? total + view.officialPaintsForChecks : total
        }
    }
    #endif
    func refreshPresence() { displayFollower.sample(); edge.refresh() }
    var isFollowingDisplay: Bool { displayFollower.isRunning }
    private var followedDisplayID: String?
    private lazy var displayFollower = makeDisplayFollower()
    private var application: SettingsApplication?
    public var currentMenuBarPreferences: SettingsPreferences? { (retired || retiring) ? nil : application?.snapshot.preferences }
    public var menuBarPreferencesChanged: (() -> Void)?
    /// D41: the owner runs the card's local action; this host holds no consent state.
    public var cardActionRequested: ((String) -> Void)?
    /// Composition invalidates its retained provider and deadline before close returns.
    var onWillRetire: (() -> Void)?
    /// Screen-coordinate anchors exist only while the actual Dock panel is visible.
    var dockHelpSurfaceDidChange: ((DockHelpSurface?) -> Void)? {
        didSet { dockHelpSurfaceDidChange?(lastDockHelpSurface) }
    }
    private(set) var currentDockHelpInteraction: DockHelpInteraction?
    var dockHelpInteractionDidChange: ((DockHelpInteraction?) -> Void)?
    private var lastDockHelpSurface: DockHelpSurface?
    private var dockHelpInputGeneration: UInt64?
    var currentDockHelpSurface: DockHelpSurface? {
        guard let surface = lastDockHelpSurface, isCurrentDockHelpSurface(surface) else { return nil }
        return surface
    }
    var dockHelpSurfaceAwaitsPublish: Bool { lastDockHelpSurface != nil && dockHelpInputGeneration != inputGeneration }
    private var snapshot: JoinedSnapshot?, diagnostics = StoreDiagnostics()
    private var model: CommunityDockSnapshot?
    private var contentProvider: any DockContentProvider
    private var contentMenuStatusLines: [String]?
    private var contentEmptyText: String?
    #if DEBUG && MODELPLAN_E2E_JOURNEY
    private var journeyHoverID:String?
    private var journeyOwnsCardController=false
    private final class JourneyCardScheduler:DockEdgeScheduling {
        func arm(at deadline:TimeInterval,_ action:@escaping @MainActor ()->Void) {}
        func cancel() {}
    }
    /// Read the very model fed to the retained Dock; no additional producer or projection.
    public var journeySnapshot: CommunityDockSnapshot? { CommunityJourneyCI.enabled ? model : nil }
    public var journeyFeedGeneratedAt: Date? { CommunityJourneyCI.enabled ? snapshot?.personal.generatedAt.date : nil }
    public var journeyReasonRows: [[String: String]] {
        guard CommunityJourneyCI.enabled else { return [] }
        return Array((model?.presentationRows.values.map { ["reason": $0.reason, "nextStep": $0.nextStep] } ?? []).prefix(16))
    }
    private func journeyProvider(_ source: String) -> String {
        var value = source.lowercased()
        for prefix in ["native:", "codexbar:"] where value.hasPrefix(prefix) { value = String(value.dropFirst(prefix.count)) }
        switch value { case "openai": return "codex"; case "claude-code": return "claude"; default: return value }
    }
    /// Join each actual rendered AX row to its own reported account window locators.
    /// The report carries no account/subscription identifiers and never infers membership.
    public var journeyRows: [[String: Any]] {
        guard CommunityJourneyCI.enabled, let model else { return [] }
        let nodes = (dockView.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
        return Array(model.inputs.enumerated().compactMap { index, input -> [String: Any]? in
            guard let node = nodes.first(where: { $0.accessibilityIdentifier() == "dock.subscription." + input.id }) else { return nil }
            let sources = (snapshot?.personal.accounts ?? []).enumerated().compactMap { accountIndex, account -> String? in
                input.windows.contains { $0.id.hasPrefix("account.\(accountIndex).window.") } ? account.source : nil
            }
            let codex = sources.contains { ["codex", "openai"].contains($0.lowercased()) }
            var providers = Set(sources.map(journeyProvider))
            for account in snapshot?.personal.accounts ?? [] where account.subscription?.subscriptionRef == input.id {
                providers.insert(journeyProvider(account.source))
            }
            if providers.isEmpty {
                for tool in SettingsConnectionTool.allCases where input.name == tool.title {
                    providers.insert(tool.rawValue)
                }
            }
            let readout = node.accessibilityValue() as? String ?? ""
            let percent = readout.hasSuffix("%") ? Double(readout.dropLast()) : nil
            let reason = model.presentationRows[input.id]
            return ["rowIndex": index, "provider": codex || input.name == "Codex" ? "codex" : "other",
                    "providers": providers.sorted(), "dataState": String(describing: input.dataState),
                    "accountAssociated": codex, "hasSubscription": model.subscriptions.contains { $0.id == input.id },
                    "readout": readout, "remainingPercent": percent.map { $0 as Any } ?? NSNull(),
                    "reason": reason?.reason ?? "", "nextStep": reason?.nextStep ?? ""]
        }.prefix(16))
    }
    /// Fixed aggregate facts from the same CLI feed; never returns raw reader output.
    public var journeyGrokFirstFailure: [String: Any] {
        guard CommunityJourneyCI.enabled, let personal = snapshot?.personal else { return [:] }
        return ["nativeErrorObserved": personal.sources?.contains {
                    $0.source == "native:grok" && ["error", "unavailable"].contains($0.status) && $0.reason == "parse_error"
                } == true,
                "accountCount": (personal.accounts ?? []).filter { journeyProvider($0.source) == "grok" }.count,
                "connectionCount": (personal.connections ?? []).filter { journeyProvider($0.id) == "grok" }.count]
    }
    /// Read the age label mounted by the actual card factory, including absence as an empty string.
    public var journeyCardAge: String? {
        guard CommunityJourneyCI.enabled, !card.isHidden else { return nil }
        func find(_ view: NSView) -> NSTextField? {
            if let field = view as? NSTextField, field.accessibilityIdentifier() == "dock.card.text.source" { return field }
            return view.subviews.lazy.compactMap(find).first
        }
        return find(card)?.stringValue ?? ""
    }
    public func journeyDismissCard() {
        guard CommunityJourneyCI.enabled else { return }
        card.onDismiss?()
    }
    /// Drive the real hover reducer and host presentation callback, never the row activation route.
    public func journeyOpenCard(at index: Int) -> Bool {
        guard CommunityJourneyCI.enabled,permitted,!retired,!rendering,preferences.showDock,
              let model,model.inputs.indices.contains(index),
              journeyRows.contains(where:{$0["rowIndex"] as? Int == index}) else{return false}
        let id=model.inputs[index].id
        if interactionController == nil {
            // The legacy journey host has no app interaction owner. Supply explicit
            // synthetic hover input, like the card-content harness, to the same reducer.
            let controller=DockInteractionController(clock:{0},scheduler:JourneyCardScheduler()) { [weak self] in
                guard let self,let model=self.model else{return .init(catalogue:[],preferences:.init(),targets:[],active:false)}
                let content=self.journeyHoverID.flatMap{try? self.cardContent(for:$0)}
                let contents=content.map{[$0.subscriptionID:$0]} ?? [:]
                return .init(catalogue:model.inputs.map(\.id),preferences:.init(),targets:[],hoveredID:self.journeyHoverID,
                    insideShared:true,parentExpanded:true,active:self.permitted && !self.retired && !self.rendering && self.preferences.showDock,contents:contents)
            }
            installInteraction(controller);journeyOwnsCardController=true;controller.start()
        }
        guard let controller=interactionController,controller.isRunning else{return false}
        if journeyOwnsCardController {
            journeyHoverID=nil;controller.refresh();journeyHoverID=id;controller.refresh()
        } else {
            guard let events=interactionView.nozzleEventDelegate else{return false}
            events.hoverNozzle(nil);events.hoverNozzle(id)
        }
        guard controller.advanceJourneyHoverDwell(for:id) else{return false}
        return !card.isHidden && cardID == id
    }
    /// The user's route from an open card to Settings: the card's enter button where the card has
    /// one, otherwise (production, D37) the widget menu's Settings… item.
    public func journeyPressCardEnter() -> Bool {
        guard CommunityJourneyCI.enabled, !card.isHidden else { return false }
        func find(_ view: NSView) -> NSButton? {
            if let button = view as? NSButton, button.accessibilityIdentifier() == "dock.card.enter" { return button }
            return view.subviews.lazy.compactMap(find).first
        }
        if let button = find(card) {
            guard button.isEnabled else { return false }
            button.performClick(nil)
            return true
        }
        let title = EngineRowsText.settings.value(preferences.language)
        guard let item = menu().items.first(where: { $0.title == title }), item.isEnabled,
              let action = item.action, let target = item.target as? NSObject else { return false }
        _ = target.perform(action, with: item)
        return true
    }
    #endif
    /// The Quota Gauges settings this host applies live from the committed preferences:
    /// `apply(_:)` repaints from them and re-binds the panels, so none needs a relaunch.
    public static let consumedSettingKeys: Set<SettingKey> = [.magnification, .showPercentages, .sliverAlert, .fullscreen, .redBelow, .yellowBelow]
    private var preferences = SettingsPreferences()
    private var panelCollectionBehavior: NSWindow.CollectionBehavior {
        preferences.showOverFullscreen || spotlightHold ? [.canJoinAllSpaces, .fullScreenAuxiliary] : [.canJoinAllSpaces]
    }
    private var effectiveYellowBelow: Double { Double(application?.effective.yellowBelow ?? QuotaColour.defaultYellow) }
    private var effectiveRedBelow: Double { Double(application?.effective.redBelow ?? SettingsPreferences().redBelow) }
    private var memberSafePreferences: SettingsPreferences {
        preferences.withoutUnstableMemberChoices(model?.subscriptions ?? [])
    }
    private var catalogueKey = ""
    /// WP-17: whether the settings catalogue was last told "no subscriptions". Re-sending [] reapplied the settings
    /// and redrew every official face once more per withdrawal, with nothing to retire.
    private(set) var catalogueReportedEmpty = false
    #if DEBUG
    /// WP-17: official faces drawn (selected edge and alternates), for checks.
    var officialFacesForChecks = 0
    var preparedEdgesForChecks: Set<DockEdge> { Set(edgeViews.keys) }
    var catalogueReportsForChecks = 0
    /// The subscription IDs of every completed rebuild pass, in order (what each painted face showed).
    var paintedSubscriptionIDsForChecks: [[String]] = []
    #endif
    private func reportCatalogue(_ subscriptions: [SettingsSubscription]) {
        #if DEBUG
        catalogueReportsForChecks += 1
        #endif
        // Only a report someone received counts: a binding installed later still gets its first [] on a withdrawal.
        catalogueReportedEmpty = subscriptions.isEmpty && catalogueChanged != nil
        catalogueChanged?(subscriptions)
    }
    private var geometry = StaticDockGeometry(hoverRects: [])
    /// Internal-only registration read used by synthetic offscreen evidence.
    @_spi(DockResourceChecks) public var registeredConsoleButtonForChecks: CGRect? { geometry.consoleButton }
    /// Synthetic offscreen captures may select a deterministic backing scale.
    @_spi(DockResourceChecks) public var captureBackingScaleForChecks: Int?
    private var permitted = false, retired = false, retiring = false, rendering = false
    private weak var trackedDockMenu: NSMenu?
    /// D376: the last menu built for one plugin ring; never kept as the widget's plain menu.
    private weak var ringSpecificMenu: NSMenu?
    private var dockMenuGeneration: UInt64 = 0
    private var menuOpen: Bool { trackedDockMenu != nil }
    /// MENU-12: an actually open menu protects the widget; the flag is also cleared by AppKit's own
    /// end-of-tracking notice, so a missed close callback never keeps the widget from collapsing.
    var menuOpenForChecks: Bool { menuOpen }
    private var menuEndObserver: NSObjectProtocol?
    private var lifecycleSuspended = false
    private var sliverPrepared = false
    private var preparedSliverGeometrySize: CGSize?
    private var rebuildPending = false
    /// A non-privacy content withdrawal arrived while the widget was pressed; it is applied after the press.
    private var withdrawHeldForPress = false
    /// The content this rebuild applies arrived during a press or carry: a reset in it lands at once, without the fill (#2392).
    private var changedWhilePressed = false
    /// D397: what a completed resting pass drew. Two passes with equal keys draw the same face.
    private struct PassKey: Equatable {
        var rows: [DockInstrumentReading]
        /// A reset can be confirmed while the shown numbers stay the same (the display had already moved on).
        let refills: [String: TEWidgetRefillFact]
        let catalogue: String
        let menuStatusLines: [String]?, emptyText: String?
        let notices: [String: DockNotice]
        let display: DockDisplayArea?
        let backingScale: Int
        let preferences: Data?
        let returnTimes: [String: TEWidgetReturnTime]
        /// A peak can start, end or arrive while the readings stay the same.
        let peakIDs: Set<String>
        let surface: Data?
    }
    /// The subscriptions in a confirmed peak with a known end at `time`: their bars are hatched.
    private static func tePeakIDs(_ rows: [String: DockContentRow], at time: Date) -> Set<String> {
        Set(rows.compactMap { (id, row) -> String? in
            row.peaks.contains { !$0.tentative && $0.from <= time && ($0.to.map { time < $0 } ?? false) } ? id : nil
        })
    }
    private static let passKeyEncoder: JSONEncoder = { let e = JSONEncoder(); e.outputFormatting = .sortedKeys; return e }()
    /// The last completed resting pass; nil once its face is retired or it fell back.
    private var lastPassKey: PassKey?
    /// D397: set by an in-place replacement's clear (G3-161 `retainingFace`), consumed by the next resting pass.
    private var replacementRetained = false
    /// The placement the last drop committed, kept as the host's own until a Settings snapshot carries it.
    private var heldDrop: HeldDockDrop?
    /// T4: mouse-down monitors installed while a card is shown, and a press seen by them for the sample it starts.
    private var outsidePressMonitors: [Any] = []
    private var pressObservedSinceSample = false
    private var inputGeneration: UInt64 = 0, cardGeneration: UInt64 = 0
    private var panel: NSPanel?, cardPanel: NSPanel?
    private var lastDisplayChoices: [SettingsDisplayChoice] = []
    private var edgeGeometries: [DockEdge: StaticDockGeometry] = [:]
    private var edgeViews: [DockEdge: DockInstrumentView] = [:]
    private let alternateViews = [DockInstrumentView(frame: .zero), DockInstrumentView(frame: .zero), DockInstrumentView(frame: .zero)]
    func ownsDockMenu(_ menu: NSMenu) -> Bool {
        if menu.delegate === self { return true }
        return (menu.delegate as? DockSliverMenu)?.owner === self
    }
    private var appearanceDisplay: DockDisplayArea?
    private var cardID: String?
    private var hoverSafeArea = DockHoverSafeArea()
    private var cardPresentedRevision: UInt64?, cardPresentedGeneration: UInt64?
    private var fallbackCardLeaveTask: Task<Void, Never>?
    private var interactionController: DockInteractionController?
    var interactionBindingInstalled: Bool { interactionController != nil }
    var interactionControllerRunning: Bool { interactionController?.isRunning ?? false }
    /// Read-only access for driving the existing controller with an injected clock.
    var interactionControllerForChecks: DockInteractionController? { interactionController }
    private var interactionEvents: [DockNozzleEvents] = []
    private var interactionHoverRevision: UInt64 = 0
    private var interactionHoveredID: String?
    private var interactionPreviewOrder: [String]?
    private var interactionOriginalActions: [(DockInstrumentView, ((DockInstrumentAction) -> Void)?, Bool)] = []
    private let overflowTray = DockOverflowTrayView(frame: .zero)
    var detachedOverflowForChecks: DockOverflowTrayView? { createsNativePanels ? nil : overflowTray }
    private let overflowScroll = NSScrollView(frame: .zero)
    private var overflowPanel: NSPanel?
    private var interactionView: DockInstrumentView {
        let orientation = edge.presentation?.placement?.edge ?? nativeEdge(preferences.dockEdge)
        return edgeViews[orientation] ?? dockView
    }

    private var cardHasKeyboardFocus: Bool {
        guard permitted, !retired, !card.isHidden, let id = cardID,
              let revision = cardPresentedRevision, let generation = cardPresentedGeneration,
              let panel = cardPanel, panel.isVisible, let focus = panel.firstResponder as? NSView else { return false }
        let control = focus as? NSControl
        let current = generation == inputGeneration && revision == application?.snapshot.revision &&
            model?.inputs.contains(where: { $0.id == id }) == true &&
            (try? memberSafePreferences.presentedSubscriptionIDs(model?.inputs.map(\.id) ?? []))?.contains(id) == true
        return DockCardFocus.protectsCard(isKeyWindow: panel.isKeyWindow,
            isDescendant: focus !== card && focus.isDescendant(of: card),
            isFocusableControl: control?.isEnabled == true && focus.acceptsFirstResponder, isCurrent: current)
    }
    @objc private func cardKeyStateChanged(_ notification: Notification) { refreshCardFocusSoon() }
    private func refreshCardFocusSoon() {
        Task { @MainActor [weak self] in
            await Task.yield()
            guard let self, self.permitted, !self.retired else { return }
            self.edge.refresh(); self.interactionController?.refresh()
        }
    }

    /// Row tracking geometry is authoritative when painted hover regions drift during a rebuild.
    static func cardPointerEvidence(sampled: Bool?, pointer: CGPoint?, trackedRow: CGRect?) -> Bool? {
        guard let pointer, pointer.x.isFinite, pointer.y.isFinite else { return nil }
        if let trackedRow, !trackedRow.isEmpty, trackedRow.contains(pointer) { return true }
        return sampled
    }

    /// Catalogue keys and preferences come from the accepted content transaction.
    /// bindingRevision is the host's input generation; card revisions remain the
    /// canonical Settings revision used by their action-validation boundary.
    public func interactionEnvironment() -> DockInteractionEnvironment {
        let env = environment(), place = edge.presentation?.placement
        let orientation = place?.edge ?? nativeEdge(preferences.dockEdge)
        let view = interactionView
        let catalogue = model?.inputs.map(\.id) ?? []
        // macrevb-1096-8: plugin rings are hovered and focused like any ring but are not in the subscription order.
        let orderCatalogue = model?.inputs.filter { $0.pluginRing == nil }.map(\.id) ?? []
        let expanded = edge.presentation?.state == .expanded
        let active = permitted && !retired && !rendering && preferences.showDock &&
            view.interactionProjectionAvailable && model != nil
        var inside: Bool?
        var hover = interactionHoveredID
        if let place, let pointer = env.pointer,
           let display = env.displays.first(where: { $0.id == place.displayID }) {
            // G3-120 (Pulse pointerMoved): the ring under the pointer is read from the same sample that
            // decides leaving. A widget that opens under a resting pointer has no tracking event to report
            // the ring, and a missed exit must not leave a stale ring holding the card. With a window the
            // sample is authoritative; a detached synthetic host falls back to its reported hover while
            // the pointer is on the widget.
            if expanded, let local = Self.interactionLocal(pointer, view: view, frame: place.frame) {
                let sampled = view.ringUnitID(atLocal: local).flatMap { catalogue.contains($0) ? $0 : nil }
                hover = sampled ?? (view.window == nil && place.frame.contains(pointer) ? interactionHoveredID : nil)
            }
            var painted = place.globalHoverRects, wake = place.wakeFrame
            var outerEdge = DockEdgeGeometry.canWake(at: pointer, placement: place, displays: env.displays)
            // G3-120: an open card is held by its own ring, the card and the band between them, not by
            // the whole widget body (which held it open for as long as the pointer rested anywhere on it).
            if let open = cardID, !card.isHidden, let ringLocal = view.interactionAnchor(open),
               let ring = Self.interactionGlobal(ringLocal.union(view.cardRingAnchor(open) ?? ringLocal),
                                                 view: view, frame: place.frame, expanded: expanded) {
                let bridge = env.cardFrame.map { ring.union($0) } ?? ring
                painted = usesTEWidget ? [bridge, place.frame] : [bridge]
                wake = .null; outerEdge = false
            }
            if overflowPanel?.isVisible == true, let frame = overflowPanel?.frame { painted.append(frame) }
            let region = DockPresenceArea(painted: painted, wake: wake, card: env.cardFrame,
                display: display.usableFrame, edge: orientation, outerEdge: outerEdge)
                .region(at: pointer, policy: visibilityPolicy)
            switch region { case .inside, .wake: inside = true; case .outside: inside = false; default: inside = nil }
            var trackedFrame: CGRect?
            let holdsCard = !usesTEWidget || cardID == nil || hover == cardID
            if holdsCard, let id = hover, let anchor = view.interactionAnchor(id) {
                trackedFrame = Self.interactionGlobal(anchor, view: view, frame: place.frame, expanded: expanded)
            }
            inside = Self.cardPointerEvidence(sampled: inside, pointer: pointer, trackedRow: trackedFrame)
            // A ring under the pointer holds (the card switches to it); a held press is never an outside press.
            // A carry closes the card instead (`carrying`, G3-114).
            if (hover != nil && holdsCard) || edge.isBackgroundPressed || interactionController?.hasCapture == true { inside = true }
        }
        // T4: a press that the 150 ms sample would miss (pressed and released between two samples) is reported by
        // the mouse-down monitors for the sample it triggers.
        let pressedOutside = (env.presence.mouseButtonDown || pressObservedSinceSample) && inside == false
        let focusedID = view.keyboardTargetID.flatMap { catalogue.contains($0) ? $0 : nil }
        if cardHasKeyboardFocus || focusedID != nil { inside = true }
        let safePreferences = memberSafePreferences
        let visible = Set((try? safePreferences.presentedSubscriptionIDs(catalogue)) ?? [])
        var contents: [String: DockCardContent] = [:]
        for id in catalogue where visible.contains(id) { contents[id] = interactionCardContent(id) }
        let value = DockInteractionEnvironment(catalogue: catalogue, preferences: safePreferences.subscriptions,
            targets: view.interactionTargets(edge: orientation), overflowIDs: view.interactionOverflowIDs,
            bindingRevision: inputGeneration, hoverEventRevision: interactionHoverRevision, hoveredID: focusedID ?? hover, insideShared: inside,
            parentOwnsHide: true, parentExpanded: expanded && active, menuActuallyOpen: menuOpen,
            active: active, reducedMotion: application?.effective.reduceMotion ?? true, edge: orientation, contents: contents)
        var result = value; result.pressedOutside = pressedOutside && !(cardHasKeyboardFocus || focusedID != nil)
        result.orderCatalogue = orderCatalogue
        if usesTEWidget {
            hoverSafeArea.sample(env.pointer)
            if focusedID == nil {
                // #2608: heading for the open card across another cell waits longer before switching.
                let towardsCard = env.cardFrame.map { hoverSafeArea.protects(card: $0) } == true
                result.hoverDelay = cardID == nil ? DockWidgetSpec.hoverOpen
                    : towardsCard ? DockWidgetSpec.triangleMax : DockWidgetSpec.hoverSwitch
            }
            result.leaveDelay = 0.25
        }
        // G3-114 (Pulse `.onChange(of: placement.isDragging)` deselects): a carry, ring or body, closes the card.
        result.carrying = edge.isCarrying
        return result
    }

    /// View-local point for a global pointer: through the window, or through the placement frame for a
    /// detached synthetic host whose view has the placement's size.
    static func interactionLocal(_ pointer: CGPoint, view: NSView, frame: CGRect) -> CGPoint? {
        if let window = view.window { return view.convert(window.convertPoint(fromScreen: pointer), from: nil) }
        guard view.bounds.size == frame.size else { return nil }
        return CGPoint(x: pointer.x - frame.minX + view.bounds.minX, y: frame.maxY - pointer.y + view.bounds.minY)
    }
    static func interactionGlobal(_ local: CGRect, view: NSView, frame: CGRect, expanded: Bool) -> CGRect? {
        if let window = view.window { return window.convertToScreen(view.convert(local, to: nil)) }
        // Detached synthetic hosts use the same registered local geometry.
        guard expanded, view.bounds.size == frame.size else { return nil }
        return CGRect(x: frame.minX + local.minX - view.bounds.minX, y: frame.maxY - local.maxY + view.bounds.minY,
                      width: local.width, height: local.height)
    }

    private func updateNozzleMagnification() {
        let displayed = interactionView
        let views = [dockView] + alternateViews
        // R64 D-2: poses ease over 0.12 s unless Reduce Motion is on (then magnification is off too).
        for view in views { view.animatesPoses = application?.effective.reduceMotion == false }
        for view in views where view !== displayed { view.setNozzlePoses([:]) }
        guard !usesTEWidget, permitted, !retired, edge.presentation?.state == .expanded, !edge.isBackgroundPressed,
              interactionController?.presentation?.reorder == nil, preferences.magnification != .none,
              application?.effective.reduceMotion == false, let id = interactionHoveredID,
              let hovered = displayed.interactionAnchor(id) else { displayed.setNozzlePoses([:]); return }
        let stations = presentationGeometry.hoverStations
        let horizontal = edge.presentation?.placement?.edge.isHorizontal == true
        let diameter = preferences.size.nozzleDiameter
        var along = horizontal ? hovered.midX : hovered.midY
        if let window = displayed.window, let pointer = environment().pointer {
            let local = displayed.convert(window.convertPoint(fromScreen: pointer), from: nil)
            along = horizontal ? local.x : local.y
        }
        var poses = [String: DockNozzlePose]()
        for (member, station) in stations {
            let scale: CGFloat
            let offset: CGPoint
            switch preferences.magnification {
            case .none: continue
            case .subtle:
                // G3-74 (owner, deviation from DOCK-3.8-01a): the hovered ring grows concentrically,
                // the hovered ring alone grows 1.15x about its own centre with no travel; the label stays put.
                guard member == id else { continue }
                scale = 1.15
                offset = .zero
            case .strong:
                guard station.pitch > 0, let anchor = displayed.interactionAnchor(member) else { continue }
                let centre = horizontal ? anchor.midX : anchor.midY
                let influence = max(0, 1 - abs(along - centre) / (1.6 * station.pitch))
                guard influence > 0 else { continue }
                scale = (1000 * (1 + 0.5 * influence * influence * (3 - 2 * influence))).rounded() / 1000
                let shift = (scale - 1) * (diameter / 2 + 4)
                offset = CGPoint(x: station.inward.dx * shift, y: station.inward.dy * shift)
            }
            poses[member] = .init(scale: scale, offset: offset)
        }
        displayed.setNozzlePoses(poses)
    }

    /// G3-98: a failed or never-started refresh releases the hidden number (a landed result does it in the view).
    func resolveRefreshReadout(_ id: String) { interactionView.resolveRefreshReadout(id) }

    @discardableResult func sweepRefresh(_ id: String) -> Bool {
        guard permitted, !retired, preferences.showDock,
              model?.inputs.contains(where: { $0.id == id }) == true else { return false }
        return interactionView.playRefreshSweep(id, reduceMotion: application?.effective.reduceMotion ?? true)
    }

    public func installInteraction(_ controller: DockInteractionController) {
        guard !retired, interactionController !== controller else { return }
        if let previous = interactionController { uninstallInteraction(previous) }
        interactionController = controller
        controller.onOrderAnnouncement = { [weak self] id, position, count in
            guard let self, let item = self.model?.inputs.first(where: { $0.id == id }) else { return }
            let name = self.memberSafePreferences.applying(to: item).alias ?? item.name
            let message = self.preferences.language == .english
                ? "\(name), position \(position + 1) of \(count)"
                : "\(name)，第 \(position + 1) 项，共 \(count) 项"
            let view = self.interactionView
            view.setAccessibilityValue(message)
            if self.createsNativePanels {
                NSAccessibility.post(element: view, notification: .announcementRequested,
                    userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
            }
        }
        #if DEBUG && MODELPLAN_E2E_JOURNEY
        journeyOwnsCardController=false;journeyHoverID=nil
        #endif
        controller.onPresent = { [weak self, weak controller] value in
            guard let self, let controller, self.interactionController === controller, !self.retired else { return }
            self.renderInteraction(value)
        }
        for view in [dockView] + alternateViews {
            interactionOriginalActions.append((view, view.onAction, view.keyboardNavigationEnabled))
            let events = DockNozzleEvents(controller: controller, edge: { [weak self] in
                guard let self else { return .right }
                return self.edge.presentation?.placement?.edge ?? self.nativeEdge(self.preferences.dockEdge)
            })
            events.onHover = { [weak self, weak view] id in
                guard let self, let view, self.interactionView === view else { return }
                self.interactionHoverRevision &+= 1
                self.interactionHoveredID = id
                self.updateNozzleMagnification()
            }
            events.insideMainDrop = { [weak self, weak view] point in
                guard let self, let view, self.interactionView === view, let window = view.window,
                      self.interactionEnvironment().active else { return false }
                return view.isPainted(atLocal: view.convert(window.convertPoint(fromScreen: point), from: nil))
            }
            interactionEvents.append(events)
        }
        overflowTray.onClick = { [weak controller] id in controller?.click(id) }
        overflowTray.onHover = { [weak self, weak controller] id in
            self?.interactionHoverRevision &+= 1
            self?.interactionHoveredID = id; controller?.refresh()
        }
        overflowTray.onOptionMove = { [weak controller] id, delta in controller?.moveByKeyboard(id: id, delta: delta) }
        overflowTray.permitsAction = { [weak self] id, source in
            guard let self, self.interactionEnvironment().overflowIDs.contains(id) else { return false }
            return self.acceptsInstrumentAction(from: self.interactionView, source: source)
        }
        // The consumer owns start/stop and onOrderRequest. Installing the port
        // never starts a timer, commits preferences or replaces that callback.
        bindInteractionInput()
    }

    private func bindInteractionInput() {
        guard interactionController != nil else { return }
        let active = interactionEnvironment().active
        for (index, original) in interactionOriginalActions.enumerated() where index < interactionEvents.count {
            let (view, action, keyboard) = original
            let events = interactionEvents[index]
            if active && view.interactionProjectionAvailable {
                events.install(on: view); view.keyboardNavigationEnabled = true
            } else if view.nozzleEventDelegate === events {
                view.nozzleEventDelegate = nil; view.onAction = action; view.keyboardNavigationEnabled = keyboard
            }
        }
    }

    public func uninstallInteraction(_ controller: DockInteractionController) {
        guard interactionController === controller else { return }
        controller.onPresent = nil
        controller.onOrderAnnouncement = nil
        for (index, original) in interactionOriginalActions.enumerated() {
            let (view, action, keyboard) = original
            if index < interactionEvents.count, view.nozzleEventDelegate === interactionEvents[index] {
                view.nozzleEventDelegate = nil; view.onAction = action; view.keyboardNavigationEnabled = keyboard
            }
        }
        interactionEvents.forEach { $0.cancelNozzle() }
        interactionEvents = []; interactionOriginalActions = []
        interactionController = nil; interactionHoveredID = nil; interactionPreviewOrder = nil
        #if DEBUG && MODELPLAN_E2E_JOURNEY
        journeyOwnsCardController=false;journeyHoverID=nil
        #endif
        dismissCard(); overflowTray.dispose(); overflowPanel?.orderOut(nil)
        if !retired { rebuild() }
    }

    private func renderInteraction(_ value: DockInteractionPresentation) {
        defer { publishDockHelpInteraction() }
        guard permitted, !retired else { dismissCard(); overflowPanel?.orderOut(nil); return }
        let preview = value.reorder?.order
        if preview != interactionPreviewOrder { interactionPreviewOrder = preview; rebuild() }
        updateNozzleMagnification()
        if let id = value.card.subscriptionID, let content = value.content {
            showCard(id, supplied: content)
        } else if let cardID, cardID != Self.emptyCardID {
            if usesTEWidget, value.closedOnPointerLeave {
                closeTECardDrawer()
            } else if cardDrawerClose == nil {
                dismissCard()
            }
        }
        guard !value.overflowIDs.isEmpty, let model else {
            // Retire the rows, keeping their host bindings for the next open.
            try? overflowTray.apply([])
            overflowPanel?.orderOut(nil)
            return
        }
        let rows = Dictionary(uniqueKeysWithValues: model.inputs.map { ($0.id, $0) })
        let entries = value.overflowIDs.compactMap { id -> DockOverflowEntry? in
            guard let input = rows[id], let reading = try? DockInstrumentProjection.evaluate(memberSafePreferences.applying(to: input), now: currentDate(), redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow) else { return nil }
            let help = preferences.language == .english ? "Use Option-arrow keys to reorder this subscription." : "使用 ⌥ 方向键调整此订阅的顺序。"
            return DockOverflowEntry(id: id, label: reading.alias ?? reading.name, value: reading.readout, dragHelp: help)
        }
        do { try overflowTray.apply(entries) } catch { overflowPanel?.orderOut(nil); return }
        overflowTray.edge = nativeEdge(preferences.dockEdge); overflowTray.keyboardNavigationEnabled = true
        guard createsNativePanels, let anchor = panel?.frame,
              let screen = topology(of: sampleEnvironment()).display(edge.presentation?.placement?.displayID) else { return }
        if overflowPanel == nil { overflowPanel = makePanel() }
        guard let overflowPanel else { return }
        let safe = screen.visibleFrame
        let size = CGSize(width: min(200, safe.width), height: min(max(40, overflowTray.frame.height), safe.height))
        overflowScroll.frame = CGRect(origin: .zero, size: size); overflowScroll.documentView = overflowTray
        overflowScroll.hasVerticalScroller = true; overflowScroll.drawsBackground = true
        overflowScroll.appearance = NSAppearance(named: (application?.effective.darkAppearance ?? true) ? .darkAqua : .aqua)
        let x = preferences.dockEdge == .left ? anchor.maxX + 12 : anchor.minX - size.width - 12
        let y = preferences.dockEdge == .bottom ? anchor.maxY + 12 : preferences.dockEdge == .top ? anchor.minY - size.height - 12 : anchor.midY - size.height / 2
        overflowPanel.contentView = overflowScroll
        overflowPanel.setFrame(CGRect(x: max(safe.minX, min(x, safe.maxX - size.width)),
            y: max(safe.minY, min(y, safe.maxY - size.height)), width: size.width, height: size.height), display: true)
        overflowPanel.orderFrontRegardless()
    }
    /// G3-31 / G3-05 (R64 D-3, D-4): the accepted r7 card, from the official visuals package
    /// (QuotaWidgetCardGeometry measurements, QuotaWidgetCardMaterial values); no new art.
    static var prototypeCardStyle: DockCardStyle {
        typealias M = QuotaWidgetCardMaterial
        func colour(_ c: M.RGBA) -> NSColor { NSColor(srgbRed: c.red, green: c.green, blue: c.blue, alpha: c.alpha) }
        var style = DockCardStyle()
        style.width = QuotaWidgetCardGeometry.plateWidth
        style.padding = QuotaWidgetCardGeometry.plateHorizontalPadding
        style.verticalPadding = QuotaWidgetCardGeometry.plateVerticalPadding
        style.plateRadius = QuotaWidgetCardGeometry.plateRadius
        style.brandSize = QuotaWidgetCardGeometry.headingIconSize
        style.brandMarkSize = cardMarkSize
        style.headerGap = QuotaWidgetCardGeometry.headingGap
        style.headerBottomGap = QuotaWidgetCardGeometry.headingBottomGap
        style.headerMinimumHeight = QuotaWidgetCardGeometry.headingMinimumHeight; style.labelLift = QuotaWidgetCardGeometry.rowLabelLift
        style.windowRadius = QuotaWidgetCardGeometry.lcdRadius
        let rowMargin = QuotaWidgetCardGeometry.rowVerticalMargin
        style.windowPadding = NSEdgeInsets(top: QuotaWidgetCardGeometry.lcdVerticalPadding + rowMargin, left: QuotaWidgetCardGeometry.lcdHorizontalPadding,
                                           bottom: QuotaWidgetCardGeometry.lcdVerticalPadding + rowMargin, right: QuotaWidgetCardGeometry.lcdHorizontalPadding)
        style.rowGap = rowMargin; style.rowOutset = QuotaWidgetCardGeometry.rowOutset
        style.readoutBottomGap = QuotaWidgetCardGeometry.readoutBottomGap
        style.columns = QuotaWidgetCardGeometry.rowFixedColumns
        style.columnGap = QuotaWidgetCardGeometry.rowColumnGap
        style.rowMinimumHeight = QuotaWidgetCardGeometry.rowMinimumHeight
        style.barSize = CGSize(width: QuotaWidgetCardGeometry.rowFixedColumns[1], height: QuotaWidgetCardGeometry.barHeight)
        style.barGap = QuotaWidgetCardGeometry.barSegmentGap
        style.nameFontSize = M.nameFontSize; style.smallFontSize = M.smallFontSize; style.readoutSize = M.valueFontSize
        style.background = colour(M.plate); style.seam = colour(M.seam); style.rowHighlight = colour(M.rowHighlight)
        style.window = colour(M.window); style.windowSeam = colour(M.windowSeam)
        style.ink = colour(M.ink); style.muted = colour(M.muted); style.track = colour(M.ghost)
        style.quota = [.normal: colour(M.normal), .warning: colour(M.warning), .critical: colour(M.critical), .unknown: colour(M.muted)]
        style.notice = colour(M.notice)
        style.readoutFont = cardReadoutFont(size: M.valueFontSize); style.readoutSmallFont = cardReadoutFont(size: M.smallFontSize)
        return style
    }
    /// The bundled LCD face (JetBrains Mono, the dock readout font); nil falls back to the system mono.
    private static var cardFonts: [CGFloat: NSFont] = [:]
    private static func cardReadoutFont(size: CGFloat) -> NSFont? {
        if let font = cardFonts[size] { return font }
        guard let store = cardResourceStore(zaiMarkEnabled: false),
              let font = try? store.font(QuotaWidgetCardMaterial.readoutFontResource, size: size) else { return nil }
        // AppKit text cannot draw an unregistered graphics font: Latin and digits come out blank while
        // CJK falls back. Register the verified file for this process, then ask AppKit for it by name.
        // On macOS 15 a graphics-font registration resolves the name but still draws nothing.
        if let url = try? store.checkedURL(QuotaWidgetCardMaterial.readoutFontResource) {
            _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
        guard let value = NSFont(name: CTFontCopyPostScriptName(font) as String, size: size) else { return nil }
        cardFonts[size] = value
        return value
    }
    static var hasTEFont: Bool { teFontName != nil }
    private static let teFontName: String? = {
        let key = "font-dm-sans"
        guard let store = cardResourceStore(zaiMarkEnabled: false), let url = try? store.checkedURL(key),
              let font = try? store.font(key, size: 11) else { return nil }
        _ = CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        return CTFontCopyPostScriptName(font) as String
    }()
    private static var teFonts: [Int: [CGFloat: NSFont]] = [:]
    static func teWidgetFont(_ size: CGFloat, _ weight: NSFont.Weight) -> NSFont {
        let value = weight == .bold ? 700 : weight == .semibold ? 600 : 500
        if let cached = teFonts[value]?[size] { return cached }
        guard let name = teFontName, let font = NSFont(name: name, size: size) else {
            return .systemFont(ofSize: size, weight: weight)
        }
        let variation = NSFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String)
        let descriptor = font.fontDescriptor.addingAttributes([variation: [NSNumber(value: 0x77676874): NSNumber(value: value)]])
        let face = NSFont(descriptor: descriptor, size: size) ?? font
        teFonts[value, default: [:]][size] = face
        return face
    }
    static let teWidgetTopMark: NSImage? = {
        guard let data = try? T2BundledArtwork.data("te-widget-mark"),
              let mask = NSBitmapImageRep(data: data)?.cgImage,
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: mask.width, height: mask.height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: colorSpace,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: mask.width, height: mask.height)
        context.clear(bounds)
        context.draw(mask, in: bounds)
        context.setBlendMode(.sourceIn)
        context.setFillColor(DockInstrumentView.teWidgetLegendInk.cgColor)
        context.fill(bounds)
        guard let image = context.makeImage() else { return nil }
        return NSImage(cgImage: image, size: bounds.size)
    }()

    private static let teCardRadius: CGFloat = 12
    private static func teWidgetIsDark(_ appearance: SettingsTheme, in view: DockInstrumentView) -> Bool {
        TEAppearanceRule.isDark(appearance, systemIsDark: TEAppearanceRule.systemIsDark(view.effectiveAppearance))
    }
    private static var cardStores: [Bool: DockArtworkStore] = [:]
    static func cardResourceStore(zaiMarkEnabled: Bool) -> DockArtworkStore? {
        if let store = cardStores[zaiMarkEnabled] { return store }
        guard let data = try? DockThirdPartyResources.manifestData(zaiMarkEnabled: zaiMarkEnabled),
              let manifest = try? JSONDecoder().decode(DockResourceManifest.self, from: data),
              let root = try? DockThirdPartyResources.rootURL(),
              let store = try? DockArtworkStore(root: root, manifest: manifest) else { return nil }
        cardStores[zaiMarkEnabled] = store
        return store
    }
    /// The card header's vendor mark: the same checked mark the ring shows (no new art).
    private func cardBrandImage(_ id: String) -> NSImage? {
        // macrevb-1096-6: a plugin card's header shows the plugin's line mark, the one its ring shows.
        if isPluginCard(id) { return Self.pluginCardMark }
        let view = interactionView
        guard let reading = view.presentedReadingsForChecks[id] else { return nil }
        if usesTEWidget, let key = reading.vendorResourceKey,
           let mark = Self.teVendorMark(key, zaiMarkEnabled: view.zaiMarkEnabled) { return mark }
        // macrev2-1348-2 (b8-owner-11): the card shows what the ring shows: the vendor's white mark, else the same white
        // monogram (DockVendorFallback) in the standard mark box, never an empty slot.
        if let key = reading.vendorResourceKey,
           let resource = view.presentedSkinForChecks?.stations.first(where: { $0.subscriptionID == id })?.glyphs[key],
           let mark = Self.cardMark(resource, zaiMarkEnabled: view.zaiMarkEnabled) { return mark }
        return Self.cardMonogram(reading.name)
    }
    /// The ring's fallback monogram (DockVendorFallback.mark) drawn white in the card's square mark box.
    static func cardMonogram(_ name: String) -> NSImage {
        let side = cardMarkSize, text = DockVendorFallback.mark(name) as NSString
        let image = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            var size = side
            func attributes() -> [NSAttributedString.Key: Any] { [.font: NSFont.systemFont(ofSize: size, weight: .bold), .foregroundColor: NSColor.white] }
            var bounds = text.size(withAttributes: attributes())
            while (bounds.width > rect.width || bounds.height > rect.height) && size > 4 { size -= 0.5; bounds = text.size(withAttributes: attributes()) }
            text.draw(at: NSPoint(x: rect.midX - bounds.width / 2, y: rect.midY - bounds.height / 2), withAttributes: attributes())
            return true
        }
        image.accessibilityDescription = text as String
        return image
    }
    /// The resource plugin's line mark (DockPluginIcon, the ring's centre) for the card header, in the label ink.
    static let pluginCardMark: NSImage = {
        let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { rect in
            guard let c = NSGraphicsContext.current?.cgContext else { return false }
            c.setStrokeColor(NSColor.labelColor.cgColor); c.setLineWidth(DockPluginIcon.lineWidth(in: rect)); c.setLineJoin(.round); c.setLineCap(.round)
            for path in DockPluginIcon.paths(in: rect) { c.addPath(path); c.strokePath() }
            return true
        }
        image.accessibilityDescription = "Resources"
        return image
    }()
    /// G3-50 (owner 11-08: the prototype's card mark is itself the wrong size): the mark is cropped to
    /// its visible glyph, as the ring does (#397), so a mark that keeps clear space in its file (OpenAI
    /// fills about half of its viewBox) is not drawn smaller than the others. The card then sizes every
    /// mark to the title's height (`DockCardStyle.brandMarkSize`).
    static func cardMark(_ resource: String, zaiMarkEnabled: Bool) -> NSImage? {
        let side = cardMarkSize
        guard let store = cardResourceStore(zaiMarkEnabled: zaiMarkEnabled),
              let fitted = try? store.fittedGlyph(resource, targetPixelSize: Int((side * 3).rounded(.up))),
              let glyph = DockWhiteMark.whitened(fitted), // b8-owner-10: the card shows the ring's white mark
              glyph.width > 0, glyph.height > 0 else { return nil }
        let k = side / CGFloat(max(glyph.width, glyph.height))
        return NSImage(cgImage: glyph, size: NSSize(width: CGFloat(glyph.width) * k, height: CGFloat(glyph.height) * k))
    }
    static func teVendorMark(_ vendor: String, zaiMarkEnabled: Bool) -> NSImage? {
        // The provider table (#2987); a maker mark no provider row declares (x, xiaomi) is named by its own key.
        cardMark(ProviderMarks.resource(vendor, zaiMarkEnabled: zaiMarkEnabled) ?? "logo-\(vendor)", zaiMarkEnabled: zaiMarkEnabled)
    }
    /// The visible mark's longest side: the card title's line height.
    static var cardMarkSize: CGFloat { DockCardStyle.titleMarkSize(nameFontSize: QuotaWidgetCardMaterial.nameFontSize) }
    public let dockView = DockInstrumentView(frame: .zero)
    private let sliver = DockSliverView(frame: .zero)
    private let empty = StaticDockStatusLabel(wrappingLabelWithString: "")
    let card = DockCardView(frame: .zero)
    private let cardChrome = NSView(frame: .zero), cardArrow = HostCardArrowView(frame: .zero)
    private var cardDrawerClose: Task<Void, Never>?
    /// The card view's size as its content was laid out; the view itself is shorter or taller while the card moves.
    private var cardSize = CGSize.zero
    /// #3048: the open card on its way to another cell, and the task that steps it.
    private var cardMove: DockWidgetCardMove?, cardMoveTask: Task<Void, Never>?
    var cardMoveForChecks: DockWidgetCardMove? { cardMove }
    /// The movement's clock; a check holds it still and steps the movement itself.
    var cardMoveNow: () -> TimeInterval = CACurrentMediaTime
    /// The one side window the cards are shown in; nil until the first card.
    var cardPanelForChecks: NSPanel? { cardPanel }
    /// The card's pointer arrow polygon in screen coordinates while a native card panel is shown.
    /// The card plate's screen frame while a native card panel is shown.
    var cardPlateForChecks: CGRect? {
        guard let window = card.window, !card.isHidden, window.isVisible else { return nil }
        return window.convertToScreen(card.convert(card.bounds, to: nil))
    }
    /// The card panel's content (plate plus arrow) for evidence captures.
    var cardChromeForChecks: NSView? { card.window == nil ? nil : cardChrome }
    var cardArrowForChecks: [CGPoint]? {
        guard let window = cardArrow.window, !cardArrow.isHidden, cardArrow.points.count == 3 else { return nil }
        return cardArrow.points.map { window.convertPoint(toScreen: cardArrow.convert($0, to: nil)) }
    }
    private let container = StaticDockContainer()
    /// R64 D-9: the surface state last put on screen, so a sliver <-> expanded change can animate.
    private var presentedSurfaceState: DockSurfaceState?
    /// The approved strip motion: where the running reveal or collapse is, so a reversal continues from there.
    private(set) var stripMotion = DockWidgetStripMotion(shown: false)
    private var presentedCarryLayout: DockEdgeLayout?
    private let collapseGhost = DockCollapseGhost()
    private(set) var detachedShadow: TEOuterShadowPanel?
    /// The TE card's shadow; any other card keeps the window server's.
    private(set) var cardShadow: TEOuterShadowPanel?
    var collapseAnimatingForChecks: Bool { collapseGhost.animatingForChecks }
    var collapseCompletedForChecks: (() -> Void)? {
        get { collapseGhost.didStopForChecks }
        set { collapseGhost.didStopForChecks = newValue }
    }
    private(set) var revealAnimationsForChecks = 0
    var containerAnimationsForChecks: [String: CAAnimation] {
        guard let layer = container.layer else { return [:] }
        return Dictionary(uniqueKeysWithValues: (layer.animationKeys() ?? []).compactMap { key in layer.animation(forKey: key).map { (key, $0) } })
    }
    private let consoleButton = DockIgnitionButton(frame: .zero)
    private lazy var edge = makeEdge(policy: visibilityPolicy)

    #if DEBUG
    private var visibilityTimingForChecks: (clock: () -> TimeInterval, scheduler: any DockEdgeScheduling)?

    func installVisibilityTimingForChecks(clock: @escaping () -> TimeInterval, scheduler: any DockEdgeScheduling) {
        precondition(!permitted && !retired && edge.presentation == nil, "Install visibility timing before preparing the app")
        let preference = edge.preference
        visibilityTimingForChecks = (clock, scheduler)
        edge = makeEdge(preference: preference, policy: visibilityPolicy)
        connectEdge()
    }
    #endif

    public convenience init(appearance: Appearance? = nil, sliverParameters: DockSliverParameters = .current, readerCapabilities: CommunityReaderCapabilities = .init(), currentDate: @escaping @MainActor () -> Date = { Date() },
                            contentProvider: (any DockContentProvider)? = nil) {
        self.init(appearance: appearance, currentDate: currentDate, createsNativePanels: true, sliverParameters: sliverParameters, readerCapabilities: readerCapabilities, contentProvider: contentProvider)
    }
    public convenience init(purpose: DockHostPurpose, appearance: Appearance? = nil,
                            sliverParameters: DockSliverParameters = .current,
                            readerCapabilities: CommunityReaderCapabilities = .init(),
                            currentDate: @escaping @MainActor () -> Date = { Date() },
                            contentProvider: (any DockContentProvider)? = nil) {
        self.init(appearance: appearance, currentDate: currentDate, createsNativePanels: true,
                  sliverParameters: sliverParameters, readerCapabilities: readerCapabilities, purpose: purpose, contentProvider: contentProvider)
    }
    /// In-memory publication seam for the same host callbacks; no NSWindow is created in checks.
    init(appearance: Appearance? = nil, currentDate: @escaping @MainActor () -> Date, createsNativePanels: Bool,
         prepareDetachedAlternateAppearances: Bool = false, sliverParameters: DockSliverParameters = .current, nativeEnvironment: (@MainActor () -> DockEdgeEnvironment)? = nil,
         elapsedClock: (() -> TimeInterval)? = nil, edgeScheduling: (any DockEdgeScheduling)? = nil,
         readerCapabilities: CommunityReaderCapabilities = .init(), purpose: DockHostPurpose = .selfTest,
         contentProvider: (any DockContentProvider)? = nil, pointerSampleSource: (() -> CGPoint?)? = nil, usesTEWidget: Bool = false) {
        self.pointerSampleSource = pointerSampleSource
        self.contentProvider = contentProvider ?? LegacyDockContentProvider()
        self.purpose = purpose
        self.readerCapabilities = readerCapabilities
        self.nativeEnvironment = nativeEnvironment; self.elapsedClock = elapsedClock; self.edgeScheduling = edgeScheduling
        self.sliverParameters = sliverParameters
        self.appearance = appearance; self.usesTEWidget = usesTEWidget
        self.currentDate = currentDate; self.createsNativePanels = createsNativePanels
        self.prepareDetachedAlternateAppearances = prepareDetachedAlternateAppearances
        super.init()
        consoleButton.title = ""; consoleButton.isBordered = false; consoleButton.isTransparent = true
        consoleButton.target = self; consoleButton.action = #selector(ignitionPressed)
        consoleButton.setAccessibilityIdentifier("dock.ignition")
        consoleButton.onHelpFocusChanged = { [weak self] in self?.publishDockHelpInteraction() }
        applyIgnitionLabel()
        // G3-23: the ignition cap shows the official red art at full strength, as in the prototype.
        // A disabled cockpit entry only disables the button; no dark veil is painted over it.
        container.addSubview(dockView); container.addSubview(consoleButton)
        bindEmptyStation(to: dockView)
        dockView.onAction = { [weak self] action in
            guard let self, self.permitted, !self.retired, !self.rendering else { return }
            switch action {
            case .subscription, .notice: break // Refresh is bound only after scope and floor admission.
            case .overflow: self.openConsole()
            }
        }
        dockView.permitsAction = { [weak self] _, source in
            guard let self else { return false }
            return self.acceptsInstrumentAction(from: self.dockView, source: source)
        }
        dockView.onEscape = { [weak self] in self?.closeHeldCard() ?? false }
        dockView.contextMenuForRing = { [weak self] id in self?.ringMenu(id) }
        for view in [dockView] + alternateViews {
            // G3-50: a shown card follows its ring when hover magnification moves it.
            view.onNozzlePosesChanged = { [weak self, weak view] in
                guard let self, let view, view === self.interactionView else { return }
                self.refreshCardPlacement()
            }
            view.teRestRequested = { [weak self, weak view] tile in
                guard let self, let view, view === self.interactionView else { return false }
                return self.openTEDeck(from: tile, in: view)
            }
        }
        sliver.onReveal = { [weak self] in self?.edge.reveal() }
        if usesTEWidget {
            sliver.isTabStop = { [weak self] in self?.stripIsTabStop ?? false }
            sliver.onKey = { [weak self] in self?.activateStrip($0) ?? false }
            sliver.onFocusRequest = { [weak self] in self?.focusStrip() }
        }
        connectEdge()
        let refresh: () -> Void = { [weak self] in
            guard let self, self.permitted, !self.retired else { return }
            self.inputGeneration &+= 1
            self.rebuild()
        }
        dockView.onNeedsFreshPresentation = refresh
        sliver.onNeedsFreshPresentation = refresh
        card.isHidden = true
        NotificationCenter.default.addObserver(self, selector: #selector(displaysChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }
    private func bindEmptyStation(to view: DockInstrumentView) {
        view.onHelpFocusChanged = { [weak self] in self?.publishDockHelpInteraction() }
        // G3-10: the grip, ignition and event dot raise no other host event on hover.
        view.onHelpPointerMoved = { [weak self, weak view] in
            guard let self, let view, self.interactionView === view else { return }
            self.publishDockHelpInteraction()
        }
        view.onEmptyAction = { [weak self, weak view] in
            guard let self, let view, self.permitted, !self.retired, !self.rendering,
                  view.emptyStationRectForChecks != nil, let open = self.showConsent ?? self.showSettings else { return false }
            // G3-136: a click (or press) also says why there is no data, next to the ring, while the window opens.
            if self.interactionView === view { self.showEmptyCard() }
            open(); return true
        }
        view.onEmptyHover = { [weak self, weak view] over in
            guard let self, let view, self.interactionView === view else { return }
            if over { self.showEmptyCard() } else if self.cardID == Self.emptyCardID { self.dismissCard() }
        }
        view.permitsEmptyAction = { [weak self, weak view] source in
            guard let self, let view else { return false }
            return self.acceptsInstrumentAction(from: view, source: source)
        }
    }
    private func connectEdge() {
        edge.onPresent = { [weak self] value in self?.present(value) }
        edge.prepareDragDisplay = { [weak self] display in
            // Once per press, as it is taken: every edge's view, the top edge's included (lazy, G3-27), is prepared
            // for the press display now, so the carry itself re-renders nothing (Pulse rebuilds nothing mid-drag).
            // WP-17: the left and bottom faces are lazy too now, so any missing edge view is prepared here.
            guard let self, self.appearanceDisplay != display || self.edgeViews.count < DockEdgeGeometry.allowedEdges.count, !self.rendering else { return }
            self.rendering = true
            defer { self.rendering = false }
            self.rebuildPass(self.inputGeneration, carriedTo: display)
        }
        edge.onDragCancelled = { [weak self] in self?.rebuild() }
        // The press is over: apply, once, whatever content or settings change was held back while it lasted.
        // A carry that crossed onto another display was drawn for the press display; it is redrawn for its own.
        edge.onPressEnded = { [weak self] in
            guard let self else { return }
            let crossed = self.edge.presentation?.placement.map { $0.displayID != self.appearanceDisplay?.id } ?? false
            guard self.rebuildPending || self.withdrawHeldForPress || crossed else { return }
            self.rebuild()
        }
        edge.onDiagnostic = { DiagnosticsLog.shared.info("dock", $0) }
        edge.onCommittedPlacement = { [weak self] value in
            guard let self, let next = SettingsDockEdge(rawValue: String(describing: value.edge)) else { return }
            let floating = value.floating.map { SettingsDockFloating(x: $0.x, ratio: $0.ratio) }
            // Pulse persists the dock it showed at mouse-up. The Settings write is asynchronous, so the dropped
            // placement becomes the host's own preference now: no rebuild, and no Settings snapshot from before the
            // save lands (another writer saved in between), can put the widget back on the old edge.
            if self.commitDisplayPlacement != nil || self.commitPlacement != nil {
                let before = HeldDockDrop.Fields(self.preferences)
                let dropped = HeldDockDrop.Fields(displayID: value.displayID ?? before.displayID, edge: next,
                                                  alongFraction: value.alongFraction, spot: floating)
                // T3: drops A -> B -> C before any save lands keep every earlier placement held, not only the last.
                self.heldDrop = HeldDockDrop.after(drop: dropped, showing: before, previous: self.heldDrop,
                                                   revision: self.application?.snapshot.revision ?? 0, now: .now)
                dropped.write(to: &self.preferences)
            }
            if let id = value.displayID, let commit = self.commitDisplayPlacement {
                if self.preferences.followActiveDisplay { self.followedDisplayID = id }
                if let floating, let commitFloating = self.commitFloatingPlacement {
                    commitFloating(id, next, value.alongFraction, floating)
                } else {
                    commit(id, next, value.alongFraction)
                }
            } else {
                self.commitPlacement?(next, value.alongFraction)
            }
        }
    }
    public func apply(_ value: SettingsApplication) {
        guard !retired, value.snapshot.revision >= (application?.snapshot.revision ?? 0) else { return }
        if value.reason == .context, heldDrop == nil, let old = application,
           old.snapshot.revision == value.snapshot.revision, old.effective == value.effective {
            let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
            if let previous = try? encoder.encode(old.snapshot.preferences),
               let next = try? encoder.encode(value.snapshot.preferences), previous == next {
                application = value // retain current context for later consumers without rebuilding the Dock
                return
            }
        }
        inputGeneration &+= 1
        application = value
        let oldReveal = preferences.revealMilliseconds
        preferences = value.snapshot.preferences
        if let held = heldDrop {
            // A placement from before the latest drop (the pre-drop one, or an earlier drop whose save lands late):
            // this snapshot predates the latest drop's save, so that drop stands. Any other placement (the latest
            // drop's own save, or a later choice) ends the hold.
            // S11: a republish of the still-saved placement at the drop's own revision is not the drop's receipt.
            let admitted = held.admit(HeldDockDrop.Fields(preferences), revision: value.snapshot.revision, now: .now)
            admitted.show.write(to: &preferences); heldDrop = admitted.hold
        }
        // A panel keeps its Spaces behaviour until told otherwise, and the edge may not re-present.
        for window in [panel, cardPanel, overflowPanel, detachedShadow, cardShadow] { window?.collectionBehavior = panelCollectionBehavior }
        if value.effective.reduceMotion { locateLayer?.removeAnimation(forKey: "locate-pulse") }
        empty.stringValue = preferences.language == .english ? "No local subscriptions" : "还没有本地订阅"
        applyIgnitionLabel()
        if !preferences.showDock { pendingUserReveal = false; clearLocateHighlight(); closeHeldCardEverywhere() }
        if preferences.revealMilliseconds != oldReveal {
            let saved = edge.preference
            edge.stop(); edge.onPresent = nil; edge.onCommittedPlacement = nil
            edge = makeEdge(preference: saved, policy: visibilityPolicy)
            connectEdge()
        }
        rebuild()
        syncDisplayFollower()
        menuBarPreferencesChanged?()
    }
    private var dockConsent: ConsentPreview?
    public func updateDockConsent(_ preview: ConsentPreview?) {
        guard !retired else { return }
        inputGeneration &+= 1
        dockConsent = preview
        rebuild()
    }
    public enum WorkingInjectionError: Error { case invalidSignals }
    /// Replace an admitted per-member working snapshot; no activity is inferred.
    public func setWorkingSignals(_ values: [DockWorkingSignal]) throws {
        guard values.count <= 256 else { throw WorkingInjectionError.invalidSignals }
        var next = [String: DockWorkingSignal]()
        for value in values {
            guard let id = value.subscriptionID, !id.isEmpty, next[id] == nil else { throw WorkingInjectionError.invalidSignals }
            next[id] = value
        }
        guard !retired else { return }
        workingSignals = next; inputGeneration &+= 1; rebuild()
    }
    /// The composition owner supplies the one shared pool and approved frame source.
    public func installWorkingEffects(pool: EffectResourcePool, provider: any EffectFrameProvider) {
        installWorkingEffects(pool: pool, provider: provider, systemReduceMotion: { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion })
    }
    @_spi(DockResourceChecks) public func installWorkingEffectsForChecks(pool: EffectResourcePool, provider: any EffectFrameProvider,
                                                                          systemReduceMotion: @escaping () -> Bool,
                                                                          onBattery: @escaping () -> Bool = { false }) {
        installWorkingEffects(pool: pool, provider: provider, systemReduceMotion: systemReduceMotion, onBattery: onBattery)
    }
    private func installWorkingEffects(pool: EffectResourcePool, provider: any EffectFrameProvider, systemReduceMotion: @escaping () -> Bool,
                                       onBattery: @escaping () -> Bool = DockPowerSource.onBattery) {
        guard !retired else { return }
        workingInstallationError = nil
        self.systemReduceMotion = systemReduceMotion
        workingDriver?.stop(); workingDriver = DockWorkingEffects(pool: pool, systemReduceMotion: systemReduceMotion, onBattery: onBattery)
        workingFrameProvider = provider; inputGeneration &+= 1; rebuild()
    }
    func recordWorkingEffectFailure(_ error: Error) { workingInstallationError = error; lastWorkingEffectError = error }
    public func uninstallWorkingEffects() {
        workingDriver?.stop(); workingDriver = nil; workingFrameProvider = nil; lastWorkingEffectError = nil
    }

    /// Synchronously retire cached values and accessibility nodes before replacement.
    /// Reset notice acknowledgements only on a privacy withdrawal, not on a timer tick.
    /// G3-161: with `retainingFace` (an in-place replacement with no card open) the catalogue, painted face, sliver and
    /// overflow tray stay as they are; the reinstall repaints only what changed, and `completeDeferredWithdrawal`
    /// withdraws them if no content is reinstalled in the same step. A presented card or privacy always retires them.
    @discardableResult
    func withdrawAdmittedContent(privacy: Bool, keepingCardFor members: Set<String> = [], retainingFace: Bool = false) -> Bool {
        guard !retired else { return false }
        if !privacy, edge.isBackgroundPressed {
            // G3-113 (Pulse rebuilds nothing during a drag): a replacement that lands while the widget is pressed
            // leaves the held widget as it is; this clear and the reinstall after it are applied once, after the press.
            withdrawHeldForPress = true; rebuildPending = true
            return false
        }
        let keepCard = !privacy && cardPresentedGeneration != nil && (cardID.map(members.contains) ?? false)
        replacementRetained = retainingFace && !privacy && !keepCard
        if keepCard {
            // Leave only an empty shell during the synchronous replacement.
            // Its old labels, AX nodes and action generation retire before recompute.
            cardPresentedGeneration = nil
            card.dispose()
        } else {
            dismissCard()
        }
        inputGeneration &+= 1
        model = nil; contentMenuStatusLines = []; contentEmptyText = nil
        workingSignals = [:]; attentionSignals = []
        if privacy { attention = DockAttentionState(); teTapePreview = nil }
        menuNotice = nil; menuNoticeDidChange?(nil, false)
        // An in-place replacement keeps the catalogue too, so an unchanged reinstall reports nothing.
        if retainingFace && !privacy && !keepCard { return false }
        if !keepCard { withdrawCatalogue() }
        retireAdmittedFace(privacy: privacy)
        return keepCard
    }
    private func withdrawCatalogue() { catalogueKey = ""; if !catalogueReportedEmpty { reportCatalogue([]) } }
    /// Finishes a withdrawal that kept the face for a reinstall that did not come: the catalogue and the face.
    func completeDeferredWithdrawal() {
        guard !retired else { return }
        withdrawCatalogue(); retireAdmittedFace()
    }
    /// True when a replacement can keep the painted face until its reinstall: no card is open and no press holds it.
    var canReplaceInPlace: Bool { !retired && cardPresentedGeneration == nil && !edge.isBackgroundPressed }
    /// The visual half of a withdrawal: the face, sliver and overflow tray.
    private func retireAdmittedFace(privacy: Bool = false) {
        guard !retired else { return }
        lastPassKey = nil; replacementRetained = false
        try? overflowTray.apply([]); overflowPanel?.orderOut(nil)
        // G3-98: a plain replacement keeps a ring click's hidden number so the landed value fades in (#906);
        // a privacy withdrawal drops it with everything else.
        for view in [dockView] + alternateViews {
            if privacy { view.discardPreparedAppearance?() }
            view.retireOfficialPresentation(keepingRefreshHolds: !privacy)
        }
        sliver.noticeMarks = []
        try? sliver.apply(image: nil, logicalSize: .zero, scale: 1, accessibilityLabel: "")
    }

    func finishCardReplacement() -> Bool {
        guard cardID != nil, cardPresentedGeneration == nil else { return false }
        dismissCard()
        return true
    }

    /// Installs the content consumer without replacing window/input ownership.
    public func setDockContentProvider(_ provider: any DockContentProvider) {
        guard !retired else { return }
        workingSignals = [:]
        contentProvider = provider
        refreshDockContent()
    }
    /// Called by the accepted engine-state consumer; adds no reader or timer.
    public func refreshDockContent() {
        guard !retired else { return }
        workingSignals = [:]
        inputGeneration &+= 1
        rebuild()
    }
    public func render(snapshot: JoinedSnapshot?, diagnostics: StoreDiagnostics) {
        guard !retired else { return }
        inputGeneration &+= 1
        workingSignals = [:]
        self.snapshot = snapshot; self.diagnostics = diagnostics
        rebuild()
    }
    func pauseForLifecycle() {
        lifecycleSuspended = true
        dockView.forgetTERefills()
        NotificationCenter.default.post(name: LivePrivateMenus.lifecyclePause, object: self)
        setPresentationAllowed(false)
    }
    func resumeFromLifecycle() { lifecycleSuspended = false }
    /// Whether the widget may be on screen now (checks only).
    var presentationPermittedForChecks: Bool { permitted && !lifecycleSuspended }
    /// The widget is on screen while the lifecycle holds it (checks only).
    var presentationSuspendedForChecks: Bool { permitted && lifecycleSuspended }
    /// #2587: why the lifecycle holds the widget; without one the menu says only that readings are paused.
    var suspensionReason: (() -> SettingsText?)?
    private var statedSuspension: SettingsText { suspensionReason?() ?? EngineRowsText.paused }
    public func setPresentationAllowed(_ allowed: Bool) {
        guard !retired else { return }
        inputGeneration &+= 1
        permitted = allowed
        if allowed { rebuild(); edge.start() }
        else { retireTrackedDockMenu(); clearLocateHighlight(); workingDriver?.stop(); pointerSurface.stop(); displayFollower.stop(); followedDisplayID = nil; edge.stop(); dismissCard(); orderOutDockPanel() }
        bindInteractionInput(); interactionController?.refresh()
        syncDisplayFollower()
    }
    private func makeDisplayFollower() -> ActiveDisplayFollower {
        let follower = ActiveDisplayFollower(currentDisplayIdentifier: { [weak self] in
            guard let self, self.permitted, !self.retired, self.preferences.showDock,
                  self.preferences.followActiveDisplay else { return nil }
            let env = self.environment()
            guard let pointer = env.pointer else { return nil }
            return env.displays.first(where: { $0.frame.contains(pointer) })?.id
        })
        follower.onEnter = { [weak self] identifier in
            guard let self, self.permitted, !self.retired, !self.rendering,
                  !self.edge.isBackgroundPressed else { return false }
            guard self.followedDisplayID != identifier else { return true }
            self.followedDisplayID = identifier
            self.inputGeneration &+= 1
            self.rebuild()
            return true
        }
        return follower
    }
    private func syncDisplayFollower() {
        guard permitted, !retired, preferences.showDock, preferences.followActiveDisplay else {
            displayFollower.stop(); followedDisplayID = nil; return
        }
        displayFollower.start(externallySampled: true); displayFollower.sample()
    }
    private func rebuild() {
        guard !retired, !retiring, application != nil else { return }
        rebuildPending = true
        // G3-113 (Pulse rebuilds nothing during a drag): while the widget is pressed nothing is re-rendered, so
        // the carried rings stay exactly as painted. The change stays pending and the press's end applies it once.
        guard !rendering, !edge.isPublishingRelease, !edge.isBackgroundPressed else { return }
        changedWhilePressed = withdrawHeldForPress
        if withdrawHeldForPress { withdrawHeldForPress = false; _ = withdrawAdmittedContent(privacy: false) }
        rendering = true
        defer { rendering = false; bindInteractionInput(); interactionController?.refresh() }
        while rebuildPending, !retired {
            rebuildPending = false
            rebuildPass(inputGeneration)
        }
    }
    private var teTapePreview: Date?
    func setTETapePreview(_ date: Date?) {
        let now = currentDate()
        let checked = date.flatMap { value in (-60...30 * 86_400).contains(value.timeIntervalSince(now)) ? value : nil }
        guard usesTEWidget, teTapePreview != checked else { return }
        teTapePreview = checked
        replacementRetained = false
        inputGeneration &+= 1
        rebuild()
    }
    private func passIsCurrent(_ generation: UInt64) -> Bool {
        guard !retired, !retiring else { dockView.dispose(); return false }
        guard inputGeneration == generation else { rebuildPending = true; return false }
        return true
    }
    private func rebuildPass(_ generation: UInt64, carriedTo: DockDisplayArea? = nil) {
        #if DEBUG
        if carriedTo != nil { carriedRebuildPassesForChecks += 1 }
        #endif
        let displayFacts = sampleEnvironment()
        let topology = topology(of: displayFacts)
        let choices = topology.displays.map { SettingsDisplayChoice(id: $0.id, name: $0.name ?? $0.id) }
        if carriedTo == nil, choices != lastDisplayChoices { lastDisplayChoices = choices; displayChoicesChanged?(choices) }
        guard passIsCurrent(generation) else { return }
        let now = currentDate()
        let facts = CommunityReaderFactsBinding.make(snapshot: snapshot, diagnostics: diagnostics, capabilities: readerCapabilities)
        let content = contentProvider.makeContent(.init(snapshot: snapshot, diagnostics: diagnostics,
            now: now, readerFacts: facts, canonicalConsent: dockConsent))
        let next = content.snapshot
        let passPreferences = preferences.withoutUnstableMemberChoices(next.subscriptions)
        contentMenuStatusLines = content.menuStatusLines
        contentEmptyText = content.emptyText
        let key = next.subscriptions.map { "\($0.id)|\($0.name.english)|\($0.source)|\($0.isUnstable)|\($0.causeCode ?? "")|\($0.lastCauseCode ?? "")" }.joined(separator: "\n")
        if carriedTo == nil, key != catalogueKey { catalogueKey = key; reportCatalogue(next.subscriptions) }
        guard passIsCurrent(generation) else { return }
        let byID = Dictionary(uniqueKeysWithValues: next.inputs.map { ($0.id, $0) })
        let canonicalOrder = (try? passPreferences.presentedSubscriptionIDs(next.inputs.map(\.id))) ?? next.inputs.map(\.id)
        let order = interactionPreviewOrder.flatMap { preview -> [String]? in
            let visible = preview.filter { canonicalOrder.contains($0) }
            return Set(visible) == Set(canonicalOrder) ? visible : nil
        } ?? canonicalOrder
        let rows = order.compactMap { byID[$0] }.compactMap { input -> DockInstrumentReading? in
            var value = passPreferences.applying(to: input).forWidgetDial()
            value.unavailableReason=next.presentationRows[input.id]?.reason
            if let signal = workingSignals[input.id] { value.working = signal }
            guard let reading = try? DockInstrumentProjection.evaluate(value, now: now, redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow) else { return nil }
            if !createsNativePanels, let fixtureStatus = comparisonStatuses[input.id] { return reading.comparisonFixture(status: fixtureStatus) }
            return reading
        }
        dockView.requestedNozzleDiameter = passPreferences.size.nozzleDiameter
        alternateViews.forEach { $0.requestedNozzleDiameter = passPreferences.size.nozzleDiameter }
        let followed = topology.display(followedDisplayID) ?? displayFacts.pointer.flatMap { topology.containing($0) }
        let destination = passPreferences.followActiveDisplay ? followed?.id : passPreferences.dockDisplayID
        let display = carriedTo ?? PulseRestingPlacement.display(preference: .init(displayID: destination),
            displays: topology.displays, pointer: nil, primaryID: topology.primaryID)
        let backingScale = captureBackingScaleForChecks.flatMap { (1...2).contains($0) ? $0 : nil } ?? display?.backingScale ?? 1
        dockView.presentationBackingScale = backingScale
        alternateViews.forEach { $0.presentationBackingScale = backingScale }
        let admittedIDs = Set(rows.map(\.subscriptionID))
        let filteredSignals = content.signals.filter { admittedIDs.contains($0.id) }
        // Duplicate identities fail closed instead of arbitrarily choosing a source.
        attentionSignals = Set(filteredSignals.map(\.id)).count == filteredSignals.count ? filteredSignals : []
        _ = try? attention.project(attentionSignals, stationBySubscription: [:], at: now)
        let presentationNotices = Dictionary(uniqueKeysWithValues: attentionSignals.compactMap { signal in
            DockNoticeProjection.selected(for: signal, at: now).map { (signal.id, $0) }
        })
        // D397 (energy-p0-1124): an in-place replacement (G3-161: the clear kept the painted face) that reinstalls
        // exactly what the last completed pass drew keeps that pass. The face, geometry, edges and working effects
        // it installed are still in place, so only the model and the attention the clear withdrew come back; an
        // identical delivery then builds no geometry, renders no material and runs no full pass. Any difference (a
        // reading or its countdown at this time, the catalogue, a notice, the display, the scale or a preference)
        // runs the full pass below, which still repaints only changed readings.
        let refills = next.presentationRows.compactMapValues(\.widgetRefill)
        var passKey: PassKey?
        if carriedTo == nil {
            passKey = PassKey(rows: rows, refills: refills, catalogue: key, menuStatusLines: content.menuStatusLines, emptyText: content.emptyText,
                              notices: presentationNotices, display: display, backingScale: backingScale,
                              preferences: try? Self.passKeyEncoder.encode(passPreferences),
                              returnTimes: teReturnTimes(), peakIDs: Self.tePeakIDs(next.presentationRows, at: now),
                              surface: teSurface().flatMap { try? Self.passKeyEncoder.encode($0) })
            let keep = replacementRetained && !rows.isEmpty && lastAppearanceError == nil && passKey == lastPassKey
            replacementRetained = false
            if keep {
                #if DEBUG
                keptReplacementsForChecks += 1
                #endif
                publishAttention()
                model = next
                // macrevb-1220-2: the clear and this refresh advanced the input generation, so the Help surface, the
                // interaction binding and the card are republished as after any resting pass.
                finishRestingPass(generation, preferences: passPreferences, display: display, topology: topology, order: order)
                return
            }
            lastPassKey = nil
            #if DEBUG
            fullRebuildPassesForChecks += 1
            #endif
        }
        for view in [dockView] + alternateViews {
            view.appearanceNotices = presentationNotices
            view.appearanceDisplaySize = display?.usableFrame.size
            view.appearanceMenuBarExclusion = display.map { max(0, $0.frame.maxY - $0.usableFrame.maxY) } ?? 0
        }
        func applyTE(_ view: DockInstrumentView, _ oriented: SettingsPreferences) throws -> StaticDockGeometry {
            let side: CGFloat = oriented.size == .small ? 48 : oriented.size == .large ? 64 : 56
            let horizontal = oriented.dockEdge == .top || oriented.dockEdge == .bottom
            let tape = teTapePreview
            let displayTime = tape ?? now
            /// The members whose tile shows the previewed instant; an old reading keeps showing now, as its card does.
            var previewed: Set<String> = []
            let samples = rows.filter { $0.pluginRing == nil }.map { row -> DockInstrumentReading in
                var result = row
                let observed = next.presentationRows[row.subscriptionID]?.cardObservedAt(selectedWindowID: row.selectedWindowID)
                let stale = observed.map { now.timeIntervalSince($0) >= 600 } ?? false
                if let tape, tape > now, !stale, let input = byID[row.subscriptionID], input.dataState == .fresh {
                    var admitted = passPreferences.applying(to: input).forWidgetDial()
                    admitted.working = workingSignals[input.id] ?? input.working
                    let preview = TEWidgetTimeline.preview(admitted, now: now, at: tape)
                    if let projected = try? DockInstrumentProjection.evaluate(preview, now: tape,
                        redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow) {
                        result = projected
                        previewed.insert(row.subscriptionID)
                    }
                }
                if stale { result.readoutDimmed = true }
                return result
            }
            let failed = Set(next.presentationRows.values.filter {
                $0.cardReadingState == .error || $0.cardReadingState == .errorLastGood
            }.map { $0.input.id })
            let retainedFailureReadAt = Dictionary(uniqueKeysWithValues: samples.compactMap { row -> (String, Date)? in
                guard row.remainingPercent != nil, let presentation = next.presentationRows[row.subscriptionID],
                      presentation.cardReadingState == .errorLastGood,
                      let observed = presentation.cardObservedAt(selectedWindowID: row.selectedWindowID)
                else { return nil }
                return (row.subscriptionID, observed)
            })
            let waiting = Set(next.presentationRows.values.filter { $0.cardReadingState == .loading }.map { $0.input.id })
            let consent = Set(next.subscriptions.filter { $0.source == .denied }.map(\.id))
            let layout = TEWidgetLayout(side: side, count: samples.count, horizontal: horizontal)
            let dark = Self.teWidgetIsDark(oriented.te.appearance, in: view)
            let peakIDs = Self.tePeakIDs(next.presentationRows, at: displayTime)
            let marks = Dictionary(uniqueKeysWithValues: samples.compactMap { row -> (String, NSImage)? in
                guard let vendor = row.vendorResourceKey,
                      let mark = Self.teVendorMark(vendor, zaiMarkEnabled: view.zaiMarkEnabled) else { return nil }
                return (row.subscriptionID, mark)
            })
            // A previewed tile takes the engine's time for the previewed instant; Swift formats none (#2850).
            var returnTimes = teReturnTimes()
            let spent = samples.filter { row in
                previewed.contains(row.subscriptionID) &&
                    (row.atOverageLimit || row.remainingPercent == 0 || row.widgetHardLimit?.isExhausted == true)
            }.map(\.subscriptionID)
            if let answer = tePreviewReturnTimes(previewed.isEmpty ? nil : tape, spent) {
                for row in samples where previewed.contains(row.subscriptionID) {
                    let time = answer.times[row.subscriptionID]
                    // An earlier time under a tile that has left paid use by then would contradict it.
                    let left = !answer.answered && time?.overage == true && !row.atOverageLimit
                    returnTimes[row.subscriptionID] = left ? nil : time
                }
            }
            let needsUserIDs = Set(next.presentationRows.values.filter(\.needsUser).map { $0.input.id })
            // #2971: the engine marks "?" on a stale row whose last read failed, not only on a failed row, and leaves the
            // number out of both. The medium face adds the kept number to whichever tile has that mark.
            let keptReadAt = Dictionary(uniqueKeysWithValues: samples.compactMap { row -> (String, Date)? in
                guard row.remainingPercent != nil, let presentation = next.presentationRows[row.subscriptionID],
                      presentation.cardReadingState == .errorLastGood || presentation.cardReadingState == .stale,
                      let observed = presentation.cardObservedAt(selectedWindowID: row.selectedWindowID)
                else { return nil }
                return (row.subscriptionID, observed)
            })
            let paidToday = Dictionary(uniqueKeysWithValues: samples.compactMap { row in
                next.presentationRows[row.subscriptionID]?.paidToday.map { (row.subscriptionID, $0) }
            })
            let planWords = TEWidgetCaption.planWords(samples.map { row in
                let presented = next.presentationRows[row.subscriptionID]
                return (id: row.subscriptionID, provider: row.vendorResourceKey,
                        plan: presented?.payAsYouGo == true ? "API" : presented?.plan ?? "")
            })
            let empty = samples.isEmpty ? Self.teEmpty(statedEmptyReason) : .noSubscriptions
            // #2971: at M the engine's rows are drawn while they describe exactly these tiles, for now and with numbers.
            let drawn = oriented.size == .medium && tape == nil && oriented.showPercentages ? teSurface() : nil
            let medium = drawn.flatMap {
                TEWidgetMediumFace(surface: $0, readings: samples, layout: layout, empty: empty, now: displayTime,
                                   chinese: oriented.language == .chinese, zaiMarkEnabled: view.zaiMarkEnabled,
                                   retainedFailureReadAt: keptReadAt, needsUserIDs: needsUserIDs,
                                   paidToday: paidToday.filter { !failed.contains($0.key) }, planWords: planWords,
                                   walletAmounts: next.presentationRows.compactMapValues(\.walletAmount))
            }
            try view.applyTEWidget(samples, layout: layout, dark: dark, locale: oriented.language.rawValue,
                                   marks: marks, topMark: Self.teWidgetTopMark, peakIDs: peakIDs,
                                   failedIDs: failed, consentIDs: consent, waitingIDs: waiting, now: displayTime,
                                   deckOpen: teWindowOpen, unread: teUnread, showsPercentages: oriented.showPercentages,
                                   reduceMotion: (application?.effective.reduceMotion ?? false) || systemReduceMotion(),
                                   steadyLamp: oriented.te.runLamp == .steady,
                                   tapeTime: tape, hoveredID: cardID, font: Self.teWidgetFont, notices: presentationNotices,
                                   retainedFailureReadAt: retainedFailureReadAt,
                                   needsUserIDs: needsUserIDs,
                                   paidToday: paidToday, planWords: planWords,
                                   refills: refills,
                                   playsRefills: view === dockView && isWidgetShown && !teWindowOpen && tape == nil
                                       && !changedWhilePressed && !edge.isBackgroundPressed,
                                   returnTimes: returnTimes,
                                   empty: empty, tiles: medium?.tiles)
            var result = StaticDockGeometry(hoverRects: layout.tiles, consoleButton: layout.topKey)
            let scales = sliverParameters.sizeScales
            let scale = oriented.size == .small ? scales.small : oriented.size == .large ? scales.large : scales.medium
            try result.registerSliver(hullBounds: layout.body, expandedSize: layout.body.size,
                                       edge: oriented.dockEdge, parameters: sliverParameters, scale: scale)
            let length = horizontal ? layout.body.width : layout.body.height
            for (index, reading) in samples.enumerated() {
                let tileIndex = min(index, layout.tiles.count - 1)
                let tile = layout.tiles[tileIndex]
                let station = samples[tileIndex].subscriptionID
                let start = (horizontal ? tile.minX : tile.minY) / length
                let end = (horizontal ? tile.maxX : tile.maxY) / length
                result.noticeStationBySubscription[reading.subscriptionID] = station
                result.noticeStationPositions[station] = (start + end) / 2
                result.quotaPitchRanges[reading.subscriptionID] = Double(start)...Double(end)
                result.quotaPitchSpans[reading.subscriptionID] = Double(start)...Double(end)
            }
            return result
        }
        var appearanceFallback = false
        lastAppearanceError = nil
        do {
            if usesTEWidget {
                #if DEBUG
                officialFacesForChecks += 1
                #endif
                geometry = try applyTE(dockView, passPreferences)
            } else if let appearance {
                #if DEBUG
                officialFacesForChecks += 1
                #endif
                let candidate = try appearance(dockView, rows, passPreferences)
                guard passIsCurrent(generation) else { return }
                geometry = candidate
                geometry.scaleRegistration(by: dockView.appliedGeometryScale)
            }
            else {
                try dockView.applyCommunity(rows, locale: passPreferences.language.rawValue, showsPercentages: passPreferences.showPercentages)
                geometry = .init(hoverRects: [dockView.bounds])
            }
        } catch {
            guard passIsCurrent(generation) else { return }
            appearanceFallback = usesTEWidget || appearance != nil
            if appearanceFallback {
                lastAppearanceError = error
                Logger(subsystem: "ai.modelplan.dock", category: "appearance").error("Official Dock appearance failed: \(String(describing: error), privacy: .private)")
            }
            try? dockView.applyCommunity(rows, locale: passPreferences.language.rawValue, showsPercentages: passPreferences.showPercentages)
            geometry = .init(hoverRects: [dockView.bounds])
        }
        guard passIsCurrent(generation) else { return }
        lastWorkingEffectError = workingInstallationError
        if let driver = workingDriver, let provider = workingFrameProvider,
           permitted, preferences.showDock, !appearanceFallback, !usesTEWidget,
           (!createsNativePanels || (dockView.window?.isVisible == true && dockView.window?.occlusionState.contains(.visible) == true)) {
            do {
                let profile = RenderProfile(dark: true, scale: backingScale, reduceMotion: application?.effective.reduceMotion ?? true)
                try driver.configure(view: dockView, readings: rows, profile: profile,
                                     rotation: .working, provider: { _ in provider })
            } catch { driver.stop(); lastWorkingEffectError = error }
        } else { workingDriver?.stop() }
        #if DEBUG
        paintedSubscriptionIDsForChecks.append(rows.map(\.subscriptionID))
        #endif
        workingEffectsDidConfigureForChecks?()
        publishAttention()
        model = next
        if appearanceFallback || (rows.isEmpty && !usesTEWidget && appearance == nil) {
            let factor = passPreferences.size.nozzleDiameter / DockNozzleDiameters.current.medium
            dockView.setFrameSize(CGSize(width: 210 * factor, height: 60 * factor))
            empty.stringValue = appearanceFallback ? (passPreferences.language == .english ? "Quota Bar appearance unavailable" : "额度条外观暂不可用") : (contentEmptyText ?? CommunityReaderStatusPresentation.emptyText(next, english: passPreferences.language == .english))
            empty.setAccessibilityIdentifier("dock.empty-reader-status")
            empty.font = .systemFont(ofSize: 13 * factor)
            empty.frame = dockView.bounds.insetBy(dx: 10 * factor, dy: 10 * factor)
            if empty.superview == nil { dockView.addSubview(empty) }
        } else { empty.removeFromSuperview() }
        if (!usesTEWidget && appearance == nil) || appearanceFallback {
            geometry.hoverRects = [dockView.bounds]
            let scales = sliverParameters.sizeScales
            let factor = passPreferences.size == .small ? scales.small : passPreferences.size == .large ? scales.large : scales.medium
            try? geometry.registerSliver(hullBounds: dockView.bounds, expandedSize: dockView.frame.size,
                                        edge: passPreferences.dockEdge, parameters: sliverParameters, scale: factor)
        }
        container.setFrameSize(dockView.frame.size)
        consoleButton.isHidden = geometry.consoleButton == nil
        if let rect = geometry.consoleButton { consoleButton.frame = rect }
        installIgnitionArt()
        let selected = nativeEdge(passPreferences.dockEdge)
        var nextGeometries = [selected: geometry], nextViews = [selected: dockView]
        // The same neutral rectangle is valid at every edge. Register destinations before tracking,
        // so a right-edge Community Dock can actually preview and drop on the left, bottom or top.
        if !usesTEWidget && appearance == nil {
            for orientation in DockEdgeGeometry.allowedEdges where orientation != selected {
                var candidate = geometry
                let scales = sliverParameters.sizeScales
                let factor = passPreferences.size == .small ? scales.small : passPreferences.size == .large ? scales.large : scales.medium
                try? candidate.registerSliver(hullBounds: dockView.bounds, expandedSize: dockView.frame.size,
                    edge: settingsEdge(orientation), parameters: sliverParameters, scale: factor)
                nextGeometries[orientation] = candidate; nextViews[orientation] = dockView
            }
        }
        // The official factory opts detached integration hosts into production
        // edge layouts; arbitrary injected appearances retain their own lifecycle.
        if (createsNativePanels || prepareDetachedAlternateAppearances), usesTEWidget || appearance != nil {
            // The top edge (G3-27) is drawn only while the widget rests there or is being carried:
            // an official horizontal face is costly, and a resting widget never needs it otherwise.
            // WP-17: every other edge's face is drawn only for a press or a carry (G3-27 made the top lazy first). A
            // resting widget never shows them, and drawing them on every content pass made each delivery three official
            // faces long on the main actor. `prepareDragDisplay` draws them all as the press is taken.
            let needsAlternates = carriedTo != nil || edge.isBackgroundPressed
            for (view, orientation) in zip(alternateViews, DockEdgeGeometry.allowedEdges.filter { $0 != selected && needsAlternates }) {
                var oriented = passPreferences
                oriented.dockEdge = settingsEdge(orientation)
                do {
                    #if DEBUG
                    officialFacesForChecks += 1
                    #endif
                    let face = usesTEWidget ? try applyTE(view, oriented) : try appearance?(view, rows, oriented)
                    guard var candidate = face else { continue }
                    candidate.scaleRegistration(by: view.appliedGeometryScale)
                    guard passIsCurrent(generation) else { return }
                    bindEmptyStation(to: view)
                    view.onAction = dockView.onAction
                    view.onEscape = dockView.onEscape
                    view.contextMenuForRing = dockView.contextMenuForRing
                    view.permitsAction = { [weak self, weak view] _, source in
                        guard let self, let view else { return false }
                        return self.acceptsInstrumentAction(from: view, source: source)
                    }
                    view.onNeedsFreshPresentation = dockView.onNeedsFreshPresentation
                    nextGeometries[orientation] = candidate; nextViews[orientation] = view
                } catch { view.dispose() }
            }
        }
        edgeGeometries = nextGeometries; edgeViews = nextViews
        appearanceDisplay = display
        if carriedTo != nil { return }
        if !appearanceFallback { lastPassKey = passKey }
        finishRestingPass(generation, preferences: passPreferences, display: display, topology: topology, order: order)
    }
    /// The presentation tail of a resting pass: sliver, edge preference, the card, and the edge presentation (which
    /// republishes the generation-bound Help surface and interaction binding). A kept replacement (D397) runs it too:
    /// it skips only the face, geometry and material, never this republication.
    private func finishRestingPass(_ generation: UInt64, preferences passPreferences: SettingsPreferences, display: DockDisplayArea?,
                                   topology: DockDisplayTopology, order: [String]) {
        let selected = nativeEdge(passPreferences.dockEdge)
        if sliverPrepared {
            let logical = sliverLogicalSize
            // AppKit can round the owned window to whole backing pixels. A data-only
            // update must keep that actual surface size until registered geometry changes.
            let size = preparedSliverGeometrySize == logical ? sliver.frame.size : logical
            _ = try? prepareSliver(size: size, backingScale: display?.backingScale)
        }
        let selectedID = passPreferences.followActiveDisplay ? display?.id : (passPreferences.dockDisplayID ?? topology.main?.id)
        let floats = passPreferences.dockFloating == true // the ring dock's controller ignores it
        let spot = floats ? passPreferences.dockFloatingSpot.map { DockFloatingRest(x: $0.x, ratio: $0.ratio) } : nil
        let preference = DockEdgePreference(displayID: selectedID, edge: selected, alongFraction: passPreferences.dockAlongFraction,
                                            floating: spot, floatsInPlace: floats && spot == nil)
        if edge.preference != preference { edge.setPreference(preference) }
        guard passIsCurrent(generation) else { return }
        if let cardID, cardID == Self.emptyCardID { showEmptyCard() }
        else if let cardID {
            if !order.contains(cardID) { dismissCard() }
            else if cardDrawerClose == nil { showCard(cardID) }
        }
        // B4d (owner 11-21, Pulse: a card stays while the pointer is on its ring or the card): a content replacement
        // (withdrawAdmittedContent) closes a card it does not keep, and the plugin ring's card is never kept (only
        // engine members are). The controller still presents it and its publish is de-duplicated, so nothing else
        // shows it again; the card the active controller holds is shown again here, with every showCard guard.
        else if let controller = interactionController, controller.isActive,
                let held = controller.presentation?.card.subscriptionID, held != Self.emptyCardID, order.contains(held) { showCard(held) }
        else if interactionView.emptyStationHovered { showEmptyCard() } // G3-136: a replacement keeps the hovered reason
        if permitted {
            edge.start(); edge.refresh()
            // Pixel/material changes can leave the geometric presentation equal. Flush that
            // same-frame refresh as well, including the sliver and current edge variant.
            if let presentation = edge.presentation { present(presentation) }
        }
    }
    private func makeEdge(preference: DockEdgePreference = .init(), policy: DockVisibilityPolicy = .init()) -> DockEdgeController {
        let read: () -> DockEdgeEnvironment = { [weak self] in self?.environment() ?? .init(displays: [], layouts: []) }
        let controller: DockEdgeController
        #if DEBUG
        let timing = visibilityTimingForChecks ?? (elapsedClock.flatMap { clock in edgeScheduling.map { (clock, $0) } })
        #else
        let timing = elapsedClock.flatMap { clock in edgeScheduling.map { (clock, $0) } }
        #endif
        if let (clock, scheduler) = timing {
            controller = DockEdgeController(preference: preference, policy: policy, clock: clock, scheduler: scheduler,
                                            read: read, position: PulseDockPositioning.resolve)
        } else {
            controller = DockEdgeController(preference: preference, policy: policy, read: read, position: PulseDockPositioning.resolve)
        }
        controller.carriesWidget = usesTEWidget
        controller.onScheduledSample = { [weak self] in
            guard let self, self.permitted, !self.retired else { return }
            self.pointerSurface.sampleNow()
            self.displayFollower.sample()
        }
        return controller
    }
    private func topology(of environment: DockEdgeEnvironment) -> DockDisplayTopology {
        .init(displays: environment.displays, primaryID: environment.primaryDisplayID)
    }

    private func sampleEnvironment() -> DockEdgeEnvironment {
        if let nativeEnvironment { return nativeEnvironment() }
        let topology = DockDisplayTopology.system()
        var presence = DockPresence()
        presence.mouseButtonDown = NSEvent.pressedMouseButtons != 0
        return .init(displays: topology.displays, layouts: [], primaryDisplayID: topology.primaryID,
                     pointer: NSEvent.mouseLocation, presence: presence)
    }

    private func environment() -> DockEdgeEnvironment {
        let native = sampleEnvironment()
        let displays = native.displays
        let layouts = displays.flatMap { display in
            edgeGeometries.compactMap { orientation, geometry -> DockEdgeLayout? in
                guard let view = edgeViews[orientation] else { return nil }
                return DockEdgeLayout(displayID: display.id, edge: orientation, expandedSize: view.frame.size,
                    sliverLength: geometry.sliverLength, sliverThickness: geometry.sliverThickness,
                    hoverRects: geometry.hoverRects.isEmpty ? [view.bounds] : geometry.hoverRects,
                    alongAnchor: geometry.sliverAlongAnchor)
            }
        }
        var presence = native.presence
        presence.enabled = preferences.showDock; presence.autoHide = preferences.autoHide
        presence.lifecycleActive = permitted && !retired
        presence.allowedOverFullscreen = native.presence.allowedOverFullscreen || preferences.showOverFullscreen
        presence.menuActuallyOpen = menuOpen; presence.locating = locating || helpMapHold || spotlightHold
        presence.cardFocused = cardHasKeyboardFocus || interactionView.keyboardTargetID != nil || topKeyHasKeyboardFocus
        // Preview does not claim to detect another app's fullscreen state or activate another Space.
        var auxiliary = cardPanel?.isVisible == true ? cardPanel?.frame : (!createsNativePanels ? native.cardFrame : nil)
        if overflowPanel?.isVisible == true, let frame = overflowPanel?.frame { auxiliary = auxiliary.map { $0.union(frame) } ?? frame }
        return .init(displays: displays, layouts: layouts, primaryDisplayID: native.primaryDisplayID,
            pointer: native.pointer, presence: presence, cardFrame: auxiliary)
    }
    private func acceptsInstrumentAction(from view: DockInstrumentView, source: DockActionSource) -> Bool {
        guard !createsNativePanels || view.superview === container else { return false }
        guard edge.acceptsPress(keyboardOrAccessibility: source == .accessibility) else { return false }
        // The gate samples current geometry and can synchronously switch the displayed edge.
        return !createsNativePanels || view.superview === container
    }
    var tePrimaryModel: ((String, Date) -> (value: String, partial: Bool)?)?
    func activateTETile(_ id: String) -> Bool {
        let anchor = interactionView.interactionAnchor(id)
        guard usesTEWidget, cockpitEntryEnabled, permitted, !retired, !retiring,
              anchor != nil || interactionController?.presentation?.overflowIDs.contains(id) == true,
              model?.inputs.contains(where: { $0.id == id }) == true else { return false }
        let frame = anchor.flatMap { anchor in
            interactionView.window.map { $0.convertToScreen(interactionView.convert(anchor, to: nil)) }
        } ?? widgetScreenFrame
        let point = frame.map { CGPoint(x: $0.midX, y: $0.midY) } ?? NSEvent.mouseLocation
        guard teWidgetEntryRequested?(id, point) == true else { return false }
        closeHeldCardEverywhere()
        return true
    }
    /// "+N" of the medium face takes the top key's entry (#2624): the Deck with every subscription, which holds the hidden ones.
    private func openTEDeck(from tile: CGRect, in view: DockInstrumentView) -> Bool {
        guard usesTEWidget, cockpitEntryEnabled, permitted, !retired, !retiring else { return false }
        let frame = view.window.map { $0.convertToScreen(view.convert(tile, to: nil)) } ?? widgetScreenFrame
        let point = frame.map { CGPoint(x: $0.midX, y: $0.midY) } ?? NSEvent.mouseLocation
        guard teWidgetEntryRequested?(nil, point) == true else { return false }
        closeHeldCardEverywhere()
        // A list the other face left open has no press of its own any more.
        if let controller = interactionController, controller.presentation?.overflowIDs.isEmpty == false { controller.toggleOverflow() }
        return true
    }
    private func nativeEdge(_ value: SettingsDockEdge) -> DockEdge {
        switch value { case .left: return .left; case .right: return .right; case .bottom: return .bottom; case .top: return .top }
    }
    private func settingsEdge(_ value: DockEdge) -> SettingsDockEdge {
        switch value { case .left: return .left; case .right: return .right; case .bottom: return .bottom; case .top: return .top }
    }
    var visibilityPolicy: DockVisibilityPolicy {
        // The shipped widget runs the approved strip policy; archived appearances keep the one they were drawn for.
        // The dwell stays the user's saved choice (150 ms unless changed).
        var value = usesTEWidget ? DockVisibilityPolicy.widget : DockVisibilityPolicy()
        value.revealDwell = Double(preferences.revealMilliseconds) / 1000
        value.wakeDepth = sliverParameters.trackingDepth
        return value
    }
    private var motionClock: () -> TimeInterval {
        #if DEBUG
        if let timing = visibilityTimingForChecks { return timing.clock }
        #endif
        return elapsedClock ?? { CACurrentMediaTime() }
    }
    /// Turns the strip motion to `shown` and returns the progress the transition starts from. A change that is not
    /// animated (first show, a carry, a return from suppression) settles at once.
    private func retargetStripMotion(shown: Bool, animated: Bool) -> Double {
        guard animated else { stripMotion = .init(shown: shown); return stripMotion.progress }
        let now = motionClock()
        do { try stripMotion.setShown(shown, at: now) }
        catch {
            // The clock was replaced or ran backwards: play the whole transition.
            stripMotion = .init(shown: !shown)
            try? stripMotion.setShown(shown, at: now)
        }
        return stripMotion.progress
    }
    /// The app's widget is always on an edge, never floating.
    private var stripIsTabStop: Bool {
        guard permitted, !retired, !retiring, let state = edge.presentation?.state else { return false }
        return DockWidgetStripKeyboard.isTabStop(surface: state, floating: false)
    }
    private func focusStrip() {
        guard stripIsTabStop, let dock = panel as? PulseDockPanel, sliver.window === dock, dock.takeKeyboard() else { return }
        dock.makeFirstResponder(sliver)
    }
    private func activateStrip(_ key: DockWidgetStripKeyboard.Key) -> Bool {
        guard permitted, !retired, !retiring, let state = edge.presentation?.state,
              let activation = DockWidgetStripKeyboard.activate(key, surface: state, floating: false) else { return false }
        guard activation.intent == .reveal else { return false }
        edge.reveal()
        if activation.focusTopKey, edge.presentation?.state == .expanded { focusTopKey() }
        return true
    }
    /// Without a usable top key (the Deck entry is off) the first subscription takes the focus.
    private func focusTopKey() {
        guard let dock = panel as? PulseDockPanel, dock.takeKeyboard() else { return }
        let usable = consoleButton.isEnabled && !consoleButton.isHiddenOrHasHiddenAncestor && consoleButton.window === dock
        dock.makeFirstResponder(usable ? consoleButton : interactionView)
        edge.refresh()
    }
    /// The focused top key keeps the widget expanded, as a focused ring or card does.
    private var topKeyHasKeyboardFocus: Bool {
        guard let dock = panel as? PulseDockPanel else { return false }
        return dock.holdsKeyboard && dock.firstResponder === consoleButton
    }
    private var presentationGeometry: StaticDockGeometry {
        edge.presentation?.placement.flatMap { edgeGeometries[$0.edge] } ?? geometry
    }
    private func makePanel(forDock: Bool = false) -> NSPanel {
        let value: NSPanel
        if forDock {
            let dock = PulseDockPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            dock.mouseHandler = self
            if let nativeEnvironment {
                dock.pointerLocation = { nativeEnvironment().pointer }
            }
            dock.onKeyboardReleased = { [weak self] in
                self?.sliver.needsDisplay = true
                self?.refreshCardFocusSoon()
            }
            value = dock
        } else {
            value = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        }
        value.isFloatingPanel = true; value.level = CockpitWindowController.widgetLevel; value.isOpaque = false
        value.backgroundColor = .clear; value.hasShadow = false; value.hidesOnDeactivate = false
        value.isReleasedWhenClosed = false; value.collectionBehavior = panelCollectionBehavior
        return value
    }
    /// Docked, the widget's body goes on past the screen edge: no cut edge and no corners on that side.
    private func syncDockedSide(_ value: DockEdgePresentation) {
        guard usesTEWidget, let placement = value.placement else { return }
        (edgeViews[placement.edge] ?? dockView).setTEWidgetDockedEdge(placement.floating == nil ? placement.edge : nil)
    }
    /// The widget's shadow while it is off every edge; the dock panel must already be on screen.
    private func syncDetachedShadow(_ value: DockEdgePresentation) {
        guard usesTEWidget, value.state == .expanded, value.placement?.floating != nil,
              let panel, panel.isVisible else { detachedShadow?.detach(); return }
        let shadow = detachedShadow ?? TEOuterShadowPanel()
        detachedShadow = shadow
        shadow.place(under: panel, radius: 9, cast: .floatingWidget)
    }
    /// The card's shadow around the card's window where it is now. The TE card wears the shadow of the other TE
    /// windows; any other card takes the window server's.
    private func placeCardShadow() {
        guard let cardPanel else { return }
        cardPanel.hasShadow = !usesTEWidget
        guard usesTEWidget else { cardShadow?.detach(); return }
        let shadow = cardShadow ?? TEOuterShadowPanel()
        cardShadow = shadow
        shadow.place(under: cardPanel, radius: Self.teCardRadius,
                     cast: .window(dark: Self.teWidgetIsDark(preferences.te.appearance, in: interactionView)))
    }
    /// A closed drawer left the shadow faded out; a card placed without one, such as the reason card, has all of it.
    private func showWholeCardShadow() {
        guard usesTEWidget, let layer = cardShadow?.contentView?.layer, layer.opacity != 1 else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        layer.opacity = 1
        CATransaction.commit()
    }
    private func orderOutDockPanel() {
        detachedShadow?.detach()
        panel?.orderOut(nil)
    }
    private func publishPlacementObservation(_ value: DockEdgePresentation?) {
        guard let callback = onPlacementObserved else { return }
        let placement: DockEdgePlacement?
        if permitted, !retired, application != nil, let value, value.paintedFrame != nil,
           !createsNativePanels || panel?.isVisible == true {
            placement = value.placement
        } else { placement = nil }
        let intent = edge.preference
        let recovering = placement.map { actual in
            // Follow mode supplies its observed display; automatic following is not persisted.
            (intent.displayID.map { $0 != actual.displayID } ?? false)
                || intent.edge != actual.edge
                || abs(intent.alongFraction - actual.alongFraction) > 1e-9
        } ?? false
        let observation = PlacementObservation(placement: placement, recovering: recovering)
        guard observation != lastPlacementObservation else { return }
        // Record before delivery: context updates can synchronously re-enter the Host.
        lastPlacementObservation = observation
        callback(observation.placement, observation.recovering)
    }
    private func bindBackgroundMovement(_ value: DockEdgePresentation) {
        // A held carry keeps its handler on every view: a carry onto another edge swaps that edge's view in, but the
        // pointer's drag and release still arrive at the view that took the press. Clearing it there stranded the
        // held drag (no release, no later carry). The binding is exact again at the first present after the drop.
        if !edge.isBackgroundPressed {
            dockView.backgroundDragDelegate = nil
            alternateViews.forEach { $0.backgroundDragDelegate = nil }
        }
        edge.dragRegions = nil
        guard permitted, !retired, value.state == .expanded else { return }
        let orientation = value.placement?.edge ?? nativeEdge(preferences.dockEdge)
        let view = edgeViews[orientation] ?? dockView
        let current = edgeGeometries[orientation] ?? geometry
        if let regions = current.dragRegions ?? view.registeredDragRegions(excluding: current.consoleButton.map { [$0] } ?? []) {
            edge.dragRegions = regions; view.backgroundDragDelegate = edge
        }
    }
    private func makePointerSurface() -> PulsePanelPointerSurface {
        let surface = PulsePanelPointerSurface(pointSource: pointerSampleSource, externallySampled: true)
        surface.onChange = { [weak self] _ in
            guard let self, self.permitted, !self.retired, !self.rendering else { return }
            // Local samples invalidate input observation. Resolve fresh global
            // pointer/card/wake facts through the one controller; nil is not
            // presumed outside because the pointer may be over a separate card.
            self.edge.refresh()
            self.interactionController?.refresh()
            self.updateNozzleMagnification()
            self.publishDockHelpInteraction()
        }
        return surface
    }
    private func bindPointerInput(_ value: DockEdgePresentation, content: NSView? = nil) {
        guard permitted, !retired, value.paintedFrame != nil else { pointerSurface.stop(); return }
        let target: NSView
        if let content { target = content }
        else {
            switch value.state {
            case .expanded: target = container
            case .sliver: target = sliver
            case .suppressed: pointerSurface.stop(); return
            }
        }
        if pointerSurface.superview !== target {
            pointerSurface.stop(); pointerSurface.removeFromSuperview()
            target.addSubview(pointerSurface, positioned: .below, relativeTo: nil)
            pointerSurface.reportAgain()
        }
        pointerSurface.frame = target.bounds
        pointerSurface.autoresizingMask = [.width, .height]
        pointerSurface.setActive(true)
    }
    private func present(_ value: DockEdgePresentation) {
        // During a carry, the same surface only needs to move. Keep its live menu, tracking areas,
        // ignition art and backing store until the layout changes or the drag ends.
        let carryLayout = value.moving ? value.placement?.layout : nil
        if let carryLayout, carryLayout == presentedCarryLayout,
           permitted, !retired, let panel, panel.isVisible, panel.contentView === container,
           let frame = value.paintedFrame, frame.size == panel.frame.size {
            if panel.frame.origin != frame.origin { panel.setFrameOrigin(frame.origin) }
            syncDockedSide(value)
            syncDetachedShadow(value)
            publishPlacementObservation(value)
            return
        }
        presentedCarryLayout = nil
        syncDockedSide(value)
        defer {
            // The controller is still sampling during onPresent. Apply a queued
            // reveal after this delivery so its own reveal intent can be sampled.
            if pendingUserReveal, value.paintedFrame != nil {
                Task { @MainActor [weak self] in self?.fulfillUserReveal() }
            }
            publishDockHelpSurface(value)
            updateNozzleMagnification()
            if !rendering { bindInteractionInput(); interactionController?.refresh() }
        }
        // A withdrawn surface must not accept late tracking from its old menus.
        if value.paintedFrame == nil {
            dockMenuGeneration &+= 1
            retireTrackedDockMenu()
        }
        // Native panels and the no-window construction checks share this actual input binding.
        bindBackgroundMovement(value)
        guard createsNativePanels else {
            bindPointerInput(value); publishPlacementObservation(value)
            reportWidgetShown(permitted && !retired && value.paintedFrame != nil && value.state == .expanded); return
        }
        guard permitted, !retired, let frame = value.paintedFrame else {
            attentionWasExpanded = false; pointerSurface.stop(); presentedSurfaceState = nil; collapseGhost.stop()
            orderOutDockPanel(); publishPlacementObservation(nil); reportVisibility(false); return
        }
        if panel == nil {
            let newPanel = makePanel(forDock: true)
            panel = newPanel
            NotificationCenter.default.addObserver(self, selector: #selector(dockHelpOcclusionChanged(_:)),
                name: NSWindow.didChangeOcclusionStateNotification, object: newPanel)
        }
        guard let panel else { publishPlacementObservation(nil); return }
        let previousState = panel.isVisible ? presentedSurfaceState : nil
        // Record now: AppKit can re-enter present() while this one orders the panel in.
        presentedSurfaceState = value.state
        let motionEdge = value.placement?.edge ?? nativeEdge(preferences.dockEdge)
        let reduceMotion = application?.effective.reduceMotion ?? true
        // D-9 collapse: the last expanded image fades out sliding toward the edge, in its own
        // click-through panel, while this panel shows the sliver at once (no state is delayed).
        let collapses = value.state == .sliver && previousState == .expanded && panel.contentView === container && !value.moving
        let reveals = value.state == .expanded && previousState == .sliver && !value.moving
        // A reversal starts from where the running transition is now.
        let motionStart = previousState == value.state ? stripMotion.progress
            : retargetStripMotion(shown: value.state == .expanded, animated: collapses || reveals)
        if collapses {
            collapseGhost.play(snapshotOf: container, frame: panel.frame, level: panel.level, edge: motionEdge, reduceMotion: reduceMotion,
                               from: motionStart)
        } else if value.state == .expanded { collapseGhost.stop() }
        panel.level = value.moving ? .statusBar : CockpitWindowController.widgetLevel
        panel.setFrame(frame, display: false)
        panel.collectionBehavior = panelCollectionBehavior
        let content: NSView
        switch value.state {
        case .expanded:
            let orientation = value.placement?.edge ?? nativeEdge(preferences.dockEdge)
            let view = edgeViews[orientation] ?? dockView
            for child in container.subviews where child is DockInstrumentView && child !== view { child.removeFromSuperview() }
            if view.superview !== container { container.addSubview(view, positioned: .below, relativeTo: consoleButton) }
            container.setFrameSize(view.frame.size)
            let current = edgeGeometries[orientation] ?? geometry
            consoleButton.isHidden = current.consoleButton == nil
            if let rect = current.consoleButton { consoleButton.frame = rect }
            installIgnitionArt()
            content = container
        case .sliver:
            do { content = try prepareSliver(size: panel.frame.size) }
            catch { pointerSurface.stop(); orderOutDockPanel(); publishPlacementObservation(nil); reportVisibility(false); return }
        case .suppressed: attentionWasExpanded = false; pointerSurface.stop(); presentedSurfaceState = nil; collapseGhost.stop(); orderOutDockPanel(); publishPlacementObservation(nil); reportVisibility(false); return
        }
        let swapsContent = panel.contentView !== content
        if swapsContent { panel.contentView = content }
        // The keyboard was on the strip when the pointer opened the widget: it is back on the strip once that is.
        if swapsContent, value.state == .sliver, (panel as? PulseDockPanel)?.holdsKeyboard == true { panel.makeFirstResponder(sliver) }
        // G3-114: an open card is closed when a carry starts (Pulse FUC:204-206), through the interaction
        // environment's `carrying`; it is never re-placed under a moving widget.
        bindPointerInput(value, content: content)
        // Keep the AppKit tracking instance attached while the surface redraws.
        // D376: a plugin ring's own menu stays with its ring; the view's plain menu is the widget menu.
        let contextualMenu = trackedDockMenu.flatMap { $0 === ringSpecificMenu ? nil : $0 } ?? menu()
        content.menu = contextualMenu
        content.subviews.forEach { $0.menu = contextualMenu }
        #if MODELPLAN_DOCK_NATIVE_JOURNEY
        if suppressJourneyOrderIn { return }
        #endif
        if !panel.isVisible, let dockPanel = panel as? PulseDockPanel {
            dockPanel.orderInAtPlacement { granted in
                guard let placement = value.placement,
                      let display = topology(of: sampleEnvironment()).display(placement.displayID) else { return nil }
                if placement.floating != nil { return frame } // Re-attaching would move a floating widget to an edge.
                return PulseRestingPlacement.replaceGranted(granted, requested: frame, edge: placement.edge,
                                                             visible: display.usableFrame)
            }
        } else {
            panel.displayIfNeeded()
            panel.orderFrontRegardless()
        }
        // D-9 reveal: the expanded content fades in from 14 pt toward the edge.
        if panel.isVisible, reveals {
            DockRevealMotion.reveal(container, edge: motionEdge, reduceMotion: reduceMotion, from: motionStart); revealAnimationsForChecks += 1
        }
        syncDetachedShadow(value)
        presentedSurfaceState = panel.isVisible ? value.state : nil
        presentedCarryLayout = panel.isVisible ? carryLayout : nil
        if panel.isVisible, value.state == .expanded, !attentionWasExpanded { acknowledgeDockReveal() }
        attentionWasExpanded = panel.isVisible && value.state == .expanded
        if panel.isVisible { pulsePresentedNotices(value) }
        publishPlacementObservation(value)
        reportVisibility(panel.isVisible, expanded: value.state == .expanded)
        #if DEBUG && MODELPLAN_U5_REAL_INPUT
        U5RealInputObservation.install(self, panel: panel)
        #endif
    }
    /// Samples only registered, hit-testable body/grip points. Missing geometry
    /// remains absent; a panel frame is never substituted for an actual anchor.
    private func dockHelpDragAnchor(in view: DockInstrumentView, regions: DockBackgroundDragRegions) -> CGRect? {
        DockHelpAnchorSearch.find(paths: regions.grips + [regions.body],
                                  visible: view.visibleRect, contains: regions.contains)
    }
    private func withdrawDockHelpSurface() {
        guard lastDockHelpSurface != nil else {
            if !permitted || retired { consoleButton.clearHelpFocus() }
            return
        }
        lastDockHelpSurface = nil; dockHelpInputGeneration = nil
        consoleButton.clearHelpFocus()
        publishDockHelpInteraction()
        dockHelpSurfaceDidChange?(nil)
    }
    @objc private func dockHelpOcclusionChanged(_ notification: Notification) {
        guard let current = edge.presentation else { withdrawDockHelpSurface(); return }
        reportVisibility(panel?.isVisible == true, expanded: current.state == .expanded)
        publishDockHelpSurface(current)
    }
    func isCurrentDockHelpSurface(_ value: DockHelpSurface) -> Bool {
        guard !retired, !retiring, permitted, preferences.showDock, lastDockHelpSurface == value,
              dockHelpInputGeneration == inputGeneration,
              let panel, panel.isVisible, !panel.isMiniaturized, panel.alphaValue > 0,
              panel.occlusionState.contains(.visible), edge.presentation?.state == .expanded else { return false }
        return true
    }
    func dockHelpBlockingRects(_ value: DockHelpSurface) -> [CGRect] {
        guard isCurrentDockHelpSurface(value), let panel else { return [] }
        var result = [panel.frame]
        if let cardPanel, cardPanel.isVisible { result.append(cardPanel.frame) }
        if let overflowPanel, overflowPanel.isVisible { result.append(overflowPanel.frame) }
        return result
    }
    func dockHelpMapBlockingRects(_ value: DockHelpSurface) -> [CGRect] {
        guard isCurrentDockHelpSurface(value), let panel else { return [] }
        let view = interactionView
        var result = (model?.inputs ?? []).compactMap { input -> CGRect? in
            guard let rect = view.helpReadoutAnchor(input.id), view.visibleRect.contains(rect) else { return nil }
            return panel.convertToScreen(view.convert(rect, to: nil))
        }
        if let cardPanel, cardPanel.isVisible { result.append(cardPanel.frame) }
        if let overflowPanel, overflowPanel.isVisible { result.append(overflowPanel.frame) }
        return result
    }
    /// The widget's own panel: Help map captions sit beside it, never over its rings.
    func dockHelpMapAvoidRects(_ value: DockHelpSurface) -> [CGRect] {
        guard isCurrentDockHelpSurface(value), let panel else { return [] }
        return [panel.frame]
    }
    func dockHelpWindowPolicy(_ value: DockHelpSurface) -> (NSWindow.SharingType, NSWindow.CollectionBehavior)? {
        guard isCurrentDockHelpSurface(value), let panel else { return nil }
        return (panel.sharingType, panel.collectionBehavior)
    }
    /// The presenter supplies the same title and body it displayed, after its own dwell.
    /// An older surface or focus receipt cannot overwrite or clear the current control.
    @discardableResult func setDockHelpAccessibilityExplanation(
        _ text: String?, for interaction: DockHelpInteraction, on surface: DockHelpSurface
    ) -> Bool {
        guard isCurrentDockHelpSurface(surface), !surface.dragging, interaction.source == .keyboard,
              currentDockHelpInteraction == interaction, focusedDockHelpAnchorID == interaction.anchor.id else { return false }
        if interaction.anchor.id == "dock.ignition" {
            consoleButton.setAccessibilityHelp(text)
            return true
        }
        return interactionView.setFocusedHelpExplanation(text, for: interaction.anchor.id)
    }

    var focusedDockHelpAnchorID: String? {
        guard permitted, !retired, edge.presentation?.state == .expanded, edge.presentation?.moving != true,
              interactionController?.hasCapture != true else { return nil }
        return consoleButton.hasHelpFocus ? "dock.ignition" : interactionView.focusedHelpAnchorID
    }

    private func clearDockHelpAccessibilityExplanation() {
        consoleButton.setAccessibilityHelp(nil)
        dockView.clearFocusedHelpExplanation()
        alternateViews.forEach { $0.clearFocusedHelpExplanation() }
    }

    private func publishDockHelpInteraction() {
        let next: DockHelpInteraction?
        if let surface = currentDockHelpSurface, !surface.dragging,
           interactionController?.hasCapture != true, let panel {
            let view = interactionView
            if let focused = focusedDockHelpAnchorID,
               let anchor = surface.mapAnchors.first(where: { $0.id == focused && $0.visible }) {
                next = .init(anchor: anchor, source: .keyboard)
            } else if let pointer = environment().pointer {
                let local = view.convert(panel.convertPoint(fromScreen: pointer), from: nil)
                let targetID = view.helpAnchorID(atLocal: local)
                let anchor = surface.mapAnchors.first { $0.visible && $0.id == targetID }
                    ?? surface.mapAnchors.first {
                        guard $0.visible, $0.rect.contains(pointer) else { return false }
                        if $0.id == "dock.ignition" {
                            return consoleButton.isEnabled && !consoleButton.isHiddenOrHasHiddenAncestor
                        }
                        return $0.id == "dock.move" || $0.id == "dock.card"
                    }
                next = anchor.map { .init(anchor: $0, source: .pointer) }
            } else { next = nil }
        } else { next = nil }
        // A fresh focus visit gets a new receipt, but repeated samples of one visit stay silent.
        guard next?.anchor != currentDockHelpInteraction?.anchor ||
                next?.source != currentDockHelpInteraction?.source else { return }
        clearDockHelpAccessibilityExplanation()
        currentDockHelpInteraction = next
        dockHelpInteractionDidChange?(next)
    }

    private func publishDockHelpSurface(_ value: DockEdgePresentation) {
        guard createsNativePanels, !retired, !retiring, permitted, preferences.showDock, value.state == .expanded,
              let panel, panel.isVisible, !panel.isMiniaturized, panel.alphaValue > 0,
              panel.occlusionState.contains(.visible) else { withdrawDockHelpSurface(); return }
        let orientation = value.placement?.edge ?? nativeEdge(preferences.dockEdge)
        let view = edgeViews[orientation] ?? dockView
        guard view.window === panel, !view.isHiddenOrHasHiddenAncestor else { withdrawDockHelpSurface(); return }
        defer { publishDockHelpInteraction() }
        let current = edgeGeometries[orientation] ?? geometry
        func screenRect(_ rect: CGRect) -> CGRect? {
            guard !rect.isNull, !rect.isInfinite, rect.width > 0, rect.height > 0,
                  view.visibleRect.contains(rect) else { return nil }
            let global = panel.convertToScreen(view.convert(rect, to: nil))
            guard global.origin.x.isFinite, global.origin.y.isFinite,
                  global.width.isFinite, global.height.isFinite else { return nil }
            return global
        }
        var anchors: [FirstUseHintKind: CGRect] = [:]
        if let hull = view.registeredHullBounds, let global = screenRect(hull) {
            anchors[.findWidget] = global
        }
        if let id = model?.inputs.first(where: { view.interactionAnchor($0.id) != nil })?.id,
           let local = view.interactionAnchor(id), let global = screenRect(local) {
            anchors[.ringRefresh] = global
        }
        if cockpitEntryEnabled, !consoleButton.isHiddenOrHasHiddenAncestor,
           consoleButton.window === panel, consoleButton.bounds.width > 0, consoleButton.bounds.height > 0,
           consoleButton.visibleRect.contains(consoleButton.bounds) {
            let global = panel.convertToScreen(consoleButton.convert(consoleButton.bounds, to: nil))
            if global.origin.x.isFinite, global.origin.y.isFinite,
               global.width.isFinite, global.height.isFinite { anchors[.ignition] = global }
        }
        if let regions = current.dragRegions ?? view.registeredDragRegions(excluding: current.consoleButton.map { [$0] } ?? []),
           let drag = dockHelpDragAnchor(in: view, regions: regions), let global = screenRect(drag) {
            anchors[.drag] = global
        }
        var mapAnchors: [DockRequestedHelpAnchor] = []
        for (index, rect) in view.registeredGripRects.enumerated() {
            if let global = screenRect(rect) {
                mapAnchors.append(.init(id: "dock.grip.\(index)", region: .dockMove, rect: global, visible: true))
            }
        }
        if let grip = anchors[.drag] { mapAnchors.append(.init(id: "dock.move", region: .dockMove, rect: grip, visible: true)) }
        if let ignition = anchors[.ignition] { mapAnchors.append(.init(id: "dock.ignition", region: .ignition, rect: ignition, visible: true)) }
        for input in model?.inputs ?? [] {
            if let local = view.interactionAnchor(input.id), let rect = screenRect(local) {
                mapAnchors.append(.init(id: "dock.nozzle." + input.id, region: .nozzle, rect: rect, visible: true))
            }
            if let local = view.helpRingsAnchor(input.id), let rect = screenRect(local) {
                mapAnchors.append(.init(id: "dock.rings." + input.id, region: .rings, rect: rect, visible: true))
            }
            if let local = view.helpReadoutAnchor(input.id), let rect = screenRect(local) {
                mapAnchors.append(.init(id: "dock.number." + input.id, region: .number, rect: rect, visible: true))
            }
            if let local = view.helpNoticeAnchor(input.id), let rect = screenRect(local) {
                mapAnchors.append(.init(id: "dock.notice." + input.id, region: .eventDot, rect: rect, visible: true))
            }
        }
        if !card.isHidden, let cardPanel, cardPanel.isVisible, cardPanel.occlusionState.contains(.visible),
           card.window === cardPanel, card.bounds.width > 0, card.bounds.height > 0 {
            let language: InstrumentLanguage = preferences.language == .chinese ? .chinese : .english
            let rect = cardPanel.convertToScreen(card.convert(card.bounds, to: nil))
            mapAnchors.append(.init(id: "dock.card", region: .rings, rect: rect, visible: true,
                                    caption: HelpCatalog(language).explanation(.dockQuota).body))
        }
        let previous = lastDockHelpSurface
        let sameLayout = previous?.anchors == anchors && previous?.mapAnchors == mapAnchors && dockHelpInputGeneration == inputGeneration
        var next = DockHelpSurface(revealID: previous?.revealID ?? UUID(),
                                   layoutID: sameLayout ? (previous?.layoutID ?? UUID()) : UUID(),
                                   visible: true, dragging: value.moving, anchors: anchors)
        next.mapAnchors = mapAnchors
        guard next != previous else { return }
        clearDockHelpAccessibilityExplanation()
        lastDockHelpSurface = next; dockHelpInputGeneration = inputGeneration
        dockHelpSurfaceDidChange?(next)
    }
    /// Consume a first appearance only on the surface actually presented.
    private func pulsePresentedNotices(_ value: DockEdgePresentation) {
        let reduced = (application?.effective.reduceMotion ?? true) || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        switch value.state {
        case .expanded:
            let orientation = value.placement?.edge ?? nativeEdge(preferences.dockEdge)
            let view = edgeViews[orientation] ?? dockView
            pulseDockNotices(view, reduced: reduced)
        case .sliver:
            for mark in sliver.noticeMarks {
                let first = attention.firstAppearance(of: mark.notice.key, on: .sliver)
                if first && !reduced { _ = sliver.pulseNotice(mark.notice.key) }
            }
        case .suppressed: break
        }
    }
    private func pulseDockNotices(_ view: DockInstrumentView, reduced: Bool) {
        for (key, notice) in view.visibleNoticesForPulse {
            let first = attention.firstAppearance(of: notice.key, on: .dock)
            if first && !reduced { _ = view.pulseNotice(key) }
        }
    }
    @_spi(DockResourceChecks) public func pulseDockNoticesForChecks(reduced: Bool) {
        pulseDockNotices(dockView, reduced: reduced)
    }
    private var sliverLogicalSize: CGSize {
        let current = presentationGeometry
        return (edge.presentation?.placement?.edge ?? nativeEdge(preferences.dockEdge)).isHorizontal
            ? CGSize(width: current.sliverLength, height: current.sliverThickness)
            : CGSize(width: current.sliverThickness, height: current.sliverLength)
    }
    private func quotaReadingsForSliver() -> [DockSliverQuotaInput] {
        guard !usesTEWidget, preferences.sliverAlert, let model else { return [] }
        let inputs = Dictionary(uniqueKeysWithValues:model.inputs.map { ($0.id,$0) })
        guard let order = try? memberSafePreferences.presentedSubscriptionIDs(model.inputs.map(\.id)) else { return [] }
        let view = interactionView
        let pitches = presentationGeometry.quotaPitchRanges
        func ink(_ role:DockQuotaStatus) -> DockInk {
            if let supplied = view.quotaInk(for:role) { return supplied }
            let fallback:NSColor
            switch role { case .warning: fallback = UIToken.warn; case .critical: fallback = UIToken.crit; case .normal,.unknown: fallback = .secondaryLabelColor }
            guard let rgb = fallback.usingColorSpace(.sRGB) else { return DockInk(0.5,0.5,0.5) }
            return DockInk(Double(rgb.redComponent),Double(rgb.greenComponent),Double(rgb.blueComponent),Double(rgb.alphaComponent))
        }
        let now = currentDate()
        return order.compactMap { id in
            guard let input = inputs[id], let pitch=pitches[id] else { return nil }
            // The model already withholds unproven values; evaluate expiry/selection again at presentation time.
            let reading = try? DockInstrumentProjection.evaluate(memberSafePreferences.applying(to:input),now:now,redBelow:effectiveRedBelow)
            let status = reading?.status ?? .unknown
            let role:DockQuotaStatus? = status == .warning || status == .critical ? status:nil
            return .init(subscriptionID:id,remainingPercent:reading?.remainingPercent,quotaRole:role,ink:role.map(ink),from:pitch.lowerBound,through:pitch.upperBound,
                         span:presentationGeometry.quotaPitchSpans[id])
        }
    }
    private func teStrip() -> DockTEStrip {
        let mustAct = Set(model?.presentationRows.values.filter(\.needsUser).map { $0.input.id } ?? [])
        let on = preferences.sliverAlert
        return DockTEStrip(dark: Self.teWidgetIsDark(preferences.te.appearance, in: interactionView),
                           edge: edge.presentation?.placement?.edge ?? nativeEdge(preferences.dockEdge),
                           marks: on ? interactionView.teStripMarks(mustAct: mustAct) : [], unread: on ? teUnreadCount : 0)
    }
    /// Uses the same bounded view preparation in native presentation and no-window checks.
    func prepareSliver(size: CGSize, backingScale: Int? = nil) throws -> DockSliverView {
        guard !retired else { throw DockArtworkError.invalidManifest }
        do {
            let geometry = presentationGeometry
            applyNewsLooks()
            let projection = try attention.project(attentionSignals, stationBySubscription: geometry.noticeStationBySubscription,
                                                   sliverAlerts: preferences.sliverAlert, at: currentDate())
            var marks = [String: DockSliverNoticeMark]()
            for dot in projection.dots {
                guard let position = geometry.noticeStationPositions[dot.stationID] else { continue }
                if let old = marks[dot.stationID], old.notice.rank <= dot.notice.rank { continue }
                marks[dot.stationID] = DockSliverNoticeMark(position: position, notice: dot.notice, unit: geometry.noticeUnit)
            }
            // The TE strip has its own monochrome marks only: no notice dot and no quota colour reaches it.
            sliver.teStrip = usesTEWidget ? teStrip() : nil
            sliver.noticeMarks = usesTEWidget ? [] : marks.values.sorted { $0.position == $1.position ? $0.notice.key.subscriptionID < $1.notice.key.subscriptionID : $0.position < $1.position }
            let nativeScale = backingScale
                ?? topology(of: sampleEnvironment()).display(edge.presentation?.placement?.displayID)?.backingScale
                ?? geometry.sliverScale
            try sliver.apply(image: geometry.sliverImage, logicalSize: size, scale: min(nativeScale, geometry.sliverScale),
                             accessibilityLabel: sliver.teStrip?.spokenLabel(chinese: preferences.language != .english)
                                 ?? EngineRowsText.showQuotaWidget.value(preferences.language), quotaReadings: quotaReadingsForSliver())
            sliverPrepared = true; preparedSliverGeometrySize = sliverLogicalSize
            return sliver
        } catch { sliverPrepared = false; preparedSliverGeometrySize = nil; throw error }
    }
    /// D376: the right-click menu of the ring `id`: a plugin ring's is "Turn Off <plugin>…", a separator, then the widget
    /// menu unchanged. Nil for a subscription ring (it keeps the plain widget menu).
    func ringMenu(_ id: String) -> NSMenu? {
        pluginCloseItem(id) == nil ? nil : menu(ringID: id)
    }
    /// D376: "Turn Off <plugin>…" for a plugin ring's Dock ID, while the widget can act and the app wired the close.
    private func pluginCloseItem(_ id: String) -> DockMenuPresentationItem? {
        guard permitted, !lifecycleSuspended, ResourceDockBridge.pluginID(dockID: id) != nil,
              let request = pluginCloseRequested, let title = pluginCloseTitle?(id) else { return nil }
        return .init(title: title, accessibilityID: "dock.menu.closePlugin", action: { [weak self] in
            // The card goes away when the confirmation opens.
            self?.closeHeldCardEverywhere()
            request(id)
        })
    }
    /// D376: the plugin card's right-click menu: the one "Turn Off <plugin>…" item.
    func pluginCardMenu(_ id: String) -> NSMenu? {
        guard let item = pluginCloseItem(id) else { return nil }
        let component = DockSliverMenu(labels: [:], handlers: [:])
        // Hold the menu before handing it its delegate: after retainWithMenu the component keeps it only weakly.
        let menu = component.menu
        component.retainWithMenu()
        component.replace(with: [item])
        return menu
    }
    func menu(ringID: String? = nil) -> NSMenu {
        let component = DockSliverMenu(labels: [:], handlers: [:])
        component.owner = self
        let menu = component.menu
        let generation = dockMenuGeneration
        component.onMenuActuallyOpen = { [weak self, weak menu] open in
            guard let self, let menu, self.dockMenuGeneration == generation else { return }
            if open { self.menuWillOpen(menu) }
            else { self.menuDidClose(menu) }
        }
        component.retainWithMenu()
        // G3-28 + owner HIG decision (11-06): [Auto-Collapse ✓, Settings…] — [Quit ModelPlan].
        // D37 (11-06): no shortcut hints in this contextual menu; ⌘, and ⌘Q stay in the status menu.
        // No Hide item here: the widget is turned off from the status menu or Settings.
        // "收起/Collapse" only names the edge-strip state.
        let english = application == nil || preferences.language == .english
        let quit: String
        switch (purpose, english) {
        case (.production, true): quit = "Quit ModelPlan"
        case (.production, false): quit = "退出 ModelPlan"
        case (.selfTest, true): quit = "Quit Preview"
        case (.selfTest, false): quit = "退出自测版"
        }
        let available = permitted && !lifecycleSuspended
        var items: [DockMenuPresentationItem] = []
        let closePlugin = ringID.flatMap(pluginCloseItem)
        if let closePlugin { items.append(closePlugin); items.append(.init(title: nil)) }
        if lifecycleSuspended {
            items.append(.init(title: statedSuspension.value(preferences.language)))
            items.append(.init(title: nil))
        } else if cockpitEntryEnabled {
            items.append(.init(title: english ? "Open Deck" : "打开完整面板", action: { [weak self] in self?.openConsole() }))
            items.append(.init(title: nil))
        }
        let autoCollapse = preferences.autoHide
        // A floating widget never auto-collapses: the saved tick stays, the item is off and says why.
        let floating = edge.presentation?.placement?.floating != nil
        items.append(.init(title: EngineRowsText.autoCollapse.value(preferences.language), accessibilityID: "dock.menu.autoCollapse",
                           checked: autoCollapse,
                           action: !floating && available && requestAutoCollapse != nil ? { [weak self] in self?.toggleAutoCollapseFromMenu(!autoCollapse) } : nil))
        if floating {
            items.append(.init(title: SettingsDockPlacementText.unavailableWhileFloating.value(preferences.language),
                               accessibilityID: "dock.menu.autoCollapse.reason"))
        }
        items.append(.init(title: EngineRowsText.settings.value(preferences.language), accessibilityID: "dock.menu.settings",
                           action: available ? { [weak self] in self?.openSettings() } : nil))
        if resetPosition != nil {
            items.append(.init(title: EngineRowsText.resetPosition.value(preferences.language), accessibilityID: "dock.menu.resetPosition",
                               action: available ? { [weak self] in self?.resetPosition?() } : nil))
        }
        items.append(.init(title: nil))
        items.append(.init(title: quit, accessibilityID: "dock.menu.quit",
                           target: NSApplication.shared, selector: #selector(NSApplication.terminate(_:))))
        component.replace(with: items)
        if closePlugin != nil { ringSpecificMenu = menu }
        return menu
    }
    public func menuWillOpen(_ menu: NSMenu) {
        guard permitted, !retired, !retiring, edge.presentation?.paintedFrame != nil, ownsDockMenu(menu) else { return }
        trackedDockMenu = menu
        if let menuEndObserver { NotificationCenter.default.removeObserver(menuEndObserver) }
        menuEndObserver = NotificationCenter.default.addObserver(forName: NSMenu.didEndTrackingNotification, object: menu, queue: .main) { [weak self, weak menu] _ in
            MainActor.assumeIsolated {
                guard let self, let menu else { return }
                self.menuDidClose(menu)
            }
        }
        edge.refresh()
    }

    public func menuDidClose(_ menu: NSMenu) {
        guard trackedDockMenu === menu else { return }
        trackedDockMenu = nil
        if let menuEndObserver { NotificationCenter.default.removeObserver(menuEndObserver); self.menuEndObserver = nil }
        edge.refresh()
    }

    private func retireTrackedDockMenu() {
        let menu = trackedDockMenu
        trackedDockMenu = nil
        if let menuEndObserver { NotificationCenter.default.removeObserver(menuEndObserver); self.menuEndObserver = nil }
        menu?.cancelTracking()
    }

    private func closeContext() {
        guard permitted, !retired, !retiring else { return }
        retireTrackedDockMenu()
        if let controller = interactionController, controller.isActive { controller.dismissCard() }
        dismissCard()
        edge.refresh()
    }
    func acknowledgeDockReveal() {
        guard permitted, !retired else { return }
        // Master spec C6 / §3.3 / §5.1 (D474): revealing the widget is not a look at the news (with D114 it is always
        // revealed, so news would clear unseen), and the pointer dots now follow the look too. Only a card that shows
        // the item records one (`showCard`); the dots clear from it.
        publishAttention()
    }
    /// D49: the widget stays in place while the cockpit is open; only its transient card and highlight go.
    func prepareForCockpit() {
        guard !retired else { return }
        clearLocateHighlight()
        closeHeldCardEverywhere()
    }

    /// `highlight: false` is the Find Quota Gauges reveal: its spotlight draws the ring instead.
    func revealForUser(highlight: Bool = true) {
        guard !retired, preferences.showDock else { return }
        pendingUserReveal = true; pendingRevealHighlights = highlight
        fulfillUserReveal()
    }

    private func fulfillUserReveal() {
        guard pendingUserReveal, permitted, !retired, preferences.showDock,
              edge.presentation?.paintedFrame != nil else { return }
        clearLocateHighlight(); locating = true; edge.reveal()
        guard let presentation = edge.presentation, presentation.state == .expanded,
              let placement = presentation.placement, let view = edgeViews[placement.edge],
              !view.bounds.isEmpty, let parent = view.layer else {
            locating = false; edge.refresh(); return
        }
        pendingUserReveal = false
        // The spotlight's own hold keeps the widget expanded; the accent ring is Show's alone.
        guard pendingRevealHighlights else { locating = false; return }
        let path = view.registeredMoveOutlinePath ?? CGPath(roundedRect: view.bounds.insetBy(dx: 1.5, dy: 1.5), cornerWidth: 6, cornerHeight: 6, transform: nil)
        let mark = CAShapeLayer(); mark.name = "dock.locate-highlight"; mark.frame = view.bounds; mark.path = path
        mark.fillColor = NSColor.clear.cgColor; mark.strokeColor = NSColor.controlAccentColor.cgColor
        mark.lineWidth = 3; mark.lineJoin = .round; parent.addSublayer(mark); locateLayer = mark
        if !(application?.effective.reduceMotion ?? true) {
            let pulse = CABasicAnimation(keyPath: "opacity"); pulse.fromValue = 0.45; pulse.toValue = 1
            pulse.duration = 0.4; pulse.autoreverses = true; pulse.repeatCount = 2
            pulse.isRemovedOnCompletion = false; pulse.fillMode = .forwards
            mark.add(pulse, forKey: "locate-pulse")
        }
        locateTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, let self else { return }
            self.clearLocateHighlight(); self.edge.refresh()
        }
    }
    private func clearLocateHighlight() {
        locateTask?.cancel(); locateTask = nil; locateLayer?.removeAllAnimations()
        locateLayer?.removeFromSuperlayer(); locateLayer = nil; locating = false
    }
    public func acknowledgeCockpitOpening() {
        guard cockpitEntryEnabled, !retired else { return }
        // Master spec C6 (D474): opening the cockpit is no blanket look and clears no pointer dot; the page posts
        // `newsLook` for the items drawn on its visible page or listed in the opened alert list (CockpitNewsBridge records
        // them, then `newsLooksChanged`).
        publishAttention()
    }
    /// The TE top key opens All through D695. D204 governs the legacy ignition.
    @objc private func ignitionPressed() {
        guard cockpitEntryEnabled, permitted, !retired else { return }
        let point = ignitionScreenFrame.map { CGPoint(x: $0.midX, y: $0.midY) } ?? NSEvent.mouseLocation
        if usesTEWidget {
            if !retiring, teWidgetEntryRequested?(nil, point) == true { closeHeldCardEverywhere() }
            return
        }
        guard let pressIgnition else { openConsole(); return }
        // b8-owner-20: the widget's display at the press: the ignition's own frame on screen, the pointer only without one.
        closeHeldCardEverywhere(); pressIgnition(point)
    }
    @objc private func openConsole() {
        guard cockpitEntryEnabled, permitted, !retired, let showConsole else { return }
        acknowledgeCockpitOpening(); closeHeldCardEverywhere(); showConsole()
    }
    @objc private func openSettings() {
        guard permitted, !retired, !retiring else { return }
        closeContext()
        showSettings?()
    }
    private func toggleAutoCollapseFromMenu(_ on: Bool) {
        guard permitted, !retired, !lifecycleSuspended else { return }
        requestAutoCollapse?(on)
    }
    @objc private func displaysChanged() {
        guard permitted, !retired else { return }
        inputGeneration &+= 1; displayFollower.forgetLastDisplay()
        rebuild(); syncDisplayFollower(); edge.refresh()
    }
    /// The same read-only content used by presentation; querying it never opens a card/window.
    /// WP-15 (V1-FINAL §2, board-3; DOCK-3.8-50…53): header = name · plan, "x 分钟前更新" on the right; one row per quota
    /// window (the tightest lit) with "5d18h 后重置" or "约40m用完"; today; reserve; the shared alert sentence at the bottom.
    /// Loading = row names and placeholder blocks. Unreadable = the cause, the one step, and "重新读取". Stale = the kept
    /// numbers (dim after an hour) and the age. Pulse-style: the card is only shown while the pointer is on the ring.
    public func cardContent(for id:String,at date:Date? = nil) throws -> DockCardContent? {
        let now=date ?? currentDate()
        guard !retired,let input=model?.inputs.first(where:{$0.id == id}) else { return nil }
        if input.pluginRing != nil {
            // D327: a plugin card has its own rows and footer (cadence, pressure); no source age or quota windows.
            let pluginContent = try DockCardProjection.content(input: Self.livePluginInput(input, live: livePluginCard?(id)), revision: application?.snapshot.revision ?? 0,
                enterLabel: EngineRowsText.cockpitAction.value(preferences.language),
                dismissLabel: EngineRowsText.contextClose.value(preferences.language), redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow, at: now)
            return cockpitEntryEnabled ? pluginContent : Self.withoutCockpitRow(pluginContent)
        }
        var projected = memberSafePreferences.applying(to: input)
        projected.name = projected.duplicateDisplayName
        let language = preferences.language, english = language == .english
        let enterLabel = (cardUsesSettings(id) ? EngineRowsText.contextSettings : EngineRowsText.cockpitAction).value(language)
        let dismissLabel = EngineRowsText.contextClose.value(language)
        guard let row = model?.presentationRows[id] else {
            // No presentation row (a bare preview input): the earlier neutral card.
            return try DockCardProjection.content(input: projected, revision: application?.snapshot.revision ?? 0,
                sourceAndAge: CommunityDockObservation.cardHeaderText(input: projected, snapshot: snapshot, model: model, now: now, language: language),
                stateLabel: input.dataState == .fresh ? "" : (english ? "Unavailable or stale" : "不可用或已过期"),
                additionalRows: Self.usedUpRows(projected, at: now, language: language),
                links: currentCardSourceLinks(for: id, at: now), enterLabel: enterLabel, dismissLabel: dismissLabel,
                cockpitLabel: cockpitFooter(for: id, language: language), cockpitTarget: projected.name,
                redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow, at: now)
        }
        if usesTEWidget { return try teCardContent(projected.forWidgetDial(), row: row, now: now, english: english) }
        let selected = try DockInstrumentProjection.evaluate(projected, now: now, redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow).selectedWindowID
        let loading = row.cardReadingState == .loading, unreadable = row.cardReadingState == .error
        let kept = row.cardReadingState == .stale || row.cardReadingState == .errorLastGood
        var additional: [DockCardRow] = loading ? [] : row.cardAdditionalRows(at: now, english: english) + Self.usedUpRows(projected, at: now, language: language, full: row.fullWindowIDs)
        if unreadable {
            // DOCK-3.8-53: one cause sentence and the one step to fix it; the button is "重新读取" (below).
            if !row.reason.isEmpty { additional.append(.init(id: "cause", kind: .event, label: "", value: row.reason)) }
            if !row.nextStep.isEmpty { additional.append(.init(id: "cause-step", kind: .footnote, label: "", value: row.nextStep)) }
        } else if kept, !row.reason.isEmpty {
            // V1-FINAL §12: a kept reading says quietly why it is not new; no badge, no alert.
            additional.append(.init(id: "kept-cause", kind: .footnote, label: "", value: row.reason))
        }
        let footerAlert = loading || unreadable ? nil
            : DockCardAlertRule.alert(input: projected, runOutTimes: row.runOutTimes, fullWindowIDs: row.fullWindowIDs, redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow, now: now)
        if footerAlert != nil {
            // DOCK-3.8-52: a reset the user can spend is the one thing to do now, so its reserve line brightens.
            if row.hasResetAvailable(at: now) {
                additional = additional.map { r in
                    r.id == "reserve" ? DockCardRow(id: r.id, kind: r.kind, label: r.label, value: r.value, detail: r.detail,
                        remainingFraction: r.remainingFraction, fillFraction: .some(r.fillFraction), tone: r.tone,
                        emphasised: true, pill: r.pill, hint: r.hint) : r
                }
            }
        }
        // D466 section 5: the "接下来" block (the same lines as the cockpit strip hover: next timed items in 24 h). In an
        // alert state with nothing in 24 h it is left out, because the footer sentence already says it (§3.2).
        if !loading, !unreadable, !kept {
            additional.append(contentsOf: row.cardNextRows(at: now, english: english, inAlert: footerAlert != nil))
        }
        // D514 (owner 2026-11-30): the card has no bottom alert sentence any more. The run-out estimate is said once, in the
        // quota row's second line (red), and the clock-time form sits under 接下来; the used-up line stays (the D65 line).
        // "重新读取" belongs to an unreadable card only; the D41 Keychain button stays wherever it is needed.
        let readAgain = WidgetCardText.readAgain.value(language)
        var action = row.actionLabel
        if unreadable && action.isEmpty { action = readAgain } else if !unreadable && action == readAgain { action = "" }
        var content = try DockCardProjection.content(input: projected, selectedWindowID: selected,
                revision: application?.snapshot.revision ?? 0, plan: row.plan,
                sourceAndAge: loading ? WidgetCardText.reading.value(language) : row.cardUpdatedText(at: now, language: language, selectedWindowID: selected),
                stateLabel: "",
                windowDetails: loading ? [:] : row.cardRowDetails(at: now, language: language),
                windowSecondLines: loading ? [:] : row.cardRowSecondLines(at: now, language: language),
                additionalRows: additional,
                links: currentCardSourceLinks(for: id, at: now),
                enterLabel: enterLabel, dismissLabel: dismissLabel, actionLabel: action,
                cockpitLabel: cockpitFooter(for: id, language: language), cockpitTarget: projected.name,
                redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow, at: now)
        content.sourceAndAgeDimmed = !loading && row.cardAgeOverAnHour(at: now, selectedWindowID: selected)
        return loading ? Self.withCardWindowPlaceholders(content) : content
    }

    private static func withCardWindowPlaceholders(_ content: DockCardContent) -> DockCardContent {
        // DOCK-3.8-53 loading: the window names with dark placeholder blocks (empty bars), no numbers and no "--".
        let placeholders = content.rows.map { r -> DockCardRow in
            guard r.kind == .quota || r.kind == .extraQuota else { return r }
            return DockCardRow(id: r.id, kind: r.kind, label: r.label, value: "", detail: "", remainingFraction: nil, fillFraction: .some(nil), tone: .unknown)
        }
        return DockCardContent(subscriptionID: content.subscriptionID, revision: content.revision, name: content.name, plan: content.plan,
                               sourceAndAge: content.sourceAndAge, stateLabel: content.stateLabel, rows: placeholders, links: content.links,
                               enterLabel: content.enterLabel, dismissLabel: content.dismissLabel, actionLabel: content.actionLabel,
                               cockpitLabel: content.cockpitLabel, cockpitTarget: content.cockpitTarget)
    }

    private func teCardContent(_ input: DockInstrumentInput, row: DockContentRow, now: Date, english: Bool) throws -> DockCardContent {
        let live = try DockInstrumentProjection.evaluate(input, now: now)
        // #3206: with no plan window that has a value, the engine's headline names the window the sentence speaks of.
        let headline = live.remainingPercent == nil ? input.headline : nil
        let spokenWindowID = headline?.windowID ?? live.selectedWindowID
        let age = row.cardObservedAt(selectedWindowID: spokenWindowID).map { now.timeIntervalSince($0) >= 600 } ?? false
        let stale = age || row.cardReadingState == .stale || row.cardReadingState == .errorLastGood
        let loading = row.cardReadingState == .loading
        let failed = row.cardReadingState == .error || row.cardReadingState == .errorLastGood
        let awaitingConsent = model?.subscriptions.contains { $0.id == input.id && $0.source == .denied } == true
        let tape = !stale && !loading && !failed && input.dataState == .fresh ? teTapePreview.flatMap { $0 > now ? $0 : nil } : nil
        let at = tape ?? now
        var shown = tape.map { TEWidgetTimeline.preview(input, now: now, at: $0) } ?? input
        for index in shown.windows.indices where shown.windows[index].isGeneral {
            switch shown.windows[index].period {
            case .fiveHour: shown.windows[index].label = english ? "5h" : "5时"
            case .week: shown.windows[index].label = english ? "Week" : "周"
            case .month: shown.windows[index].label = english ? "Month" : "月"
            case .day: shown.windows[index].label = english ? "Day" : "日"
            default: break
            }
        }
        let reading = try DockInstrumentProjection.evaluate(shown, now: at)
        let window = shown.windows.first { $0.id == reading.selectedWindowID }
        let paidWindow = shown.windows.first {
            $0.isGeneral && DockInstrumentProjection.isAtOverageLimit($0, in: shown, now: at)
        }
        let hardLimit = reading.widgetHardLimit
        let blocked = hardLimit?.isExhausted == true
        // D507: a window that may run over is full at 100%, never used up.
        let mayRunOver = shown.fullWindowIDs.union(row.fullWindowIDs).union(row.mayRunOverWindowIDs)
        let usedUp = blocked || (reading.remainingPercent == 0 && !reading.atOverageLimit
            && !(reading.selectedWindowID.map(mayRunOver.contains) ?? false))
        let liveReading = !stale && !loading && !failed && !awaitingConsent
        let runOut = liveReading && !usedUp ? hardLimit?.runOutAt : nil
        let overage = liveReading && !usedUp && runOut == nil && paidWindow != nil && reading.remainingPercent != nil
        let reset: Date?
        if blocked || runOut != nil {
            reset = hardLimit?.restoresAt
        } else {
            reset = overage ? paidWindow?.resetsAt : reading.selectedResetAt
        }
        // "Week: 34% left, 61% of the time left": the two figures the verdict above it rests on.
        func quotaAndTime(_ window: DockQuotaWindowInput?) -> String {
            window.flatMap {
                TEWidgetCardWords.quotaAndTime(period: $0.period, label: $0.label,
                    remainingPercent: DockInstrumentProjection.admittedRemaining($0, in: shown, now: at),
                    timeLeft: TEWidgetCardWords.timeLeft(resetsAt: $0.resetsAt, durationSeconds: $0.durationSeconds, now: at),
                    chinese: !english)
            } ?? ""
        }
        /// The window as a sentence names it, and the same word at the start of an English one.
        func quotaName(_ window: DockQuotaWindowInput?) -> String {
            window.map { Self.teQuotaName($0, english: english) } ?? (english ? "quota" : "额度")
        }
        func openingName(_ window: DockQuotaWindowInput?) -> String {
            let name = quotaName(window)
            return name.prefix(1).uppercased() + name.dropFirst()
        }
        let conclusion: String
        let reason: String
        if awaitingConsent {
            conclusion = english ? "Waiting for consent" : "等你同意"
            reason = english ? "Click to see what would be read" : "点这一格，看要读什么"
        } else if loading {
            conclusion = WidgetCardText.reading.value(preferences.language)
            reason = ""
        } else if failed {
            let observed = row.cardReadingState == .errorLastGood && (live.remainingPercent != nil || headline != nil)
                ? row.cardObservedAt(selectedWindowID: spokenWindowID) : nil
            conclusion = TEWidgetTime.cannotRead(lastReadAt: observed, now: now, chinese: !english)
            reason = [row.reason, row.nextStep].filter { !$0.isEmpty }.joined(separator: " · ")
        } else if row.payAsYouGo {
            conclusion = english ? "Pay as you go" : "按量付费，没有额度"
            reason = row.paidToday.map { english ? "Today \($0)" : "今天 \($0)" } ?? ""
        } else if overage {
            conclusion = english ? "Available: \(shown.name) (PAYG)" : "现在能用：\(shown.name)（按量）"
            reason = TEWidgetOverage.detail(until: paidWindow?.resetsAt, now: at, chinese: !english)
        } else if stale {
            // An old reading comes before "used up": the headline is the last value; the header says when it was read.
            if let remaining = reading.remainingPercent {
                let left = Int(remaining.rounded())
                conclusion = english ? "\(openingName(window)) was \(left)%" : "\(quotaName(window))上次剩 \(left)%"
            } else if let headline, headline.kept {
                conclusion = headline.text
            } else {
                conclusion = english ? "Last reading" : "上次读数"
            }
            reason = ""
        } else if usedUp {
            // The window that comes back last holds the limit. One without a reset time comes back within its own length,
            // so it holds the limit only when that can outlast every known reset; it leaves the time unknown either way.
            let exhausted = shown.windows.filter {
                $0.isGeneral && !mayRunOver.contains($0.id)
                    && DockInstrumentProjection.admittedRemaining($0, in: shown, now: at) == 0
            }
            func latestReturn(_ window: DockQuotaWindowInput) -> Date {
                window.resetsAt ?? window.durationSeconds.map { at.addingTimeInterval($0) } ?? .distantFuture
            }
            let stopping = exhausted.max { latestReturn($0) < latestReturn($1) } ?? window
            let quota = quotaName(stopping), opening = openingName(stopping)
            if exhausted.allSatisfy({ $0.resetsAt != nil }),
               let back = TEWidgetTime.duration(until: stopping?.resetsAt, now: at, chinese: !english) {
                conclusion = english ? "\(opening) used up, back in \(back)" : "\(quota)已用完，\(back)后恢复"
                reason = english ? "this one is certain" : "这是确定的"
            } else {
                conclusion = english ? "\(opening) used up" : "\(quota)已用完"
                reason = english ? "Reset time unknown" : "恢复时间未知"
            }
        } else if let runOut, let estimate = TEWidgetTime.earlyRunOut(until: runOut, now: at, chinese: !english) {
            let early = shown.windows.first { $0.isGeneral && $0.runOutAt == runOut && $0.resetsAt == reset } ?? window
            if let reset, let gap = Self.teEarlyGap(from: runOut, to: reset, english: english) {
                conclusion = english ? "! \(openingName(early)) out ~\(gap) early" : "! \(quotaName(early))预计早用完约 \(gap)"
            } else {
                conclusion = estimate
            }
            reason = quotaAndTime(early)
        } else if reading.remainingPercent != nil {
            // "Lasts" is said only when the engine says it of every general window; its silence is not that claim.
            let general = shown.windows.filter(\.isGeneral)
            let lasts = !general.isEmpty && general.allSatisfy {
                row.lastingWindowIDs.contains($0.id) && ($0.resetsAt ?? .distantPast) > at
                    && DockInstrumentProjection.admittedRemaining($0, in: shown, now: at) != nil
            }
            if lasts {
                conclusion = english ? "\(openingName(window)) lasts to its reset" : "\(quotaName(window))够用到恢复"
                reason = window.flatMap {
                    TEWidgetCardWords.quotaLeftAndTimeLeft(
                        remainingPercent: DockInstrumentProjection.admittedRemaining($0, in: shown, now: at),
                        timeLeft: TEWidgetCardWords.timeLeft(resetsAt: $0.resetsAt, durationSeconds: $0.durationSeconds, now: at),
                        chinese: !english)
                } ?? ""
            } else {
                conclusion = english ? "Quota available" : "当前额度可用"
                reason = quotaAndTime(window)
            }
        } else if let headline {
            let subject = shown.windows.first { $0.id == headline.windowID }
            if !headline.usedUp {
                conclusion = headline.text
                reason = subject.flatMap {
                    TEWidgetCardWords.quotaLeftAndTimeLeft(
                        remainingPercent: DockInstrumentProjection.admittedRemaining($0, in: shown, now: at),
                        timeLeft: TEWidgetCardWords.timeLeft(resetsAt: $0.resetsAt, durationSeconds: $0.durationSeconds, now: at),
                        chinese: !english)
                } ?? ""
            } else if let back = TEWidgetTime.duration(until: subject?.resetsAt, now: at, chinese: !english) {
                conclusion = english ? "\(headline.text), back in \(back)" : "\(headline.text)，\(back)后恢复"
                reason = english ? "this one is certain" : "这是确定的"
            } else {
                conclusion = headline.text
                reason = english ? "Reset time unknown" : "恢复时间未知"
            }
        } else {
            conclusion = english ? "No quota reading" : "还没有额度读数"
            reason = row.reason
        }
        var details = [String: String]()
        if !loading {
            for window in shown.windows {
                // The reported reset is a separate fact from the quota value. In the tape preview
                // use the simulated cycle, including the deliberate absence of a proven next reset.
                let deadline = tape == nil ? (row.resetTimes[window.id] ?? window.resetsAt) : window.resetsAt
                details[window.id] = row.expiryTimes[window.id].map { TEWidgetTime.expires(until: $0, now: at, chinese: !english) }
                    ?? TEWidgetTime.after(until: deadline, now: at, chinese: !english)
            }
        }
        var footer = row.cardAdditionalRows(at: now, english: english, usesTETime: true).filter {
            // The provider admits public reset events independently of the private quota read.
            ($0.kind == .notice && $0.id.hasPrefix("reset-event:")) || (!loading && !failed && $0.kind == .reserve)
        }
        // A kept reading of a failed read still has a hatched bar, so its card names the peak too.
        if !loading, row.cardReadingState != .error, let peak = row.peaks.first(where: {
            !$0.tentative && $0.from <= at && ($0.to.map { at < $0 } ?? true)
        }) {
            footer.append(.init(id: "te.peak", kind: .reserve, label: english ? "Peak" : "高峰",
                                value: TEWidgetCardWords.peakNow(until: peak.to, chinese: !english)))
        }
        if !loading, !failed, let model = tePrimaryModel?(shown.id, now) {
            let label = model.partial ? (english ? "Main model (partial)" : "主力型号（部分数据）") : (english ? "Main model" : "主力型号")
            footer.append(.init(id: "te.primaryModel", kind: .statistic, label: label, value: model.value))
        }
        let readAgain = WidgetCardText.readAgain.value(preferences.language)
        let action = failed && row.actionLabel.isEmpty ? readAgain : row.actionLabel
        let leading = [
            DockCardRow(id: "te.conclusion", kind: .event, label: "", value: conclusion)
        ] + (reason.isEmpty ? [] : [.init(id: "te.basis", kind: .footnote, label: "", value: reason)])
        // An old reading says its age once, beside the plan name in the header.
        let observed = row.cardObservedAt(selectedWindowID: spokenWindowID)
        let headerAge = stale && !failed && !loading && !awaitingConsent
            ? observed.flatMap { Self.teReadingAge(observedAt: $0, now: now, english: english) } : nil
        var content = try DockCardProjection.content(input: shown, selectedWindowID: reading.selectedWindowID,
            revision: application?.snapshot.revision ?? 0, plan: [row.plan, headerAge ?? ""].filter { !$0.isEmpty }.joined(separator: " · "),
            sourceAndAge: headerAge != nil ? "" : loading ? WidgetCardText.reading.value(preferences.language)
                : row.cardUpdatedText(at: now, language: preferences.language, selectedWindowID: spokenWindowID),
            windowDetails: details,
            leadingRows: leading,
            additionalRows: footer, links: currentCardSourceLinks(for: shown.id, at: now),
            enterLabel: EngineRowsText.cockpitAction.value(preferences.language),
            dismissLabel: EngineRowsText.contextClose.value(preferences.language),
            actionLabel: !failed && action == readAgain ? "" : action,
            redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow, teOverageCopy: !stale && !loading && !failed,
            teTimeMarkers: true, usedUpText: english ? "used" : "用完", neverUsedUp: mayRunOver, at: at)
        content.planKeepsWidth = headerAge != nil
        return loading ? Self.withCardWindowPlaceholders(content) : content
    }

    /// The window as the hover card's sentences name it.
    private static func teQuotaName(_ window: DockQuotaWindowInput, english: Bool) -> String {
        switch window.period {
        case .week: return english ? "weekly" : "周额"
        case .fiveHour: return english ? "5-hour" : "5时额"
        case .month: return english ? "monthly" : "月额"
        case .day: return english ? "daily" : "日额"
        case .other: return window.label
        }
    }

    /// How far before its reset a window runs out, in the largest whole unit. Nil when it does not run out early.
    static func teEarlyGap(from runOut: Date, to reset: Date, english: Bool) -> String? {
        let seconds = reset.timeIntervalSince(runOut)
        guard seconds.isFinite, seconds > 0, seconds < Double(Int.max / 60) else { return nil }
        let minutes = max(1, Int((seconds / 60).rounded()))
        let hours = Int((seconds / 3600).rounded())
        if minutes < 60 { return english ? "\(minutes) min" : "\(minutes) 分钟" }
        if hours < 24 { return english ? "\(hours) h" : "\(hours) 小时" }
        let days = Int((seconds / 86_400).rounded())
        return english ? "\(days) day\(days == 1 ? "" : "s")" : "\(days) 天"
    }

    /// "read 25 min ago" under an hour, "last 04:02" after that.
    static func teReadingAge(observedAt: Date, now: Date, english: Bool) -> String? {
        let seconds = now.timeIntervalSince(observedAt)
        guard seconds.isFinite, seconds >= 0 else { return nil }
        if seconds < 3600 {
            let minutes = max(1, Int(seconds / 60))
            return english ? "read \(minutes) min ago" : "\(minutes) 分钟前读到"
        }
        let read = TEWidgetTime.lastRead(observedAt, now: now, chinese: !english)
        return english ? "last \(read)" : "上次 \(read)"
    }
    /// G3-136 (owner 11-18): why the widget is an empty ring, from the composition ("Still reading", "<tool> · Reading
    /// permission needed", "No subscriptions yet"). Nil leaves the empty ring without a reason card.
    public var emptyStationReason: (() -> String?)?
    /// #2587: while the lifecycle holds the widget, that is why the ring is empty, not any one reader.
    private var statedEmptyReason: String? {
        lifecycleSuspended ? statedSuspension.value(preferences.language) : emptyStationReason?()
    }
    /// #2088: what an empty TE widget draws for that reason. Only "no subscriptions" offers to add one; a reason that
    /// is neither that nor a read in progress, or none at all, is held.
    static func teEmpty(_ reason: String?) -> TEWidgetEmpty {
        func says(_ text: SettingsText) -> Bool {
            reason == text.value(.english) || reason == text.value(.chinese)
        }
        if says(WidgetCardText.noSubscriptions) { return .noSubscriptions }
        return says(WidgetCardText.stillReading) ? .reading : .held
    }
    /// G3-136: the empty ring's card, one line saying why there is no data. Only while no subscription has a ring.
    public func emptyCardContent() throws -> DockCardContent? {
        guard !retired, model?.inputs.isEmpty ?? true else { return nil }
        let language = preferences.language
        let stated = statedEmptyReason
        guard let reason = stated, !reason.isEmpty else { return nil }
        // Master spec §3.4 (D474): with no good reading at all the card says what to do, and its button opens Subscriptions.
        let noReading = reason == WidgetCardText.noReadingYet.value(language)
        var rows = [DockCardRow(id: "empty-reason", kind: .event, label: "", value: reason)]
        if noReading { rows.append(DockCardRow(id: "empty-hint", kind: .footnote, label: "", value: WidgetCardText.noReadingYetHint.value(language))) }
        let content = DockCardContent(subscriptionID: Self.emptyCardID, revision: application?.snapshot.revision ?? 0, name: "ModelPlan",
            rows: rows,
            enterLabel: (noReading ? WidgetCardText.openSubscriptions : EngineRowsText.contextSettings).value(language),
            dismissLabel: EngineRowsText.contextClose.value(language))
        try content.validate()
        return content
    }
    /// macrevb-1096-4: the plugin input with the card as it is now; the ring and readout stay as last drawn.
    static func livePluginInput(_ input: DockInstrumentInput, live: DockPluginCard?) -> DockInstrumentInput {
        guard let live, let ring = input.pluginRing else { return input }
        var next = input; next.pluginRing = ring.withCard(live); return next
    }
    /// G3-161: a plugin ring whose reading changed repaints alone, over the Dock's cached material. The sampler used to
    /// rebuild the whole Dock (content, projection, every official face and the CoreImage material) for it. Returns false
    /// when only a full pass is safe (a pass is pending or running, the widget is pressed or carried, the ring is not
    /// on the widget, a held readout is running); the caller then runs the full pass as before.
    public func refreshPluginRing(_ input: DockInstrumentInput) -> Bool {
        guard !retired, !retiring, !rendering, !rebuildPending, permitted, !edge.isBackgroundPressed, !edge.isPublishingRelease,
              input.pluginRing != nil, let model, let index = model.inputs.firstIndex(where: { $0.id == input.id }),
              model.inputs[index].pluginRing != nil, edgeViews.values.allSatisfy({ $0 === dockView }) else { return false }
        let passPreferences = preferences.withoutUnstableMemberChoices(model.subscriptions)
        var value = passPreferences.applying(to: input)
        value.unavailableReason = model.presentationRows[input.id]?.reason
        if let signal = workingSignals[input.id] { value.working = signal }
        guard let reading = try? DockInstrumentProjection.evaluate(value, now: currentDate(), redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow),
              usesTEWidget || (try? dockView.replaceReading(reading)) == true else { return false }
        var inputs = model.inputs; inputs[index] = input
        // Keep the sample current for the card and replacement key even when TE has no resource tile.
        if var key = lastPassKey, let i = key.rows.firstIndex(where: { $0.subscriptionID == reading.subscriptionID }) {
            key.rows[i] = reading; lastPassKey = key
        }
        self.model = CommunityDockSnapshot(inputs: inputs, subscriptions: model.subscriptions, presentationRows: model.presentationRows,
                                           unavailableReason: model.unavailableReason, readerDiagnostics: model.readerDiagnostics,
                                           emptyDiagnostic: model.emptyDiagnostic)
        #if DEBUG
        if !usesTEWidget { ringOnlyRefreshesForChecks += 1 }
        #endif
        return true
    }
    /// #2777: nothing is rebuilt while the widget is held, but a held window that ended must not stay painted. Each
    /// reading that lost a number is repainted in place; the press's end still applies the pending rebuild.
    func retireExpiredReadings(at now: Date) {
        guard !retired, edge.isBackgroundPressed, let model else { return }
        let passPreferences = preferences.withoutUnstableMemberChoices(model.subscriptions)
        var inputs = model.inputs, expired: Set<String> = []
        for (index, input) in model.inputs.enumerated() {
            let next = HostHeldContent.bounded(input, now: now)
            guard input.windows.contains(where: { $0.remainingPercent != nil && !next.live.contains($0.id) }) else { continue }
            inputs[index] = next.input; expired.insert(input.id)
            var value = passPreferences.applying(to: next.input).forWidgetDial()
            value.unavailableReason = model.presentationRows[input.id]?.reason
            guard let reading = try? DockInstrumentProjection.evaluate(value, now: now, redBelow: effectiveRedBelow, yellowBelow: effectiveYellowBelow) else { continue }
            for view in [dockView] + alternateViews + Array(edgeViews.values) { view.replaceExpiredReading(reading) }
        }
        guard !expired.isEmpty else { return }
        self.model = CommunityDockSnapshot(inputs: inputs, subscriptions: model.subscriptions, presentationRows: model.presentationRows,
                                           unavailableReason: model.unavailableReason, readerDiagnostics: model.readerDiagnostics,
                                           emptyDiagnostic: model.emptyDiagnostic)
        lastPassKey = nil
        try? overflowTray.apply([]); overflowPanel?.orderOut(nil)
        if let cardID, expired.contains(cardID) { dismissCard() }
    }
    /// macrevb-1096-4: an open plugin card takes the latest sample without waiting for a ring redraw.
    public func refreshPluginCard() {
        guard !retired, !card.isHidden, let id = cardID, model?.inputs.first(where: { $0.id == id })?.pluginRing != nil else { return }
        if let controller = interactionController, controller.isActive { controller.refresh() } else { showCard(id) }
    }
    /// D371 B4e: a subscription card's footer label when the cockpit can be opened from here; "" hides the row.
    func cockpitFooter(for id: String, language: SettingsLanguage) -> String {
        cockpitEntryEnabled ? EngineRowsText.viewInCockpit.value(language) : ""
    }
    /// D371 B4e: with the cockpit entry unavailable (release builds) no card shows the footer row, plugin cards included.
    static func withoutCockpitRow(_ c: DockCardContent) -> DockCardContent {
        var copy = DockCardContent(subscriptionID: c.subscriptionID, revision: c.revision, name: c.name, plan: c.plan,
                                   sourceAndAge: c.sourceAndAge, stateLabel: c.stateLabel, rows: c.rows, links: c.links,
                                   enterLabel: c.enterLabel, dismissLabel: c.dismissLabel, actionLabel: c.actionLabel,
                                   cockpitLabel: "", cockpitTarget: "")
        copy.planKeepsWidth = c.planKeepsWidth
        return copy
    }
    private func isPluginCard(_ id: String) -> Bool { model?.inputs.first(where: { $0.id == id })?.pluginRing != nil }
    /// D65: one plain line per general window at 0 % (shown numbers only), under the readout.
    static func usedUpRows(_ input: DockInstrumentInput, at now: Date, language: SettingsLanguage, full: Set<String> = []) -> [DockCardRow] {
        input.windows.filter(\.isGeneral).filter { !full.contains($0.id) }.compactMap { window in
            guard DockInstrumentProjection.admittedRemaining(window, in: input, now: now) == 0 else { return nil }
            let minutes = window.resetsAt.flatMap { $0 > now ? Int(($0.timeIntervalSince(now) / 60).rounded(.up)) : nil }
            let text = EngineRowsText.quotaUsedUp(period: window.period, label: window.label, resetMinutes: minutes).value(language)
            return DockCardRow(id: "usedUp:" + window.id, kind: .event, label: "", value: text, tone: .critical)
        }
    }
    private func cardUsesSettings(_ id: String) -> Bool {
        purpose == .production || model?.presentationRows[id] != nil
    }
    private func currentCardSourceLinks(for id: String, at now: Date) -> [DockCardLink] {
        guard let expiry = attentionSignals.first(where: { $0.id == id })?.reset?.expiresAt, now < expiry else { return [] }
        return model?.presentationRows[id]?.links ?? []
    }
    /// G3-136: the reason card's id; never a subscription id (those are 16 hex digits).
    static let emptyCardID = "dock.empty"
    /// G3-136: shows the empty ring's reason card (hover or click on the empty station). The card says why there is
    /// no data; in production it has no buttons (D37), elsewhere its enter button opens Settings.
    private func showEmptyCard() {
        guard permitted, !retired, preferences.showDock, let content = try? emptyCardContent() else {
            if cardID == Self.emptyCardID { dismissCard() }
            return
        }
        cardGeneration &+= 1
        let token = cardGeneration
        cardID = Self.emptyCardID; cardPresentedRevision = content.revision; cardPresentedGeneration = inputGeneration; card.isHidden = false; card.menu = nil
        card.appearance = NSAppearance(named: (application?.effective.darkAppearance ?? true) ? .darkAqua : .aqua)
        card.permitsAction = { [weak self] id, _ in
            guard let self else { return false }
            return id == Self.emptyCardID && self.cardID == Self.emptyCardID && self.cardGeneration == token && !self.card.isHidden
        }
        card.onOpenURL = nil
        card.onEnter = { [weak self] id, _ in
            guard let self, id == Self.emptyCardID, self.cardID == Self.emptyCardID, self.cardGeneration == token else { return }
            self.dismissCard()
            if let showConsent = self.showConsent { showConsent() } else { self.openSettings() }
        }
        card.onDismiss = { [weak self] in
            guard let self, self.cardGeneration == token else { return }
            self.dismissCard()
        }
        card.onAction = nil; card.onPress = nil
        card.onFocusChange = { [weak self] in self?.refreshCardFocusSoon() }
        var style = Self.prototypeCardStyle
        style.showsActions = purpose != .production
        do { try card.apply(content, style: style) } catch { dismissCard(); return }
        cardSize = card.frame.size
        guard createsNativePanels else { return }
        placeCardPanel(Self.emptyCardID)
    }
    /// G3-136: the empty reason card is open now (for checks).
    @_spi(DockResourceChecks) public var emptyCardShownForChecks: Bool { cardID == Self.emptyCardID && !card.isHidden }
    private func interactionCardContent(_ id: String) -> DockCardContent? { try? cardContent(for:id) }
    private func showCard(_ id: String, supplied: DockCardContent? = nil) {
        guard permitted, !retired, preferences.showDock,
              (try? memberSafePreferences.presentedSubscriptionIDs(model?.inputs.map(\.id) ?? []))?.contains(id) == true,
              let content = supplied ?? interactionCardContent(id), content.subscriptionID == id,
              content.revision == (application?.snapshot.revision ?? 0) else { dismissCard(); return }
        if usesTEWidget, cardID != id, teCardAllowed?(id) == false { dismissCard(); return }
        // #3048: only a card that was not open opens. An open one stays and moves to the new cell.
        let opens = cardID == nil || cardID == Self.emptyCardID || cardPanel?.isVisible != true || cardDrawerClose != nil
        let opensDrawer = usesTEWidget && opens, changesCell = usesTEWidget && !opens && cardID != id
        cardDrawerClose?.cancel()
        cardDrawerClose = nil
        cardPanel?.ignoresMouseEvents = false
        cardGeneration &+= 1
        let token = cardGeneration, feed = inputGeneration
        cardID = id; cardPresentedRevision = content.revision; cardPresentedGeneration = feed; card.isHidden = false
        recordNewsLook(ids: [id])
        // The look clears the pointer dots for this item (§5.1); the sliver applies it when it is next drawn.
        publishAttention()
        installOutsidePressMonitors()
        card.appearance = NSAppearance(named: (application?.effective.darkAppearance ?? true) ? .darkAqua : .aqua)
        card.permitsAction = { [weak self] id, revision in self?.cardIsCurrent(id, revision: revision, token: token, feed: feed) == true }
        card.onOpenURL = { [weak self] url in
            guard let self, self.cardIsCurrent(id, revision: content.revision, token: token, feed: feed),
                  EngineRowsEventDecoder.isHTTPSSourceURL(url),
                  self.currentCardSourceLinks(for: id, at: self.currentDate()).contains(where: { $0.url == url }) else { return }
            self.openCardSourceURL(url)
        }
        card.onEnter = { [weak self] id, revision in
            guard let self, self.cardIsCurrent(id, revision: revision, token: token, feed: feed) else { return }
            if self.cardUsesSettings(id) { self.openSettings() }
            else { self.closeContext(); self.openConsole() }
        }
        card.onDismiss = { [weak self] in
            guard let self, self.cardGeneration == token, self.inputGeneration == feed else { return }
            if let controller = self.interactionController, controller.isActive { controller.dismissCard() }
            self.dismissCard()
        }
        card.onAction = { [weak self] id in
            guard let self else { return }
            // macrevb-1096-6: a plugin card's action opens the plugin's big screen in the cockpit.
            guard self.isPluginCard(id) else { self.cardActionRequested?(id); return }
            guard self.cardIsCurrent(id, revision: content.revision, token: token, feed: feed) else { return }
            self.closeContext()
            if let open = self.pluginScreenRequested { open(id) } else { self.openConsole() }
        }
        card.onOpenCockpit = { [weak self] id in
            guard let self, self.cardIsCurrent(id, revision: content.revision, token: token, feed: feed) else { return }
            self.closeContext()
            // D371 B4e: one footer row on every card. A plugin card opens its own big screen, a subscription card the
            // cockpit on that subscription; an already open cockpit only switches.
            if self.isPluginCard(id) {
                if let open = self.pluginScreenRequested { open(id) } else { self.openConsole() }
            } else if let open = self.subscriptionCockpitRequested { open(id) } else { self.openConsole() }
        }
        card.onFocusChange = { [weak self] in self?.refreshCardFocusSoon() }
        // #2624: the TE card is a part of its cell: a press on it is a press on the cell.
        card.onPress = !usesTEWidget || isPluginCard(id) ? nil : { [weak self] pressed in
            guard let self, self.cardIsCurrent(pressed, revision: content.revision, token: token, feed: feed) else { return }
            _ = self.activateTETile(pressed)
        }
        let unavailable = !cardUsesSettings(id) && !cockpitEntryEnabled
        var style = Self.prototypeCardStyle
        // D37 (11-06): Settings is in the widget's right-click menu.
        style.showsActions = purpose != .production
        if usesTEWidget {
            style = DockCardStyle()
            // D24 card19HTML: ch6/fc6 shell, a nearly full-bleed pk6 recess and the 208 pt glass.
            style.width = 240; style.plateRadius = Self.teCardRadius; style.showsActions = false
            let dark = Self.teWidgetIsDark(preferences.te.appearance, in: interactionView)
            style.background = dark ? NSColor(srgbRed: 35 / 255, green: 37 / 255, blue: 40 / 255, alpha: 1)
                : NSColor(srgbRed: 209 / 255, green: 210 / 255, blue: 210 / 255, alpha: 1)
            let glass: CGFloat = dark ? 6 : 10
            style.window = NSColor(srgbRed: glass / 255, green: glass / 255, blue: (glass + 1) / 255, alpha: 1)
            style.windowRadius = 5.5
            style.ink = NSColor(srgbRed: 240 / 255, green: 240 / 255, blue: 236 / 255, alpha: 1)
            style.muted = NSColor(srgbRed: 149 / 255, green: 149 / 255, blue: 146 / 255, alpha: 1)
            style.track = NSColor(srgbRed: 60 / 255, green: 60 / 255, blue: 58 / 255, alpha: 1)
            style.seam = NSColor(white: dark ? 1 : 0, alpha: dark ? 0.22 : 0.42)
            style.teFont = Self.teWidgetFont
        }
        do {
            try card.apply(content, style: style, brandImage: cardBrandImage(id), enterDisabledReason: unavailable ? EngineRowsText.comingSoon.value(preferences.language) : nil,
                           cockpitGlyph: CockpitEntryGlyph.image)
        } catch { dismissCard(); return }
        cardSize = card.frame.size
        // D376: a plugin card's right-click is "Turn Off <plugin>…"; a subscription card has no menu.
        card.menu = pluginCardMenu(id)
        if interactionController?.isActive != true { scheduleFallbackCardLeave() }
        // M-1: the ring whose card is open glows (only on the presented edge view).
        for view in edgeViews.values where view !== interactionView { view.setHotNozzle(nil) }
        let glow = QuotaWidgetCardMaterial.hotGlow
        interactionView.setHotNozzle(id, glow: CGColor(srgbRed: glow.red, green: glow.green, blue: glow.blue, alpha: glow.alpha),
                                     blur: QuotaWidgetCardMaterial.hotGlowBlur)
        guard createsNativePanels else { return }
        placeCardPanel(id, opensDrawer: opensDrawer, changesCell: changesCell)
    }
    /// Re-places a shown native card from its ring as painted now (prototype card.js refreshCardPlacement).
    private func refreshCardPlacement() {
        guard createsNativePanels, permitted, !retired, !card.isHidden, cardDrawerClose == nil, let id = cardID,
              cardPanel?.isVisible == true else { return }
        placeCardPanel(id)
    }
    private func placeCardPanel(_ id: String, opensDrawer: Bool = false, changesCell: Bool = false) {
        if cardPanel == nil {
            let panel = makePanel(); cardPanel = panel
            NotificationCenter.default.addObserver(self, selector: #selector(cardKeyStateChanged(_:)), name: NSWindow.didBecomeKeyNotification, object: panel)
            NotificationCenter.default.addObserver(self, selector: #selector(cardKeyStateChanged(_:)), name: NSWindow.didResignKeyNotification, object: panel)
        }
        guard let cardPanel, panel != nil,
              let screen = topology(of: sampleEnvironment()).display(edge.presentation?.placement?.displayID) else { dismissCard(); return }
        let view = interactionView
        guard let local = id == Self.emptyCardID ? view.emptyStationAnchor : view.cardRingAnchor(id),
              let window = view.window else { dismissCard(); return }
        let anchor = window.convertToScreen(view.convert(local, to: nil))
        let actualEdge = edge.presentation?.placement?.edge ?? nativeEdge(preferences.dockEdge)
        guard let frame = try? DockCardPlacement.frame(anchor: anchor, size: cardSize, edge: actualEdge,
                                                      usable: screen.visibleFrame, gap: 2, alignTop: true) else { dismissCard(); return }
        // #3048: a changed cell moves the open card there; so does a new place for a card already on its way, from
        // where it is now. Every other placement, and every one under Reduce Motion, is at once.
        if !opensDrawer, cardPanel.isVisible, !cardReducesMotion, changesCell || cardMove != nil, frame != cardPanel.frame {
            if cardMove?.to == frame { stepCardMove() } else { startCardMove(to: frame) }
        } else {
            stopCardMove()
            showCardFrame(frame)
        }
        if opensDrawer {
            openTECardDrawer(towardLeft: frame.midX < anchor.midX)
        }
        cardPanel.orderFrontRegardless()
        placeCardShadow()
        if opensDrawer { openTECardShadow(towardLeft: frame.midX < anchor.midX) } else { showWholeCardShadow() }
        edge.refresh()
    }
    /// The card panel, its plate and its shadow at `frame`. The words stay at the plate's top.
    private func showCardFrame(_ frame: CGRect) {
        guard let cardPanel else { return }
        if card.superview !== cardChrome { card.removeFromSuperview(); cardChrome.addSubview(card) }
        if cardChrome.bounds.size != frame.size { cardChrome.layer?.mask = nil }
        cardChrome.frame = CGRect(origin: .zero, size: frame.size)
        card.frame = CGRect(origin: .zero, size: frame.size)
        if cardPanel.contentView !== cardChrome { cardPanel.contentView = cardChrome }
        cardPanel.setFrame(frame, display: true)
        // In the same step, so the shadow is never at another place or size than the card. A card not on screen yet gets
        // its shadow once it is.
        if cardPanel.isVisible { placeCardShadow() }
        card.needsDisplay = true
        cardPanel.displayIfNeeded()
        cardPanel.invalidateShadow()
    }
    private func startCardMove(to frame: CGRect) {
        guard let cardPanel else { return }
        cardMoveTask?.cancel()
        cardMove = DockWidgetCardMove(from: cardPanel.frame, to: frame, start: cardMoveNow())
        stepCardMove()
        cardMoveTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(8))
                guard !Task.isCancelled, let self, self.cardMove != nil else { return }
                self.stepCardMove()
            }
        }
    }
    /// One frame of the movement; the last one ends it and lets the Dock read the card's resting place.
    func stepCardMove() {
        guard let move = cardMove else { return }
        let now = cardMoveNow()
        let done = cardReducesMotion || move.isDone(at: now)
        showCardFrame(done ? move.to : move.frame(at: now))
        if done { stopCardMove(); edge.refresh() }
    }
    private func stopCardMove() {
        cardMoveTask?.cancel(); cardMoveTask = nil; cardMove = nil
    }
    private var cardReducesMotion: Bool {
        application?.effective.reduceMotion == true || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }
    private var cardOpenSeconds: TimeInterval { cardReducesMotion ? 0.15 : 0.16 }
    private static let cardOpenEasing = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
    private static let cardCloseEasing = CAMediaTimingFunction(controlPoints: 0.4, 0, 1, 1)
    /// The part of the card its drawer shows first: the 30 % beside the widget.
    private static func cardRevealStart(_ size: CGSize, towardLeft: Bool) -> CGRect {
        CGRect(x: towardLeft ? size.width * 0.7 : 0, y: 0, width: size.width * 0.3, height: size.height)
    }
    /// The shadow comes in with the drawer of `openTECardDrawer`, around the part of the card that shows.
    private func openTECardShadow(towardLeft: Bool) {
        guard usesTEWidget, let cardPanel else { return }
        cardShadow?.fade(to: 1, seconds: cardOpenSeconds, timing: Self.cardOpenEasing,
                         reveal: cardReducesMotion ? nil : Self.cardRevealStart(cardPanel.frame.size, towardLeft: towardLeft))
    }
    private func openTECardDrawer(towardLeft: Bool) {
        // D24 openCard19: 16 pt from the tile and a 70% edge clip, or a 150 ms opacity-only reveal.
        cardChrome.wantsLayer = true
        card.wantsLayer = true
        guard let root = cardChrome.layer, let face = card.layer else { return }
        root.mask = nil
        face.removeAllAnimations()
        let duration = cardOpenSeconds, easing = Self.cardOpenEasing
        let opacity = CABasicAnimation(keyPath: "opacity")
        opacity.fromValue = 0; opacity.toValue = 1
        opacity.duration = duration; opacity.timingFunction = easing
        face.add(opacity, forKey: "te.drawer.opacity")
        guard !cardReducesMotion else { return }
        let shift = CABasicAnimation(keyPath: "transform.translation.x")
        shift.fromValue = towardLeft ? 16 : -16; shift.toValue = 0
        shift.duration = duration; shift.timingFunction = easing
        face.add(shift, forKey: "te.drawer.shift")
        let bounds = root.bounds
        let clip = CAShapeLayer()
        clip.frame = bounds
        clip.path = CGPath(rect: bounds, transform: nil)
        root.mask = clip
        let start = Self.cardRevealStart(bounds.size, towardLeft: towardLeft)
        let reveal = CABasicAnimation(keyPath: "path")
        reveal.fromValue = CGPath(rect: start, transform: nil); reveal.toValue = clip.path
        reveal.duration = duration; reveal.timingFunction = easing
        clip.add(reveal, forKey: "te.drawer.reveal")
    }
    private func closeTECardDrawer() {
        guard cardDrawerClose == nil else { return }
        guard !cardReducesMotion, let cardPanel, cardPanel.isVisible, let face = card.layer,
              let widget = interactionView.window else { dismissCard(); return }
        // D24 closeCard: 6 pt back toward the widget and a fade after leaving the hover region; 110 ms (#3048).
        stopCardMove()
        cardPanel.ignoresMouseEvents = true
        interactionView.setHotNozzle(nil)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = face.presentation()?.opacity ?? 1; fade.toValue = 0
        let shift = CABasicAnimation(keyPath: "transform.translation.x")
        let slide: CGFloat = cardPanel.frame.midX < widget.frame.midX ? 6 : -6
        shift.fromValue = 0; shift.toValue = slide
        let animation = CAAnimationGroup()
        fade.duration = 0.11; shift.duration = 0.11
        animation.animations = [fade, shift]
        animation.duration = 0.11
        animation.timingFunction = Self.cardCloseEasing
        animation.fillMode = .forwards
        animation.isRemovedOnCompletion = false
        face.removeAllAnimations()
        face.add(animation, forKey: "te.drawer.close")
        cardShadow?.fade(to: 0, seconds: 0.11, timing: Self.cardCloseEasing, slide: slide)
        cardDrawerClose = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(110))
            guard !Task.isCancelled else { return }
            self?.dismissCard()
        }
    }
    private func cardIsCurrent(_ id: String, revision: UInt64, token: UInt64, feed: UInt64) -> Bool {
        guard permitted, !retired, !rendering, preferences.showDock, !card.isHidden, cardDrawerClose == nil,
              cardID == id, cardGeneration == token, inputGeneration == feed,
              application?.snapshot.revision == revision,
              model?.inputs.contains(where: { $0.id == id }) == true,
              (try? memberSafePreferences.presentedSubscriptionIDs(model?.inputs.map(\.id) ?? []))?.contains(id) == true else { return false }
        return !createsNativePanels || cardPanel?.isVisible == true
    }
    private func scheduleFallbackCardLeave() {
        guard fallbackCardLeaveTask == nil else { return }
        fallbackCardLeaveTask = Task { @MainActor [weak self] in
            var outsideSince: ContinuousClock.Instant?
            let clock = ContinuousClock()
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(100))
                guard !Task.isCancelled, let self, !self.retired, self.cardID != nil else { return }
                if self.interactionController?.isActive == true { self.fallbackCardLeaveTask = nil; return }
                if self.menuOpen || self.interactionEnvironment().insideShared != false {
                    outsideSince = nil
                } else if let start = outsideSince {
                    if start.duration(to: clock.now) >= .milliseconds(250) { self.dismissCard(); return }
                } else { outsideSince = clock.now }
            }
        }
    }
    /// Esc on a keyboard-focused ring closes its open card; the ring keeps the focus and the
    /// card stays closed until focus or hover moves to another ring.
    private func closeHeldCard() -> Bool {
        guard permitted, !retired, !card.isHidden, cardID != nil else { return false }
        if let controller = interactionController, controller.isActive { controller.dismissCard() }
        dismissCard()
        edge.refresh()
        return true
    }
    /// T4 (post-merge sampling 11-17): an open card closed on an outside press only when a 150 ms sample happened to
    /// see the button down, so a quick click waited out the leave deadline. Mouse-down events are now observed while
    /// a card is shown and sampled at once; the poll still decides pointer departure. Native panels only: a
    /// detached synthetic host is driven through `observeMouseDown()`.
    private func installOutsidePressMonitors() {
        guard createsNativePanels, outsidePressMonitors.isEmpty else { return }
        let mask: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        if let global = NSEvent.addGlobalMonitorForEvents(matching: mask, handler: { [weak self] _ in
            MainActor.assumeIsolated { self?.observeMouseDown() }
        }) { outsidePressMonitors.append(global) }
        if let local = NSEvent.addLocalMonitorForEvents(matching: mask, handler: { [weak self] event in
            MainActor.assumeIsolated { self?.observeMouseDown() }
            return event
        }) { outsidePressMonitors.append(local) }
    }
    private func removeOutsidePressMonitors() {
        for monitor in outsidePressMonitors { NSEvent.removeMonitor(monitor) }
        outsidePressMonitors = []
    }
    /// A mouse button went down somewhere. With a card open the interaction is sampled now, with the press
    /// reported even if the button is up again by then; whether it was outside the card's hold is decided there.
    func observeMouseDown() {
        guard !retired, cardID != nil, !card.isHidden, let controller = interactionController, controller.isRunning else { return }
        pressObservedSinceSample = true
        defer { pressObservedSinceSample = false }
        controller.refresh()
    }
    /// B4d: an intended close (cockpit opening, ignition, Spotlight hold, widget hidden) also ends the controller's
    /// card, so the rebuild re-sync (rebuildPass) never brings back a card the user's action closed.
    private func closeHeldCardEverywhere() {
        if let controller = interactionController, controller.isActive { controller.dismissCard() }
        dismissCard()
    }
    private func dismissCard() {
        stopCardMove()
        cardDrawerClose?.cancel(); cardDrawerClose = nil
        card.layer?.removeAllAnimations()
        cardChrome.layer?.mask = nil
        cardPanel?.ignoresMouseEvents = false
        fallbackCardLeaveTask?.cancel(); fallbackCardLeaveTask = nil
        removeOutsidePressMonitors()
        cardGeneration &+= 1; cardID = nil; cardPresentedRevision = nil; cardPresentedGeneration = nil
        card.isHidden = true; card.menu = nil
        card.dispose(); cardShadow?.detach(); cardPanel?.orderOut(nil)
        dockView.setHotNozzle(nil); edgeViews.values.forEach { $0.setHotNozzle(nil) }
        if let current = edge.presentation { publishDockHelpSurface(current) }
    }
    public func close() {
        guard !retired, !retiring else { return }
        retiring = true
        retireTrackedDockMenu()
        let retireContent = onWillRetire; onWillRetire = nil
        retireContent?()
        withdrawAdmittedContent(privacy: true)
        clearLocateHighlight(); inputGeneration &+= 1; retired = true; permitted = false
        withdrawDockHelpSurface(); dockHelpSurfaceDidChange = nil
        if let controller = interactionController { uninstallInteraction(controller) }
        workingSignals = [:]; attentionSignals = []; menuNotice = nil; menuNoticeDidChange?(nil, false); menuNoticeDidChange = nil; uninstallWorkingEffects()
        menuBarPreferencesChanged?(); menuBarPreferencesChanged = nil
        dismissCard()
        NotificationCenter.default.removeObserver(self)
        pointerSurface.stop(); pointerSurface.onChange = nil; pointerSurface.removeFromSuperview()
        displayFollower.stop(); followedDisplayID = nil
        edge.stop(); publishPlacementObservation(nil)
        edge.onPresent = nil; edge.onCommittedPlacement = nil
        onPlacementObserved = nil
        dockView.onNeedsFreshPresentation = nil
        workingEffectsDidConfigureForChecks=nil
        dockView.dispose(); alternateViews.forEach { $0.dispose() }; sliver.dispose(); card.dispose()
        edgeViews = [:]; edgeGeometries = [:]; appearanceDisplay = nil
        overflowTray.dispose(); overflowPanel?.orderOut(nil); overflowPanel = nil
        collapseGhost.stop(); orderOutDockPanel(); cardShadow?.detach(); cardPanel?.orderOut(nil); panel = nil; cardPanel = nil; detachedShadow = nil; cardShadow = nil
        reportVisibility(false); visibilityChanged = nil
        showConsole = nil; showSettings = nil; showConsent = nil; requestAutoCollapse=nil; catalogueChanged = nil; commitPlacement = nil; commitDisplayPlacement = nil; commitFloatingPlacement = nil; displayChoicesChanged = nil
    }
}

extension StaticDockPreviewHost: CommunityDockConsentReceiving {}

// Window-level native event capture is borrowed from Pulse; the existing
// background-region/consent/lifecycle gates remain authoritative for this slice.
extension StaticDockPreviewHost: PulsePanelMouseHandling {
    public func beginPanelMove(windowPoint: CGPoint, globalPoint: CGPoint) -> Bool {
        guard permitted, !retired, !rendering, let panel,
              edge.presentation?.state == .expanded else { return false }
        let orientation = edge.presentation?.placement?.edge ?? nativeEdge(preferences.dockEdge)
        let view = edgeViews[orientation] ?? dockView
        guard view.window === panel else { return false }
        return edge.beginBackgroundMove(local: view.convert(windowPoint, from: nil), global: globalPoint)
    }
    public func continuePanelMove(globalPoint: CGPoint) {
        guard permitted, !retired else { edge.cancelBackgroundMove(); return }
        edge.updateBackgroundMove(global: globalPoint)
    }
    public func finishPanelMove(globalPoint: CGPoint) {
        defer { restorePanelMoveCursor() }
        guard permitted, !retired else { edge.cancelBackgroundMove(); return }
        edge.endBackgroundMove(global: globalPoint)
    }
    public var hasPanelControlCapture: Bool { interactionController?.hasCapture == true }
    /// A carry is held (a body press, or a ring press past the click threshold, D244): the panel routes the rest of
    /// the drag and its release here, whichever view took the press.
    public var hasPanelCarry: Bool { permitted && !retired && edge.isBackgroundPressed }

    public func cancelPanelMove() {
        defer { restorePanelMoveCursor() }
        if hasPanelControlCapture { interactionController?.cancelNozzle() }
        edge.cancelBackgroundMove()
    }
}

/// The placement a drop committed, held by the host until a Settings snapshot carries it (see `onCommittedPlacement`).
/// Bounded in time, so a save that never lands cannot override a later choice of the old placement for long.
/// The placement a drop committed, held as the host's own until its asynchronous Settings save is reported.
/// T3 (post-merge sampling 11-17): drops A -> B -> C can all be made before any save lands, and each save's
/// snapshot (or one another writer saved in between) can arrive late. Every placement such a snapshot can still
/// carry, the one shown before the first unacknowledged drop and each drop superseded since, is held back, so a
/// delayed A cannot put the widget back after C. Only the latest drop's own save, a placement that was never
/// dropped (a choice in Settings) or the time limit ends the hold.
struct HeldDockDrop {
    struct Fields: Equatable {
        var displayID: String?, edge: SettingsDockEdge, alongFraction: Double, floats: Bool, spot: SettingsDockFloating?
        /// A drop floats exactly when it has a spot; a saved Free float may have none.
        init(displayID: String?, edge: SettingsDockEdge, alongFraction: Double, spot: SettingsDockFloating? = nil, floats: Bool? = nil) {
            self.displayID = displayID; self.edge = edge; self.alongFraction = alongFraction; self.spot = spot
            self.floats = floats ?? (spot != nil)
        }
        init(_ p: SettingsPreferences) {
            self.init(displayID: p.dockDisplayID, edge: p.dockEdge, alongFraction: p.dockAlongFraction,
                      spot: p.dockFloatingSpot, floats: p.dockFloating == true)
        }
        func write(to p: inout SettingsPreferences) {
            p.dockDisplayID = displayID; p.dockEdge = edge; p.dockAlongFraction = alongFraction
            p.dockFloating = floats ? true : nil; p.dockFloatingSpot = spot
        }
    }
    static let limit: Duration = .seconds(10)
    let dropped: Fields, superseded: [Fields], until: ContinuousClock.Instant
    /// S11: the Settings revision the host showed when `dropped` was made. The latest drop's save lands at a later
    /// revision; a republish at this revision or before (a context update re-sends the snapshot without a save) is
    /// not its receipt, even when it carries the same placement (a drop back onto the still-saved placement).
    var revision: UInt64 = 0

    /// The hold after a drop onto `dropped` while the host shows `showing` at Settings `revision`; nil when no
    /// earlier placement is pending.
    static func after(drop dropped: Fields, showing: Fields, previous: HeldDockDrop?,
                      revision: UInt64 = 0, now: ContinuousClock.Instant) -> HeldDockDrop? {
        var superseded = previous.flatMap { now < $0.until ? $0.superseded : nil } ?? []
        if !superseded.contains(showing) { superseded.append(showing) }
        superseded.removeAll { $0 == dropped }
        return superseded.isEmpty ? nil
            : HeldDockDrop(dropped: dropped, superseded: superseded, until: now + limit, revision: revision)
    }

    /// A Settings snapshot at `revision` carries `placed`: the placement to show, and the hold that remains. Only a
    /// snapshot newer than the latest drop that carries it (its save receipt) or another placement ends the hold.
    /// A nil revision is treated as newer than the drop.
    func admit(_ placed: Fields, revision snapshot: UInt64? = nil, now: ContinuousClock.Instant) -> (show: Fields, hold: HeldDockDrop?) {
        guard now < until else { return (placed, nil) }
        if superseded.contains(placed) { return (dropped, self) }
        if placed == dropped, let snapshot, snapshot <= revision { return (dropped, self) }
        return (placed, nil)
    }
}
