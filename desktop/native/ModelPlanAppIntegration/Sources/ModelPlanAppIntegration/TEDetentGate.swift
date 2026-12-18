// SPDX-License-Identifier: MIT
import Foundation

/// D696 / designer ruling (open item from #1706): the knob's detent haptic at most once every 40 ms. A detent inside the
/// interval is dropped, never queued; but the detent the knob comes to rest on always fires: when no further detent arrives
/// for the interval after a dropped one, `settle` lets that last one through.
struct TEDetentGate: Equatable {
    static let minimumMs: UInt64 = 40
    private(set) var lastFiredMs: UInt64?
    /// A detent was dropped and none has fired since: the resting detent still owes its haptic.
    private(set) var pending = false

    /// A detent at `now`: true = fire now, false = dropped (settle may fire it later).
    mutating func detent(atMs now: UInt64) -> Bool {
        if let last = lastFiredMs, now >= last, now - last < Self.minimumMs {
            pending = true
            return false
        }
        lastFiredMs = now; pending = false
        return true
    }

    /// The knob has been still for the interval since the last detent: fire the resting detent if it was dropped.
    mutating func settle(atMs now: UInt64) -> Bool {
        guard pending else { return false }
        pending = false; lastFiredMs = now
        return true
    }
}
