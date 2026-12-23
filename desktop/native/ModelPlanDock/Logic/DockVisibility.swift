// SPDX-License-Identifier: MIT
import Foundation
import CoreGraphics

/// Durations are elapsed seconds; the adapter supplies a sleep-aware monotonic clock.
public struct DockVisibilityPolicy: Equatable, Sendable {
    public var revealDwell: TimeInterval = 0.150
    public var leaveGrace: TimeInterval = 0.500
    public var staleLockRecovery: TimeInterval = 2.000
    public var arrivalGuard: TimeInterval = 0.300
    public var sampleInterval: TimeInterval = 0.150
    public var idleSampleInterval: TimeInterval = 1
    public var insideSlack: CGFloat = 12
    public var wakeDepth: CGFloat = 20
    /// A pointer back in the strip or widget within this time of a collapse reverses it with no new dwell (D26 section 14).
    public var reverseWindow: TimeInterval = 0
    /// Pointer samples per reverse window. The ordinary 150 ms sample is longer than the 120 ms window, and only the
    /// painted strip has a tracking area, so without these a return through the rest of the wake zone is never seen.
    static let reverseSamples = 4
    fileprivate var guardsCollapseAfterReveal = false
    public static let widget: DockVisibilityPolicy = {
        var policy = DockVisibilityPolicy()
        policy.revealDwell = DockWidgetSpec.wakeDwell
        policy.leaveGrace = DockWidgetSpec.leaveGrace
        policy.arrivalGuard = DockWidgetSpec.arrivalGuard
        policy.insideSlack = DockWidgetSpec.slackPt
        policy.wakeDepth = DockWidgetSpec.wakeDepthPt
        policy.reverseWindow = DockWidgetSpec.collapseDuration
        policy.guardsCollapseAfterReveal = true
        return policy
    }()
    public init() {}
    fileprivate var valid: Bool {
        [revealDwell, leaveGrace, staleLockRecovery, arrivalGuard, sampleInterval, idleSampleInterval].allSatisfy { $0.isFinite && $0 >= 0 }
            && reverseWindow.isFinite && reverseWindow >= 0 && staleLockRecovery >= leaveGrace && insideSlack.isFinite && insideSlack >= 0 && wakeDepth.isFinite && wakeDepth >= 0
    }
}
public struct DockRecordedLocks: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let drag = Self(rawValue: 1), menu = Self(rawValue: 2), keyboard = Self(rawValue: 4)
}
public enum DockPointerRegion: Equatable, Sendable { case unknown, outside, inside, wake }
public struct DockPresence: Sendable {
    public var enabled = true, autoHide = true, allowedOverFullscreen = true, outerEdge = true, lifecycleActive = true
    public var pointer: DockPointerRegion = .unknown
    public var recordedLocks: DockRecordedLocks = []
    public var mouseButtonDown = false, menuActuallyOpen = false, ignitionHeld = false, cardFocused = false, locating = false
    /// The Glance or the Deck is open: the widget does not collapse meanwhile (D26 section 14).
    public var otherSurfaceOpen = false
    public init() {}
    fileprivate var protected: Bool { mouseButtonDown || menuActuallyOpen || ignitionHeld || cardFocused || locating || otherSurfaceOpen }
}
public enum DockSurfaceState: Equatable, Sendable {
    public enum Suppression: Equatable, Sendable { case userHidden, fullscreen, sharedEdge, lifecycle }
    case suppressed(Suppression), sliver, expanded
}
public enum DockVisibilityIntent: Equatable, Sendable { case sample, reveal, lifecycleCancel }
public struct DockVisibilityChange: Sendable {
    public let state: DockSurfaceState
    public let didReveal: Bool, didCollapse: Bool, forcedHide: Bool
    public let clearRecordedLocks: DockRecordedLocks
    public let nextDeadline: TimeInterval?
    public let generation: UInt
}

/// Returns deadlines/effects, owns no timer, pointer monitor, window or process.
public struct DockVisibilityState: Sendable {
    public private(set) var surface: DockSurfaceState = .sliver
    public private(set) var generation: UInt = 0
    private var outsideSince: TimeInterval?, dwellSince: TimeInterval?, revealedAt: TimeInterval?, lastTime: TimeInterval?
    private var collapsedAt: TimeInterval?
    public let policy: DockVisibilityPolicy
    public init(policy: DockVisibilityPolicy = .init()) { self.policy = policy }
    public func acceptsPress(at now: TimeInterval, keyboardOrAccessibility: Bool = false) -> Bool {
        guard surface == .expanded, now.isFinite, lastTime.map({now >= $0}) ?? true else { return false }
        return keyboardOrAccessibility || (revealedAt.map { now >= $0 + policy.arrivalGuard } ?? true)
    }
    /// The next sample while a collapse can still be reversed; `dwell` unchanged once it cannot.
    private func reverseSampleDeadline(after now: TimeInterval, dwell: TimeInterval?) -> TimeInterval? {
        guard let collapsedAt, policy.reverseWindow > 0, now < collapsedAt + policy.reverseWindow else { return dwell }
        let next = min(collapsedAt + policy.reverseWindow, now + policy.reverseWindow / Double(DockVisibilityPolicy.reverseSamples))
        return dwell.map { min($0, next) } ?? next
    }
    public mutating func step(_ input: DockPresence, at now: TimeInterval, intent: DockVisibilityIntent = .sample, expectedGeneration: UInt? = nil) throws -> DockVisibilityChange {
        if let expectedGeneration, expectedGeneration != generation { throw DockLogicError.staleGeneration }
        guard policy.valid, now.isFinite, lastTime.map({now >= $0}) ?? true else { throw DockLogicError.invalidTime }
        lastTime = now
        let previous = surface
        var deadline: TimeInterval?, forced = false
        var clear: DockRecordedLocks = []
        func suppression() -> DockSurfaceState.Suppression? {
            if !input.lifecycleActive { return .lifecycle }; if !input.enabled { return .userHidden }
            if !input.allowedOverFullscreen { return .fullscreen }; if !input.outerEdge { return .sharedEdge }; return nil
        }
        if intent == .lifecycleCancel {
            generation &+= 1
            if let reason = suppression() { surface = .suppressed(reason) }
            else { surface = input.autoHide ? .sliver : .expanded }
            outsideSince = nil; dwellSince = nil; collapsedAt = nil; revealedAt = surface == .expanded ? now:nil; clear = input.recordedLocks
        } else if let reason = suppression() {
            surface = .suppressed(reason); outsideSince = nil; dwellSince = nil; revealedAt = nil; collapsedAt = nil
            if previous != surface { generation &+= 1 }; clear = input.recordedLocks
        } else if !input.autoHide || intent == .reveal {
            surface = .expanded; outsideSince = nil; dwellSince = nil; collapsedAt = nil
            if previous != .expanded { revealedAt = now }
        } else {
            if case .suppressed = surface { surface = .sliver }
            if surface == .sliver {
                outsideSince = nil
                let reversing = collapsedAt.map { now < $0 + policy.reverseWindow } ?? false
                if !reversing { collapsedAt = nil }
                if reversing && (input.pointer == .wake || input.pointer == .inside) {
                    surface = .expanded; revealedAt = now; dwellSince = nil; collapsedAt = nil
                } else if input.pointer == .wake {
                    if dwellSince == nil { dwellSince = now }
                    if now >= dwellSince! + policy.revealDwell { surface = .expanded; revealedAt = now; dwellSince = nil }
                    else { deadline = dwellSince! + policy.revealDwell }
                } else { dwellSince = nil }
                if surface == .sliver, reversing { deadline = reverseSampleDeadline(after: now, dwell: deadline) }
            } else if input.pointer == .inside || input.pointer == .wake || input.pointer == .unknown || input.cardFocused {
                // A focused card starts a fresh leave grace only after focus is lost.
                outsideSince = nil; dwellSince = nil
            } else {
                if outsideSince == nil { outsideSince = now }
                if !input.protected {
                    let duration = input.recordedLocks.isEmpty ? policy.leaveGrace : policy.staleLockRecovery
                    // D26 section 14: no collapse within the arrival guard of the reveal, whatever else is due.
                    let leaveDue = outsideSince! + duration
                    let arrivalDue = policy.guardsCollapseAfterReveal ? revealedAt.map { $0 + policy.arrivalGuard } : nil
                    let due = max(leaveDue, arrivalDue ?? leaveDue)
                    if now >= due {
                        forced = !input.recordedLocks.isEmpty; clear = input.recordedLocks
                        surface = .sliver; outsideSince = nil; dwellSince = nil; collapsedAt = now
                        deadline = reverseSampleDeadline(after: now, dwell: nil)
                    } else { deadline = due }
                }
            }
        }
        return DockVisibilityChange(state: surface, didReveal: surface == .expanded && previous != .expanded,
                                    didCollapse: previous == .expanded && surface != .expanded, forcedHide: forced,
                                    clearRecordedLocks: clear, nextDeadline: deadline, generation: generation)
    }
}

public enum DockEdge: CaseIterable, Equatable, Sendable {
    case left, right, top, bottom
    /// Top and bottom run along x; left and right run along y.
    public var isHorizontal: Bool { self == .top || self == .bottom }
    /// DOCK-3.6-13: Option-Left/Right on the bottom and top edges, Option-Up/Down on the sides.
    public func optionArrowDelta(keyCode: UInt16) -> Int? {
        let keys: [UInt16] = isHorizontal ? [123, 124] : [126, 125]
        return keys.firstIndex(of: keyCode).map { $0 == 0 ? -1 : 1 }
    }
}
/// Hover-retention geometry only, supplied by the eventual view.
/// Slack/corridor rectangles MUST NOT be reused as native click-catching regions (B05b proves those separately).
public struct DockPresenceArea: Sendable {
    public var painted: [CGRect], wake: CGRect, card: CGRect?, display: CGRect, edge: DockEdge, outerEdge: Bool
    public init(painted: [CGRect], wake: CGRect, card: CGRect?, display: CGRect, edge: DockEdge, outerEdge: Bool = true) {
        self.painted = painted; self.wake = wake; self.card = card; self.display = display; self.edge = edge; self.outerEdge = outerEdge
    }
    private func contains(_ rect: CGRect, _ point: CGPoint) -> Bool {
        !rect.isNull && !rect.isEmpty && point.x >= rect.minX && point.x <= rect.maxX && point.y >= rect.minY && point.y <= rect.maxY
    }
    public func region(at point: CGPoint, policy: DockVisibilityPolicy = .init()) -> DockPointerRegion {
        guard policy.valid, point.x.isFinite, point.y.isFinite else { return .unknown }
        if outerEdge && contains(wake, point) { return .wake }
        let slack = policy.insideSlack
        if painted.contains(where: { contains($0.insetBy(dx: -slack, dy: -slack), point) }) { return .inside }
        if let card, !card.isNull, !card.isEmpty {
            var corridor = card.insetBy(dx: -slack, dy: -slack)
            switch edge {
            case .left: corridor = CGRect(x: display.minX-slack, y: corridor.minY, width: max(0,corridor.maxX-display.minX+slack), height: corridor.height)
            case .right: corridor = CGRect(x: corridor.minX, y: corridor.minY, width: max(0,display.maxX+slack-corridor.minX), height: corridor.height)
            case .bottom: corridor = CGRect(x: corridor.minX, y: display.minY-slack, width: corridor.width, height: max(0,corridor.maxY-display.minY+slack))
            case .top: corridor = CGRect(x: corridor.minX, y: corridor.minY, width: corridor.width, height: max(0,display.maxY+slack-corridor.minY))
            }
            if contains(corridor, point) { return .inside }
        }
        return .outside
    }
}
