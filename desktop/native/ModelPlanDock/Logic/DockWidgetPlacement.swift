// SPDX-License-Identifier: MIT
// Reference: Pulse FloatingPanelController / PanelPlacement.dragDock (drag, edge snap, saved display placement).
// Deviations: our numbers win (snap in 12 pt, out 18 pt, not Pulse's 32 pt pointer test), the snap is committed on
// release (D26 section 14), Escape restores the start, only left, right and free floating exist, and the saved place
// is {display, edge, ratio, x}. Value types only: no window, no drawing, no timers.
import Foundation
import CoreGraphics

/// Every number of the TE widget family in one table; the checks quote the section next to each.
public enum DockWidgetSpec {
    // D26 section 14 placement; interaction-merged section five #3; prototype TOK26.widget
    public static let dragStartPt: CGFloat = 3
    public static let snapInPt: CGFloat = 12
    public static let snapOutPt: CGFloat = 18
    // D26 section 14 auto-hide; prototype TOK26.wgHide
    public static let stripThicknessPt: CGFloat = 6
    public static let wakeDepthPt: CGFloat = 20
    public static let wakeDwell: TimeInterval = 0.150
    public static let leaveGrace: TimeInterval = 0.500
    public static let arrivalGuard: TimeInterval = 0.300
    public static let slackPt: CGFloat = 12
    public static let revealDuration: TimeInterval = 0.160
    public static let collapseDuration: TimeInterval = 0.120
    public static let slidePt: CGFloat = 14
    // D26 section 14 hover card; section 7.3; prototype TOK26.card
    public static let hoverOpen: TimeInterval = 0.300
    public static let hoverSwitch: TimeInterval = 0.120
    public static let hoverLeave: TimeInterval = 0.250
    public static let cardOpenFade: TimeInterval = 0.180
    public static let cardClose: TimeInterval = 0.120
    public static let cardSlidePt: CGFloat = 6
    public static let cardGapPt: CGFloat = 2
    // #3048: the open card going to another cell (desktop/tests/shared/states/movements.json, card-change-cell)
    public static let cardMove: TimeInterval = 0.140
    public static let triangleMax: TimeInterval = 0.220
    public static let triangleTolerancePt: CGFloat = 4
}

public enum DockWidgetSide: String, Codable, Equatable, Sendable {
    case left, right, floating
    public var dockEdge: DockEdge? {
        switch self { case .left: return .left; case .right: return .right; case .floating: return nil }
    }
}

/// The saved place (D26 section 14 multi-display): {display, edge, ratio, x}. `ratio` is the share of the vertical
/// travel (0 flush with the bottom, 1 flush with the top) so it survives another resolution; `x` (points from the
/// display's usable left edge) exists only while floating.
public struct DockWidgetPlace: Equatable, Codable, Sendable {
    public var display: String
    public var edge: DockWidgetSide
    public var ratio: Double
    public var x: Double?
    public init(display: String, edge: DockWidgetSide, ratio: Double, x: Double? = nil) {
        self.display = display; self.edge = edge
        self.ratio = ratio.isFinite ? min(1, max(0, ratio)) : 0.5
        self.x = edge == .floating ? ((x ?? 0).isFinite ? (x ?? 0) : 0) : nil
    }
}

public enum DockWidgetGeometry {
    static func clamp(_ v: CGFloat, _ lo: CGFloat, _ hi: CGFloat) -> CGFloat { hi < lo ? lo : min(hi, max(lo, v)) }

    /// Frame inside the usable area: the menu bar and a system Dock on the same edge shrink it, so the widget sits
    /// beside them.
    public static func frame(of place: DockWidgetPlace, size: CGSize, on display: DockDisplayArea) -> CGRect {
        let u = display.usableFrame
        let x: CGFloat
        switch place.edge {
        case .left: x = u.minX
        case .right: x = max(u.minX, u.maxX - size.width)
        case .floating: x = clamp(u.minX + CGFloat(place.x ?? 0), u.minX, u.maxX - size.width)
        }
        let travel = max(0, u.height - size.height)
        return CGRect(x: x, y: u.minY + CGFloat(place.ratio) * travel, width: size.width, height: size.height)
    }

    public static func ratio(ofY y: CGFloat, size: CGSize, on display: DockDisplayArea) -> Double {
        let u = display.usableFrame, travel = u.height - size.height
        return travel > 0 ? Double(clamp((y - u.minY) / travel, 0, 1)) : 0.5
    }

    /// The system Dock (any reserved strip) sits on this edge of the display.
    public static func systemDockTakesEdge(_ side: DockWidgetSide, on d: DockDisplayArea) -> Bool {
        switch side {
        case .left: return d.visibleFrame.minX - d.frame.minX > 0.5
        case .right: return d.frame.maxX - d.visibleFrame.maxX > 0.5
        case .floating: return false
        }
    }

    /// False when another display adjoins this edge over the widget's span (two displays side by side).
    public static func isOuterEdge(_ side: DockWidgetSide, frame: CGRect, on d: DockDisplayArea, displays: [DockDisplayArea]) -> Bool {
        for o in displays where o.id != d.id {
            let f = o.frame, overlap = min(f.maxY, frame.maxY) - max(f.minY, frame.minY) > 0
            switch side {
            case .left: if overlap && abs(f.maxX - d.frame.minX) <= 0.5 { return false }
            case .right: if overlap && abs(f.minX - d.frame.maxX) <= 0.5 { return false }
            case .floating: break
            }
        }
        return true
    }
}

public struct DockWidgetRestored: Equatable, Sendable {
    public let place: DockWidgetPlace, display: DockDisplayArea, fellBack: Bool
    public init(place: DockWidgetPlace, display: DockDisplayArea, fellBack: Bool) { self.place = place; self.display = display; self.fellBack = fellBack }
}

public enum DockWidgetRestore {
    /// Where to show a saved place now. A display that is gone falls back to the primary display with the same edge
    /// and ratio; the saved record is never rewritten here, so the display coming back restores the original.
    /// Nothing saved yet: right edge, centred (the existing DockEdgePreference default; not in the spec).
    public static func restore(saved: DockWidgetPlace?, displays: [DockDisplayArea], primaryID: String?) -> DockWidgetRestored? {
        let sorted = displays.sorted { $0.id < $1.id }
        guard let primary = sorted.first(where: { $0.id == primaryID }) ?? sorted.first else { return nil }
        guard let saved else {
            return DockWidgetRestored(place: DockWidgetPlace(display: primary.id, edge: .right, ratio: 0.5), display: primary, fellBack: false)
        }
        if let d = sorted.first(where: { $0.id == saved.display }) { return DockWidgetRestored(place: saved, display: d, fellBack: false) }
        var moved = saved; moved.display = primary.id
        return DockWidgetRestored(place: moved, display: primary, fellBack: true)
    }
}

public enum DockWidgetDragEnd: Equatable, Sendable { case released, clickWithoutDrag, escaped, cancelled, displayLost }
public enum DockWidgetDragUpdate: Equatable, Sendable {
    /// Below the 3 pt start distance: not a drag yet.
    case pending
    case carrying(frame: CGRect, display: String, snapped: DockWidgetSide?)
    /// The place to save (or, for escaped, cancelled and displayLost, the start place to keep).
    case ended(DockWidgetPlace, DockWidgetDragEnd)
    /// Input after the end, or a sample that is not a finite point.
    case ignored
}

/// One drag of the widget: hysteresis 12 in / 18 out (D26 section 14, interaction-merged five #3), commit on release,
/// Escape (or any cancel: pointercancel, sleep, display change) back to the start.
/// States: pressed (pending) -> carrying -> finished. Every input in finished returns .ignored.
public struct DockWidgetDrag: Sendable {
    public private(set) var finished = false
    public private(set) var snapped: DockWidgetSide?
    private let start: DockWidgetPlace, size: CGSize, press: CGPoint, grab: CGPoint
    private var began = false
    private var current: String

    /// `home` is the display the widget is on at press time (it can differ from `start.display` after a fallback).
    public init(start: DockWidgetPlace, home: String, widgetFrame: CGRect, press: CGPoint) {
        self.start = start; size = widgetFrame.size; self.press = press
        current = home
        snapped = start.edge == .floating ? nil : start.edge
        grab = CGPoint(x: press.x - widgetFrame.minX, y: press.y - widgetFrame.minY)
    }

    static func nextSnap(held: DockWidgetSide?, left: CGFloat, right: CGFloat) -> DockWidgetSide? {
        if let held, (held == .left ? left : right) <= DockWidgetSpec.snapOutPt { return held }
        let best: (DockWidgetSide, CGFloat) = left <= right ? (.left, left) : (.right, right)
        return best.1 <= DockWidgetSpec.snapInPt ? best.0 : nil
    }

    private mutating func end(_ place: DockWidgetPlace, _ why: DockWidgetDragEnd) -> DockWidgetDragUpdate {
        finished = true; return .ended(place, why)
    }

    /// The unplugged display ends the drag and keeps the start place; the host restores it on what is left.
    public mutating func displaysChanged(_ displays: [DockDisplayArea]) -> DockWidgetDragUpdate {
        guard !finished else { return .ignored }
        if displays.contains(where: { $0.id == current }) { return .ignored }
        return end(start, .displayLost)
    }

    public mutating func move(to pointer: CGPoint, displays: [DockDisplayArea]) -> DockWidgetDragUpdate {
        guard !finished, pointer.x.isFinite, pointer.y.isFinite else { return .ignored }
        if case .ended(let p, let why) = displaysChanged(displays) { return .ended(p, why) }
        if !began {
            guard hypot(pointer.x - press.x, pointer.y - press.y) >= DockWidgetSpec.dragStartPt else { return .pending }
            began = true
        }
        let sorted = displays.sorted { $0.id < $1.id }
        guard let d = sorted.first(where: { $0.frame.contains(pointer) }) ?? sorted.first(where: { $0.id == current }) else { return .pending }
        if current != d.id { current = d.id; snapped = nil }
        let u = d.usableFrame
        let originX = pointer.x - grab.x, originY = pointer.y - grab.y
        snapped = Self.nextSnap(held: snapped, left: originX - u.minX, right: u.maxX - (originX + size.width))
        let x: CGFloat
        switch snapped {
        case .some(.left): x = u.minX
        case .some(.right): x = max(u.minX, u.maxX - size.width)
        default: x = DockWidgetGeometry.clamp(originX, u.minX, u.maxX - size.width)
        }
        let y = DockWidgetGeometry.clamp(originY, u.minY, u.maxY - size.height)
        return .carrying(frame: CGRect(x: x, y: y, width: size.width, height: size.height), display: d.id, snapped: snapped)
    }

    public mutating func release(at pointer: CGPoint, displays: [DockDisplayArea]) -> DockWidgetDragUpdate {
        guard !finished else { return .ignored }
        // A short, fast drag can release before any movement sample crossed the threshold.
        if !began && !(hypot(pointer.x - press.x, pointer.y - press.y) >= DockWidgetSpec.dragStartPt) { return end(start, .clickWithoutDrag) }
        switch move(to: pointer, displays: displays) {
        case .carrying(let frame, let id, let snap):
            guard let d = displays.first(where: { $0.id == id }) else { return end(start, .displayLost) }
            let ratio = DockWidgetGeometry.ratio(ofY: frame.minY, size: size, on: d)
            if let snap { return end(DockWidgetPlace(display: id, edge: snap, ratio: ratio), .released) }
            return end(DockWidgetPlace(display: id, edge: .floating, ratio: ratio, x: Double(frame.minX - d.usableFrame.minX)), .released)
        case .ended(let p, let why): return .ended(p, why)
        default: return end(start, .cancelled)
        }
    }

    public mutating func escape() -> DockWidgetDragUpdate { finished ? .ignored : end(start, .escaped) }
    /// pointercancel, system sleep, lost capture.
    public mutating func cancel() -> DockWidgetDragUpdate { finished ? .ignored : end(start, .cancelled) }
}
