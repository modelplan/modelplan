// SPDX-License-Identifier: MIT
import Foundation

public struct TEWidgetLayout: Sendable, Equatable {
    public let body: CGRect
    public let topKey: CGRect
    public let tiles: [CGRect]
    public let hidden: Int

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
        body = orient(CGRect(x: 0, y: 0, width: side, height: 26 + CGFloat(shown) * side +
                             CGFloat(shown - 1) * 2 + CGFloat((shown - 1) / 4) * 6))
    }
}
