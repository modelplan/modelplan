// SPDX-License-Identifier: MIT
// Reference: Pulse FloatingUsagePanelContent.select / pointerMoved / deselect and PanelPointerWatcher (0.15 s sampler);
// the existing DockCardInteraction port. Deviations: our numbers win (open 300 ms, switch 120 ms, leave 250 ms, close
// fade 120 ms, D26 section 14); the safe triangle is the prototype's (apex = oldest of the last three samples, base =
// the card's near edge widened 4 pt above and below, at most 220 ms); the card is display only and never takes focus.
import Foundation
import CoreGraphics

public struct DockWidgetHoverCell: Equatable, Sendable {
    public var id: String, frame: CGRect
    public init(id: String, frame: CGRect) { self.id = id; self.frame = frame }
}

public enum DockHoverTriangle {
    /// Is `p` inside the triangle from `apex` to the card's near vertical edge, widened by `tolerance` at both ends?
    public static func contains(_ p: CGPoint, apex: CGPoint, card: CGRect, tolerance: CGFloat) -> Bool {
        let cx = card.minX > p.x ? card.minX : card.maxX
        let b = CGPoint(x: cx, y: card.maxY + tolerance), c = CGPoint(x: cx, y: card.minY - tolerance)
        func side(_ p: CGPoint, _ q: CGPoint, _ r: CGPoint) -> CGFloat { (p.x - r.x) * (q.y - r.y) - (q.x - r.x) * (p.y - r.y) }
        let d1 = side(p, apex, b), d2 = side(p, b, c), d3 = side(p, c, apex)
        return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))
    }

    private static func distance(_ q: CGPoint, to card: CGRect) -> CGFloat {
        let dx = max(card.minX - q.x, 0, q.x - card.maxX), dy = max(card.minY - q.y, 0, q.y - card.maxY)
        return (dx * dx + dy * dy).squareRoot()
    }

    /// Did the pointer move towards the card between `apex` and `p`? A stationary pointer (the apex is the sample
    /// itself) or one moving along or away from the card is not heading for it and gets no triangle protection.
    public static func approaches(from apex: CGPoint, to p: CGPoint, card: CGRect, minimum: CGFloat = 0.5) -> Bool {
        return distance(apex, to: card) - distance(p, to: card) > minimum
    }

    fileprivate static func protects(trail: [CGPoint], card: CGRect) -> Bool {
        guard trail.count >= 2, let apex = trail.first, let pointer = trail.last,
              approaches(from: apex, to: pointer, card: card) else { return false }
        // Allow a 1 pt wobble during the approach, but release protection on a larger turn away.
        let previous = trail[trail.count - 2]
        guard distance(pointer, to: card) - distance(previous, to: card) <= 1 else { return false }
        return contains(pointer, apex: apex, card: card, tolerance: DockWidgetSpec.triangleTolerancePt)
    }
}

/// The last pointer positions towards an open card (`DockHoverTriangle`, apex = the oldest of three). Repeated
/// reads of one position count once, so a host may sample as often as it likes; the protection itself is bounded
/// by the caller's 220 ms delay.
public struct DockHoverSafeArea: Sendable {
    private var trail: [CGPoint] = []
    public init() {}
    public mutating func sample(_ pointer: CGPoint?) {
        guard let pointer, pointer.x.isFinite, pointer.y.isFinite else { trail.removeAll(); return }
        guard trail.last != pointer else { return }
        trail.append(pointer)
        if trail.count > 3 { trail.removeFirst() }
    }
    /// The pointer is heading for the card and is still inside the triangle towards it.
    public func protects(card: CGRect) -> Bool {
        DockHoverTriangle.protects(trail: trail, card: card)
    }
}

public enum DockWidgetCardPlacement {
    /// The side the card opens on: towards the inside of the screen (right edge -> left of the widget, left edge ->
    /// right of it); floating -> the side with more room. Returned as the DockEdge DockCardPlacement expects.
    public static func edge(for side: DockWidgetSide, widget: CGRect, usable: CGRect) -> DockEdge {
        switch side {
        case .left: return .left
        case .right: return .right
        case .floating: return usable.maxX - widget.maxX >= widget.minX - usable.minX ? .left : .right
        }
    }
    /// 2 pt from the widget, card top level with the hovered cell's top, kept inside the usable area.
    public static func frame(cell: CGRect, widget: CGRect, size: CGSize, side: DockWidgetSide, usable: CGRect) throws -> CGRect? {
        let anchor = CGRect(x: widget.minX, y: cell.minY, width: widget.width, height: cell.height)
        return try DockCardPlacement.frame(anchor: anchor, size: size, edge: edge(for: side, widget: widget, usable: usable),
                                           usable: usable, gap: DockWidgetSpec.cardGapPt, alignTop: true)
    }
    /// The card shows facts only: no controls, no key window, no focus (the keyboard path never moves focus into it).
    public static let takesFocus = false
    public static let hasControls = false
}

/// #3048: the open card going to another cell. Its top edge and height (the whole frame, linearly) follow the easing
/// of opening, cubic Bezier (0.2, 0.8, 0.2, 1). A change during the movement is a new one from the frame shown then.
public struct DockWidgetCardMove: Equatable, Sendable {
    public let from: CGRect, to: CGRect, start: TimeInterval
    public init(from: CGRect, to: CGRect, start: TimeInterval) { self.from = from; self.to = to; self.start = start }

    public func isDone(at now: TimeInterval) -> Bool { now - start >= DockWidgetSpec.cardMove }

    public func frame(at now: TimeInterval) -> CGRect {
        if isDone(at: now) { return to }
        if now <= start { return from }
        let share = CGFloat(Self.eased((now - start) / DockWidgetSpec.cardMove))
        func between(_ a: CGFloat, _ b: CGFloat) -> CGFloat { a + (b - a) * share }
        return CGRect(x: between(from.minX, to.minX), y: between(from.minY, to.minY),
                      width: between(from.width, to.width), height: between(from.height, to.height))
    }

    /// The share of the way at the share `time` of the duration: the curve's parameter is found by halving, as its
    /// time axis (control points 0.2 and 0.2) only rises.
    static func eased(_ time: Double) -> Double {
        func curve(_ t: Double, _ first: Double, _ second: Double) -> Double {
            let rest = 1 - t
            return 3 * rest * rest * t * first + 3 * rest * t * t * second + t * t * t
        }
        var low = 0.0, high = 1.0
        for _ in 0..<32 {
            let middle = (low + high) / 2
            if curve(middle, 0.2, 0.2) < time { low = middle } else { high = middle }
        }
        return curve((low + high) / 2, 0.8, 1)
    }
}

public enum DockWidgetHoverPhase: Equatable, Sendable { case hidden, opening, open, closing }

/// Hover card timing with an injected clock.
/// hidden --pointer on a cell--> opening --300 ms on the same cell--> open
/// open: pointer on the card or its cell holds; on another cell it switches after 120 ms (220 ms while the pointer is
/// inside the safe triangle towards the card); on nothing for 250 ms -> closing (120 ms fade) -> hidden.
/// closing: the pointer back on the card or its cell reverses at once; on another cell it starts opening that one.
/// Every deadline is derived from state set by the input that started it; a transition clears the ones before it.
public struct DockWidgetHover: Sendable {
    public private(set) var phase: DockWidgetHoverPhase = .hidden
    public private(set) var card: String?
    public private(set) var generation: UInt = 0
    private var candidate: String?, candidateSince: TimeInterval?
    private var switchDue: TimeInterval?, leaveSince: TimeInterval?, closeEndsAt: TimeInterval?
    private var hoveredCell: String?, muted: String?
    private var keyboardHeld = false
    private var trail: [CGPoint] = []
    private var lastTime: TimeInterval?
    public init() {}

    public var visibleCard: String? { phase == .open || phase == .closing ? card : nil }
    public var nextDeadline: TimeInterval? {
        switch phase {
        case .hidden: return nil
        case .opening: return candidateSince.map { $0 + DockWidgetSpec.hoverOpen }
        case .open: return [leaveSince.map { $0 + DockWidgetSpec.hoverLeave }, switchDue].compactMap { $0 }.min()
        case .closing: return closeEndsAt
        }
    }

    private mutating func time(_ now: TimeInterval) throws {
        guard now.isFinite, lastTime.map({ now >= $0 }) ?? true else { throw DockLogicError.invalidTime }
        lastTime = now
    }
    private mutating func become(_ p: DockWidgetHoverPhase) { phase = p; generation &+= 1 }
    private mutating func clearTimers() { candidate = nil; candidateSince = nil; switchDue = nil; leaveSince = nil; closeEndsAt = nil }
    private mutating func beginClose(at now: TimeInterval) { clearTimers(); closeEndsAt = now + DockWidgetSpec.cardClose; become(.closing) }

    /// Sleep, display change, a drag or an open menu: back to hidden, no timer survives. The next sample starts fresh.
    public mutating func suspend() {
        clearTimers(); card = nil; hoveredCell = nil; muted = nil; keyboardHeld = false; trail.removeAll(); lastTime = nil; become(.hidden)
    }

    public mutating func step(pointer: CGPoint?, cells: [DockWidgetHoverCell], card cardFrame: CGRect?, blocked: Bool = false, at now: TimeInterval) throws {
        try time(now)
        if blocked { suspend(); lastTime = now; return }
        let p: CGPoint? = pointer.flatMap { $0.x.isFinite && $0.y.isFinite ? $0 : nil }
        if let p { trail.append(p); if trail.count > 3 { trail.removeFirst() } } else { trail.removeAll() }
        hoveredCell = p.flatMap { q in cells.first { $0.frame.contains(q) }?.id }
        if keyboardHeld { return }
        if phase == .closing, let end = closeEndsAt, now >= end { clearTimers(); card = nil; become(.hidden) }
        var over = hoveredCell
        var onCard = p.map { q in cardFrame?.contains(q) ?? false } ?? false
        if let m = muted { if over == m || onCard { over = nil; onCard = false } else { muted = nil } }
        switch phase {
        case .hidden:
            if let c = over { candidate = c; candidateSince = now; become(.opening) }
        case .opening:
            if let c = over {
                if c != candidate { candidate = c; candidateSince = now; generation &+= 1 }
                if now >= (candidateSince ?? now) + DockWidgetSpec.hoverOpen { clearTimers(); card = c; become(.open) }
            } else { clearTimers(); become(.hidden) }
        case .open:
            if onCard || over == card { clearTimers() }
            else if let c = over {
                leaveSince = nil
                if c != candidate { candidate = c; candidateSince = now; generation &+= 1 }
                let inside = cardFrame.map { DockHoverTriangle.protects(trail: trail, card: $0) } ?? false
                let wait = inside ? DockWidgetSpec.triangleMax : DockWidgetSpec.hoverSwitch
                let due = (candidateSince ?? now) + wait
                if now >= due {
                    card = c
                    clearTimers()
                    generation &+= 1
                } else if switchDue != due {
                    switchDue = due
                    generation &+= 1
                }
            } else {
                candidate = nil; candidateSince = nil; switchDue = nil
                if leaveSince == nil { leaveSince = now; generation &+= 1 }
                if now >= (leaveSince ?? now) + DockWidgetSpec.hoverLeave { beginClose(at: now) }
            }
        case .closing:
            if onCard || over == card { closeEndsAt = nil; become(.open) }
            else if let c = over { clearTimers(); card = nil; candidate = c; candidateSince = now; become(.opening) }
        }
    }

    /// Keyboard path: focus on a cell opens its card at once (no dwell) and holds it; focus moving to another cell
    /// switches at once; nil (focus left) closes. Pointer samples do not switch a keyboard-held card.
    public mutating func keyboardFocus(_ id: String?, at now: TimeInterval) throws {
        try time(now)
        if let id { muted = nil; clearTimers(); keyboardHeld = true; card = id; become(.open) }
        else if keyboardHeld { keyboardHeld = false; beginClose(at: now) }
    }
    /// Escape mutes the last hovered cell, or the displayed card's cell if there is no hovered cell.
    public mutating func escape(at now: TimeInterval) throws {
        try time(now)
        guard phase == .open || phase == .opening || phase == .closing else { return }
        keyboardHeld = false
        // A second Escape during the fade keeps the first mute.
        if phase == .closing { muted = muted ?? hoveredCell ?? card; return }
        muted = hoveredCell ?? card
        if phase == .opening { clearTimers(); card = nil; become(.hidden) } else { beginClose(at: now) }
    }
}
