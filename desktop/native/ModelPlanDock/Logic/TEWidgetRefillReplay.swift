// SPDX-License-Identifier: MIT
import Foundation

/// P2-48: the confirmed refill of the shown quota window, as Go reports it (rows account `widgetRefill`).
public struct TEWidgetRefillFact: Equatable, Sendable {
    public let windowID: String
    public let at: Date
    /// The window shown before is the one that reset and the display moved to `windowID`: fill from an empty bar.
    public let fromEmpty: Bool
    public init(windowID: String, at: Date, fromEmpty: Bool = false) {
        self.windowID = windowID; self.at = at; self.fromEmpty = fromEmpty
    }
}

/// One fill of the 12-cell widget bar: only the cells that are new light up, one every 30 ms, each fading in over 60 ms,
/// so an empty-to-full bar takes 390 ms and nothing is left behind. Pure frames: a view samples `cellLit` at its own clock.
public struct TEWidgetRefillReplay: Equatable, Sendable {
    public static let cells = 12
    public static let step: TimeInterval = 0.030
    public static let fade: TimeInterval = 0.060
    public static let longest: TimeInterval = Double(cells - 1) * step + fade

    public static func litCells(fraction: Double?) -> Int? {
        guard let fraction, fraction.isFinite else { return nil }
        // The 12-segment bar's own rule (`DockCardView`), so the last frame is the static bar.
        return Int(ceil(max(0, min(1, fraction)) * Double(cells) - 1e-9))
    }

    public let windowID: String
    public let startedAt: Date
    public let from: Int
    public let to: Int

    public var duration: TimeInterval { Double(to - from - 1) * Self.step + Self.fade }

    /// How lit one cell is, 0 (track) to 1 (ink), `elapsed` seconds after the replay started.
    public func cellLit(_ index: Int, elapsed: TimeInterval) -> Double {
        if index < from { return 1 }
        if index >= to { return 0 }
        let begin = Double(index - from) * Self.step
        return max(0, min(1, (elapsed - begin) / Self.fade))
    }

    public func isFinished(elapsed: TimeInterval) -> Bool { elapsed >= duration }

    /// The cells at `elapsed`, for a replay check or a view that draws one frame.
    public func frame(elapsed: TimeInterval) -> [Double] { (0..<Self.cells).map { cellLit($0, elapsed: elapsed) } }
}

/// Decides, once per fact, whether a replay starts. A fact is consumed the moment it is seen, so a refill that
/// arrives while the widget cannot play (hidden, reduced motion, another window shown) is never played later.
public struct TEWidgetRefillGate: Sendable {
    private var consumed: [String: Date] = [:]
    public init() {}

    /// - Parameters:
    ///   - displayedWindowID: the window the bar shows (the display object's limiting window).
    ///   - previousCells: lit cells of the bar as last drawn; nil when nothing was drawn.
    ///   - newCells: lit cells of the new reading, from `TEWidgetRefillReplay.litCells`.
    public mutating func offer(subscriptionID: String, fact: TEWidgetRefillFact?, displayedWindowID: String?,
                               previousCells: Int?, newCells: Int?, visible: Bool, reduceMotion: Bool,
                               now: Date, onStripRefill: (() -> Void)? = nil) -> TEWidgetRefillReplay? {
        // The first snapshot of a subscription only records the cue it already carries (an app start never replays one).
        guard let known = consumed[subscriptionID] else {
            consumed[subscriptionID] = fact?.at ?? .distantPast
            return nil
        }
        guard let fact, fact.at > known else { return nil }
        consumed[subscriptionID] = fact.at
        guard fact.windowID == displayedWindowID,
              let previousCells, let newCells else { return nil }
        // The tucked strip holds one white mark even with Reduce Motion on. Only the bar replays its cells.
        onStripRefill?()
        guard visible, !reduceMotion else { return nil }
        let from = fact.fromEmpty ? 0 : max(0, min(TEWidgetRefillReplay.cells, previousCells))
        let to = max(0, min(TEWidgetRefillReplay.cells, newCells))
        guard to > from else { return nil }
        return TEWidgetRefillReplay(windowID: fact.windowID, startedAt: now, from: from, to: to)
    }

    /// Forget a subscription that left the widget; it counts as a first snapshot when it returns.
    public mutating func forget(_ subscriptionID: String) { consumed[subscriptionID] = nil }
}
