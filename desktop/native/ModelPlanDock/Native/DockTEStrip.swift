// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell

/// The TE widget's collapsed strip (#2859 design review; the strip rows of the widget state table, #3020): the widget's
/// finish, one dark slot and monochrome marks. No quota colour and no notice dot is part of it.
public struct DockTEStrip: Equatable, Sendable {
    /// `unreadable` is only the failure the user has to act on: its cell shows "?".
    public enum Kind: Equatable, Sendable { case runsOut, usedUp, unreadable }
    public struct Mark: Equatable, Sendable {
        public let subscriptionID: String, name: String, kind: Kind
        /// The widget cell's extent along the strip, as fractions of its length.
        public let cell: ClosedRange<Double>
        public init(subscriptionID: String, name: String, kind: Kind, cell: ClosedRange<Double>) {
            self.subscriptionID = subscriptionID; self.name = name; self.kind = kind; self.cell = cell
        }
    }
    public let dark: Bool
    public let edge: DockEdge
    /// Cell order.
    public let marks: [Mark]
    /// Unread alerts.
    public let unread: Int
    let cells: [String: ClosedRange<Double>]
    public init(dark: Bool, edge: DockEdge, marks: [Mark], unread: Int, cells: [String: ClosedRange<Double>] = [:]) {
        self.dark = dark; self.edge = edge; self.marks = marks; self.unread = unread
        self.cells = cells
    }

    private static func srgb(_ red: Int, _ green: Int, _ blue: Int) -> NSColor {
        NSColor(srgbRed: CGFloat(red) / 255, green: CGFloat(green) / 255, blue: CGFloat(blue) / 255, alpha: 1)
    }
    private var metal: TEAluminium { .finish(dark: dark) }
    /// The collapsed strip stays flat, at the middle tone of the expanded widget.
    public var bodyColor: NSColor { metal.middle }
    public var slotColor: NSColor { metal.glass }
    public var edgeColor: NSColor { metal.rim }
    public var focusColor: NSColor { dark ? Self.srgb(255, 241, 222) : Self.srgb(133, 65, 47) }
    /// Runs out and unread are the widget's white; used up and unreadable are the two greys.
    public static func markColor(_ kind: Kind?) -> NSColor {
        switch kind {
        case .usedUp: return srgb(90, 90, 87)
        case .unreadable: return srgb(149, 149, 146)
        case .runsOut, nil: return srgb(240, 240, 236)
        }
    }

    /// 2 pt wide, centred across the 6 pt strip (2 pt from its side), 4 pt short of both ends.
    public func slot(in bounds: CGRect) -> CGRect {
        edge.isHorizontal ? CGRect(x: bounds.minX + 4, y: bounds.minY + 2, width: bounds.width - 8, height: 2)
                          : CGRect(x: bounds.minX + 2, y: bounds.minY + 4, width: 2, height: bounds.height - 8)
    }
    private func inSlot(from: CGFloat, length: CGFloat, in bounds: CGRect) -> CGRect {
        let slot = slot(in: bounds)
        return edge.isHorizontal ? CGRect(x: bounds.minX + from, y: slot.minY, width: length, height: slot.height)
                                 : CGRect(x: slot.minX, y: bounds.minY + from, width: slot.width, height: length)
    }
    /// The middle 40 % of the mark's cell; "could not be read" is a short 2 x 2 pt mark at the cell's middle.
    public func rect(of mark: Mark, in bounds: CGRect) -> CGRect {
        rect(for: mark.cell, short: mark.kind == .unreadable, in: bounds)
    }
    private func rect(for cell: ClosedRange<Double>, short: Bool = false, in bounds: CGRect) -> CGRect {
        let total = edge.isHorizontal ? bounds.width : bounds.height
        let middle = CGFloat(cell.lowerBound + cell.upperBound) / 2 * total
        let length = short ? 2 : CGFloat(cell.upperBound - cell.lowerBound) * total * 0.4
        return inSlot(from: middle - length / 2, length: length, in: bounds)
    }
    /// 3 pt at the start of the slot (its top; on a horizontal edge its left end, where the widget's top key is).
    public func unreadRect(in bounds: CGRect) -> CGRect { inSlot(from: 4, length: 3, in: bounds) }

    /// 3 pt corners on the free side; square against the screen edge.
    public func bodyPath(in b: CGRect) -> CGPath {
        let r = min(3, min(b.width, b.height)), path = CGMutablePath()
        let topLeft = edge == .right || edge == .bottom, topRight = edge == .left || edge == .bottom
        let bottomRight = edge == .left || edge == .top, bottomLeft = edge == .right || edge == .top
        path.move(to: CGPoint(x: b.minX + (topLeft ? r : 0), y: b.minY))
        path.addLine(to: CGPoint(x: b.maxX - (topRight ? r : 0), y: b.minY))
        if topRight { path.addArc(tangent1End: CGPoint(x: b.maxX, y: b.minY), tangent2End: CGPoint(x: b.maxX, y: b.minY + r), radius: r) }
        path.addLine(to: CGPoint(x: b.maxX, y: b.maxY - (bottomRight ? r : 0)))
        if bottomRight { path.addArc(tangent1End: CGPoint(x: b.maxX, y: b.maxY), tangent2End: CGPoint(x: b.maxX - r, y: b.maxY), radius: r) }
        path.addLine(to: CGPoint(x: b.minX + (bottomLeft ? r : 0), y: b.maxY))
        if bottomLeft { path.addArc(tangent1End: CGPoint(x: b.minX, y: b.maxY), tangent2End: CGPoint(x: b.minX, y: b.maxY - r), radius: r) }
        path.addLine(to: CGPoint(x: b.minX, y: b.minY + (topLeft ? r : 0)))
        if topLeft { path.addArc(tangent1End: CGPoint(x: b.minX, y: b.minY), tangent2End: CGPoint(x: b.minX + r, y: b.minY), radius: r) }
        path.closeSubpath()
        return path
    }

    /// Into a flipped view's context. The strip fills its window, so the focus line is inside it too.
    @MainActor func draw(in bounds: CGRect, focused: Bool, refills: [String] = [], context c: CGContext) {
        let body = bodyPath(in: bounds)
        c.saveGState()
        defer { c.restoreGState() }
        c.clear(bounds)
        c.addPath(body); c.clip()
        c.setFillColor(bodyColor.cgColor); c.fill(bounds)
        // A stroke is centred on the path and clipped to it, so half its width shows: the 0.5 pt inner edge line.
        c.addPath(body); c.setStrokeColor(edgeColor.cgColor); c.setLineWidth(1); c.strokePath()
        c.setFillColor(slotColor.cgColor); c.fill(slot(in: bounds))
        for mark in marks { c.setFillColor(Self.markColor(mark.kind).cgColor); c.fill(rect(of: mark, in: bounds)) }
        for id in refills {
            guard let cell = cells[id] else { continue }
            c.setFillColor(Self.markColor(nil).cgColor)
            c.fill(rect(for: cell, in: bounds))
        }
        if unread > 0 { c.setFillColor(Self.markColor(nil).cgColor); c.fill(unreadRect(in: bounds)) }
        if focused { c.addPath(body); c.setStrokeColor(focusColor.cgColor); c.setLineWidth(2); c.strokePath() }
    }

    /// Keyboard focus changes the state words, keeping the same unread count and cell marks.
    func focusedLabel(chinese: Bool) -> String {
        let state: String
        switch chinese {
        case true: state = "挂件（已收起）"
        case false: state = "Widget (tucked away)"
        }
        return spokenLabel(state: state, chinese: chinese)
    }

    /// The state table's words (#3020): the widget's state, the unread count, then the marks in cell order. The widget is
    /// named 额度条 / Quota Bar, the one user-visible name the label rules allow (LBL-2.2-21).
    public func spokenLabel(chinese: Bool) -> String {
        let state = chinese ? "额度条（已收起）" : "Quota Bar (tucked away)"
        return spokenLabel(state: state, chinese: chinese)
    }

    private func spokenLabel(state: String, chinese: Bool) -> String {
        var parts = unread > 0 ? [chinese ? "\(unread) 条未读" : "\(unread) unread"] : []
        parts += marks.map { mark in
            switch mark.kind {
            case .runsOut: return chinese ? "\(mark.name) 会提前用完" : "\(mark.name) runs out early"
            case .usedUp: return chinese ? "\(mark.name) 已用完" : "\(mark.name) used up"
            case .unreadable: return chinese ? "\(mark.name) 读不到" : "\(mark.name) unreadable"
            }
        }
        guard !parts.isEmpty else { return state }
        return state + (chinese ? "：" : ": ") + parts.joined(separator: chinese ? "；" : "; ")
    }
}
