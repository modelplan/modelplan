// SPDX-License-Identifier: MIT
import ModelPlanSettings

/// The placement a drop committed, held by the host until a Settings snapshot carries it (see `onCommittedPlacement`).
/// Bounded in time, so a save that never lands cannot override a later choice of the old placement for long.
/// The placement a drop committed, held as the host's own until its asynchronous Settings save is reported.
/// T3 (post-merge sampling 11-17): drops A -> B -> C can all be made before any save lands, and each save's
/// snapshot (or one another writer saved in between) can arrive late. Every placement such a snapshot can still
/// carry, the one shown before the first unacknowledged drop and each drop superseded since, is held back, so a
/// delayed A cannot put the widget back after C. Only the latest drop's own save, a placement that was never
/// dropped (a choice in Settings) or the time limit ends the hold.
struct HeldDockDrop {
    struct Fields: Equatable {
        var displayID: String?, edge: SettingsDockEdge, alongFraction: Double, floats: Bool, spot: SettingsDockFloating?
        /// A drop floats exactly when it has a spot; a saved Free float may have none.
        init(displayID: String?, edge: SettingsDockEdge, alongFraction: Double, spot: SettingsDockFloating? = nil, floats: Bool? = nil) {
            self.displayID = displayID; self.edge = edge; self.alongFraction = alongFraction; self.spot = spot
            self.floats = floats ?? (spot != nil)
        }
        init(_ p: SettingsPreferences) {
            self.init(displayID: p.dockDisplayID, edge: p.dockEdge, alongFraction: p.dockAlongFraction,
                      spot: p.dockFloatingSpot, floats: p.dockFloating == true)
        }
        func write(to p: inout SettingsPreferences) {
            p.dockDisplayID = displayID; p.dockEdge = edge; p.dockAlongFraction = alongFraction
            p.dockFloating = floats ? true : nil; p.dockFloatingSpot = spot
        }
    }
    static let limit: Duration = .seconds(10)
    let dropped: Fields, superseded: [Fields], until: ContinuousClock.Instant
    /// S11: the Settings revision the host showed when `dropped` was made. The latest drop's save lands at a later
    /// revision; a republish at this revision or before (a context update re-sends the snapshot without a save) is
    /// not its receipt, even when it carries the same placement (a drop back onto the still-saved placement).
    var revision: UInt64 = 0

    /// The hold after a drop onto `dropped` while the host shows `showing` at Settings `revision`; nil when no
    /// earlier placement is pending.
    static func after(drop dropped: Fields, showing: Fields, previous: HeldDockDrop?,
                      revision: UInt64 = 0, now: ContinuousClock.Instant) -> HeldDockDrop? {
        var superseded = previous.flatMap { now < $0.until ? $0.superseded : nil } ?? []
        if !superseded.contains(showing) { superseded.append(showing) }
        superseded.removeAll { $0 == dropped }
        return superseded.isEmpty ? nil
            : HeldDockDrop(dropped: dropped, superseded: superseded, until: now + limit, revision: revision)
    }

    /// A Settings snapshot at `revision` carries `placed`: the placement to show, and the hold that remains. Only a
    /// snapshot newer than the latest drop that carries it (its save receipt) or another placement ends the hold.
    /// A nil revision is treated as newer than the drop.
    func admit(_ placed: Fields, revision snapshot: UInt64? = nil, now: ContinuousClock.Instant) -> (show: Fields, hold: HeldDockDrop?) {
        guard now < until else { return (placed, nil) }
        if superseded.contains(placed) { return (dropped, self) }
        if placed == dropped, let snapshot, snapshot <= revision { return (dropped, self) }
        return (placed, nil)
    }
}
