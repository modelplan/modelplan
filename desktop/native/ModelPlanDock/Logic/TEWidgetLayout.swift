// SPDX-License-Identifier: MIT
import Foundation

public struct TEWidgetLayout: Sendable, Equatable {
    public let horizontal: Bool
    public let body: CGRect
    public let topKey: CGRect
    public let tiles: [CGRect]
    public let grip: CGRect
    public let dragStrip: CGRect

    /// #2645: at most one cell carries the orange line. It is the subscription an open Deck shows (none while the Deck
    /// shows all of them), and with the Deck closed the cell whose card is open.
    public static func markedSubscriptionID(deckShowing: Bool, deckSubscriptionID: String?, cardID: String?) -> String? {
        deckShowing ? deckSubscriptionID : cardID
    }

    public init(side: CGFloat, count: Int, horizontal: Bool = false) {
        self.horizontal = horizontal
        let shown = max(1, min(8, count))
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
