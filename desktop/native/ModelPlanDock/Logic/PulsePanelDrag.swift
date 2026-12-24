// Copyright (c) 2026 qunqin24. Licensed under the Apache License, Version 2.0.
// ModelPlan adaptation: carry the panel and port the pulled-off edge hold from
// FloatingPanelController. Use the destination visible frame, omit liquid
// drawing and animation, and leave saving to the single release transaction.
import Foundation
import CoreGraphics

struct PulsePanelDrag {
    private let press: CGPoint
    private let grab: CGPoint
    private let alwaysAttached: Bool
    /// The TE widget snaps by the gap between its carried frame and the screen edge (D26 section 14: 12 pt in,
    /// 18 pt out); the ring dock keeps Pulse's pointer distance.
    private let widget: Bool
    private let snapDistance: CGFloat
    private let breakDistance: CGFloat
    private var heldDisplay: String?
    private var heldEdge: DockEdge?
    private(set) var moved = false

    init(press: CGPoint, placement: DockEdgePlacement, widget: Bool = false, defaults: UserDefaults = .standard) {
        self.press = press
        self.widget = widget
        let snapIn: CGFloat = widget ? DockWidgetSpec.snapInPt : 96
        let snapOut: CGFloat = widget ? DockWidgetSpec.snapOutPt : 120
        grab = CGPoint(x: (press.x - placement.frame.minX) / placement.frame.width,
                       y: (press.y - placement.frame.minY) / placement.frame.height)
        // Test controls only: a release build ignores these keys and uses the defaults.
        #if DEBUG
        alwaysAttached = defaults.integer(forKey: "ModelPlanDockDragMode") == 2
        func threshold(_ key: String, fallback: CGFloat) -> CGFloat {
            let value = defaults.double(forKey: key)
            return value.isFinite && (1...1000).contains(value) ? value : fallback
        }
        snapDistance = threshold("ModelPlanDockSnapDistance", fallback: snapIn)
        breakDistance = max(snapDistance, threshold("ModelPlanDockBreakDistance", fallback: snapOut))
        #else
        alwaysAttached = false; snapDistance = snapIn; breakDistance = snapOut
        #endif
        // A floating widget holds no edge: it snaps only when it comes within the snap distance.
        heldDisplay = placement.floating == nil ? placement.displayID : nil
        heldEdge = placement.floating == nil ? placement.edge : nil
    }

    mutating func beginMovement(at pointer: CGPoint) -> Bool {
        guard pointer.x.isFinite, pointer.y.isFinite else { return false }
        if hypot(pointer.x - press.x, pointer.y - press.y) > 5 { moved = true }
        return moved
    }

    static func display(at pointer: CGPoint, in displays: [DockDisplayArea]) -> DockDisplayArea? {
        guard pointer.x.isFinite, pointer.y.isFinite else { return nil }
        return displays.first { $0.frame.contains(pointer) }
    }

    private static func distance(from edge: DockEdge, pointer: CGPoint, visible: CGRect) -> CGFloat {
        switch edge {
        case .left: return abs(pointer.x - visible.minX)
        case .right: return abs(pointer.x - visible.maxX)
        case .bottom: return abs(pointer.y - visible.minY)
        case .top: return abs(pointer.y - visible.maxY)
        }
    }

    private static func nearest(to pointer: CGPoint, visible: CGRect) -> DockEdge {
        DockEdgeGeometry.allowedEdges.min {
            distance(from: $0, pointer: pointer, visible: visible) < distance(from: $1, pointer: pointer, visible: visible)
        } ?? .right
    }

    static func nearestPlacement(pointer: CGPoint, display: DockDisplayArea) -> DockEdgePreference {
        let room = display.usableFrame
        let edge = nearest(to: pointer, visible: room)
        let fraction = edge.isHorizontal ? (pointer.x - room.minX) / room.width : (pointer.y - room.minY) / room.height
        return .init(displayID: display.id, edge: edge, alongFraction: Double(max(0, min(1, fraction))))
    }

    private func preference(display: DockDisplayArea, edge: DockEdge, pointer: CGPoint,
                            layout: DockEdgeLayout?, useGrab: Bool) -> DockEdgePreference {
        let room = display.usableFrame
        let vertical = !edge.isHorizontal
        let length = vertical ? room.height : room.width
        var along = vertical ? pointer.y - room.minY : pointer.x - room.minX
        if useGrab, let layout {
            let offset = vertical ? grab.y * layout.expandedSize.height : grab.x * layout.expandedSize.width
            along += layout.alongAnchor - offset
        }
        return .init(displayID: display.id, edge: edge, alongFraction: Double(max(0, min(1, along / length))))
    }

    /// The edge the carried panel shows at `pointer`, and whether it is attached.
    /// Carry and release share this decision so a release commits the edge the
    /// user saw: a held rail wins at a corner even when another edge is nearer.
    private func attachment(pointer: CGPoint, display: DockDisplayArea, layouts: [DockEdgeLayout])
        -> (edge: DockEdge, attached: Bool) {
        let visible = display.usableFrame
        let nearest = Self.nearest(to: pointer, visible: visible)
        if widget, !alwaysAttached { return widgetAttachment(pointer: pointer, display: display, layouts: layouts, floating: nearest) }
        let snaps = Self.distance(from: nearest, pointer: pointer, visible: visible) <= snapDistance
        // The held rail takes precedence over another edge entering snap range at a corner.
        if !alwaysAttached, heldDisplay == display.id, let heldEdge,
           let layout = layouts.first(where: { $0.displayID == display.id && $0.edge == heldEdge }) {
            let origin = CGPoint(x: pointer.x - grab.x * layout.expandedSize.width,
                                 y: pointer.y - grab.y * layout.expandedSize.height)
            // The edge-side side of the carried frame: its right side on the right rail,
            // its top side on the top rail (A-1106-4), otherwise its origin.
            let rail = CGPoint(x: heldEdge == .right ? origin.x + layout.expandedSize.width : origin.x,
                               y: heldEdge == .top ? origin.y + layout.expandedSize.height : origin.y)
            if Self.distance(from: heldEdge, pointer: rail, visible: visible) < breakDistance {
                return (heldEdge, true)
            }
        }
        return (nearest, alwaysAttached || snaps)
    }

    /// The held edge stays until its gap exceeds the break distance; otherwise an edge whose gap is within the
    /// snap distance takes the widget. A frame past the edge has a negative gap and stays attached. At a corner
    /// the frame reaches two edges and the pointer picks, as for the ring dock: the overshoot does not.
    private func widgetAttachment(pointer: CGPoint, display: DockDisplayArea, layouts: [DockEdgeLayout],
                                  floating: DockEdge) -> (edge: DockEdge, attached: Bool) {
        let visible = display.usableFrame
        func gap(_ edge: DockEdge) -> CGFloat? {
            guard let layout = layouts.first(where: { $0.displayID == display.id && $0.edge == edge }) else { return nil }
            let size = layout.expandedSize
            let x = pointer.x - grab.x * size.width, y = pointer.y - grab.y * size.height
            switch edge {
            case .left: return x - visible.minX
            case .right: return visible.maxX - (x + size.width)
            case .bottom: return y - visible.minY
            case .top: return visible.maxY - (y + size.height)
            }
        }
        if heldDisplay == display.id, let heldEdge, let distance = gap(heldEdge), distance <= breakDistance {
            return (heldEdge, true)
        }
        let reached = DockEdgeGeometry.allowedEdges.filter { edge in gap(edge).map { $0 <= snapDistance } == true }
        if let edge = reached.min(by: {
            Self.distance(from: $0, pointer: pointer, visible: visible) < Self.distance(from: $1, pointer: pointer, visible: visible)
        }) { return (edge, true) }
        return (floating, false)
    }

    mutating func carry(pointer: CGPoint, display: DockDisplayArea, layouts: [DockEdgeLayout])
        -> (DockEdgePreference, attached: Bool) {
        let (edge, attached) = attachment(pointer: pointer, display: display, layouts: layouts)
        heldDisplay = attached ? display.id : nil
        heldEdge = attached ? edge : nil
        let layout = layouts.first { $0.displayID == display.id && $0.edge == edge }
        let shown = preference(display: display, edge: edge, pointer: pointer, layout: layout, useGrab: !alwaysAttached)
        return (resting(shown, attached: attached, pointer: pointer, display: display, layout: layout), attached)
    }

    /// Commits the edge the carry shows at the release point (the held rail
    /// while attached); a floating release also carries the spot it showed.
    func release(pointer: CGPoint, display: DockDisplayArea, layouts: [DockEdgeLayout]) -> DockEdgePreference {
        let (edge, attached) = attachment(pointer: pointer, display: display, layouts: layouts)
        let layout = layouts.first { $0.displayID == display.id && $0.edge == edge }
        let shown = preference(display: display, edge: edge, pointer: pointer, layout: layout, useGrab: !alwaysAttached)
        return resting(shown, attached: attached, pointer: pointer, display: display, layout: layout)
    }

    private func resting(_ value: DockEdgePreference, attached: Bool, pointer: CGPoint,
                         display: DockDisplayArea, layout: DockEdgeLayout?) -> DockEdgePreference {
        guard !attached, let layout else { return value }
        var value = value
        value.floating = DockFloatingRest(
            frame: floatingFrame(pointer: pointer, size: layout.expandedSize, visible: display.usableFrame), on: display)
        return value
    }

    func floatingFrame(pointer: CGPoint, size: CGSize, visible: CGRect) -> CGRect {
        let x = min(max(pointer.x - grab.x * size.width, visible.minX), visible.maxX - size.width)
        let y = min(max(pointer.y - grab.y * size.height, visible.minY), visible.maxY - size.height)
        return CGRect(origin: CGPoint(x: x, y: y), size: size)
    }
}
