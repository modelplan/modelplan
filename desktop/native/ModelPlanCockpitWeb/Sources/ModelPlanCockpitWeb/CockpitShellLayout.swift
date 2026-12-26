// SPDX-License-Identifier: MIT
import Foundation

/// Settings "Cockpit size" (owner D51, D60, D66). The cockpit is drawn at this size, the study layout scaled as one
/// page; on a screen too short for it, smaller, down to the floor (D444: one layout, `minimumScale`). Auto is the default.
/// D500 (owner, 2026-11-30; replaces D66's 85 % laptop cap): Auto is 100 % and the fit below shrinks it to the room, so a
/// laptop gets the largest scale whose body fits. Every choice, Auto or a fixed %, is capped by the smallest connected
/// display (`CockpitSizeBasis`, G3-132), so the size is the same on every display.
public enum CockpitSize: String, CaseIterable, Sendable {
    case automatic, percent80 = "80", percent85 = "85", percent90 = "90", percent100 = "100"
    public static let standard = CockpitSize.automatic
    /// `screenWidth` no longer matters for Auto (D500 removed the laptop cap); the parameter stays for callers.
    public func scale(screenWidth: CGFloat) -> CGFloat {
        switch self {
        case .automatic: return 1
        case .percent80: return 0.8; case .percent85: return 0.85; case .percent90: return 0.9; case .percent100: return 1
        }
    }
}

/// G3-132 (owner, 11-18): one cockpit size on every display. Of all connected displays: the smallest visible height
/// and visible width (the cap: the largest scale at which the full cockpit fits the smallest display, down to the D444
/// floor) and the smallest full width (Auto: laptop-width if any display is). It depends only on the set of
/// displays, so it never changes while the cockpit is dragged between them; it changes when the setting changes or a
/// display is added or removed (the controller reads it at each layout; a relayout follows
/// `NSApplication.didChangeScreenParametersNotification`).
public struct CockpitSizeBasis: Equatable, Sendable {
    public let visibleHeight: CGFloat, visibleWidth: CGFloat, screenWidth: CGFloat
    public init(visibleHeight: CGFloat, visibleWidth: CGFloat, screenWidth: CGFloat) {
        self.visibleHeight = visibleHeight; self.visibleWidth = visibleWidth; self.screenWidth = screenWidth
    }
    /// The basis of a set of displays; nil without a usable display.
    public init?(screens: [CockpitScreen]) {
        let usable = screens.filter { $0.visibleFrame.width > 0 && $0.visibleFrame.height > 0 && $0.frame.width > 0 }
        guard let height = usable.map(\.visibleFrame.height).min(), let width = usable.map(\.visibleFrame.width).min(),
              let full = usable.map(\.frame.width).min(), height.isFinite, width.isFinite, full.isFinite else { return nil }
        self.init(visibleHeight: height, visibleWidth: width, screenWidth: full)
    }
}

/// Window geometry only. The web page remains the sole cockpit renderer.
public struct CockpitShellLayout: Equatable, Sendable {
    /// The base reserve under the root holds the base bells and their flames (owner D51: always shown),
    /// so every fit is computed on the root plus this reserve, never on the root alone.
    /// D454 (owner, 2026-11-26): the reserve holds the WHOLE flame, attached, detached and flying, and the fit to the
    /// screen counts it, so the cockpit shrinks rather than cut the flame; only a cockpit the user drags to the screen's
    /// bottom edge may hang its flame off the screen (`hullBottomInset`). At full thrust the widest bell's flame starts
    /// 4.5 px below the hull, breathes to 1.12 times its 105.5 px height and sways by up to 1.9 degrees.
    /// Reserve 128 px for that animated box and rounding. d454-flame-reserve.spec.mjs measures it on the page.
    public static let baseReserve: CGFloat = 128
    /// The bell row at the top of the reserve (G3-47: the bells and their hover boxes, page px). Below it the reserve
    /// is only flame, which the page never hit-tests, so the window passes clicks there through (`passThroughHeight`).
    public static let bellRow: CGFloat = 46
    /// D500 (owner, 2026-11-30; relaxes D454 for the SCALE): the room the fit must hold is the body, the root plus the bell row
    /// (951 page px), independent of the full canvas height. Below the bells the reserve is only flame, so the window may run that
    /// far past the bottom edge of the visible frame (a flame is drawn off screen during a burn); the hull and the bells
    /// stay inside it. Sizing by the 905 px root alone would cut the bells (D51: always shown) by 46 pt.
    public static let fitBody: CGFloat = openRoot + bellRow
    public static let width: CGFloat = 636
    /// D444 (owner, 2026-11-25; retires the D51 short version, CKP-SHELL-07's 0.75 switch): there is exactly one layout,
    /// the full cockpit, scaled uniformly to fit the room down to this floor. Below it the cockpit opens forced closed
    /// at the floor scale (the closed window is about three quarters of the open one), so it still fits short rooms.
    public static let minimumScale: CGFloat = 0.5
    /// The open root, the closed root and the strip's top in page px (one layout, D444).
    static let openRoot: CGFloat = 905, closedRoot: CGFloat = 691
    public let profile: CockpitAppearance.Profile
    public let shutterClosed: Bool
    public let forcedClosed: Bool
    /// Uniform page zoom: the page lays out at 636 CSS px and WebKit renders it at this scale, so text
    /// is rasterized at its final size and hit testing stays in page coordinates.
    public let scale: CGFloat
    public let rootHeight: CGFloat
    /// G3-108: the page always lays out on the open root's canvas (905 / 635 plus the base reserve), open or closed, and
    /// the web view keeps that canvas, bottom-anchored in the window. The closed page draws its slab right above the
    /// strip, so the body (strip, panels, base) is at the same page position in both states and never moves in the web
    /// view when the shutter toggles; only the window's top edge (detached) or the whole window (attached) moves.
    public let canvasRootHeight: CGFloat
    /// The web view's height in points: the scaled open canvas, on a whole point.
    public let canvasHeight: CGFloat
    public let frame: CGRect
    /// The chosen size did not fit this screen, so the cockpit is drawn smaller.
    public let sizeFellBack: Bool
    public let usesTE: Bool
    /// CKP-SHELL-33 (owner D175/D178): the attached cockpit hangs this far below the menu bar; only the launch rack
    /// shows in the gap.
    public static let menuBarGap: CGFloat = 10
    /// #2624: the TE Deck's place under the mark covers the Glance's: centred on the mark, the same top edge (the Glance's
    /// `menuBarGap`), so it grows where the Glance stood and is one place for every entry.
    public static let teMenuBarGap: CGFloat = 6
    /// CKP-SHELL-33 (D158): the menu bar icon sits above the cockpit's LEFT canopy shoulder. The shoulder's x in page
    /// px (636 px canvas, 8 px margin), measured on the accepted rack demo's hull art (v7/v8: 40 pt and 16 pt of the
    /// 480 pt-wide 620 px shell).
    public static let shoulderX: CGFloat = 60
    /// How far below the window top the hull/canopy edge is at the shoulder, in page px (same measurement). The rack
    /// is visible above this line only; nothing of it is drawn below it inside the cockpit's frame (D175: nothing
    /// shows through the window).
    /// Closed (shutter closed or forced closed): the window's top edge IS the slab's top edge (G3-108 cuts the porthole
    /// band above it), so the hull edge at the shoulder is 0 px below the top; the open hull's 32 px / 6 px would let
    /// the rack hang that far into empty space until the cockpit covers it.
    /// b7-owner-11h (owner 11-29): the closed cap art (`cap-slab.svg`, 9 px tall) starts 7 px below the window's top edge in
    /// the graphite pack (D451/D452; the box is 17 px, the art sits at y 8 and the crown rule lifts it 1 px). The rack
    /// must end on the art's first row, not on the window's edge, or a 7 px gap shows between boom and slab.
    /// Pinned to the built page by b7-closed-cap-inset.spec.mjs.
    public static let closedCapInset: CGFloat = 7
    public static func shoulderDrop(closed: Bool) -> CGFloat { closed ? closedCapInset : 32 }
    /// `screenWidth` is the full width of the screen the cockpit opens on; it defaults to the usable width.
    /// `basis` (G3-132): the size basis of all connected displays; without it, this display alone (as before G3-132).
    /// D444: attached or detached, the layout is always the full one; only the scale and the forced close change.
    /// `keepingScale` (b7-owner-11h, owner 11-29): a shutter toggle passes the scale the cockpit is drawn at now. The
    /// scale is room / 951 (D500) whenever the room is short of the chosen size (a laptop with a visible Dock), and the room
    /// is read live from `visibleFrame`, which moves when the Dock resizes or shows without any screen-parameter
    /// relayout. Refitting at the toggle then redrew the whole page about 0.6 % larger or smaller (853 -> 858 pt room
    /// in the owner's shots), so the deck slid by 3 to 10 px while the shutter closed. The kept scale holds whenever its
    /// window still fits the room in the new state; only a room too small for it rescales.
    public static func fit(usable: CGRect, anchor: CGRect, shutterClosed: Bool, size: CockpitSize = .standard, screenWidth: CGFloat? = nil,
                           basis: CockpitSizeBasis? = nil, keepingScale: CGFloat? = nil, usesTE: Bool = false) -> Self? {
        guard !usable.isNull, !usable.isInfinite, usable.width.isFinite, usable.height.isFinite, usable.width > 0, usable.height > 40,
              usable.origin.x.isFinite, usable.origin.y.isFinite,
              anchor.origin.x.isFinite, anchor.origin.y.isFinite else { return nil }
        // `usable` already excludes the menu bar; the top gap is 10 pt below the menu bar (D178), on a whole point.
        let top = (min(usable.maxY, anchor.minY) - Self.menuBarGap).rounded(.down)
        let available = top - usable.minY
        guard available > 0 else { return nil }
        // G3-132: with a `basis`, Auto is judged on the set of displays and the room is the smallest display's, so every
        // display gets the same size. This display's own room stays a bound (it is never smaller than the basis).
        // macrev2-1257-1: the room is whole points in both directions (the frame is placed on whole points), so a scale
        // that fits the room can never round past it.
        let room = (basis.map { min(available, ($0.visibleHeight - Self.menuBarGap).rounded(.down)) } ?? available).rounded(.down)
        let usableWidth = usable.maxX.rounded(.down) - usable.minX.rounded(.up)
        let narrowest = (basis.map { min(usableWidth, $0.visibleWidth) } ?? usableWidth).rounded(.down)
        guard room >= 1, narrowest >= 1 else { return nil }
        // The chosen size, or less when the (smallest) display is too short or narrow for it.
        let chosen = size.scale(screenWidth: basis?.screenWidth ?? screenWidth ?? usable.width)
        if usesTE {
            let scale = min(chosen, narrowest / 580, room / 528)
            let width = wholePoints(580 * scale), height = wholePoints(528 * scale)
            // The scale is still judged on the room below `menuBarGap`; only the place moved up.
            let teTop = (min(usable.maxY, anchor.minY) - Self.teMenuBarGap).rounded(.down)
            let x = max(usable.minX.rounded(.up), min((anchor.midX - width / 2).rounded(),
                                                     (usable.maxX - width).rounded(.down)))
            return Self(profile: .full, shutterClosed: false, forcedClosed: false, scale: scale, rootHeight: 528,
                        canvasRootHeight: 528, canvasHeight: height,
                        frame: CGRect(x: x, y: teTop - height, width: width, height: height),
                        sizeFellBack: scale < chosen, usesTE: true)
        }
        func fitting(_ length: CGFloat, _ room: CGFloat) -> CGFloat { min(chosen, narrowest / Self.width, room / length) }
        // D444: the full cockpit scales to fit, judged on the same room it is drawn in, so an open cockpit is never under
        // the floor. Below the floor it opens forced closed at the floor scale: the closed window (open canvas minus the
        // porthole band, G3-108) is what must fit then. Only on a room too short even for that does the closed cockpit
        // go under the floor, so it is never cut (no real display is that short).
        let forcedClosed = fitting(Self.fitBody, room) < Self.minimumScale
        let closedBody = Self.fitBody - (Self.stripTop - Self.closedSlabBand)
        var scale = forcedClosed ? min(Self.minimumScale, fitting(closedBody, room))
                                 : fitting(Self.fitBody, room)
        // macrev2-1257-1: the closed window is the canvas rounded UP less the band rounded DOWN, so at room / 789 (the open canvas less the porthole band) it can
        // come out one point over the room and the cap below would cut the slab. Step the scale down until the whole
        // closed window fits (at most a few steps; the open window is exact by construction).
        if forcedClosed {
            while Self.closedBodyHeight(scale: scale) > room, scale > 0 { scale = max(0, scale - 0.5 / Self.fitBody) }
        }
        if !forcedClosed, let kept = keepingScale, kept.isFinite, kept >= Self.minimumScale, kept != scale,
           Self.width * kept <= narrowest,
           (shutterClosed ? Self.closedBodyHeight(scale: kept) : Self.wholePoints(Self.fitBody * kept)) <= room {
            scale = kept
        }
        let fellBack = scale < chosen
        let closed = shutterClosed || forcedClosed
        let height: CGFloat = closed ? Self.closedRoot : Self.openRoot
        let openRoot = Self.openRoot
        // The scale follows the open root, so closing the shutter never resizes the strip or the canopy (CKP-SHELL-07:
        // "Closing the shutter keeps the open scale").
        // The window server places borderless panels on whole points, so the frame is pixel-aligned here and the
        // controller, its content bounds and every expectation agree with the real window. Rounding up keeps the scaled
        // page inside the web view: the page is top-anchored in it, so the < 1 pt of slack is transparent space under
        // the base reserve.
        let canvasHeight = Self.wholePoints((openRoot + Self.baseReserve) * scale)
        // G3-108: closed, the window leaves out the porthole band above the slab (strip top - 25 px: the 16 px slab and
        // its 9 px gutter), rounded down so the slab is never cut; the web view keeps the open canvas, bottom-anchored.
        let porthole = closed ? Self.portholeBand(scale: scale) : 0
        // The caps below never bind (ShellLayoutTests.testMacrev2_1257_1NoFitPathEverClips); they only keep a frame on screen.
        // D500: the window may hang its flame-only part (below the bell row) past the visible frame's bottom edge.
        let canvas = CGSize(width: min(Self.wholePoints(Self.width * scale), usableWidth),
                            height: min(canvasHeight - porthole, available.rounded(.down) + (Self.baseReserve * scale).rounded(.up)))
        let x = max(usable.minX.rounded(.up), min(attachedX(anchor: anchor, width: canvas.width, scale: scale, usable: usable).rounded(),
                                                  (usable.maxX - canvas.width).rounded(.down)))
        return Self(profile: .full, shutterClosed: closed, forcedClosed: forcedClosed, scale: scale, rootHeight: height,
                    canvasRootHeight: openRoot, canvasHeight: canvasHeight,
                    frame: CGRect(x: x, y: top - canvas.height, width: canvas.width, height: canvas.height), sizeFellBack: fellBack, usesTE: false)
    }
    /// D500: the closed body (the strip, panels and bells, flame left out) the room must hold: the fitted body less the porthole band.
    static func closedBodyHeight(scale: CGFloat) -> CGFloat { fitBody * scale - portholeBand(scale: scale) }
    /// D500: the part of the window below the bell row, in points at 100 %: the flame only, which may hang past the visible frame.
    public static let flameOnly: CGFloat = baseReserve - bellRow
    /// D500: true when the window's body (everything above the flame-only strip at the bottom) lies inside `usable`.
    public static func bodyContained(_ frame: CGRect, in usable: CGRect) -> Bool {
        let body = CGRect(x: frame.minX, y: frame.minY + flameOnly, width: frame.width, height: max(0, frame.height - flameOnly))
        return usable.insetBy(dx: -1e-6, dy: -1e-6).contains(body)
    }
    /// The closed window at a scale: the open canvas on whole points less the porthole band (G3-108).
    static func closedWindowHeight(scale: CGFloat) -> CGFloat {
        wholePoints((openRoot + baseReserve) * scale) - portholeBand(scale: scale)
    }
    /// The strip's top in the page canvas (the open root's; the closed page keeps the strip there too, G3-108).
    static let stripTop: CGFloat = 253
    /// Owner 11-19 (#1062): the porthole band at the top of the web view (the page is top-anchored in it, open or closed):
    /// the canvas above the closed slab. An activation click there only brings the cockpit forward, so it never opens the
    /// enlarged field; below it (faders, keys, tabs) the first click still acts.
    public var portholeActivationBand: CGFloat { usesTE ? 0 : Self.portholeBand(scale: scale) }
    /// G3-108: the closed slab (16 px) and the gutter under it (9 px) stand directly above the strip.
    public static let closedSlabBand: CGFloat = 25
    /// G3-108: the points the closed window leaves out above the slab (0 when open). Attached, the window keeps its
    /// top edge and the body rises by this much; detached, the body stays and the top edge comes down by this much.
    public var portholeHeight: CGFloat { canvasHeight - frame.height }
    /// The smallest whole point count that holds `length`; float noise (913/939 * 939) never adds a point.
    static func wholePoints(_ length: CGFloat) -> CGFloat { (length - 1e-6).rounded(.up) }
    /// D378 (owner, 11-21; replaces G3-46's top-right corner for an icon that is not visible): with the status item
    /// hidden or squeezed off, the cockpit anchors just below the RIGHT edge of the notch (the camera housing), and the
    /// rack hangs from the menu bar's edge there, its left side on the notch's edge. Without a notch the same place a
    /// notch edge would be: `nominalNotchHalfWidth` right of the menu bar's centre. The rect has the rack's width and
    /// the menu bar's height, like a status item there.
    public static let nominalNotchHalfWidth: CGFloat = 100
    public static func menuBarEdgeAnchor(screen: CockpitScreen) -> CGRect {
        let usable = screen.visibleFrame
        let edge = (screen.notchRightEdge ?? screen.frame.midX + nominalNotchHalfWidth).rounded()
        return CGRect(x: edge, y: usable.maxY, width: CockpitDockingBoom.edgeAnchorWidth, height: max(1, screen.frame.maxY - usable.maxY))
    }
    /// G3-46: the top-right of a display that is not the status item's own (a detached open there), below the menu bar.
    public static func hiddenIconAnchor(usable: CGRect) -> CGRect {
        CGRect(x: usable.maxX, y: usable.maxY, width: 0, height: 0)
    }
    /// CKP-SHELL-33 (D158, supersedes D88's centring): the menu bar icon sits above the cockpit's left canopy shoulder.
    /// Near a screen edge it shifts just enough to stay on the screen.
    public static func attachedX(anchor: CGRect, width: CGFloat, scale: CGFloat, usable: CGRect) -> CGFloat {
        max(usable.minX, min(anchor.midX - shoulderX * scale, usable.maxX - width))
    }
    /// The shoulder point in screen coordinates for this layout's frame: where the rack meets the cockpit.
    public var shoulder: CGPoint {
        CGPoint(x: frame.minX + Self.shoulderX * scale, y: frame.maxY - rackMaskDrop)
    }
    /// How far below the window top the launch rack's mask line is, in points, for a settled window.
    public var rackMaskDrop: CGFloat { rackMaskDrop(windowHeight: frame.height) }
    /// The mask line for a window of `windowHeight`: the shutter animation resizes the attached window between the closed
    /// height (slab at the top edge, line 0) and the open height (line at the hull's shoulder), so the line follows the
    /// window's own height and moves with the slab, driven by the shutter's frame animation (no separate timer).
    public func rackMaskDrop(windowHeight: CGFloat) -> CGFloat {
        let open = Self.shoulderDrop(closed: false) * scale, shut = Self.shoulderDrop(closed: true) * scale
        let band = Self.portholeBand(scale: scale)
        guard band > 0 else { return Self.shoulderDrop(closed: shutterClosed) * scale }
        let closedHeight = canvasHeight - band
        return shut + (open - shut) * min(1, max(0, (windowHeight - closedHeight) / band))
    }
    /// How closed the shutter is for a window of `windowHeight` (0 open ... 1 closed), from the mask line's depth.
    public func shutterClosure(windowHeight: CGFloat) -> CGFloat {
        let open = Self.shoulderDrop(closed: false) * scale, shut = Self.shoulderDrop(closed: true) * scale
        guard open > shut else { return 1 }
        return 1 - min(1, max(0, (rackMaskDrop(windowHeight: windowHeight) - shut) / (open - shut)))
    }
    /// b7-owner-15 (owner 11-29): the open canopy frame's outer edge near the left shoulder, in page px: (x, depth below
    /// the window's top edge). Left of the shoulder the frame falls away in a wide rounded corner, so a mask line flat at
    /// the shoulder's depth hid the boom's clamp over empty space there (the tower "stopping in mid-air", its hook cut
    /// off). Measured on the built official page (first row at alpha >= 50 %); b7-rack-hull-edge.spec.mjs reads this
    /// table from this file and checks it against the page. Right of the last sample the edge is above the shoulder
    /// line, so the line governs there.
    public static let openHullEdge: [CGPoint] = [
        CGPoint(x: 8, y: 217), CGPoint(x: 10, y: 183), CGPoint(x: 12, y: 165), CGPoint(x: 14, y: 151), CGPoint(x: 16, y: 139),
        CGPoint(x: 18, y: 128), CGPoint(x: 20, y: 118), CGPoint(x: 22, y: 109), CGPoint(x: 24, y: 101), CGPoint(x: 28, y: 85),
        CGPoint(x: 32, y: 72), CGPoint(x: 36, y: 61), CGPoint(x: 40, y: 53), CGPoint(x: 44, y: 47), CGPoint(x: 48, y: 43),
        CGPoint(x: 52, y: 39), CGPoint(x: 56, y: 36), CGPoint(x: 60, y: 34), CGPoint(x: 64, y: 32),
    ]
    /// The open canopy edge's depth (page px) at page column `x`, linear between the samples; the last sample's depth
    /// right of the table.
    static func hullEdgeDepth(atPageX x: CGFloat) -> CGFloat {
        let edge = Self.openHullEdge
        guard let first = edge.first, let last = edge.last else { return 0 }
        if x <= first.x { return first.y }
        if x >= last.x { return last.y }
        let i = edge.firstIndex { $0.x >= x } ?? edge.count - 1
        let a = edge[i - 1], b = edge[i]
        return a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x)
    }
    /// b7-owner-15: where the rack's hidden region starts in page column `x`, in points below the window's top edge, for a
    /// window of `windowHeight`. The boom is hidden only where the cockpit is drawn: at the mask line, or lower where the
    /// open canopy frame is lower (left of the shoulder), blended with the shutter like the line; closed, the cap's flat
    /// first row. Left of the hull (the page's 8 px margin) nothing is drawn, so nothing hides the boom (the window height).
    public func rackMaskDepth(atPageX x: CGFloat, windowHeight: CGFloat) -> CGFloat {
        guard let first = Self.openHullEdge.first, x >= first.x else { return windowHeight }
        let line = rackMaskDrop(windowHeight: windowHeight), shut = Self.shoulderDrop(closed: true) * scale
        let open = 1 - shutterClosure(windowHeight: windowHeight)
        return min(windowHeight, max(line, shut + (Self.hullEdgeDepth(atPageX: x) * scale - shut) * open))
    }
    /// b7-owner-15: the region of a cockpit window `frame` (screen coordinates, y up) the rack is hidden in: a polygon
    /// whose top follows `rackMaskDepth` across the window, from its bottom-left corner clockwise.
    public func rackHiddenOutline(frame: CGRect) -> [CGPoint] {
        guard let first = Self.openHullEdge.first else { return [] }
        let h = frame.height
        var points = [CGPoint(x: frame.minX + first.x * scale, y: frame.minY)]
        for sample in Self.openHullEdge {
            points.append(CGPoint(x: frame.minX + sample.x * scale, y: frame.maxY - rackMaskDepth(atPageX: sample.x, windowHeight: h)))
        }
        let line = frame.maxY - rackMaskDrop(windowHeight: h)
        points += [CGPoint(x: frame.maxX, y: line), CGPoint(x: frame.maxX, y: frame.minY)]
        return points
    }
    /// The porthole band the closed window leaves out above the slab (G3-108), in points.
    static func portholeBand(scale: CGFloat) -> CGFloat {
        ((stripTop - closedSlabBand) * scale).rounded(.down)
    }
    /// The page canvas in CSS px: the open root plus the base reserve, open or closed (G3-108).
    public var pageSize: CGSize { usesTE ? CGSize(width: 580, height: 528) : .init(width: Self.width, height: canvasRootHeight + Self.baseReserve) }
    /// The web view's frame in the window: the open canvas, bottom-anchored, so the body keeps its place in the window
    /// whatever the window's height (G3-108).
    public var webFrame: CGRect { CGRect(x: 0, y: 0, width: frame.width, height: canvasHeight) }
    /// G3-43 / CKP-SHELL-04: the free left of the title strip in page px with Y up; the window uses
    /// `scaledTitleDragFrame`. It stops short of ALERT (page x 214, WP-10) so buttons keep their own input. G3-108: the closed page
    /// keeps the strip at its open place on the canvas (253). Pinned on the page by b13-hull-taper.spec.mjs.
    public var titleDragFrame: CGRect {
        if usesTE { return CGRect(x: 20, y: 480, width: 160, height: 32) }
        return CGRect(x: 24, y: pageSize.height - Self.stripTop - 29, width: 190, height: 32)
    }
    public var scaledTitleDragFrame: CGRect { windowRect(page: titleDragFrame) }
    /// A page rect (CSS px, Y up from the canvas bottom) in window points: scaled, then lifted by the slack the
    /// whole-point web view leaves under the top-anchored page. The web view stands on the window's bottom edge.
    public func windowRect(page rect: CGRect) -> CGRect {
        rect.applying(.init(scaleX: scale, y: scale)).offsetBy(dx: 0, dy: canvasHeight - pageSize.height * scale)
    }

    public func shellState(attached: Bool, scope: String = "all", range: CockpitRange = .initial, refreshing: Bool = false, busy: Bool = false, updateAvailable: Bool = false, scopeRevision: Int? = nil, readersOffText: [String: String]? = nil) -> CockpitShellState {
        .init(closed: shutterClosed, attached: attached, forcedClosed: forcedClosed,
              tier: .tall, scope: scope, range: range, refreshing: refreshing, busy: busy, updateAvailable: updateAvailable, scopeRevision: scopeRevision, readersOffText: readersOffText)
    }
    /// G3-159 (owner, build 2) and b8-owner-44: the transparent reserve under the hull (the bell row and the flame), in window
    /// points. A drag, a replayed origin and the panel's own constraint let the window hang this far below the visible
    /// frame, so the hull's bottom edge reaches the bottom edge the way it did in build 7. D500 relaxed the SCALE (the fit
    /// holds the body, `fitBody`) and the detach landing (`flameOnlyInset`); it did not shorten what the user may drag
    /// past the edge. Rounded down so the panel, placed on whole points, never hangs past the reserve.
    public var hullBottomInset: CGFloat { usesTE ? 0 : (Self.baseReserve * scale).rounded(.down) }
    /// D500: the flame-only strip under the body (hull, strip, panels and the bell row), in window points. The detach landing
    /// keeps the body on screen and lets only this strip hang below the visible frame. Rounded up so the placed panel never
    /// clamps a body-on-screen frame.
    public var flameOnlyInset: CGFloat { usesTE ? 0 : (canvasHeight - Self.fitBody * scale).rounded(.up) }
    /// D454: the window's bottom strip, in points, that is only flame (the reserve below the bell row, rounded down so
    /// it never reaches a bell). Clicks there go to whatever is beneath the cockpit (the controller's pass-through).
    public var passThroughHeight: CGFloat {
        usesTE ? 0 : max(0, (canvasHeight - (Self.openRoot + Self.bellRow) * scale).rounded(.down))
    }
    /// D454: true for a screen point inside `frame`'s flame-only bottom strip, which must not take a click.
    public static func passesThrough(_ point: CGPoint, frame: CGRect, height: CGFloat) -> Bool {
        height > 0 && point.x >= frame.minX && point.x < frame.maxX && point.y >= frame.minY && point.y < frame.minY + min(height, frame.height)
    }
    public func clamping(origin: CGPoint, usable: CGRect) -> CGRect {
        // D635: only the title strip is held on the display; the rest of the window may hang off its edges.
        CockpitScreenSelection.clamp(CGRect(origin: origin, size: frame.size), handle: scaledTitleDragFrame, into: usable)
    }
}

/// Retained by the console owner, never by the discarded WebKit page.
@MainActor public final class CockpitShellSession {
    public var detached = false
    public var shutterClosed = false
    /// Set by the console just before an open and consumed by it; the menu bar icon opens rack-first (CKP-SHELL-33).
    public var nextEntrance: CockpitEntrance = .fade
    /// P2-50: the Glance (expanded, or pulled down and let go), set by the console just before the open it asks for and
    /// consumed by that open.
    public var nextGlance: CockpitDeckPlacement.Entry?
    /// P2-50: the Glance this open of the panel grew from; while it is set the attached panel keeps that place (rule 3).
    /// Cleared when the panel closes, is dragged or is put back. Never a record.
    public var glanceGrown: CGRect?
    /// P2-50: the display (its frame) the open being laid out was made on; the record of that display is read until the
    /// first layout of the open has been applied.
    public var openingDisplay: CGRect?
    /// #2634: where the open TE Deck stands: where a command put it (Center, Move to display, the detach key, a pull back
    /// into view), else its record's place (#3156). It lasts until the Deck closes, moves or is dragged; never a record.
    /// Kept with its display and the frame that display had then, and translated as a record is.
    public var placed: Placed?
    public struct Placed: Equatable, Sendable {
        public let origin: CGPoint
        /// `CockpitDeckPlacement.key(for:)` of the display; nil when the Deck was on none.
        public let key: String?
        public let display: CGRect?
        public init(origin: CGPoint, key: String?, display: CGRect?) { self.origin = origin; self.key = key; self.display = display }
    }
    /// P2-50: the user's places, one per display (the key is `CockpitDeckPlacement.key(for:)` of the display), each with the
    /// frame that display had then. A record of a display that is gone stays until it is pushed out, so it is used again
    /// when the display returns.
    private var origins: [(key: String, origin: CGPoint, display: CGRect?)] = []
    public init() {}
    /// `display` is the display's frame now: a display that has moved or changed its resolution takes its place with it,
    /// at the same distance from its top-left corner.
    public func origin(for key: String, on display: CGRect? = nil) -> CGPoint? {
        guard let kept = origins.first(where: { $0.key == key }) else { return nil }
        return Self.translate(kept.origin, from: kept.display, to: display)
    }
    static func translate(_ origin: CGPoint, from then: CGRect?, to now: CGRect?) -> CGPoint {
        guard let then, let now else { return origin }
        return CGPoint(x: origin.x + now.minX - then.minX, y: origin.y + now.maxY - then.maxY)
    }
    public func remember(_ origin: CGPoint, arrangement key: String, on display: CGRect? = nil) {
        origins.removeAll { $0.key == key }; origins.append((key, origin, display))
        if origins.count > 8 { origins.removeFirst() }
    }
    public var hasRecords: Bool { !origins.isEmpty }
    /// P2-50: Put back clears the record of the display the panel was on.
    public func forget(_ key: String) { origins.removeAll { $0.key == key } }
    /// Before the first page is ready, the owner already has the display records and the Deck size.
    public func deckPlace(fromGlance frame: CGRect, size: CockpitSize, anchor: CGRect?) -> CGPoint? {
        let layout = CockpitWindowLayout(
            shellSession: self, screens: { CockpitScreenSelection.system() }, anchor: { anchor },
            statusScreen: { nil }, openPoint: { CGPoint(x: frame.midX, y: frame.midY) },
            size: { size }, usesTE: { true }, currentLayout: { nil }, windowFrame: { nil },
            shutterScale: { nil }, placementOverride: { nil })
        return layout.deckPlace(fromGlance: frame)
    }

    /// P2-50: the records of the connected `displays`.
    public func records(on displays: [CockpitScreen]) -> [CockpitDeckPlacement.Record] {
        displays.compactMap { display in
            origin(for: CockpitDeckPlacement.key(for: display), on: display.frame).map { CockpitDeckPlacement.Record(display: display.frame, origin: $0) }
        }
    }
}

extension CockpitShellLayout {
    /// b8-owner-13 / D500: the scale a chosen size is really drawn at, given the connected displays: the choice, or less when the
    /// smallest display's visible frame cannot hold the 951 pt body (`fit`'s rule, without the placement).
    public static func actualScale(size: CockpitSize, basis: CockpitSizeBasis) -> CGFloat {
        let room = (basis.visibleHeight - menuBarGap).rounded(.down), narrowest = basis.visibleWidth.rounded(.down)
        return max(0, min(size.scale(screenWidth: basis.screenWidth), narrowest / width, room / fitBody))
    }
    /// The same, as whole percent for the Settings control ("100 % (96 % on this screen)"); nil without a usable display.
    public static func actualPercent(size: CockpitSize, screens: [CockpitScreen]) -> Int? {
        CockpitSizeBasis(screens: screens).map { Int((actualScale(size: size, basis: $0) * 100).rounded()) }
    }
    /// One diagnostics line (versions.txt, `cockpit=`): the smallest visible frame the size is judged on and the chosen and
    /// drawn percent, e.g. "visible 1710x1070 chosen auto actual 96", so an owner's real screen can be checked. Sizes only.
    public static func diagnosticLine(size: CockpitSize, screens: [CockpitScreen]) -> String? {
        guard let basis = CockpitSizeBasis(screens: screens) else { return nil }
        let chosen = size == .automatic ? "auto" : size.rawValue
        let actual = (actualScale(size: size, basis: basis) * 100).rounded()
        return "visible \(Int(basis.visibleWidth.rounded(.down)))x\(Int(basis.visibleHeight.rounded(.down))) chosen \(chosen) actual \(Int(actual))"
    }
}
