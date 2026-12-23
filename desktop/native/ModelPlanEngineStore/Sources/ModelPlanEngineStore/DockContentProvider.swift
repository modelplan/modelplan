// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire
import ModelPlanEngineClient

public enum DockContentStatus: Sendable, Equatable { case loading, ready, empty, failed, cleared }
public struct DockContentSnapshot: Sendable {
    public let status: DockContentStatus
    public let dockRows: [RowsRow]
    public let menuRows: [RowsRow]
    /// Rows that carry the Settings surface, including a failed reader with no account (SET-9-42).
    public let settingsRows: [RowsRow]
    public let summary: RowsRowsSummary?
    /// The producer's run-out forecasts from the same delivery (WP-03), for the widget card's "out ~40m" (WP-15).
    /// The provider admits one only for a current window of the same verified subscription.
    public var forecasts: [WireCockpitForecast] = []
    /// The publication's peak windows (cockpit details), for the card's "接下来" block (D466). Empty when the producer
    /// sends none; the provider keeps only the rows of this user's members.
    public var peaks: [WireCockpitPeak] = []
}
/// Presentation fanout over the native store's already-admitted rows, never a protocol reducer.
@MainActor public final class EngineDockMenuProvider: EngineStoreSink {
    public private(set) var dockContent = DockContentSnapshot(status: .loading, dockRows: [], menuRows: [], settingsRows: [], summary: nil)
    public var dockContentDidChange: (() -> Void)?
    #if MODELPLAN_U6_DRIVE
    public var verificationWillClear: ((EngineInvalidation) -> Void)?
    #endif
    private let store: EngineStore
    private var attachment: UUID?
    public init(store: EngineStore) { self.store = store; attachment = store.attach(self) }
    /// b8-owner-63 (Pulse UsageStore: a refusal or a slow pass falls back to the last good reading, marked stale; a ring
    /// is never blanked): the engine connection dropped or its child is being restarted (a busy Mac can stall it), but
    /// consent did not change. The widget keeps the readings it shows until the engine is back under the same consent
    /// floor, or the host's hold limit ends the hold. A consent, epoch or stop clear is never held. The replacement
    /// child's first floor arrives as `generationAdvanced` even when unchanged (its launch closed the delivery gate), so
    /// that one clear keeps the hold; an advanced floor (a revoke or Forget while the engine was away) ends it at once.
    public private(set) var holdsLastReading = false
    private var heldFloor: EngineConsentFloor?
    static func holdsAcross(_ reason: EngineInvalidationReason) -> Bool { reason == .connectionLost || reason == .protocolFault }
    /// Ends a hold that lasted too long; the next projection withdraws what it no longer has.
    public func releaseHold() {
        guard holdsLastReading else { return }
        holdsLastReading = false; heldFloor = nil
        dockContentDidChange?()
    }
    public func clearPrivateViews(_ invalidation: EngineInvalidation) {
        #if MODELPLAN_U6_DRIVE
        verificationWillClear?(invalidation)
        #endif
        let sameFloorRelaunch = holdsLastReading && invalidation.reason == .generationAdvanced
            && invalidation.nextFloor == heldFloor
        if sameFloorRelaunch || Self.holdsAcross(invalidation.reason), dockContent.status == .ready || holdsLastReading,
           let floor = heldFloor ?? invalidation.previous?.floor {
            holdsLastReading = true; heldFloor = floor
            dockContent = .init(status: .loading, dockRows: [], menuRows: [], settingsRows: [], summary: nil)
            dockContentDidChange?()
            return
        }
        holdsLastReading = false; heldFloor = nil
        dockContent = .init(status: .cleared, dockRows: [], menuRows: [], settingsRows: [], summary: nil)
        dockContentDidChange?()
    }
    public func apply(_ snapshot: EngineStoreSnapshot) {
        let rows = snapshot.rows?.projection
        if holdsLastReading, rows != nil {
            // The engine is back with rows. Under the same consent floor its rows simply replace the held ones; under
            // another floor the held readings are withdrawn as a privacy clear first.
            let sameFloor = snapshot.delivery?.floor == heldFloor
            holdsLastReading = false; heldFloor = nil
            if !sameFloor {
                dockContent = .init(status: .cleared, dockRows: [], menuRows: [], settingsRows: [], summary: nil)
                dockContentDidChange?()
            }
        }
        let failed: Bool
        switch snapshot.connection {
        case .stopped, .restarting: failed = true
        default: failed = snapshot.failures.contains { $0.feature == .rows }
        }
        let status: DockContentStatus
        if failed { status = .failed }
        else if let rows { status = rows.rows.isEmpty ? .empty : .ready }
        else {
            switch snapshot.connection {
            case .starting: status = .loading
            default: status = dockContent.status == .cleared ? .cleared : .loading
            }
        }
        dockContent = .init(status: status,
                            dockRows: rows?.rows.filter { $0.surfaces.contains(.dock) } ?? [],
                            menuRows: rows?.rows.filter { $0.surfaces.contains(.menu) } ?? [],
                            settingsRows: rows?.rows.filter { $0.surfaces.contains(.settings) } ?? [],
                            summary: rows?.rowsSummary,
                            forecasts: rows?.forecasts ?? [],
                            peaks: snapshot.cockpit?.details?.peaks ?? [])
        dockContentDidChange?()
    }
}
