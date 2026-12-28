// SPDX-License-Identifier: MIT
import ModelPlanTEShell
import ModelPlanDock
import CoreGraphics
import Foundation

/// #2607 (速览 368 × 424, corner 12) and spec 4 / D696 (速览 grows from under the mark, or beside the widget, 90% to
/// 100% with a fade in 180 ms; closes in 160 ms back to the same point; Reduce Motion = a 150 ms fade). Prototype
/// d14-app.js placeCompact (where it opens) and growFrom23 (from where it grows, curves and durations).
enum TEGlanceGeometry {
    static let size = CGSize(width: 368, height: 424)
    static let cornerRadius: CGFloat = 12
    /// The two function keys (Alerts, then the full panel) in top-left panel points; the plate draws their wells and shadows.
    static let keys = [CGRect(x: 196, y: 20, width: 76, height: 24), CGRect(x: 280, y: 20, width: 76, height: 24)]
    /// placeCompact: the prototype's menu bar is 24 tall and Glance's top edge sits at 30.
    static let menuBarGap: CGFloat = 6
    /// placeCompact: kept 8 from the display's sides.
    static let screenMargin: CGFloat = 8
    /// placeCompact: 4 from the widget.
    static let widgetGap: CGFloat = 4
    /// growFrom23: from the widget, the origin is on the widget's side, 40 below Glance's top edge.
    static let widgetOriginDrop: CGFloat = 40

    /// `frame` in screen coordinates (y up); `grow` is the point it grows from and shrinks to, in the frame's own
    /// coordinates (origin bottom-left, y up).
    struct Placement: Equatable { let frame: CGRect; let grow: CGPoint }

    /// `anchor` is the mark's rect in the menu bar (nil: no visible copy, Glance goes to the display's right side) or,
    /// for the widget, the widget's frame. `visible` is the display's usable area (below the menu bar).
    static func place(origin: TEEntryOrigin, anchor: CGRect?, visible: CGRect) -> Placement? {
        let values = [visible.minX, visible.minY, visible.width, visible.height]
        guard values.allSatisfy(\.isFinite), visible.width > 0, visible.height > 0 else { return nil }
        let w = size.width, h = size.height
        func clampX(_ x: CGFloat) -> CGFloat {
            let low = visible.minX + screenMargin, high = visible.maxX - screenMargin - w
            return high < low ? visible.minX + (visible.width - w) / 2 : min(max(x, low), high)
        }
        let topLimit = visible.maxY - menuBarGap
        if origin == .widget, let widget = anchor, [widget.minX, widget.minY, widget.width, widget.height].allSatisfy(\.isFinite) {
            // placeCompact: on the side of the widget facing the middle of the display, top-aligned with the widget.
            let onRight = widget.midX > visible.midX
            let x = clampX(onRight ? widget.minX - widgetGap - w : widget.maxX + widgetGap)
            let top = min(max(widget.maxY, visible.minY + h), topLimit)
            return Placement(frame: CGRect(x: x, y: (top - h).rounded(), width: w, height: h),
                             grow: CGPoint(x: onRight ? w : 0, y: h - widgetOriginDrop))
        }
        let mark = anchor.flatMap { $0.midX.isFinite ? $0.midX : nil }
        let x = clampX(((mark ?? visible.maxX - screenMargin - w / 2) - w / 2).rounded())
        let y = max(topLimit - h, visible.minY)
        let growX = min(max((mark ?? x + w / 2) - x, 0), w)
        return Placement(frame: CGRect(x: x, y: y, width: w, height: h), grow: CGPoint(x: growX, y: h))
    }
}

/// D696 motion values for Glance. Progress 0 is closed (at the origin point), 1 is open; opacity equals progress, so a
/// surface that is interrupted mid-way reads its progress back from its current opacity and continues from there.
enum TEGlanceMotion {
    static let openSeconds = 0.18
    static let closeSeconds = 0.16
    static let reducedSeconds = 0.15
    static let closedScale: CGFloat = 0.9
    /// growFrom23: open cubic-bezier(.2,.8,.2,1), close cubic-bezier(.4,0,1,1); Reduce Motion a linear fade.
    static let openCurve: (Double, Double, Double, Double) = (0.2, 0.8, 0.2, 1)
    static let closeCurve: (Double, Double, Double, Double) = (0.4, 0, 1, 1)

    struct Frame: Equatable { var scale: CGFloat; var opacity: CGFloat }

    static func frame(progress: CGFloat, reduceMotion: Bool) -> Frame {
        let p = min(max(progress, 0), 1)
        return Frame(scale: reduceMotion ? 1 : closedScale + (1 - closedScale) * p, opacity: p)
    }
    /// The move's length from `from` to its end: the full duration times the distance left (`slow` is the 3x review
    /// recording factor, 1 in the product).
    static func duration(opening: Bool, from: CGFloat, reduceMotion: Bool, slow: Double = 1) -> Double {
        let p = Double(min(max(from, 0), 1))
        let full = reduceMotion ? reducedSeconds : (opening ? openSeconds : closeSeconds)
        return full * (opening ? 1 - p : p) * slow
    }
    /// The progress `t` seconds into a move that started at `from`.
    static func progress(opening: Bool, from: CGFloat, at t: Double, reduceMotion: Bool, slow: Double = 1) -> CGFloat {
        let length = duration(opening: opening, from: from, reduceMotion: reduceMotion, slow: slow)
        let x = length > 0 ? min(max(t / length, 0), 1) : 1
        let eased = reduceMotion ? x : bezier(opening ? openCurve : closeCurve, x)
        return opening ? from + (1 - from) * CGFloat(eased) : from * (1 - CGFloat(eased))
    }
    /// CSS / CAMediaTimingFunction cubic-bezier: y at time fraction x.
    static func bezier(_ c: (Double, Double, Double, Double), _ x: Double) -> Double {
        if x <= 0 { return 0 }
        if x >= 1 { return 1 }
        func axis(_ a: Double, _ b: Double, _ s: Double) -> Double { 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s }
        var low = 0.0, high = 1.0, s = x
        for _ in 0..<60 {
            s = (low + high) / 2
            if axis(c.0, c.2, s) < x { low = s } else { high = s }
        }
        return axis(c.1, c.3, s)
    }
}

/// The TE body finish (spec 5): silver by day, black by night.
enum TEGlanceFinish: String, Equatable { case silver, black }

/// The Glance body plate (spec 5 机身 values): the native body behind the face (`TEGlanceFace`).
enum TEGlancePlate {
    /// `keys` are the Glance's function keys in top-left panel points; the plate casts their shadows.
    static func draw(in context: CGContext, size: CGSize, finish: TEGlanceFinish, keys: [CGRect] = []) {
        let rect = CGRect(origin: .zero, size: size)
        let path = CGPath(roundedRect: rect.insetBy(dx: 0.25, dy: 0.25), cornerWidth: TEGlanceGeometry.cornerRadius,
                          cornerHeight: TEGlanceGeometry.cornerRadius, transform: nil)
        let metal = TEAluminium.finish(dark: finish == .black)
        context.saveGState()
        context.addPath(path); context.clip()
        if let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB),
                                     colors: [metal.top.cgColor, metal.middle.cgColor, metal.bottom.cgColor] as CFArray, locations: [0, 0.5, 1]) {
            context.drawLinearGradient(gradient, start: CGPoint(x: 0, y: size.height), end: .zero, options: [])
        }
        context.restoreGState()
        let cast = metal.key
        let contact = CGColor(gray: 0, alpha: cast.alpha)
        for key in keys {
            let face = CGPath(roundedRect: CGRect(x: key.minX, y: size.height - key.maxY, width: key.width, height: key.height),
                              cornerWidth: 4, cornerHeight: 4, transform: nil)
            context.saveGState()
            // Only the shadow outside the key: `TEGlanceBodyView` draws the face over it.
            context.addRect(rect)
            context.addPath(face)
            context.clip(using: .evenOdd)
            context.setShadow(offset: CGSize(width: cast.x, height: -cast.y), blur: 2 * cast.sigma, color: contact)
            context.setFillColor(CGColor(gray: 0, alpha: 1))
            context.addPath(face)
            context.fillPath()
            context.restoreGState()
        }
        context.saveGState()
        context.addPath(path)
        context.setStrokeColor(metal.rim.cgColor)
        context.setLineWidth(0.5)
        context.strokePath()
        context.restoreGState()
    }
}

@MainActor func applyCardMetal(to style: inout DockCardStyle, dark: Bool, radius: CGFloat) {
    let metal = TEAluminium.finish(dark: dark)
    style.aluminiumDark = dark
    style.plateRadius = radius
    style.background = metal.middle
    style.seam = metal.rim
    style.window = metal.glass
    style.windowSeam = nil
    // The glass sits 1.5 inside the plate, so the metal rim stays unbroken round each corner.
    style.windowRadius = max(0, radius - 1.5)
}
