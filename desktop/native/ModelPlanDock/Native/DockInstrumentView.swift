// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import QuartzCore

public enum DockInstrumentAction: Equatable, Sendable {case subscription(String),notice(String),overflow}
@MainActor private final class DockInstrumentAXNode:NSAccessibilityElement {
    var press:(()->Bool)?
    var focus:((Bool)->Void)?
    var normalHelp: String? { didSet { setAccessibilityHelp(contextualHelp ?? normalHelp) } }
    var contextualHelp: String? { didSet { setAccessibilityHelp(contextualHelp ?? normalHelp) } }
    override func accessibilityPerformPress()->Bool {press?() ?? false}
    override func setAccessibilityFocused(_ focused: Bool) { super.setAccessibilityFocused(focused); focus?(focused) }
}

/// B06 instrument surface only. Window dispatch, menus/cards, autohide and movement belong to later owners.
/// Its local alpha hit-test is NOT proof that a transparent NSWindow forwards the original cross-app click.
/// G3-11: the grip's hover and focus inks, from the prototype's `.dk-cap` rules (rocket.css:30,53):
/// a 1 px warm ring at 60 %, a 10 px glow at 33 %, the warmer face, and the gold keyboard outline.
enum DockGripInk {
    private static func ink(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat) -> CGColor { CGColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: a) }
    static let ring = ink(0xdf, 0x60, 0x4c, 0x99 / 255)
    static let glow = ink(0xdf, 0x60, 0x4c, 0x55 / 255)
    static let warmFace = ink(0x3d, 0x3a, 0x36, 0.5)
    static let keyboardFocus = ink(0xd4, 0xb9, 0x94, 1)
}

@MainActor public final class DockInstrumentView:NSView {
    public var requestedNozzleDiameter: CGFloat?
    public private(set) var appliedGeometryScale: CGFloat = 1
    private var teFace: TEWidgetFace?
    @_spi(DockResourceChecks) public var tePlate = TECompactPlate()
    public var isWaitingForTEPlate: Bool { tePlate.hasPendingPicture }
    public var hasTEWidgetRows: Bool { !failed && teFace?.tiles.subscriptionIDs.isEmpty == false }
    public var onFirstTERowsDrawn: (() -> Void)?
    /// The screen edge the TE body touches; nil while it floats.
    @_spi(DockResourceChecks) public private(set) var teDockedEdge: DockEdge?
    private var communityRowHeight: CGFloat = 44
    @_spi(DockResourceChecks) public var presentedNozzleDiameters: [CGFloat] { skin?.stations.map(\.diameter) ?? [] }
    /// The host resolves the destination screen even while this view is detached/collapsed.
    public var presentationBackingScale: Int?
    /// Destination display facts are supplied by the host, never inferred from raster size.
    public var appearanceDisplaySize: CGSize?
    public var appearanceMenuBarExclusion: CGFloat = 0
    /// Current admitted notices, kept out of the static material cache.
    public var appearanceNotices: [String: DockNotice] = [:]
    /// The signed package controls this single beta-only mark switch.
    @_spi(DockResourceChecks) public var zaiMarkEnabled = (Bundle.main.object(forInfoDictionaryKey: "zaiMarkEnabled") as? Bool) ?? false
    @_spi(DockResourceChecks) public var presentedNoticesForChecks: [String: DockNotice] { failed ? [:] : notices }
    @_spi(DockResourceChecks) public var presentedReadingsForChecks: [String: DockInstrumentReading] { failed ? [:] : readings }
    /// The rings in the order they are painted (B4: subscriptions first, plugin rings after them).
    @_spi(DockResourceChecks) public var presentedOrderForChecks: [String] { failed ? [] : orderedIDs }
    /// Read-only capture of the currently presented synthetic test surface.
    @_spi(DockResourceChecks) public var presentedSkinForChecks: DockInstrumentSkin? { failed || community ? nil : skin }
    /// Skin-space origin of the view's local coordinates (the hover viewport when one is reserved).
    @_spi(DockResourceChecks) public var layoutOriginForChecks: CGPoint { layoutOrigin }
    @_spi(DockResourceChecks) public var presentedImageForChecks: CGImage? { failed || community ? nil : image }
    /// G3-32: the text runs of the last full render (fallback marks, readouts, aliases).
    @_spi(DockResourceChecks) public private(set) var presentedTextMetricsForChecks: [DockGlyphMetric] = []
    @_spi(DockResourceChecks) public var renderedPixelSize: CGSize? {
        image.map { CGSize(width: $0.width, height: $0.height) }
    }
    /// Quota consumers share the ink of the current successful instrument appearance.
    /// Reading/label overrides are not quota colours; failed/community appearances have no supplied ink.
    public func quotaInk(for status:DockQuotaStatus) -> DockInk? {
        guard !failed, !community else { return nil }
        return skin?.palette[status.rawValue]
    }
    public var onAction:((DockInstrumentAction)->Void)? {didSet{refreshNodes()}}
    /// Esc while a ring holds keyboard focus: the host closes that ring's card and keeps the focus
    /// (owner D37: a held card closes with Esc). Returns false when there was nothing to close.
    public var onEscape:(()->Bool)?
    public var permitsAction:((DockInstrumentAction,DockActionSource)->Bool)?
    /// Separate empty-state action; never routed through subscription/overflow interaction.
    public var onEmptyAction: (() -> Bool)? { didSet { refreshNodes() } }
    public var permitsEmptyAction: ((DockActionSource) -> Bool)?
    /// G3-136: true when the pointer comes onto the painted empty station, false when it leaves, so the host can show
    /// the one-line reason card on hover (as a ring's card shows on hover).
    public var onEmptyHover: ((Bool) -> Void)?
    private var emptyHovered = false
    public weak var backgroundDragDelegate:(any DockBackgroundDragHandling)?
    public weak var nozzleEventDelegate:(any DockNozzleEventHandling)?
    public var keyboardNavigationEnabled=false
    public var keyboardTargetID: String? {
        didSet { if keyboardTargetID != oldValue { helpFocusChanged() } }
    }
    public var onHelpFocusChanged: (() -> Void)?
    /// G3-10: the pointer moved over (or left) the widget. The help owner re-samples which
    /// element is under the pointer; repeated samples over one element stay silent there.
    public var onHelpPointerMoved: (() -> Void)?
    public private(set) var registeredGripRects: [CGRect] = []
    private var gripTips: [NSView.ToolTipTag] = []
    private var gripTip: String { locale.hasPrefix("zh") ? "拖动可移动额度条" : "Drag to move the Quota Bar" }

    private func clearGripTips() {
        for tag in gripTips { removeToolTip(tag) }
        gripTips.removeAll()
        for index in registeredGripRects.indices { nodes["grip.\(index)"]?.normalHelp = nil }
    }

    @objc public func view(_ view: NSView, stringForToolTip tag: NSView.ToolTipTag,
                           point: NSPoint, userData: UnsafeMutableRawPointer?) -> String {
        guard view === self, gripTips.contains(tag), !failed, backgroundDragDelegate?.isBackgroundMoving != true else { return "" }
        return gripTip
    }

    @_spi(DockResourceChecks) public var gripTipTagsForChecks: [NSView.ToolTipTag] { gripTips }
    /// The painted grip art for each registered grip; the focus/hover outline hugs it while the
    /// hit target (registeredGripRects) may be larger (R64 D-5).
    public private(set) var registeredGripArtRects: [CGRect] = []
    public private(set) var focusedGripIndex: Int? {
        didSet { if focusedGripIndex != oldValue { updateGripEmphasis(); helpFocusChanged() } }
    }
    private var hoveredGripIndex: Int?
    private var gripOutline: CAShapeLayer?
    private var gripFocusRing: CAShapeLayer?
    @_spi(DockResourceChecks) public var gripRingInkForChecks: CGColor? { gripOutline?.strokeColor }
    @_spi(DockResourceChecks) public var gripGlowInkForChecks: CGColor? { gripOutline?.shadowColor }
    @_spi(DockResourceChecks) public var gripFocusInkForChecks: CGColor? { gripFocusRing?.strokeColor }
    @_spi(DockResourceChecks) public var emphasizedGripFrameForChecks: CGRect? { gripOutline?.path?.boundingBox }

    public func registerGripRects(_ rects: [CGRect], art: [CGRect]? = nil) {
        let arts = art.flatMap { $0.count == rects.count ? $0 : nil } ?? rects
        let pairs = zip(rects, arts).filter { hit, art in
            !hit.isEmpty && !art.isEmpty && bounds.contains(hit) && hit.contains(CGPoint(x: art.midX, y: art.midY)) &&
                isPainted(atLocal: CGPoint(x: art.midX, y: art.midY))
        }
        let valid = pairs.map(\.0)
        guard registeredGripRects != valid || registeredGripArtRects != pairs.map(\.1) else { return }
        clearGripTips()
        registeredGripRects = valid
        gripTips = valid.map { addToolTip($0, owner: self, userData: nil) }
        registeredGripArtRects = pairs.map(\.1)
        hoveredGripIndex = nil
        focusedGripIndex = nil
        updateGripEmphasis()
        refreshNodes()
    }

    private func updateGripEmphasis() {
        guard let index = focusedGripIndex ?? hoveredGripIndex, registeredGripRects.indices.contains(index) else {
            gripOutline?.removeFromSuperlayer()
            gripOutline = nil
            gripFocusRing?.removeFromSuperlayer()
            gripFocusRing = nil
            return
        }
        let outline = gripOutline ?? CAShapeLayer()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        outline.frame = bounds
        let art = registeredGripArtRects.indices.contains(index) ? registeredGripArtRects[index] : registeredGripRects[index]
        let path = CGPath(roundedRect: art, cornerWidth: min(art.width, art.height) / 2, cornerHeight: min(art.width, art.height) / 2, transform: nil)
        outline.path = path
        outline.fillColor = DockGripInk.warmFace
        outline.strokeColor = DockGripInk.ring
        outline.lineWidth = 1
        outline.shadowPath = path; outline.shadowColor = DockGripInk.glow
        outline.shadowOpacity = 1; outline.shadowRadius = 5; outline.shadowOffset = .zero
        if outline.superlayer == nil { layer?.addSublayer(outline) }
        gripOutline = outline
        if focusedGripIndex == index {
            let ring = gripFocusRing ?? CAShapeLayer()
            ring.frame = bounds
            ring.path = CGPath(rect: registeredGripRects[index].insetBy(dx: -3, dy: -3).intersection(bounds.insetBy(dx: 1, dy: 1)), transform: nil)
            ring.fillColor = NSColor.clear.cgColor
            ring.strokeColor = DockGripInk.keyboardFocus
            ring.lineWidth = 2
            if ring.superlayer == nil { layer?.addSublayer(ring) }
            gripFocusRing = ring
        } else {
            gripFocusRing?.removeFromSuperlayer()
            gripFocusRing = nil
        }
        CATransaction.commit()
    }
    public var interactionProjectionAvailable: Bool { !failed && (teFace != nil || (!community && skin != nil)) }
    /// Registered local geometry, never a second layout or an input window.
    public func interactionTargets(edge: DockEdge) -> [DockReorderTarget] {
        guard interactionProjectionAvailable else { return [] }
        return orderedIDs.compactMap { id in
            guard let rect = stationRect(id) else { return nil }
            return DockReorderTarget(id:id,along:Double(edge.isHorizontal ? rect.midX : rect.midY))
        }
    }
    private var teOverflowRect: CGRect? {
        guard let teFace, !failed, let index = teFace.tiles.index(.rest) else { return nil }
        return teFace.layout.tiles[index]
    }
    public var interactionOverflowIDs: Set<String> {
        if let teFace { return failed ? [] : teFace.overflowIDs }
        guard !community, !failed, skin?.stations.contains(where: { $0.overflowCount != nil }) == true else { return [] }
        return Set(orderedIDs).subtracting(skin?.stations.compactMap(\.subscriptionID) ?? [])
    }
    public func interactionAnchor(_ id: String) -> CGRect? { stationRect(id) }
    /// The painted clock ring (dot circle plus its back stroke) the card measures its gap and
    /// arrow from, not the smaller nozzle box. View-local points; the nozzle box where no
    /// official skin is shown. Prototype: opus-r7/src/rocket-r1/card.js:154-163 (renderedRing).
    /// G3-50: the ring as painted now, so a hover-magnified ring (its pose: scaled and moved inward)
    /// keeps the card's gap and the arrow's 2 pt, as the prototype measures the transformed ring
    /// (card.js refreshCardPlacement after each magnification write).
    public func cardRingAnchor(_ id: String) -> CGRect? {
        guard !community, !failed, let s = skin?.stations.first(where: { $0.subscriptionID == id }) else { return stationRect(id) }
        var radius = max(s.diameter / 2, s.clock.radius + s.clock.backWidth / 2), centre = s.centre
        if let pose = nozzlePosesForChecks[id], pose.scale.isFinite, pose.scale > 0, pose.offset.x.isFinite, pose.offset.y.isFinite {
            radius *= pose.scale; centre.x += pose.offset.x; centre.y += pose.offset.y
        }
        return CGRect(x: centre.x - radius - layoutOrigin.x, y: centre.y - radius - layoutOrigin.y,
                      width: 2 * radius, height: 2 * radius)
    }
    /// Called after the painted nozzle poses change, so a shown card can follow its ring.
    public var onNozzlePosesChanged: (() -> Void)?
    /// Registered visible reading geometry for the Help-map owner, in view-local points.
    public func helpReadoutAnchor(_ id: String) -> CGRect? {
        if let teFace {
            guard !failed, teFace.showsPercentages, let tile = stationRect(id) else { return nil }
            return teFace.tiles.readout(tile)
        }
        guard !community, !failed, let skin, readings[id] != nil,
              let station = skin.stations.first(where: { $0.subscriptionID == id }),
              station.showsReadout != false, (station.readoutOpacity ?? 1) > 0 else { return nil }
        return station.readout.offsetBy(dx: -layoutOrigin.x, dy: -layoutOrigin.y)
    }
    public func helpNoticeAnchor(_ id: String) -> CGRect? {
        guard !community, !failed, let skin, let notice = notices[id],
              let station = skin.stations.first(where: { $0.subscriptionID == id }) else { return nil }
        let diameter = (notice.shape == .solid ? station.eventSolidDiameter : station.eventHollowDiameter) ?? station.eventRect.width / 2
        let outline = notice.shape == .solid && station.eventOutlineKey != nil ? (station.eventSolidOutlineWidth ?? 0) : 0
        let radius = diameter / 2 + outline
        return CGRect(x: station.eventRect.midX - layoutOrigin.x - radius,
                      y: station.eventRect.midY - layoutOrigin.y - radius, width: 2 * radius, height: 2 * radius)
    }
    private var focusedNoticeID: String? {
        didSet { if focusedNoticeID != oldValue { helpFocusChanged() } }
    }

    public var focusedHelpAnchorID: String? {
        if let index = focusedGripIndex { return "dock.grip.\(index)" }
        if let id = focusedNoticeID, helpNoticeAnchor(id) != nil { return "dock.notice." + id }
        guard let id = keyboardTargetID else { return nil }
        return (helpRingsAnchor(id) == nil ? "dock.nozzle." : "dock.rings.") + id
    }

    private weak var contextualHelpNode: DockInstrumentAXNode?

    private func helpFocusChanged() {
        clearFocusedHelpExplanation()
        onHelpFocusChanged?()
    }

    public func clearFocusedHelpExplanation() {
        contextualHelpNode?.contextualHelp = nil
        contextualHelpNode = nil
    }

    /// Update only the current keyboard control. The underlying reading remains its AX value.
    @discardableResult public func setFocusedHelpExplanation(_ text: String?, for anchorID: String) -> Bool {
        guard !failed, !isHiddenOrHasHiddenAncestor, focusedHelpAnchorID == anchorID,
              nozzleEventDelegate?.hasCapture != true, backgroundDragDelegate?.isBackgroundMoving != true else { return false }
        let key = focusedGripIndex.map { "grip.\($0)" }
            ?? focusedNoticeID.map { "notice." + $0 }
            ?? keyboardTargetID.map { "subscription." + $0 }
        guard let key, let node = nodes[key] else { return false }
        if contextualHelpNode !== node { clearFocusedHelpExplanation() }
        if focusedGripIndex != nil, teFace != nil, let text, let help = node.normalHelp {
            node.contextualHelp = help + "\n" + text
        } else {
            node.contextualHelp = text
        }
        contextualHelpNode = text == nil ? nil : node
        return true
    }

    public func helpRingsAnchor(_ id: String) -> CGRect? {
        guard !failed, !community, let skin,
              let station = skin.stations.first(where: { $0.subscriptionID == id }),
              station.replacementResource == nil, readings[id] != nil else { return nil }
        let radius = max(station.outer.radius + station.outer.width / 2, station.inner.radius + station.inner.width / 2)
        return CGRect(x: station.centre.x - layoutOrigin.x - radius,
                      y: station.centre.y - layoutOrigin.y - radius,
                      width: 2 * radius, height: 2 * radius)
    }

    public func helpAnchorID(atLocal point: CGPoint) -> String? {
        guard isPainted(atLocal: point), !community, let skin,
              nozzleEventDelegate?.hasCapture != true, backgroundDragDelegate?.isBackgroundMoving != true else { return nil }
        // The renderer paints the dot above the readout, then the quota rings above the nozzle.
        for station in skin.stations.reversed() {
            guard let id = station.subscriptionID, let reading = readings[id] else { continue }
            if let rect = helpNoticeAnchor(id), hypot(point.x - rect.midX, point.y - rect.midY) <= rect.width / 2 { return "dock.notice." + id }
            if helpReadoutAnchor(id)?.contains(point) == true { return "dock.number." + id }
            let distance = hypot(point.x + layoutOrigin.x - station.centre.x,
                                 point.y + layoutOrigin.y - station.centre.y)
            if station.replacementResource == nil,
               abs(distance - station.outer.radius) <= station.outer.width / 2 ||
               (reading.inner != nil && abs(distance - station.inner.radius) <= station.inner.width / 2) {
                return "dock.rings." + id
            }
            if distance <= station.diameter / 2 { return "dock.nozzle." + id }
        }
        return registeredGripRects.firstIndex(where: { $0.contains(point) }).map { "dock.grip.\($0)" }
    }
    private var edgeTracking:NSTrackingArea?
    /// The pooled-effect adapter stops/releases its old leases before a profile/identity transaction.
    public var onVisualReset:(()->Void)?
    public private(set) var workingLayerParents=[String:CALayer]()
    private var image:CGImage?,backgroundImage:CGImage?,skin:DockInstrumentSkin?,readings=[String:DockInstrumentReading](),notices=[String:DockNotice]()
    private var officialRenderer: DockInstrumentRenderer?
    private var restingInstrumentImage: CGImage?
    private var hoverViewport: CGRect?
    private var imageUsesHoverViewport = false
    private var layoutOrigin: CGPoint { (hoverViewport ?? skin?.bounds)?.origin ?? .zero }
    private var restingPaintFrame: CGRect {
        guard let skin else { return bounds }
        return skin.bounds.offsetBy(dx: -layoutOrigin.x, dy: -layoutOrigin.y)
    }
    @_spi(DockResourceChecks) public private(set) var nozzlePosesForChecks: [String: DockNozzlePose] = [:]
    private var refreshSweepTask: Task<Void, Never>?
    private var refreshSweepOriginal: (image: CGImage, usesHoverViewport: Bool)?
    private var refreshSweepGeneration: UInt64 = 0
    @_spi(DockResourceChecks) public private(set) var refreshSweepCountForChecks = 0
    /// G3-98: (member, readout alpha, readout text) of every held number in every sweep frame, for checks.
    @_spi(DockResourceChecks) public private(set) var refreshSweepReadoutFramesForChecks: [(id: String, alpha: Double, text: String)] = []
    @_spi(DockResourceChecks) public var refreshSweepAnimatingForChecks: Bool { refreshSweepTask != nil }
    /// The effect driver only receives a currently successful official skin.
    var workingEffectSkin: DockInstrumentSkin? { failed || community ? nil : skin }
    private var orderedIDs=[String](),nodes=[String:DockInstrumentAXNode](),alphaData:CFData?
    private var noticePulseLayers = [CALayer]()
    /// M-1: the ring whose card is open glows softly outside its rim (colour and blur are an
    /// appearance input). Prototype: design-handoffs/opus-r7/src/rocket-r1/dock.css:68 (.dk-n.hot).
    private var hotGlow: CALayer?
    @_spi(DockResourceChecks) public private(set) var hotNozzleForChecks: String?
    @_spi(DockResourceChecks) public var hotGlowForChecks: CALayer? { hotGlow }
    public func setHotNozzle(_ id: String?, glow colour: CGColor? = nil, blur: CGFloat = 7) {
        if var face = teFace {
            guard face.hoveredID != id else { return }
            face.hoveredID = id
            teFace = face
            needsDisplay = true
            return
        }
        guard id != hotNozzleForChecks || (id != nil && hotGlow == nil) else { return }
        hotGlow?.removeFromSuperlayer(); hotGlow = nil; hotNozzleForChecks = nil
        guard let id, let colour, blur.isFinite, blur > 0, !failed, !community, let root = layer,
              let station = skin?.stations.first(where: { $0.subscriptionID == id }) else { return }
        let size = station.diameter, room = blur * 2
        let glow = CALayer()
        glow.frame = CGRect(x: station.centre.x - size / 2 - layoutOrigin.x - room, y: station.centre.y - size / 2 - layoutOrigin.y - room,
                            width: size + 2 * room, height: size + 2 * room)
        let disc = CGRect(x: room, y: room, width: size, height: size)
        glow.shadowPath = CGPath(ellipseIn: disc, transform: nil)
        glow.shadowColor = colour.copy(alpha: 1)
        glow.shadowOpacity = Float(colour.alpha)
        glow.shadowRadius = blur / 2
        glow.shadowOffset = .zero
        // Only the halo outside the rim: the shadow never washes over the ring art itself.
        let mask = CAShapeLayer()
        let outside = CGMutablePath(); outside.addRect(glow.bounds); outside.addEllipse(in: disc)
        mask.path = outside; mask.fillRule = .evenOdd
        glow.mask = mask
        glow.contentsScale = CGFloat(scale)
        if let pose = nozzlePosesForChecks[id] {
            glow.setAffineTransform(CGAffineTransform(translationX: pose.offset.x, y: pose.offset.y).scaledBy(x: pose.scale, y: pose.scale))
        }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        root.addSublayer(glow)
        CATransaction.commit()
        hotGlow = glow; hotNozzleForChecks = id
    }
    @_spi(DockResourceChecks) public var noticePulseCountForChecks: Int { noticePulseLayers.count }
    /// Registered hull extent excludes raster padding, separate controls and shadows.
    public var registeredHullBounds: CGRect? {
        guard let path = registeredHullPath else { return nil }
        let rect = path.boundingBoxOfPath
        return rect.isNull || rect.isEmpty ? nil : rect
    }
    /// The existing instrument renderer supplies every pulse pixel; this only animates a transient crop.
    public var visibleNoticesForPulse: [(String, DockNotice)] {
        guard !failed, !community, let skin else { return [] }
        return skin.stations.compactMap { station in
            guard let key = station.subscriptionID ?? station.overflowNoticeKey, let notice = notices[key] else { return nil }
            return (key, notice)
        }
    }
    @discardableResult public func pulseNotice(_ key: String) -> Bool {
        guard !failed, !community, let skin, let image = restingInstrumentImage, let notice = notices[key], let root = layer,
              let station = skin.stations.first(where: { $0.subscriptionID == key || $0.overflowNoticeKey == key }) else { return false }
        let local = station.eventRect.offsetBy(dx: -skin.bounds.minX, dy: -skin.bounds.minY)
        let pixels = CGRect(x: local.minX * CGFloat(scale), y: local.minY * CGFloat(scale),
                            width: local.width * CGFloat(scale), height: local.height * CGFloat(scale)).integral
        guard pixels.width > 0, pixels.height > 0, pixels.width <= 128, pixels.height <= 128,
              let crop = image.cropping(to: pixels) else { return false }
        let rim = station.showsReadout == false || station.overflowCount != nil
        var contents = crop
        if !rim {
            guard let c = CGContext(data: nil, width: crop.width, height: crop.height, bitsPerComponent: 8,
                                    bytesPerRow: crop.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                    bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            c.draw(crop, in: CGRect(x: 0, y: 0, width: crop.width, height: crop.height))
            guard let memory = c.data else { return false }
            let bytes = memory.assumingMemoryBound(to: UInt8.self)
            for i in 0..<(crop.width * crop.height) {
                let alpha = Int(bytes[i * 4 + 3])
                for channel in 0..<3 { bytes[i * 4 + channel] = UInt8(min(alpha, Int((Double(bytes[i * 4 + channel]) * 2.2).rounded()))) }
            }
            guard let bright = c.makeImage() else { return false }; contents = bright
        }
        let overlay = CALayer(); overlay.contents = contents; overlay.contentsScale = CGFloat(scale)
        overlay.frame = CGRect(x: restingPaintFrame.minX + pixels.minX / CGFloat(scale),
                               y: restingPaintFrame.minY + pixels.minY / CGFloat(scale),
                               width: pixels.width / CGFloat(scale), height: pixels.height / CGFloat(scale))
        let mask = CAShapeLayer(); mask.frame = overlay.bounds
        let diameter = (notice.shape == .solid ? station.eventSolidDiameter : station.eventHollowDiameter) ?? station.eventRect.width / 2
        let dot = CGRect(x: overlay.bounds.midX-diameter/2, y: overlay.bounds.midY-diameter/2, width: diameter, height: diameter)
        let path = CGMutablePath(); path.addEllipse(in: dot)
        if notice.shape == .hollow {
            let width = station.eventStrokeWidth ?? 1.2
            if dot.width > 2 * width { path.addEllipse(in: dot.insetBy(dx: width, dy: width)) }
            mask.fillRule = .evenOdd
        }
        mask.path = path; overlay.mask = mask; root.addSublayer(overlay); noticePulseLayers.append(overlay)
        let pulse = CAKeyframeAnimation(keyPath: rim ? "transform.scale" : "opacity")
        pulse.values = rim ? [1, 2.1, 1] : [0, 1, 0]; pulse.keyTimes = [0, 0.35, 1]
        pulse.duration = rim ? 0.9 : 0.45; pulse.timingFunctions = [CAMediaTimingFunction(name: .easeOut), CAMediaTimingFunction(name: .easeOut)]
        CATransaction.begin(); CATransaction.setCompletionBlock { [weak self, weak overlay] in
            overlay?.removeFromSuperlayer()
            self?.noticePulseLayers.removeAll { $0 === overlay }
        }
        overlay.add(pulse, forKey: "dock-notice-first-appearance"); CATransaction.commit()
        return true
    }
    /// The docked side in this view's top-left coordinates.
    private var teDockedSide: CGRectEdge? {
        switch teDockedEdge {
        case .left: return .minXEdge
        case .right: return .maxXEdge
        case .top: return .minYEdge
        case .bottom: return .maxYEdge
        case nil: return nil
        }
    }
    public var registeredHullPath: CGPath? {
        guard !failed else { return nil }
        if let teFace {
            let body = teFace.layout.body
            let rounded = CGPath(roundedRect: body, cornerWidth: 9, cornerHeight: 9, transform: nil)
            guard let edge = teDockedSide else { return rounded }
            // The body goes on past the screen edge: that side has no corners.
            return rounded.union(CGPath(rect: body.divided(atDistance: 9, from: edge).slice, transform: nil))
        }
        guard let skin, skin.bodyPolygon.count >= 3 else { return nil }
        let path = CGMutablePath()
        path.addLines(between: skin.bodyPolygon.map { CGPoint(x: $0.x - layoutOrigin.x, y: $0.y - layoutOrigin.y) })
        path.closeSubpath(); return path
    }
    /// Movement may outline the neutral rectangle; supplier hull/sliver registration stays independent.
    public var registeredMoveOutlinePath: CGPath? {
        guard !failed else { return nil }
        if community, teFace == nil { return bounds.isEmpty ? nil : CGPath(rect: bounds, transform: nil) }
        return registeredHullPath
    }
    public func registeredDragRegions(excluding controls: [CGRect]) -> DockBackgroundDragRegions? {
        if community {
            guard !failed, let body = registeredMoveOutlinePath else { return nil }
            var excluded = controls + orderedIDs.compactMap { stationRect($0) }
            if let teOverflowRect { excluded.append(teOverflowRect) }
            if teFace != nil, let emptyStationRect { excluded.append(emptyStationRect) }
            return DockBackgroundDragRegions(body: body,
                grips: registeredGripRects.map { CGPath(rect: $0, transform: nil) }, excludedControls: excluded,
                bodyHitTest: { [weak self] point in
                    guard let self, self.community else { return false }
                    return self.isPainted(atLocal: point)
                })
        }
        guard let skin else { return nil }
        let path: CGPath
        let bodyHitTest: ((CGPoint) -> Bool)?
        if let hull = registeredHullPath {
            path = hull; bodyHitTest = nil
        } else {
            // Precomposited skins deliberately omit a vector body. Register the
            // rendered pixels, not transparent padding or an invented silhouette.
            guard skin.bodyPolygon.isEmpty, !community, !failed, image != nil, alphaData != nil else { return nil }
            path = CGPath(rect: bounds, transform: nil)
            bodyHitTest = { [weak self] point in self?.isPainted(atLocal: point) ?? false }
        }
        var excluded = controls
        for station in skin.stations {
            excluded.append(CGRect(x: station.centre.x - station.diameter / 2 - layoutOrigin.x,
                y: station.centre.y - station.diameter / 2 - layoutOrigin.y, width: station.diameter, height: station.diameter))
            excluded.append(station.readout.offsetBy(dx: -layoutOrigin.x, dy: -layoutOrigin.y))
            excluded.append(station.eventRect.offsetBy(dx: -layoutOrigin.x, dy: -layoutOrigin.y))
            if let alias = station.aliasRect { excluded.append(alias.offsetBy(dx: -layoutOrigin.x, dy: -layoutOrigin.y)) }
        }
        return DockBackgroundDragRegions(body: path, grips: registeredGripRects.map { CGPath(rect: $0, transform: nil) },
                                         excludedControls: excluded, bodyHitTest: bodyHitTest)
    }
    public var onNeedsFreshPresentation:(()->Void)?
    private var windowObservers=[NSObjectProtocol]()
    private var workspaceObserver:NSObjectProtocol?
    private var scale=1,locale="en",community=true,failed=false,communityShowsPercentages=true
    public override var isFlipped:Bool{true}
    public override var acceptsFirstResponder:Bool{keyboardNavigationEnabled}
    public override func becomeFirstResponder() -> Bool {
        guard keyboardNavigationEnabled, super.becomeFirstResponder() else { return false }
        // AppKit also hands a clicked view first responder. Only keyboard focus picks a ring: a picked
        // ring holds its card open, so a click would pin the first ring's card (G3-14).
        if let event = NSApp.currentEvent?.type, [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(event) { return true }
        if keyboardTargetID == nil { keyboardTargetID = orderedIDs.first }
        nozzleEventDelegate?.hoverNozzle(keyboardTargetID)
        return true
    }
    public override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        keyboardTargetID = nil; focusedGripIndex = nil; focusedNoticeID = nil; nozzleEventDelegate?.hoverNozzle(nil)
        return true
    }
    public override init(frame:NSRect){super.init(frame:frame);wantsLayer=true;layer?.isGeometryFlipped=true;setAccessibilityElement(false);setAccessibilityRole(.group)}
    deinit {for token in windowObservers{NotificationCenter.default.removeObserver(token)};if let workspaceObserver{NSWorkspace.shared.notificationCenter.removeObserver(workspaceObserver)}}
    required init?(coder:NSCoder){fatalError("init(coder:) is unsupported")}
    public static let teWidgetLegendInk = NSColor(srgbRed: 240 / 255, green: 240 / 255, blue: 236 / 255, alpha: 1)

    /// Shows the widget. `tiles` says which tiles there are; `rows` are the native readings, for the card, the running lamp
    /// and the window a refill belongs to, and never for what a tile says.
    public func applyTEWidget(_ tiles: TEWidgetTiles, rows: [DockInstrumentReading], layout: TEWidgetLayout, dark: Bool,
                              locale: String, topMark: NSImage?, now: Date,
                              deckOpen: Bool, unread: Bool = false, showsPercentages: Bool = true, reduceMotion: Bool = false, steadyLamp: Bool = false,
                              tapeTime: Date? = nil, hoveredID: String? = nil,
                              font: (@MainActor (CGFloat, NSFont.Weight) -> NSFont)? = nil,
                              notices: [String: DockNotice] = [:],
                              refills: [String: TEWidgetRefillFact] = [:], playsRefills: Bool = false,
                              refillStrip: DockSliverView? = nil) throws {
        guard tiles.facts.count == layout.tiles.count else { throw DockLogicError.invalidCatalogue }
        let shown = Set(tiles.subscriptionIDs)
        // Where a tile stands for the rest, the subscriptions without a tile are behind it.
        let overflow = tiles.index(.rest) == nil ? [] : Set(rows.map(\.subscriptionID)).subtracting(shown)
        var face = TEWidgetFace(layout: layout, tiles: tiles, dark: dark, topMark: topMark, overflowIDs: overflow, now: now,
                                showsPercentages: showsPercentages, reduceMotion: reduceMotion, steadyLamp: steadyLamp, tapeTime: tapeTime,
                                font: font, hoveredID: hoveredID, deckOpen: deckOpen, unread: unread)
        face.deckShowing = teDeckShowing
        face.deckSubscriptionID = teDeckSubscriptionID
        face.pointedID = tePointedID
        let running = teRefill // applyCommunity resets every motion
        try applyCommunity(rows.filter { shown.contains($0.subscriptionID) }, locale: locale, showsPercentages: showsPercentages, face: face)
        admitTERefills(rows, face: face, facts: refills, plays: playsRefills, running: running, strip: refillStrip)
        registerGripRects([layout.dragStrip], art: [layout.grip])
        self.notices = notices.filter { readings[$0.key] != nil }
        #if DEBUG
        officialPaintsForChecks += 1
        #endif
    }
    @_spi(DockResourceChecks) public var teTapeTimeForChecks: Date? { teFace?.tapeTime }
    #if DEBUG
    /// The shell of the last drawing: the same object while its cache holds.
    @_spi(DockResourceChecks) public private(set) var tePlateForChecks: NSImage?
    #endif
    /// The tiles as shown now, in their order; empty while no widget is shown.
    @_spi(DockResourceChecks) public var teTilesForChecks: [TEWidgetTiles.Fact] { failed ? [] : teFace?.tiles.facts ?? [] }
    /// What the tile at this place paints now, a number and its unit as one string.
    @_spi(DockResourceChecks) public func teTileWordsForChecks(_ id: String) -> [String]? {
        guard let teFace, let index = teFace.tiles.index(.subscription(id)) else { return nil }
        let rect = teFace.layout.tiles[index]
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(rect.width), pixelsHigh: Int(rect.height),
                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                  bytesPerRow: 0, bitsPerPixel: 0), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context.cgContext, flipped: true)
        return teFace.tiles.draw(index, CGRect(origin: .zero, size: rect.size), .init(ended: teFace.endedIDs.contains(id)))
    }
    /// #2624: "+N" opens the Deck, given the tile's place in this view. False (no Deck to open) leaves the press to
    /// `onAction`.
    public var teRestRequested: ((CGRect) -> Bool)?
    private func opensDeck(_ action: DockInstrumentAction) -> Bool {
        guard action == .overflow, let rect = teOverflowRect else { return false }
        return teRestRequested?(rect) ?? false
    }
    @_spi(DockResourceChecks) public var teKeyLampIsOnForChecks: Bool? { teFace?.deckOpen }
    private var tePaintRecorder: ((String) -> Void)?
    /// The strings the TE face paints while `draw` runs, one entry per painted string.
    @_spi(DockResourceChecks) public func teStringsPaintedForChecks(during draw: () -> Void) -> [String] {
        var strings: [String] = []
        tePaintRecorder = { strings.append($0) }
        defer { tePaintRecorder = nil }
        draw()
        return strings
    }
    /// #2645: what the Deck shows, kept across face rebuilds. It moves the one orange line.
    private var teDeckShowing = false
    private var teDeckSubscriptionID: String?
    private var tePointedID: String?
    public func setTEWidgetDeck(showing: Bool, subscriptionID: String?) {
        let shown = showing ? subscriptionID : nil
        guard teDeckShowing != showing || teDeckSubscriptionID != shown else { return }
        teDeckShowing = showing
        teDeckSubscriptionID = shown
        guard var face = teFace else { return }
        face.deckShowing = showing
        face.deckSubscriptionID = shown
        teFace = face
        needsDisplay = true
    }
    /// #2645: a cell lights up when pointed at.
    @_spi(DockResourceChecks) public func setTEWidgetPointed(_ id: String?) {
        guard tePointedID != id else { return }
        tePointedID = id
        guard var face = teFace else { return }
        face.pointedID = id
        teFace = face
        needsDisplay = true
    }
    @_spi(DockResourceChecks) public var teMarkedSubscriptionIDForChecks: String? { teFace?.markedSubscriptionID }
    @_spi(DockResourceChecks) public var tePointedIDForChecks: String? { teFace?.pointedID }

    /// #2392: the one bar that is filling now. The gate and the cells last drawn outlive a clear-and-reinstall
    /// replacement, so a reset is judged against what the reader last saw.
    private struct TERefill { let id: String, replay: TEWidgetRefillReplay, started: TimeInterval }
    private var teRefill: TERefill?
    private var teRefillTimer: Timer?
    private var teRefillGate = TEWidgetRefillGate()
    private var teDrawnCells: [String: Int] = [:]
    private var teRefillLastStart: TimeInterval?
    @_spi(DockResourceChecks) public var teRefillClockForChecks: (() -> TimeInterval)?
    /// Redraws a fill has asked for, over the life of the view.
    @_spi(DockResourceChecks) public private(set) var teRefillFramesForChecks = 0
    @_spi(DockResourceChecks) public var teRefillIDForChecks: String? { teRefill?.id }
    @_spi(DockResourceChecks) public var teRefillTimerRunsForChecks: Bool { teRefillTimer != nil }
    private var teRefillNow: TimeInterval { teRefillClockForChecks?() ?? now }

    /// Offers every fact to the gate once, then starts at most one fill: the hovered tile, else one that was empty, else
    /// the topmost. Resets within 2 s count as one. A pass that leaves the filling bar's value alone lets it finish.
    private func admitTERefills(_ rows: [DockInstrumentReading], face: TEWidgetFace, facts: [String: TEWidgetRefillFact],
                                plays: Bool, running: TERefill?, strip: DockSliverView?) {
        // A replacement can pass through an empty face; only another catalogue drops a subscription.
        if !rows.isEmpty {
            for id in Set(teDrawnCells.keys).subtracting(rows.map(\.subscriptionID)) {
                teDrawnCells[id] = nil
                teRefillGate.forget(id)
            }
        }
        let time = teRefillNow
        var fills: [(rank: Int, fill: TERefill)] = []
        for row in rows {
            let id = row.subscriptionID, drawn = face.tiles.fact(id)?.cells, before = teDrawnCells[id]
            // The first current reading is the baseline; after a wake that is the one that already includes the reset.
            guard let cells = drawn ?? before else { continue }
            let replay = teRefillGate.offer(subscriptionID: id, fact: facts[id], displayedWindowID: row.selectedWindowID,
                previousCells: before, newCells: drawn, visible: plays && !face.overflowIDs.contains(id),
                reduceMotion: face.reduceMotion, now: face.now) {
                    strip?.flashRefill(id)
                }
            teDrawnCells[id] = cells
            if let replay {
                fills.append((id == face.hoveredID ? 0 : replay.from == 0 ? 1 : 2, TERefill(id: id, replay: replay, started: time)))
            }
        }
        if let running, plays, !face.reduceMotion, let row = readings[running.id], face.tiles.fact(running.id)?.cells != nil,
           row.selectedWindowID == running.replay.windowID, teDrawnCells[running.id] == running.replay.to {
            runTERefill(running)
        } else if let next = fills.min(by: { $0.rank < $1.rank })?.fill, teRefillLastStart.map({ time - $0 >= 2 }) ?? true {
            teRefillLastStart = time
            runTERefill(next)
        }
    }

    private func runTERefill(_ fill: TERefill) {
        let left = fill.replay.duration - (teRefillNow - fill.started)
        guard left > 0 else { return }
        teRefill = fill
        // At most 60 frames a second, spaced so that the last one falls on the end of the fill.
        let timer = Timer(timeInterval: left / (left * 60).rounded(.up), repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self else { timer.invalidate(); return }
                self.stepTERefill()
            }
        }
        teRefillTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func stepTERefill() {
        guard let fill = teRefill else { stopTERefill(); return }
        if fill.replay.isFinished(elapsed: teRefillNow - fill.started + 0.001) { stopTERefill(); return }
        requestTERefillFrame(fill.id)
    }

    /// Ends the motion on the final bar with one last redraw; nothing is drawn after it.
    private func stopTERefill() {
        teRefillTimer?.invalidate()
        teRefillTimer = nil
        guard let id = teRefill?.id else { return }
        teRefill = nil
        requestTERefillFrame(id)
    }

    private func requestTERefillFrame(_ id: String) {
        teRefillFramesForChecks += 1
        if let rect = stationRect(id) { setNeedsDisplay(rect) }
    }

    /// Sleep, lock and privacy: no reset from before or during the gap is played afterwards.
    public func forgetTERefills() {
        stopTERefill()
        teRefillGate = .init()
        teDrawnCells = [:]
        teRefillLastStart = nil
    }

    public func setTEWidgetDeckOpen(_ value: Bool) {
        guard var face = teFace, face.deckOpen != value else { return }
        stopTERefill()
        face.deckOpen = value
        teFace = face
        needsDisplay = true
    }

    public func setTEWidgetDockedEdge(_ edge: DockEdge?) {
        guard teDockedEdge != edge else { return }
        teDockedEdge = edge
        if teFace != nil { needsDisplay = true }
    }

    /// The strip and the face share the same cell positions. The "+N" tile has no individual positions.
    public func teStripCells() -> [String: ClosedRange<Double>] {
        guard !failed, let teFace else { return [:] }
        let layout = teFace.layout, horizontal = layout.dragStrip.height > layout.dragStrip.width
        let length = horizontal ? layout.body.width : layout.body.height
        var cells: [String: ClosedRange<Double>] = [:]
        for (fact, tile) in zip(teFace.tiles.facts, layout.tiles) {
            guard case .subscription(let id) = fact.tile, !teFace.endedIDs.contains(id) else { continue }
            let from = (horizontal ? tile.minX : tile.minY) / length, through = (horizontal ? tile.maxX : tile.maxY) / length
            cells[id] = Double(from)...Double(through)
        }
        return cells
    }

    /// A failure has a mark only where the user has to act.
    public func teStripMarks() -> [DockTEStrip.Mark] {
        guard let teFace else { return [] }
        let cells = teStripCells()
        return teFace.tiles.facts.compactMap { fact in
            guard case .subscription(let id) = fact.tile, let kind = fact.strip, let cell = cells[id] else { return nil }
            return .init(subscriptionID: id, name: readings[id].map { $0.alias ?? $0.name } ?? fact.name, kind: kind,
                         cell: cell)
        }
    }

    public func setTEWidgetUnread(_ value: Bool) {
        guard var face = teFace, face.unread != value else { return }
        face.unread = value
        teFace = face
        needsDisplay = true
    }

    public func applyCommunity(_ rows:[DockInstrumentReading],locale:String="en",showsPercentages:Bool=true) throws {
        try applyCommunity(rows, locale: locale, showsPercentages: showsPercentages, face: nil)
    }
    private func applyCommunity(_ rows: [DockInstrumentReading], locale: String, showsPercentages: Bool,
                                face: TEWidgetFace?) throws {
        guard Set(rows.map(\.subscriptionID)).count==rows.count else{throw DockLogicError.invalidCatalogue}
        // Publish the current face and its accessibility controls as one update.
        teFace = face
        clearFocusedHelpExplanation();resetVisuals();registerGripRects([]);restingInstrumentImage=nil;hoverViewport=nil;imageUsesHoverViewport=false;officialRenderer=nil;self.locale=locale;community=true;communityShowsPercentages=showsPercentages;failed=false;skin=nil;image=nil;backgroundImage=nil;alphaData=nil;notices=[:];appearanceNotices=[:]
        // The widget's stations are its tiles, whether or not a native reading has arrived for each.
        orderedIDs=face?.tiles.subscriptionIDs ?? rows.map(\.subscriptionID);readings=Dictionary(uniqueKeysWithValues:rows.map{($0.subscriptionID,$0)})
        communityRowHeight = requestedNozzleDiameter ?? 44
        guard communityRowHeight.isFinite, (8...256).contains(communityRowHeight) else { throw DockArtworkError.invalidManifest }
        appliedGeometryScale = 1
        frame.size = face?.layout.body.size ?? CGSize(width: 240 * communityRowHeight / 44,
            height: max(communityRowHeight, CGFloat(rows.count) * communityRowHeight))
        updateTEActivityTimer()
        refreshNodes(); needsDisplay = true
    }
    #if DEBUG
    @_spi(DockResourceChecks) public private(set) var officialPaintsForChecks = 0
    #endif
    /// Releases prepared geometry and its layout identifiers at the host privacy boundary.
    @_spi(DockResourceChecks) public var discardPreparedAppearance: (() -> Void)?

    public func applyOfficial(skin:DockInstrumentSkin,rows:[DockInstrumentReading],notices:[String:DockNotice]=[:],renderer:DockInstrumentRenderer,scale:Int,locale:String,hoverViewport:CGRect?=nil,reusesPreparedMaterial:Bool=false) throws {
        guard Set(rows.map(\.subscriptionID)).count==rows.count else{throw DockLogicError.invalidCatalogue}
        teFace = nil
        let renderScale = presentationBackingScale ?? window.map { Int($0.backingScaleFactor) } ?? scale
        guard (1...2).contains(scale), (1...2).contains(renderScale) else{throw DockArtworkError.invalidManifest}
        do {
            let factor: CGFloat
            if let target = requestedNozzleDiameter, let station = skin.stations.first {
                let source = station.logicalPoints.map { CGFloat($0) } ?? station.diameter
                guard target.isFinite, (8...256).contains(target), source.isFinite, source > 0 else { throw DockArtworkError.invalidManifest }
                factor = target / source
            } else { factor = 1 }
            let skin = try skin.scaled(by: factor)
            let viewport = hoverViewport?.applying(CGAffineTransform(scaleX: factor, y: factor))
            if let viewport {
                guard viewport.contains(skin.bounds), viewport.width <= 4096, viewport.height <= 4096 else {
                    throw DockArtworkError.invalidManifest
                }
            }
            // D667: a used-up ring's centre says when it comes back, in this view's language.
            let wall = Date(), chinese = locale.hasPrefix("zh")
            let values = Dictionary(uniqueKeysWithValues: rows.map { ($0.subscriptionID, DockRestoreText.applied($0, now: wall, chinese: chinese)) })
            // Only the prepared supplier promises that renderer identity denotes
            // the same immutable skin. Data withdrawal still retires all readings.
            let matchingMaterial = reusesPreparedMaterial && officialRenderer === renderer &&
                self.scale == renderScale && appliedGeometryScale == factor && self.hoverViewport == viewport
            // Skip only when everything this face renders is unchanged and the view is at rest: no hover, glow,
            // nozzle pose, notice pulse or carried (hover-viewport) image, and its resting frame. A running working
            // effect lives in its own layers above the face (G3-91), so it neither blocks the skip nor is touched by it.
            if matchingMaterial, !failed, let resting = restingInstrumentImage, image === resting, !imageUsesHoverViewport,
               self.locale == locale, readings == values, self.notices == notices, orderedIDs == rows.map(\.subscriptionID),
               readoutHolds.isEmpty, refreshSweepRing == nil, hotGlow == nil, hoveredGripIndex == nil,
               nozzlePosesForChecks.isEmpty, noticePulseLayers.isEmpty,
               frame.size == (viewport?.size ?? skin.bounds.size) { return }
            let backing = matchingMaterial ? backgroundImage : nil
            // G3-91 / D171: a repaint keeps the working rings' layers and their running spin; the effects driver
            // decides per ring whether its effect still applies. Hiding, occlusion and retirement still reset them.
            resetVisuals(keepingWorkingEffects: true)
            self.hoverViewport = viewport
            imageUsesHoverViewport = false
            appliedGeometryScale = factor
            let result = try renderer.render(skin: skin, readings: values, notices: notices, scale: renderScale, cachedBackground: backing)
            // D667: the quota-restore moment. A ring that comes back from used up relights with the 0.6 s sweep, at the same
            // time as the cockpit cell; `animatesPoses` is off under Reduce Motion, so the ring then simply appears lit.
            let restored = restoredRings(values)
            if animatesPoses, refreshSweepRing == nil, let id = restored.sorted().first { refreshSweepRing = (id, now) }
            #if DEBUG
            officialPaintsForChecks += 1
            #endif
            // G3-98: a landed result releases the hold; until then the new render keeps the number hidden.
            // A hold whose member is absent from this render is kept: the engine replaces content by clearing and
            // reinstalling it in one turn, so the member can be missing from the intermediate render. The sweep loop
            // drops it once the settled readings lack the member, and its own clock ends it in any case.
            for (id,hold) in readoutHolds where hold.resolvedAt==nil {
                if let new=values[id],hold.outgoing.readout != new.readout || hold.outgoing.remainingPercent != new.remainingPercent || hold.outgoing.dataState != new.dataState {resolveRefreshReadout(id)}
            }
            var held:DockRenderResult?
            if !readoutHolds.isEmpty || refreshSweepRing != nil {let (heldReadings,heldSkin)=heldFrame(values,skin:skin,at:now);held=try renderer.render(skin:heldSkin,readings:heldReadings,notices:notices,scale:renderScale,cachedBackground:result.backgroundImage)}
            community=false;failed=false;self.skin=skin;self.scale=renderScale;self.locale=locale;self.notices=notices
            self.officialRenderer=renderer
            presentedTextMetricsForChecks=result.metrics;orderedIDs=rows.map(\.subscriptionID);readings=values;image=held?.image ?? result.image;restingInstrumentImage=result.image;backgroundImage=result.backgroundImage;alphaData=result.image.dataProvider?.data
            frame.size = viewport?.size ?? skin.bounds.size
            CATransaction.begin();CATransaction.setDisableActions(true);layer?.contentsScale=CGFloat(renderScale)
            let visible=Set(skin.stations.compactMap(\.subscriptionID))
            for id in Array(workingLayerParents.keys) where !visible.contains(id){workingLayerParents[id]?.removeFromSuperlayer();workingLayerParents.removeValue(forKey:id)}
            for station in skin.stations {guard let id=station.subscriptionID,values[id] != nil else{continue}
                let parent=workingLayerParents[id] ?? CALayer();parent.isGeometryFlipped=true;parent.contentsScale=CGFloat(renderScale)
                parent.frame=CGRect(x:station.centre.x-station.diameter/2-layoutOrigin.x,y:station.centre.y-station.diameter/2-layoutOrigin.y,width:station.diameter,height:station.diameter)
                if parent.superlayer == nil{layer?.addSublayer(parent)};workingLayerParents[id]=parent
            }
            CATransaction.commit();refreshNodes();needsDisplay=true
            if !readoutHolds.isEmpty || refreshSweepRing != nil { runRefreshSweep(original: (result.image, false)) }
        } catch {
            retireOfficialPresentation()
            throw error
        }
    }
    /// G3-161: replaces one ring's reading in place and repaints over the cached material: no skin, no CoreImage face and no
    /// new accessibility tree. False means nothing changed and the caller must run a full pass (a held readout or a
    /// ring-click sweep is running, the ring is not on this view, or the official material is not applied).
    public func replaceReading(_ reading: DockInstrumentReading) throws -> Bool {
        let id = reading.subscriptionID
        guard !failed, readings[id] != nil, readoutHolds.isEmpty, refreshSweepRing == nil, refreshSweepOriginal == nil else { return false }
        // D667: a ring coming back from used up takes the full pass, which plays the relight sweep.
        if usedUpRings.contains(id), let left = reading.remainingPercent, left > 0 { return false }
        let shown = DockRestoreText.applied(reading, now: Date(), chinese: locale.hasPrefix("zh"))
        if DockRestoreText.isUsedUp(shown) { usedUpRings.insert(id) }
        var next = readings; next[id] = shown
        if teDrawnCells[id] != nil { stopTERefill(); teDrawnCells[id] = nil }
        if var face = teFace, shown.remainingPercent == nil { face.endedIDs.insert(id); teFace = face }
        if community { readings = next; refreshNodes(); needsDisplay = true; return true }
        guard let skin, let renderer = officialRenderer, let background = backgroundImage, restingInstrumentImage != nil else { return false }
        let resting = try renderer.render(skin: skin, readings: next, notices: notices, scale: scale, cachedBackground: background)
        var painted = resting.image, usesViewport = false
        if !nozzlePosesForChecks.isEmpty {
            painted = try renderer.render(skin: skin, readings: next, notices: notices, scale: scale, poses: nozzlePosesForChecks,
                                          cachedBackground: background, viewport: hoverViewport).image
            usesViewport = hoverViewport != nil
        }
        readings = next; restingInstrumentImage = resting.image; alphaData = resting.image.dataProvider?.data
        presentedTextMetricsForChecks = resting.metrics
        image = painted; imageUsesHoverViewport = usesViewport
        refreshNodes(); needsDisplay = true
        return true
    }
    /// #2777: a reading whose number ended is replaced even during a readout hold or refresh sweep, which would keep or
    /// paint the old number. A face that cannot take it in place is retired.
    public func replaceExpiredReading(_ reading: DockInstrumentReading) {
        let id = reading.subscriptionID
        guard !failed, let shown = readings[id] else { return }
        readoutHolds = [:]; refreshSweepRing = nil; cancelRefreshSweep()
        // A TE tile says the engine's words, which cannot move to another window here: once the window it read has ended,
        // the tile keeps only its mark, also where another window still has a number (#3483).
        if shown.selectedWindowID != reading.selectedWindowID { teFace?.endedIDs.insert(id) }
        if (try? replaceReading(reading)) != true { retireOfficialPresentation() }
    }
    @_spi(DockResourceChecks) public func readoutForChecks(_ id: String) -> String? { readings[id]?.readout }
    /// A failed refresh keeps only the last supplied material. Old data and all instrument actions retire.
    /// `keepingRefreshHolds`: a content replacement (clear, then reinstall with the landed value) keeps the G3-98
    /// ring-click holds, so the reinstalled render fades the new number in instead of popping it. A privacy
    /// withdrawal, a failed render and the view leaving its window still drop them.
    public func retireOfficialPresentation(keepingRefreshHolds: Bool = false) {
        teFace = nil
        if !keepingRefreshHolds { readoutHolds = [:]; refreshSweepRing = nil; forgetTERefills() }
        setAccessibilityValue(nil)
        clearGripTips()
        clearFocusedHelpExplanation(); resetVisuals(); focusedGripIndex = nil; registeredGripRects = []; registeredGripArtRects = []; community = false; failed = true
        restingInstrumentImage = nil
        imageUsesHoverViewport = false
        image = backgroundImage; alphaData = backgroundImage?.dataProvider?.data
        readings = [:]; orderedIDs = []; notices = [:]; nodes = [:]; setAccessibilityChildren([])
        workingLayerParents.values.forEach { $0.removeFromSuperlayer() }; workingLayerParents = [:]
        needsDisplay = true
    }
    public func dispose(){
        clearGripTips()
        forgetTERefills();teFace=nil;ringPress=nil;readoutHolds=[:];refreshSweepRing=nil;onNozzlePosesChanged=nil;onEscape=nil;setAccessibilityValue(nil);clearFocusedHelpExplanation();onHelpFocusChanged=nil;onHelpPointerMoved=nil;registeredGripRects=[];registeredGripArtRects=[];appearanceNotices=[:];nozzleEventDelegate?.cancelNozzle();nozzleEventDelegate=nil;keyboardTargetID=nil;backgroundDragDelegate?.cancelBackgroundMove();backgroundDragDelegate=nil;permitsAction=nil;if let edgeTracking{removeTrackingArea(edgeTracking);self.edgeTracking=nil};clearObservers();resetVisuals();failed=true;workingLayerParents.values.forEach{$0.removeFromSuperlayer()};workingLayerParents=[:];nodes=[:];readings=[:];orderedIDs=[];image=nil;restingInstrumentImage=nil;backgroundImage=nil;alphaData=nil;setAccessibilityChildren([]);onAction=nil;teRestRequested=nil;onEmptyAction=nil;permitsEmptyAction=nil;onEmptyHover=nil;emptyHovered=false;onVisualReset=nil
    }
    private func resetVisuals(keepingWorkingEffects:Bool=false){stopTERefill();teActivityTimer?.invalidate();teActivityTimer=nil;hotGlow?.removeFromSuperlayer();hotGlow=nil;hotNozzleForChecks=nil;hoveredGripIndex=nil;updateGripEmphasis();cancelRefreshSweep();setNozzlePoses([:]);noticePulseLayers.forEach { $0.removeAllAnimations(); $0.removeFromSuperlayer() }; noticePulseLayers=[]
        guard !keepingWorkingEffects else{return}
        onVisualReset?();for parent in workingLayerParents.values{parent.sublayers?.forEach{$0.removeFromSuperlayer()}}}

    /// R64 D-2: hover magnification eases in and out over 0.12 s (ease-out) instead of snapping.
    /// The host turns this off under Reduce Motion. Prototype: design-handoffs/opus-r7/src/rocket-r1/dock.css:38
    /// (.dk-u transition transform .12s ease-out).
    public var animatesPoses = false
    public static let poseTransitionDuration: CFTimeInterval = 0.12
    @_spi(DockResourceChecks) public private(set) var lastPoseTransitionForChecks: CFTimeInterval?
    /// Draws only the changed pose over the existing static material. The model, registered
    /// pointer targets, readout geometry and refresh cadence remain in their original basis.
    public func setNozzlePoses(_ poses: [String: DockNozzlePose]) {
        guard poses != nozzlePosesForChecks, !failed, !community, let skin, let renderer = officialRenderer,
              let restingInstrumentImage else { return }
        let painted: CGImage
        if poses.isEmpty {
            painted = restingInstrumentImage
        } else {
            guard let result = try? renderer.render(skin: skin, readings: readings, notices: notices, scale: scale,
                poses: poses, cachedBackground: backgroundImage, viewport: hoverViewport) else { return }
            painted = result.image
        }
        nozzlePosesForChecks = poses
        let usesViewport = !poses.isEmpty && hoverViewport != nil
        let animated = animatesPoses && window != nil
        lastPoseTransitionForChecks = animatesPoses ? Self.poseTransitionDuration : nil
        if animated, refreshSweepOriginal == nil, let layer {
            // The re-rendered pose cross-fades in; the flame layers below follow with the same curve.
            let fade = CATransition()
            fade.type = .fade; fade.duration = Self.poseTransitionDuration
            fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
            layer.add(fade, forKey: "dock.pose")
        }
        if refreshSweepOriginal == nil {
            image = painted
            imageUsesHoverViewport = usesViewport
        } else { refreshSweepOriginal = (painted, usesViewport) }
        CATransaction.begin()
        if animated {
            CATransaction.setAnimationDuration(Self.poseTransitionDuration)
            CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeOut))
        } else { CATransaction.setDisableActions(true) }
        if let hotGlow, let id = hotNozzleForChecks {
            if let pose = poses[id] {
                hotGlow.setAffineTransform(CGAffineTransform(translationX: pose.offset.x, y: pose.offset.y).scaledBy(x: pose.scale, y: pose.scale))
            } else { hotGlow.setAffineTransform(.identity) }
        }
        for (id, layer) in workingLayerParents {
            if let pose = poses[id] {
                layer.setAffineTransform(CGAffineTransform(translationX: pose.offset.x, y: pose.offset.y)
                    .scaledBy(x: pose.scale, y: pose.scale))
            } else { layer.setAffineTransform(.identity) }
        }
        CATransaction.commit()
        needsDisplay = true
        onNozzlePosesChanged?()
    }

    /// G3-98: each refreshed ring's number is hidden from its click until its own result lands. Holds are
    /// per member, so refreshing another ring never releases one still waiting.
    private struct ReadoutHold { let started: TimeInterval; let outgoing: DockInstrumentReading; var resolvedAt: TimeInterval? }
    private var readoutHolds: [String: ReadoutHold] = [:]
    /// D667: rings last seen used up. The first reading above 0 after one relights that ring; a "--" in between (the reset
    /// passed, the next read not in yet) keeps the memory.
    private var usedUpRings = Set<String>()
    private func restoredRings(_ values: [String: DockInstrumentReading]) -> Set<String> {
        var restored = Set<String>()
        for (id, reading) in values {
            if DockRestoreText.isUsedUp(reading) { usedUpRings.insert(id) }
            else if let left = reading.remainingPercent, left > 0, usedUpRings.remove(id) != nil { restored.insert(id) }
        }
        return restored
    }
    /// The ring of the latest click sweeps for 0.6 s; earlier holds keep their own clocks.
    private var refreshSweepRing: (id: String, started: TimeInterval)?
    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }
    private func heldAlpha(_ hold: ReadoutHold, at time: TimeInterval) -> Double {
        DockRefreshSweep.readoutAlpha(elapsed: max(0, time - hold.started), resolvedAt: hold.resolvedAt, reduceMotion: false)
    }
    /// The frame shown at `time`: the swept ring, each held number at its alpha, and the outgoing text kept
    /// until that number has fully faded out (a result landing during the fade-out never swaps visible text).
    private func heldFrame(_ readings: [String: DockInstrumentReading], skin: DockInstrumentSkin, at time: TimeInterval) -> ([String: DockInstrumentReading], DockInstrumentSkin) {
        var frame = readings, copy = skin
        if let ring = refreshSweepRing, let reading = frame[ring.id],
           let progress = DockRefreshSweep.fraction(elapsed: max(0, time - ring.started), target: 1, reduceMotion: false) {
            frame[ring.id] = reading.refreshSweepFrame(progress: progress)
        }
        for (id, hold) in readoutHolds {
            if time - hold.started < DockRefreshSweep.readoutFadeOut, let shown = frame[id] {
                frame[id] = shown.refreshSweepFrame(progress: 1, readout: hold.outgoing.readout)
            }
            if let i = copy.stations.firstIndex(where: { $0.subscriptionID == id }) { copy.stations[i].readoutOpacity = heldAlpha(hold, at: time) }
        }
        return (frame, copy)
    }
    /// The host reports that the refresh failed or never started; the number may return now.
    public func resolveRefreshReadout(_ id: String) {
        guard var hold = readoutHolds[id], hold.resolvedAt == nil else { return }
        hold.resolvedAt = now - hold.started; readoutHolds[id] = hold
    }

    /// Renders a bounded one-off sweep from the existing admitted reading, without changing its age.
    @discardableResult public func playRefreshSweep(_ id: String, reduceMotion: Bool) -> Bool {
        guard !failed, !community, skin != nil, officialRenderer != nil,
              let reading = readings[id], reading.remainingPercent != nil else { return false }
        cancelRefreshSweep()
        guard let original = image, original.width <= 4096, original.height <= 4096,
              original.width * original.height <= 4_194_304 else { readoutHolds = [:]; refreshSweepRing = nil; return false }
        refreshSweepCountForChecks += 1
        refreshSweepReadoutFramesForChecks.removeAll { $0.id == id }
        let time = now
        if reduceMotion { readoutHolds[id] = nil; refreshSweepRing = nil }
        else {
            // A repeated click on a ring still waiting keeps that hold and its outgoing number.
            if readoutHolds[id]?.resolvedAt != nil || readoutHolds[id] == nil {
                readoutHolds[id] = ReadoutHold(started: time, outgoing: reading, resolvedAt: nil)
            }
            refreshSweepRing = (id, time)
        }
        runRefreshSweep(original: (original, imageUsesHoverViewport))
        return true
    }
    private func runRefreshSweep(original: (image: CGImage, usesHoverViewport: Bool)) {
        guard !readoutHolds.isEmpty || refreshSweepRing != nil else { return }
        refreshSweepOriginal = original
        refreshSweepGeneration &+= 1
        let token = refreshSweepGeneration
        refreshSweepTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self, self.refreshSweepGeneration == token,
                      let skin = self.skin, let renderer = self.officialRenderer else { return }
                let time = self.now
                self.readoutHolds = self.readoutHolds.filter { self.readings[$0.key] != nil }
                let (frame, sweepSkin) = self.heldFrame(self.readings, skin: skin, at: time)
                for (id, hold) in self.readoutHolds {
                    self.refreshSweepReadoutFramesForChecks.append((id, self.heldAlpha(hold, at: time), frame[id]?.readout ?? ""))
                }
                let viewport = self.nozzlePosesForChecks.isEmpty ? nil : self.hoverViewport
                do {
                    self.image = try renderer.render(skin: sweepSkin, readings: frame, notices: self.notices, scale: self.scale,
                        poses: self.nozzlePosesForChecks, cachedBackground: self.backgroundImage, viewport: viewport).image
                    self.imageUsesHoverViewport = viewport != nil
                } catch { break }
                self.needsDisplay = true
                // A hold ends once its number is fully back; the ring sweep ends after its 0.6 s.
                self.readoutHolds = self.readoutHolds.filter { time - $0.value.started < DockRefreshSweep.readoutEnd(resolvedAt: $0.value.resolvedAt) }
                if let ring = self.refreshSweepRing, time - ring.started >= DockRefreshSweep.duration { self.refreshSweepRing = nil }
                if self.readoutHolds.isEmpty && self.refreshSweepRing == nil { break }
                try? await Task.sleep(for: .milliseconds(50), tolerance: .milliseconds(5))
            }
            guard let self, self.refreshSweepGeneration == token else { return }
            self.readoutHolds = [:]; self.refreshSweepRing = nil
            self.cancelRefreshSweep()
        }
    }
    private func cancelRefreshSweep() {
        refreshSweepGeneration &+= 1; refreshSweepTask?.cancel(); refreshSweepTask = nil
        if let original = refreshSweepOriginal {
            image = original.image; imageUsesHoverViewport = original.usesHoverViewport
            refreshSweepOriginal = nil; needsDisplay = true
        }
    }
    public override func viewWillMove(toWindow newWindow:NSWindow?){if newWindow==nil{readoutHolds=[:];refreshSweepRing=nil;resetVisuals()};super.viewWillMove(toWindow:newWindow)}
    public override func viewDidHide(){readoutHolds=[:];refreshSweepRing=nil;clearFocusedHelpExplanation();focusedGripIndex=nil;focusedNoticeID=nil;resetVisuals();super.viewDidHide()}
    public override func viewDidUnhide() { super.viewDidUnhide(); updateTEActivityTimer() }

    @_spi(DockResourceChecks) public var teActivityTimeForChecks: TimeInterval?
    private var teActivityTimer: Timer?

    private func updateTEActivityTimer() {
        teActivityTimer?.invalidate()
        teActivityTimer = nil
        guard window?.occlusionState.contains(.visible) == true, !isHiddenOrHasHiddenAncestor,
              let rects = teFace?.activityLampRects(readings: readings), !rects.isEmpty else { return }
        let timer = Timer(timeInterval: 1 / 30, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self else { timer.invalidate(); return }
                for rect in rects { self.setNeedsDisplay(rect) }
            }
        }
        teActivityTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func clearObservers(){
        windowObservers.forEach{NotificationCenter.default.removeObserver($0)};windowObservers=[]
        if let workspaceObserver{NSWorkspace.shared.notificationCenter.removeObserver(workspaceObserver);self.workspaceObserver=nil}
    }
    public override func viewDidMoveToWindow(){
        super.viewDidMoveToWindow();clearObservers()
        if let window {
            windowObservers.append(NotificationCenter.default.addObserver(forName:NSWindow.didChangeOcclusionStateNotification,object:window,queue:.main){[weak self] _ in
                MainActor.assumeIsolated {guard let self else{return};if self.window?.occlusionState.contains(.visible)==true{self.onNeedsFreshPresentation?();self.updateTEActivityTimer()}else{self.resetVisuals()}}
            })
            for name in [NSWindow.didChangeScreenNotification,NSWindow.didChangeBackingPropertiesNotification] {
                windowObservers.append(NotificationCenter.default.addObserver(forName:name,object:window,queue:.main){[weak self] _ in
                    MainActor.assumeIsolated {self?.invalidatePresentation()}
                })
            }
            workspaceObserver=NSWorkspace.shared.notificationCenter.addObserver(forName:NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,object:nil,queue:.main){[weak self] _ in
                MainActor.assumeIsolated {self?.invalidatePresentation()}
            }
        }
        if window != nil{onNeedsFreshPresentation?();updateTEActivityTimer()}
    }
    private func invalidatePresentation(){resetVisuals();onNeedsFreshPresentation?()}
    public func communityRowText(_ id:String) -> String? {
        guard community,let r=readings[id] else { return nil }
        let heading=communityShowsPercentages ? [r.alias ?? r.name,r.readout].joined(separator:"  ") : (r.alias ?? r.name)
        // A plugin ring has no quota percentage and is never "unavailable" (macrevb-1096-5).
        guard r.remainingPercent == nil,r.pluginRing == nil else { return heading }
        let reason=r.unavailableReason?.trimmingCharacters(in:.whitespacesAndNewlines)
        return heading+"\n"+String((reason?.isEmpty == false ? reason! : locale.hasPrefix("zh") ? "不可用" : "Unavailable").prefix(80))
    }
    public func communityRowIsDimmed(_ id:String) -> Bool {
        guard community, let reading=readings[id] else { return false }
        return reading.remainingPercent == nil && reading.pluginRing == nil
    }
    public override func viewDidChangeEffectiveAppearance(){super.viewDidChangeEffectiveAppearance();invalidatePresentation()}
    public override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        if teFace != nil { needsDisplay = true }
    }
    public override func draw(_ dirtyRect:NSRect){
        if !failed, var teFace {
            teFace.onPaint = tePaintRecorder
            if let fill = teRefill { teFace.refill = (fill.id, fill.replay.frame(elapsed: max(0, teRefillNow - fill.started))) }
            NSColor.clear.setFill(); dirtyRect.fill(using: .copy)
            let hull = teFace.layout.body
            let topKey = teFace.layout.topKey.offsetBy(dx: -hull.minX, dy: -hull.minY)
            let cells = teFace.layout.tiles.map { $0.offsetBy(dx: -hull.minX, dy: -hull.minY) }
            // With no window (drawn off screen) the context says how many device pixels a point has.
            let plate = tePlate.image(.widget(dockedTo: teDockedSide, horizontal: teFace.layout.horizontal),
                                      size: hull.size, radius: 9, dark: teFace.dark,
                                      scale: window?.backingScaleFactor ?? NSGraphicsContext.current?.cgContext.ctm.a ?? 1, keys: [topKey], cells: cells)
            #if DEBUG
            tePlateForChecks = plate
            #endif
            // The face rounds its flat body. Extend it to the screen edge just as the docked hull does.
            if plate == nil, let edge = teDockedSide {
                TEAluminium.finish(dark: teFace.dark).middle.setFill()
                hull.divided(atDistance: 9, from: edge).slice.fill()
            }
            tePlate.draw(in: self) {
                teFace.draw(readings: readings, activityTime: teActivityTimeForChecks ?? Date().timeIntervalSince1970,
                            aluminium: plate)
            }
            if !teFace.tiles.subscriptionIDs.isEmpty, let drawn = onFirstTERowsDrawn {
                onFirstTERowsDrawn = nil
                drawn()
            }
            return
        }
        if let image {
            NSGraphicsContext.saveGraphicsState();defer{NSGraphicsContext.restoreGraphicsState()}
            NSGraphicsContext.current?.imageInterpolation = .high
            NSGraphicsContext.current?.cgContext.setShouldAntialias(true)
            let paintFrame = imageUsesHoverViewport ? bounds : restingPaintFrame
            if paintFrame != bounds { NSColor.clear.setFill(); dirtyRect.fill(using: .copy) }
            NSImage(cgImage: image, size: paintFrame.size).draw(in: paintFrame, from: .zero,
                operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
            return
        }
        // Official rasters include transparent/grain pixels: replace the backing contents,
        // rather than accumulating alpha over the previous appearance on each redraw.
        if !community { NSColor.clear.setFill(); bounds.fill(using: .copy); return }
        NSColor.windowBackgroundColor.setFill();bounds.fill()
        if failed {let label=locale.hasPrefix("zh") ? "仪表暂不可用":"Instruments unavailable";(label as NSString).draw(at:CGPoint(x:12,y:12),withAttributes:[.font:NSFont.systemFont(ofSize:12),.foregroundColor:NSColor.secondaryLabelColor]);return}
        if let rect = emptyStationRect {
            // G3-136 in the neutral edition: a plain dashed ring marks the empty station (no reserved artwork).
            let ring = NSBezierPath(ovalIn: rect.insetBy(dx: (rect.width - min(rect.width, rect.height)) / 2 + 2, dy: (rect.height - min(rect.width, rect.height)) / 2 + 2))
            ring.lineWidth = 1; ring.setLineDash([3, 3], count: 2, phase: 0)
            NSColor.secondaryLabelColor.setStroke(); ring.stroke()
        }
        for (index,id) in orderedIDs.enumerated(){guard let r=readings[id] else{continue}
            let value=communityRowText(id) ?? (communityShowsPercentages ? [r.alias ?? r.name,r.readout].joined(separator:"  ") : (r.alias ?? r.name))
            let context = NSGraphicsContext.current?.cgContext
            context?.saveGState()
            if let control = stationRect(id) { context?.clip(to: control) }
            let scale=communityRowHeight/44,paragraph=NSMutableParagraphStyle();paragraph.lineBreakMode = .byTruncatingTail
            if let ring=r.pluginRing,let context {
                drawCommunityPluginRow(ring,reading:r,in:CGRect(x:0,y:CGFloat(index)*communityRowHeight,width:bounds.width,height:communityRowHeight),scale:scale,context:context,paragraph:paragraph)
                context.restoreGState();continue
            }
            (value as NSString).draw(in:CGRect(x:12*scale,y:CGFloat(index)*communityRowHeight+8*scale,width:bounds.width-24*scale,height:communityRowHeight-12*scale),withAttributes:[.font:NSFont.monospacedSystemFont(ofSize:12*scale,weight:.regular),.foregroundColor:communityRowIsDimmed(id) ? NSColor.secondaryLabelColor : NSColor.labelColor,.paragraphStyle:paragraph])
            context?.restoreGState()
        }
    }
    /// macrevb-1096-5: the neutral edition draws a plugin ring with no reserved art: the two arcs in their status colours (D371)
    /// (outer solid + faint, inner thin) beside the name and readout; the label stays neutral and only the number is toned.
    public static func communityPluginGeometry(row:CGRect,scale:CGFloat)->(ring:CGRect,text:CGRect){
        let side=row.height-12*scale
        let ring=CGRect(x:row.minX+12*scale,y:row.minY+6*scale,width:side,height:side)
        return (ring,CGRect(x:ring.maxX+8*scale,y:row.minY+8*scale,width:max(0,row.maxX-ring.maxX-20*scale),height:row.height-12*scale))
    }
    public static func communityNumberColor(_ tone:DockQuotaStatus)->NSColor{
        tone == .critical ? UIToken.critText : tone == .warning ? UIToken.warn : .labelColor
    }
    private func drawCommunityPluginRow(_ ring:DockPluginRing,reading r:DockInstrumentReading,in row:CGRect,scale:CGFloat,context c:CGContext,paragraph:NSParagraphStyle){
        let g=Self.communityPluginGeometry(row:row,scale:scale)
        // D371 B4c: each arc takes the status colour of what it measures (the faint segment follows the outer arc).
        func tone(_ t:DockQuotaStatus)->CGColor{let c=DockPluginStatusColour.rgb(t);return CGColor(srgbRed:c.red,green:c.green,blue:c.blue,alpha:1)}
        let outerInk=tone(ring.outerTone),innerInk=tone(ring.innerTone)
        let centre=CGPoint(x:g.ring.midX,y:g.ring.midY),outerWidth=3*scale,innerWidth=1.5*scale
        let outerRadius=g.ring.width/2-outerWidth/2,innerRadius=outerRadius-outerWidth-1.5*scale
        // This view is flipped: angles run clockwise from 12 o'clock with `clockwise: false`, as in the official ring.
        func arc(_ radius:CGFloat,_ width:CGFloat,from a:Double,to b:Double,alpha:CGFloat,ink:CGColor){
            guard b>a,radius>0 else{return}
            c.saveGState();c.setStrokeColor(ink.copy(alpha:alpha) ?? ink);c.setLineWidth(width);c.setLineCap(.butt)
            c.addArc(center:centre,radius:radius,startAngle:-.pi/2+CGFloat(a)*2 * .pi,endAngle:-.pi/2+CGFloat(b)*2 * .pi,clockwise:false)
            c.strokePath();c.restoreGState()
        }
        let outer=min(1,max(0,ring.outer)),faint=min(1-outer,max(0,ring.outerFaint))
        arc(outerRadius,outerWidth,from:0,to:1,alpha:0.12,ink:outerInk)
        arc(outerRadius,outerWidth,from:0,to:outer,alpha:1,ink:outerInk)
        arc(outerRadius,outerWidth,from:outer,to:outer+faint,alpha:0.35,ink:outerInk)
        if let inner=ring.inner{arc(innerRadius,innerWidth,from:0,to:1,alpha:0.12,ink:innerInk);arc(innerRadius,innerWidth,from:0,to:min(1,max(0,inner)),alpha:1,ink:innerInk)}
        let font=NSFont.monospacedSystemFont(ofSize:12*scale,weight:.regular)
        let parts=DockPluginRing.readoutParts(r.readout)
        let text=NSMutableAttributedString(string:(r.alias ?? r.name)+"  "+parts.label,attributes:[.font:font,.foregroundColor:NSColor.labelColor,.paragraphStyle:paragraph])
        if communityShowsPercentages{text.append(NSAttributedString(string:parts.number,attributes:[.font:font,.foregroundColor:Self.communityNumberColor(ring.readoutTone),.paragraphStyle:paragraph]))}
        text.draw(in:g.text)
    }
    private func stationRect(_ id:String)->CGRect? {
        if let teFace { return teFace.tiles.index(.subscription(id)).map { teFace.layout.tiles[$0] } }
        if community {
            guard let i=orderedIDs.firstIndex(of:id) else{return nil}
            let inset = 8 * communityRowHeight / 44
            return CGRect(x:0,y:CGFloat(i)*communityRowHeight,width:bounds.width,height:communityRowHeight).insetBy(dx:inset,dy:inset)
        }
        guard let s=skin?.stations.first(where:{$0.subscriptionID==id}) else{return nil}
        let origin = layoutOrigin
        return CGRect(x:s.centre.x-s.diameter/2-origin.x,y:s.centre.y-s.diameter/2-origin.y,width:s.diameter,height:s.diameter)
    }
    private var emptyStationRect: CGRect? {
        if let teFace { return failed ? nil : teFace.tiles.index(.empty).map { teFace.layout.tiles[$0] } }
        if community {
            // D57/D321: the neutral edition has no skin; with no rows its one empty row is the station (same hit size as a row).
            guard !failed, orderedIDs.isEmpty else { return nil }
            let inset = 8 * communityRowHeight / 44
            return CGRect(x: 0, y: 0, width: bounds.width, height: communityRowHeight).insetBy(dx: inset, dy: inset)
        }
        guard !failed, let skin,
              let station = skin.stations.first(where: { $0.placeholderStyle != nil && $0.placeholderLabel != nil && $0.subscriptionID == nil && $0.overflowCount == nil }) else { return nil }
        return CGRect(x: station.centre.x-station.diameter/2-layoutOrigin.x,
                      y: station.centre.y-station.diameter/2-layoutOrigin.y, width: station.diameter, height: station.diameter)
    }
    @_spi(DockResourceChecks) public var emptyStationRectForChecks: CGRect? { emptyStationRect }
    /// G3-136: where the empty station's reason card points (view-local), nil when no empty station is painted.
    public var emptyStationAnchor: CGRect? { emptyStationRect }
    /// G3-136: the pointer is over the painted empty station now (last mouseMoved/mouseExited).
    public var emptyStationHovered: Bool { emptyHovered && emptyStationRect != nil }
    private func updateEmptyHover(atLocal p: NSPoint?) {
        let over = p.map { isPainted(atLocal: $0) && emptyStationRect?.contains($0) == true } ?? false
        guard over != emptyHovered else { return }
        emptyHovered = over; onEmptyHover?(over)
    }
    /// The same hover path mouseMoved/mouseExited take, for checks without a window event source.
    @_spi(DockResourceChecks) public func hoverEmptyStationForChecks(atLocal p: NSPoint?) { updateEmptyHover(atLocal: p) }
    /// AppKit adds a node's parent-space frame to the parent's lower-left corner, whatever the
    /// parent's isFlipped says, so the top-down rects this view works in have to be turned over.
    private func accessibilityParentRect(_ rect:CGRect)->CGRect {
        CGRect(x:rect.minX,y:bounds.height-rect.maxY,width:rect.width,height:rect.height)
    }
    // Node frames count from the bottom edge now, so a change of height moves all of them.
    public override func setFrameSize(_ size:NSSize){
        let height=frame.height;super.setFrameSize(size)
        if frame.height != height {refreshNodes()}
    }
    private func refreshNodes(){
        var children=[DockInstrumentAXNode](),used=Set<String>()
        func append(_ key:String,_ label:String,_ value:String?,_ help:String,_ rect:CGRect,_ action:DockInstrumentAction) {
            let node=nodes[key] ?? DockInstrumentAXNode(),oldValue=node.accessibilityValue() as? String
            node.setAccessibilityRole(.button);node.setAccessibilityParent(self);node.setAccessibilityEnabled(onAction != nil)
            node.setAccessibilityIdentifier("dock."+key);node.setAccessibilityLabel(label);node.setAccessibilityValue(value);node.normalHelp=help
            node.setAccessibilityFrameInParentSpace(accessibilityParentRect(rect));node.press={[weak self,weak node] in
                guard let self,let node,self.nodes[key] === node,self.permitsAction?(action,.accessibility) ?? true else{return false}
                // A gate may synchronously refresh the snapshot; recheck this stable AX node afterward.
                guard self.nodes[key] === node else{return false}
                if self.opensDeck(action){return true}
                guard let onAction=self.onAction else{return false};onAction(action);return true
            }
            node.focus = { [weak self, weak node] focused in
                guard let self, let node, self.nodes[key] === node else { return }
                if case .notice(let id) = action {
                    if focused {
                        self.focusedGripIndex = nil
                        self.keyboardTargetID = nil
                        self.nozzleEventDelegate?.hoverNozzle(nil)
                        self.focusedNoticeID = id
                    } else if self.focusedNoticeID == id { self.focusedNoticeID = nil }
                    return
                }
                guard case .subscription(let id) = action else { return }
                if focused { self.focusedNoticeID = nil; self.focusedGripIndex = nil; self.keyboardTargetID = id; self.nozzleEventDelegate?.hoverNozzle(id) }
                else if self.keyboardTargetID == id { self.keyboardTargetID = nil; self.nozzleEventDelegate?.hoverNozzle(nil) }
            }
            nodes[key]=node;children.append(node);used.insert(key)
            if oldValue != value {NSAccessibility.post(element:node,notification:.valueChanged)}
        }
        for id in orderedIDs {
            // A tile brings its whole sentence, number included, so its node has no value of its own. Without a sentence it
            // is spoken by its name, and the number is the node's value.
            if let teFace, let rect = stationRect(id) {
                let fact = teFace.tiles.fact(id)
                if let fact, fact.spoken.isEmpty, !teFace.endedIDs.contains(id) {
                    append("subscription." + id, fact.name, fact.number, [fact.word, fact.number ?? ""].filter { !$0.isEmpty }.joined(separator: " · "),
                           rect, .subscription(id))
                    continue
                }
                append("subscription." + id, (teFace.endedIDs.contains(id) ? fact?.name : fact?.spoken) ?? "", nil, "", rect, .subscription(id))
                continue
            }
            guard let reading=readings[id],let rect=stationRect(id) else{continue}
            let stale = reading.dataState == .stale ? (reading.unavailableReason ?? (locale.hasPrefix("zh") ? "部分读数已过期" : "Some readings are stale")) : nil
            // B4f: a plugin ring draws its number alone; VoiceOver still reads what it measures ("内存 77%").
            let spoken=reading.pluginRing?.accessibilityReadout ?? reading.readout
            // The neutral edition has no separate spoken channel: with percentages hidden no number is exposed at all.
            let shownSpoken: String? = community && !communityShowsPercentages ? nil : spoken
            append("subscription."+id,reading.alias ?? reading.name,shownSpoken,[reading.selectedWindowLabel,shownSpoken,stale].compactMap{$0}.joined(separator:" · "),rect,.subscription(id))
            if !community,let notice=notices[id],let station=skin?.stations.first(where:{$0.subscriptionID==id}) {
                let origin = layoutOrigin
                let zh=locale.hasPrefix("zh"),label:String
                switch notice.key.kind {
                case .forecast:label=zh ? "可能提前耗尽":"May run out before reset"
                case .resetAnnounced:label=notice.banked ? (zh ? "已公告额外重置":"Banked reset announced") : (zh ? "已公告额度重置":"Limit reset announced")
                case .resetConfirmed:label=zh ? "公开重置已确认，余量以本机读数为准":"Public reset confirmed; your balance is the local reading"
                case .cardsExpiring:label=zh ? "额外重置即将过期":"Resets expiring"
                case .credits:label=zh ? "正在使用点数":"Using credits"
                }
                append("notice."+id,label,nil,label,station.eventRect.offsetBy(dx:-origin.x,dy:-origin.y),.notice(id))
            }
        }
        if let rect = emptyStationRect {
            let key = "empty", node = nodes[key] ?? DockInstrumentAXNode(), zh = locale.hasPrefix("zh")
            node.setAccessibilityRole(.button); node.setAccessibilityParent(self); node.setAccessibilityEnabled(onEmptyAction != nil)
            node.setAccessibilityIdentifier("dock.empty"); node.setAccessibilityLabel(teFace?.tiles.facts.first { $0.tile == .empty }?.spoken ?? (zh ? "还没有订阅" : "No subscriptions found"))
            node.setAccessibilityHelp(zh ? "打开设置添加订阅" : "Open Settings to connect a subscription")
            node.setAccessibilityFrameInParentSpace(accessibilityParentRect(rect))
            node.press = { [weak self, weak node] in
                guard let self, let node, self.nodes[key] === node, self.emptyStationRect != nil,
                      self.permitsEmptyAction?(.accessibility) ?? true, let action = self.onEmptyAction else { return false }
                return action()
            }
            nodes[key] = node; children.append(node); used.insert(key)
        }
        if let teFace, let rect = teOverflowRect {
            // The engine's sentence has the number of the rest. Without a sentence the tile keeps its own words and the count.
            let label = locale.hasPrefix("zh") ? "更多订阅" : "More subscriptions"
            let sentence = teFace.tiles.facts.first { $0.tile == .rest }?.spoken ?? ""
            append("overflow", sentence.isEmpty ? label : sentence, sentence.isEmpty ? String(teFace.overflowIDs.count) : nil,
                   label, rect, .overflow)
        } else if !community,let more=skin?.stations.first(where:{$0.overflowCount != nil}) {
            let origin = layoutOrigin
            let label=locale.hasPrefix("zh") ? "更多订阅":"More subscriptions"
            append("overflow",label,String(more.overflowCount ?? 0),label,CGRect(x:more.centre.x-more.diameter/2-origin.x,y:more.centre.y-more.diameter/2-origin.y,width:more.diameter,height:more.diameter),.overflow)
        }
        for (index, rect) in registeredGripRects.enumerated() {
            let key = "grip.\(index)"
            let node = nodes[key] ?? DockInstrumentAXNode()
            node.setAccessibilityRole(.group)
            node.setAccessibilityParent(self)
            node.setAccessibilityIdentifier("dock." + key)
            node.setAccessibilityLabel(locale.hasPrefix("zh") ? "移动额度条" : "Move Quota Bar")
            if teFace != nil {
                node.normalHelp = gripTip + (locale.hasPrefix("zh")
                    ? "。按 Tab 聚焦握柄。也可在设置中用键盘更改位置。"
                    : ". Press Tab to focus the grip. You can also change Position in Settings with the keyboard.")
            }
            node.setAccessibilityFrameInParentSpace(accessibilityParentRect(rect))
            node.focus = { [weak self, weak node] focused in
                guard let self, let node, self.nodes[key] === node else { return }
                if focused {
                    self.focusedNoticeID = nil
                    self.keyboardTargetID = nil
                    self.nozzleEventDelegate?.hoverNozzle(nil)
                    self.focusedGripIndex = index
                } else if self.focusedGripIndex == index { self.focusedGripIndex = nil }
            }
            nodes[key] = node
            children.append(node)
            used.insert(key)
        }
        nodes=nodes.filter{used.contains($0.key)}
        if let id = focusedNoticeID, !used.contains("notice." + id) { focusedNoticeID = nil }
        if let id=keyboardTargetID, !used.contains("subscription." + id) { keyboardTargetID=nil;nozzleEventDelegate?.hoverNozzle(nil) }
        setAccessibilityChildren(children)
    }
    public func isPainted(atLocal local:NSPoint)->Bool {
        guard !isHiddenOrHasHiddenAncestor,bounds.contains(local),!failed else{return false}
        if teFace != nil { return registeredHullPath?.contains(local) == true }
        if community{return true}
        // This tests only this view's painted raster. The containing window's native route is a separate gate.
        let painted = restingPaintFrame
        guard painted.contains(local), let image = restingInstrumentImage, let bytes = alphaData,
              CFDataGetLength(bytes) >= image.bytesPerRow * image.height,
              image.bitsPerPixel == 32, image.bitsPerComponent == 8 else { return false }
        let x = min(image.width - 1, Int((local.x - painted.minX) * CGFloat(scale)))
        let y = min(image.height - 1, Int((local.y - painted.minY) * CGFloat(scale)))
        let alphaIndex=(image.alphaInfo == .premultipliedFirst || image.alphaInfo == .first) ? 0:3
        guard CFDataGetBytePtr(bytes)![y*image.bytesPerRow+x*4+alphaIndex]>0 else{return false};return true
    }
    public override func hitTest(_ point:NSPoint)->NSView? {isPainted(atLocal:convert(point,from:superview)) ? self:nil}
    public override func updateTrackingAreas(){
        if let edgeTracking{removeTrackingArea(edgeTracking)}
        let next=NSTrackingArea(rect:.zero,options:[.inVisibleRect,.cursorUpdate,.mouseMoved,.mouseEnteredAndExited,.activeAlways],owner:self,userInfo:nil)
        edgeTracking=next;addTrackingArea(next);super.updateTrackingAreas()
    }
    public override func cursorUpdate(with event:NSEvent){
        updateDragCursor(at: convert(event.locationInWindow, from: nil))
    }
    public func updateDragCursor(at point: CGPoint) {
        if backgroundDragDelegate?.isBackgroundMoving == true{NSCursor.closedHand.set()}
        else if isPainted(atLocal: point), backgroundDragDelegate?.backgroundCanDrag(local: point) == true{NSCursor.openHand.set()}
        else{NSCursor.arrow.set()}
    }
    public override func mouseMoved(with event:NSEvent){
        let p=convert(event.locationInWindow,from:nil)
        if teFace != nil { updateDragCursor(at: p) }
        let grip = isPainted(atLocal: p) ? registeredGripRects.firstIndex { $0.contains(p) } : nil
        if hoveredGripIndex != grip { hoveredGripIndex = grip; updateGripEmphasis() }
        nozzleEventDelegate?.hoverNozzle(hoverUnitID(atLocal:p))
        if teFace != nil { setTEWidgetPointed(hoverUnitID(atLocal: p)) }
        updateEmptyHover(atLocal: p)
        onHelpPointerMoved?()
    }
    public override func mouseEntered(with event:NSEvent){mouseMoved(with:event)}
    public override func mouseExited(with event:NSEvent){setTEWidgetPointed(nil);hoveredGripIndex=nil;updateGripEmphasis();nozzleEventDelegate?.hoverNozzle(nil);updateEmptyHover(atLocal:nil);onHelpPointerMoved?()}
    public override func mouseDragged(with event:NSEvent){
        if ringPress != nil || nozzleEventDelegate?.hasCapture == true{
            pointerDragged(local:convert(event.locationInWindow,from:nil),global:window?.convertPoint(toScreen:event.locationInWindow));return
        }
        guard let window,backgroundDragDelegate != nil else{super.mouseDragged(with:event);return}
        pointerDragged(local:convert(event.locationInWindow,from:nil),global:window.convertPoint(toScreen:event.locationInWindow))
    }
    /// D244 (owner 2026-11-13): rings never reorder. A press on a ring that moves more than 5 pt carries the
    /// whole widget, exactly as a press on its body does (Pulse); a stationary press stays the ring's click.
    /// The order is set in Settings › Subscriptions; Option-arrow keyboard reorder is unchanged.
    /// The admitted ring press is kept here, apart from the controller's nozzle capture: a content refresh
    /// (engine delivery, presentation tick, context update) cancels that capture, but must not cancel the
    /// press, so the carry and the stationary click both survive a refresh between press and move.
    private var ringPress:(global:CGPoint,id:String)?
    private func pointerDragged(local:CGPoint,global:CGPoint?){
        if let press=ringPress{
            if let global,let handler=backgroundDragDelegate,hypot(global.x-press.global.x,global.y-press.global.y)>5{
                ringPress=nil
                if nozzleEventDelegate?.hasCapture == true{nozzleEventDelegate?.cancelNozzle()}
                if handler.beginCarry(global:press.global){handler.updateBackgroundMove(global:global)}
                if handler.isBackgroundMoving{NSCursor.closedHand.set()}
                return
            }
            if nozzleEventDelegate?.hasCapture == true{nozzleEventDelegate?.moveNozzle(local:local)}
            return
        }
        if nozzleEventDelegate?.hasCapture == true{nozzleEventDelegate?.moveNozzle(local:local);return}
        guard let global,let handler=backgroundDragDelegate else{return}
        handler.updateBackgroundMove(global:global)
        if handler.isBackgroundMoving{NSCursor.closedHand.set()}
    }
    public override func mouseUp(with event:NSEvent){
        if let window{pointerUp(local:convert(event.locationInWindow,from:nil),global:window.convertPoint(toScreen:event.locationInWindow));return}
        ringPress=nil
        NSCursor.arrow.set()
    }
    private func pointerUp(local p:CGPoint,global:CGPoint){
        let press=ringPress;ringPress=nil
        let current:String?
        if case .subscription(let id)?=pointerAction(atLocal:p),isPainted(atLocal:p){current=id}else{current=nil}
        if let handler=nozzleEventDelegate,handler.hasCapture{handler.endNozzle(global:global,currentID:current);return}
        // A refresh dropped the capture of a press that never moved: it is still the ring's click.
        if let press{
            if current==press.id,let onAction,permitsAction?(.subscription(press.id),.pointer) ?? true{onAction(.subscription(press.id))}
            NSCursor.arrow.set();return
        }
        backgroundDragDelegate?.endBackgroundMove(global:global)
        if teFace != nil { updateDragCursor(at: p) } else { NSCursor.arrow.set() }
    }
    /// Windowless checks drive the same press, drag and release path as the mouse handlers, with the
    /// screen point a native window would report. Returns whether the press was taken.
    @_spi(DockResourceChecks) @discardableResult public func performPointerDown(atLocal p:CGPoint,global:CGPoint)->Bool{
        guard !failed else{return false}
        if backgroundDragDelegate?.beginBackgroundMove(local:p,global:global) == true{return true}
        return dispatchPointer(currentPoint:{p},nozzleGlobal:global)
    }
    @_spi(DockResourceChecks) public func performPointerDrag(atLocal p:CGPoint,global:CGPoint){pointerDragged(local:p,global:global)}
    @_spi(DockResourceChecks) public func performPointerUp(atLocal p:CGPoint,global:CGPoint){pointerUp(local:p,global:global)}
    public override func cancelOperation(_ sender:Any?){ringPress=nil;nozzleEventDelegate?.cancelNozzle();backgroundDragDelegate?.cancelBackgroundMove();NSCursor.arrow.set()}
    public override func keyDown(with event:NSEvent){
        let modifiers=event.modifierFlags.intersection([.option,.control,.command])
        if modifiers.isEmpty, event.keyCode == 53, keyboardTargetID != nil, onEscape?() == true { return }
        if modifiers.isEmpty, event.keyCode == 48, keyboardNavigationEnabled, !registeredGripRects.isEmpty {
            let backward = event.modifierFlags.contains(.shift)
            let next = focusedGripIndex.map { $0 + (backward ? -1 : 1) } ?? (backward ? registeredGripRects.count - 1 : 0)
            if registeredGripRects.indices.contains(next) {
                focusedNoticeID = nil
                keyboardTargetID = nil
                nozzleEventDelegate?.hoverNozzle(nil)
                focusedGripIndex = next
                return
            }
            focusedGripIndex = nil
        }
        if modifiers == .option,let id=keyboardTargetID,nozzleEventDelegate?.optionArrow(id:id,keyCode:event.keyCode)==true{return}
        if modifiers.isEmpty, let id=keyboardTargetID, let index=orderedIDs.firstIndex(of:id), [123,124,125,126].contains(event.keyCode) {
            let delta = event.keyCode == 123 || event.keyCode == 126 ? -1 : 1
            keyboardTargetID = orderedIDs[max(0,min(orderedIDs.count-1,index+delta))]
            nozzleEventDelegate?.hoverNozzle(keyboardTargetID)
            return
        }
        if modifiers.isEmpty,let id=keyboardTargetID,(event.keyCode == 36 || event.charactersIgnoringModifiers == " ") {
            let action = DockInstrumentAction.subscription(id)
            if permitsAction?(action, .accessibility) ?? true { onAction?(action) }
            return
        }
        super.keyDown(with:event)
    }
    /// G3-73: hover is one continuous region per subscription unit (the ring, its percentage readout,
    /// alias and notice dot, and the gap between them), like Pulse's single per-row hover region, so the
    /// magnification stays on while the pointer travels from the number to the ring. Clicks keep the
    /// tighter `pointerAction` rects.
    private func hoverUnitRect(_ s:DockStationRecipe,id:String)->CGRect?{
        guard var r=stationRect(id) else{return nil}
        if community{return r}
        let o=layoutOrigin
        if s.showsReadout != false{r=r.union(s.readout.offsetBy(dx:-o.x,dy:-o.y))}
        if let a=s.aliasRect{r=r.union(a.offsetBy(dx:-o.x,dy:-o.y))}
        if notices[id] != nil{r=r.union(s.eventRect.offsetBy(dx:-o.x,dy:-o.y))}
        return r
    }
    private func hoverUnitID(atLocal p:NSPoint)->String?{
        guard !failed,!isHiddenOrHasHiddenAncestor,bounds.contains(p) else{return nil}
        if let skin,!community{
            for s in skin.stations.reversed(){
                if let id=s.subscriptionID,let r=hoverUnitRect(s,id:id),r.contains(p){return id}
            }
            return nil
        }
        return orderedIDs.first{stationRect($0)?.contains(p)==true}
    }
    @_spi(DockResourceChecks) public func hoverUnitIDForChecks(atLocal p:NSPoint)->String?{hoverUnitID(atLocal:p)}
    /// G3-120: the ring unit under a sampled pointer (view-local), so card hover is read from the
    /// same pointer sample that decides leaving (Pulse `pointerMoved`), not only from tracking events.
    public func ringUnitID(atLocal p:NSPoint)->String?{hoverUnitID(atLocal:p)}
    /// D376: a ring's own right-click menu (a plugin ring's "Turn Off <plugin>…" plus the widget menu), asked with the
    /// ring under the click. Nil, or no ring there, keeps the view's plain `menu`.
    public var contextMenuForRing:((String)->NSMenu?)?
    public override func menu(for event:NSEvent)->NSMenu?{
        if let provider=contextMenuForRing,let id=ringUnitID(atLocal:convert(event.locationInWindow,from:nil)),let menu=provider(id){return menu}
        return super.menu(for:event)
    }
    private func pointerAction(atLocal p:NSPoint)->DockInstrumentAction?{
        if teOverflowRect?.contains(p) == true { return .overflow }
        if let skin,!community {
            let global=CGPoint(x:p.x+layoutOrigin.x,y:p.y+layoutOrigin.y)
            for s in skin.stations.reversed(){
                if let id=s.subscriptionID,notices[id] != nil,s.eventRect.contains(global){return .notice(id)}
                if let id=s.subscriptionID,let r=stationRect(id),r.contains(p) || (s.showsReadout != false && s.readout.contains(global)) || s.aliasRect?.contains(global)==true{return .subscription(id)}
                if s.overflowCount != nil,CGRect(x:s.centre.x-s.diameter/2,y:s.centre.y-s.diameter/2,width:s.diameter,height:s.diameter).contains(global){return .overflow}
            }
        } else if let id=orderedIDs.first(where:{stationRect($0)?.contains(p)==true}){return .subscription(id)}
        return nil
    }
    @discardableResult private func dispatchPointer(currentPoint:()->NSPoint?,nozzleGlobal:CGPoint?=nil)->Bool{
        guard let initial=currentPoint(),isPainted(atLocal:initial) else{return false}
        if emptyStationRect?.contains(initial) == true {
            guard permitsEmptyAction?(.pointer) ?? true, let current = currentPoint(), isPainted(atLocal: current),
                  emptyStationRect?.contains(current) == true, let action = onEmptyAction else { return false }
            return action()
        }
        guard let action=pointerAction(atLocal:initial),permitsAction?(action,.pointer) ?? true else{return false}
        // A gate can replace/reorder stations without removing their readings. Re-hit-test the
        // original physical pointer against the current presentation, rather than validating only ID existence.
        guard let current=currentPoint(),isPainted(atLocal:current),pointerAction(atLocal:current)==action else{return false}
        if let nozzleGlobal,case .subscription(let id)=action,let handler=nozzleEventDelegate{
            let taken=handler.beginNozzle(id:id,local:current)
            if taken{ringPress=(global:nozzleGlobal,id:id)}else{ringPress=nil}
            return taken
        }
        if opensDeck(action){return true}
        guard let onAction else{return false};onAction(action);return true
    }
    /// Neutral checks exercise the same dispatcher without creating a native window/event source.
    @_spi(DockResourceChecks) @discardableResult public func performPointerPress(atLocal point:NSPoint)->Bool{
        dispatchPointer(currentPoint:{point})
    }
    public override func acceptsFirstMouse(for event:NSEvent?)->Bool{true}
    public override func mouseDown(with event:NSEvent){
        guard !failed else{return}
        stopTERefill()
        if event.modifierFlags.contains(.control) {
            if let menu = menu(for: event) { NSMenu.popUpContextMenu(menu, with: event, for: self) }
            return
        }
        let eventWindow=window,screenPoint=window?.convertPoint(toScreen:event.locationInWindow)
        func currentPoint()->NSPoint?{
            if let eventWindow,let screenPoint{
                guard window === eventWindow else{return nil}
                return convert(eventWindow.convertPoint(fromScreen:screenPoint),from:nil)
            }
            guard window==nil else{return nil};return convert(event.locationInWindow,from:nil)
        }
        guard let p=currentPoint() else{return}
        if let screenPoint,backgroundDragDelegate?.beginBackgroundMove(local:p,global:screenPoint) == true{return}
        dispatchPointer(currentPoint:currentPoint,nozzleGlobal:screenPoint)
    }
}
