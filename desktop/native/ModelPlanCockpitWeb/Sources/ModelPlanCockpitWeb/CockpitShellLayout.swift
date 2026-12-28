// SPDX-License-Identifier: MIT
import Foundation

/// The Deck scales uniformly to fit the smallest connected display.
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

/// G3-132: one Deck size across all connected displays.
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

/// The native Deck and the web view use the same canvas and placement.
public struct CockpitShellLayout: Equatable, Sendable {
    public static let width: CGFloat = 580
    public static let height: CGFloat = 528
    public static let menuBarGap: CGFloat = 10
    /// #2624: the Deck opens at the Glance's top edge, centred on the mark.
    public static let teMenuBarGap: CGFloat = 6
    public let scale: CGFloat
    public let frame: CGRect
    public let sizeFellBack: Bool

    public static func fit(usable: CGRect, anchor: CGRect, size: CockpitSize = .standard,
                           screenWidth: CGFloat? = nil, basis: CockpitSizeBasis? = nil) -> Self? {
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
        let scale = min(chosen, narrowest / Self.width, room / Self.height)
        let width = wholePoints(Self.width * scale), height = wholePoints(Self.height * scale)
        let teTop = (min(usable.maxY, anchor.minY) - Self.teMenuBarGap).rounded(.down)
        let x = max(usable.minX.rounded(.up), min((anchor.midX - width / 2).rounded(),
                                                 (usable.maxX - width).rounded(.down)))
        return Self(scale: scale, frame: CGRect(x: x, y: teTop - height, width: width, height: height),
                    sizeFellBack: scale < chosen)
    }

    static func wholePoints(_ length: CGFloat) -> CGFloat { (length - 1e-6).rounded(.up) }
    /// D378: a hidden or squeezed-out status item uses the notch's right edge, or its nominal position.
    private static let edgeAnchorWidth: CGFloat = 42
    public static let nominalNotchHalfWidth: CGFloat = 100
    public static func menuBarEdgeAnchor(screen: CockpitScreen) -> CGRect {
        let usable = screen.visibleFrame
        let edge = (screen.notchRightEdge ?? screen.frame.midX + nominalNotchHalfWidth).rounded()
        return CGRect(x: edge, y: usable.maxY, width: edgeAnchorWidth, height: max(1, screen.frame.maxY - usable.maxY))
    }
    /// G3-46: the top-right of a display that is not the status item's own (a detached open there), below the menu bar.
    public static func hiddenIconAnchor(usable: CGRect) -> CGRect {
        CGRect(x: usable.maxX, y: usable.maxY, width: 0, height: 0)
    }
    public var pageSize: CGSize { CGSize(width: Self.width, height: Self.height) }
    public var webFrame: CGRect { CGRect(origin: .zero, size: frame.size) }
    public var titleDragFrame: CGRect { CGRect(x: 20, y: 480, width: 160, height: 32) }
    public var scaledTitleDragFrame: CGRect { windowRect(page: titleDragFrame) }

    /// Scale a bottom-origin page rect and account for the whole-point frame's rounding slack.
    public func windowRect(page rect: CGRect) -> CGRect {
        rect.applying(.init(scaleX: scale, y: scale)).offsetBy(dx: 0, dy: frame.height - pageSize.height * scale)
    }

    public func shellState(attached: Bool, scope: String = "all", range: CockpitRange = .initial, refreshing: Bool = false, busy: Bool = false,
                           updateAvailable: Bool = false, scopeRevision: Int? = nil, glanceOffset: Int? = nil, readersOffText: [String: String]? = nil) -> CockpitShellState {
        .init(closed: false, attached: attached, forcedClosed: false,
              tier: .tall, scope: scope, range: range, refreshing: refreshing, busy: busy, updateAvailable: updateAvailable,
              scopeRevision: scopeRevision, glanceOffset: glanceOffset, readersOffText: readersOffText)
    }
    public func clamping(origin: CGPoint, usable: CGRect) -> CGRect {
        // D635: only the title strip is held on the display; the rest of the window may hang off its edges.
        CockpitScreenSelection.clamp(CGRect(origin: origin, size: frame.size), handle: scaledTitleDragFrame, into: usable)
    }
}

/// Retained by the console owner, never by the discarded WebKit page.
@MainActor public final class CockpitShellSession {
    public var detached = false
    /// P2-50: the Glance (expanded, or pulled down and let go), set by the console just before the open it asks for and
    /// consumed by that open.
    public var nextGlance: CockpitDeckPlacement.Entry?
    /// #2636: consumed by the actual window open, including an open waiting on the page.
    public var nextArrival: TEDeckArrival?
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
    /// Before the first page is ready, the owner already has the display records and the Deck size. `screens` are the
    /// connected displays; a test and the design capture give their own.
    public func deckPlace(fromGlance frame: CGRect, size: CockpitSize, anchor: CGRect?,
                          screens: @escaping @MainActor () -> [CockpitScreen] = { CockpitScreenSelection.system() }) -> CGPoint? {
        layout(at: CGPoint(x: frame.midX, y: frame.midY), size: size, anchor: anchor, screens: screens)
            .deckPlace(fromGlance: frame)
    }

    public func landing(at point: CGPoint, glance: CGRect?, size: CockpitSize, anchor: CGRect?,
                        screens: @escaping @MainActor () -> [CockpitScreen] = { CockpitScreenSelection.system() }) -> CockpitDeckPlacement.Result? {
        layout(at: point, size: size, anchor: anchor, screens: screens)
            .openPlacement(glance.map(CockpitDeckPlacement.Entry.glanceExpand) ?? .open)?.1
    }

    private func layout(at point: CGPoint, size: CockpitSize, anchor: CGRect?,
                        screens: @escaping @MainActor () -> [CockpitScreen]) -> CockpitWindowLayout {
        CockpitWindowLayout(
            shellSession: self, screens: screens, anchor: { anchor },
            statusScreen: { CockpitScreenSelection.openScreen(point: point, anchor: anchor, screens: screens())?.frame },
            openPoint: { point },
            size: { size }, usesTE: { true }, currentLayout: { nil }, windowFrame: { nil },
            placementOverride: { nil })
    }

    /// P2-50: the records of the connected `displays`.
    public func records(on displays: [CockpitScreen]) -> [CockpitDeckPlacement.Record] {
        displays.compactMap { display in
            origin(for: CockpitDeckPlacement.key(for: display), on: display.frame).map { CockpitDeckPlacement.Record(display: display.frame, origin: $0) }
        }
    }
}

extension CockpitShellLayout {
    /// The same sizing cap as fit, before placing the Deck.
    public static func actualScale(size: CockpitSize, basis: CockpitSizeBasis) -> CGFloat {
        let room = (basis.visibleHeight - menuBarGap).rounded(.down), narrowest = basis.visibleWidth.rounded(.down)
        return max(0, min(size.scale(screenWidth: basis.screenWidth), narrowest / width, room / height))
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
