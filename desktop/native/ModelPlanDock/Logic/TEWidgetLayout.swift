// SPDX-License-Identifier: MIT
import Foundation

public struct TEWidgetLayout: Sendable, Equatable {
    public let body: CGRect
    public let topKey: CGRect
    public let tiles: [CGRect]
    public let grip: CGRect
    public let dragStrip: CGRect
    public let hidden: Int

    /// The early run-out band inside one tile, in tile-local points with a top-left origin. The approved widget inverts
    /// only the number row: a full-width light band behind the number, while the mark, the label, the segment bar and
    /// the time tick stay light on black. Read from the prototype's tile drawing (y = padding + mark side, height =
    /// numeral cap height + 6): S 17 / 18, M 19 / 20, L 22 / 22.
    public static func riskBand(side: CGFloat) -> CGRect {
        let (top, height): (CGFloat, CGFloat) = side <= 48 ? (17, 18) : side <= 56 ? (19, 20) : (22, 22)
        return CGRect(x: 0, y: top, width: side, height: height)
    }

    public init(side: CGFloat, count: Int, horizontal: Bool = false) {
        let shown = max(1, min(8, count))
        hidden = count > 8 ? count - 7 : 0
        func orient(_ rect: CGRect) -> CGRect {
            horizontal ? CGRect(x: rect.minY, y: rect.minX, width: rect.height, height: rect.width) : rect
        }
        tiles = (0..<shown).map { i in
            orient(CGRect(x: 0, y: 26 + CGFloat(i) * (side + 2) + CGFloat(i / 4) * 6, width: side, height: side))
        }
        topKey = orient(CGRect(x: 4, y: 4, width: side - 8, height: 18))
        // D24 widget18 / T18: the footer below the last tile is 6 / 8 / 10 pt at S / M / L.
        let footer: CGFloat = side <= 48 ? 6 : side <= 56 ? 8 : 10
        let bottom = 26 + CGFloat(shown) * side + CGFloat(shown - 1) * 2 + CGFloat((shown - 1) / 4) * 6
        body = orient(CGRect(x: 0, y: 0, width: side, height: bottom + footer))
        grip = orient(CGRect(x: side / 2 - 8, y: bottom + footer / 2 - 2, width: 16, height: 3))
        dragStrip = orient(CGRect(x: 8, y: bottom, width: side - 16, height: footer))
    }
}
