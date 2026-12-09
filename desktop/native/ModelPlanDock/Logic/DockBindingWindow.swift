// SPDX-License-Identifier: MIT
import Foundation
import CoreGraphics

/// D661: the number and the outer time dots follow the window that will stop the user first.
///
/// Reference: CodexBar Sources/.../AutomaticQuotaSelection.swift:34-82 (e3ade8128).
/// Ported from: its selection order. A window already used up wins; otherwise the window forecast to run out before its
/// own reset, the earliest run-out first; otherwise the window with the least remaining.
/// Deviations: (1) hysteresis, which none of the three reference apps has (D661a): a held window is replaced only when the
/// "runs out first" state differs or the new window has at least 10 points less left, and only after 10 minutes; a window
/// that reset or lost its reading leaves at once; a pinned window never reaches this code. (2) The forecast is the
/// producer's `runOutAt` (the same pace projection that colours the ring), not a rate computed here.
public enum DockBindingWindow {
    public static let holdSeconds: TimeInterval = 600
    public static let switchPoints: Double = 10

    public struct Candidate: Equatable, Sendable {
        public var id: String
        public var remaining: Double
        /// False for a window that may run over (D507): it is full, never used up.
        public var exhausted: Bool
        public var resetsAt: Date?
        public var runOutAt: Date?
        public init(id: String, remaining: Double, exhausted: Bool? = nil, resetsAt: Date?, runOutAt: Date?) {
            self.id = id; self.remaining = remaining; self.exhausted = exhausted ?? (remaining <= 0)
            self.resetsAt = resetsAt; self.runOutAt = runOutAt
        }
        /// A forecast run-out that is still ahead and falls before the reset (or the window has no known reset).
        public func runsOutBeforeReset(now: Date) -> Bool {
            guard let out = runOutAt, out.timeIntervalSinceReferenceDate.isFinite, out > now else { return false }
            return resetsAt.map { out < $0 } ?? true
        }
        /// 0 used up, 1 forecast to run out before its reset, 2 neither.
        public func tier(now: Date) -> Int { exhausted ? 0 : runsOutBeforeReset(now: now) ? 1 : 2 }
        public func runsOutFirst(now: Date) -> Bool { tier(now: now) < 2 }
    }

    /// The CodexBar order with no memory. Ties keep the input order.
    public static func rule(_ candidates: [Candidate], now: Date) -> Candidate? {
        candidates.enumerated().min { l, r in
            let lt = l.element.tier(now: now), rt = r.element.tier(now: now)
            if lt != rt { return lt < rt }
            switch lt {
            case 1:
                let a = l.element.runOutAt ?? .distantFuture, b = r.element.runOutAt ?? .distantFuture
                if a != b { return a < b }
            case 2:
                if l.element.remaining != r.element.remaining { return l.element.remaining < r.element.remaining }
            default: break
            }
            return l.offset < r.offset
        }?.element
    }

    /// The rule with D661a hysteresis. `memory` nil means no hysteresis (a one-shot evaluation).
    public static func select(_ candidates: [Candidate], now: Date, memory: DockWindowSelectionMemory?) -> Candidate? {
        guard let best = rule(candidates, now: now) else { memory?.clear(); return nil }
        guard let memory else { return best }
        if let held = memory.current(), let current = candidates.first(where: { $0.id == held.id }) {
            if current.id == best.id { memory.record(current.id, at: now, resetsAt: current.resetsAt); return current }
            // D661-2: the same ID with a reset date that has passed is a refilled window, not the one we held: no hold.
            if let old = held.resetsAt, old <= now, current.resetsAt != old {
                memory.record(best.id, at: now, resetsAt: best.resetsAt, force: true); return best
            }
            // D661-1: used up, forecast to run out and neither are three states; any change between them counts.
            let stateChanged = current.tier(now: now) != best.tier(now: now)
            let muchLower = best.remaining <= current.remaining - switchPoints
            let longEnough = held.since > now || now.timeIntervalSince(held.since) >= holdSeconds
            if (stateChanged || muchLower) && longEnough { memory.record(best.id, at: now, resetsAt: best.resetsAt); return best }
            memory.record(current.id, at: now, resetsAt: current.resetsAt)
            return current
        }
        memory.record(best.id, at: now, resetsAt: best.resetsAt, force: true)
        return best
    }

    /// A1 tag text (D661a): "5h" and "周"/"wk" before the number; "日"/"day" and "月"/"mo" for the other general windows.
    public static func tag(period: DockQuotaPeriod, english: Bool) -> String? {
        switch period {
        case .fiveHour: return "5h"
        case .week: return english ? "wk" : "周"
        case .day: return english ? "day" : "日"
        case .month: return english ? "mo" : "月"
        case .other: return nil
        }
    }
}

/// What one subscription showed last, so the choice does not flicker. Shared by reference between refreshes.
public final class DockWindowSelectionMemory: @unchecked Sendable {
    private let lock = NSLock()
    private var windowID: String?
    private var since = Date.distantPast
    private var resetsAt: Date?
    public init() {}
    func current() -> (id: String, since: Date, resetsAt: Date?)? {
        lock.lock(); defer { lock.unlock() }
        return windowID.map { ($0, since, resetsAt) }
    }
    /// Remembers the window and the reset date it showed. The hold clock restarts only when the window changes or `force`
    /// says the same ID is a new cycle.
    func record(_ id: String, at now: Date, resetsAt: Date?, force: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        if windowID != id || force { windowID = id; since = now }
        self.resetsAt = resetsAt
    }
    func clear() { lock.lock(); windowID = nil; lock.unlock() }
}

/// One memory per subscription key, owned by whoever builds the widget content (the content provider), so the choice holds
/// for the life of the app but never leaks between two providers that happen to use the same subscription IDs (tests).
public final class DockWindowSelectionMemories: @unchecked Sendable {
    private let lock = NSLock()
    private var memories: [String: DockWindowSelectionMemory] = [:]
    public init() {}
    public func memory(for subscriptionID: String) -> DockWindowSelectionMemory {
        lock.lock(); defer { lock.unlock() }
        if let existing = memories[subscriptionID] { return existing }
        let made = DockWindowSelectionMemory(); memories[subscriptionID] = made; return made
    }
}

/// D661a A1: where the small window tag sits. It ends left of the number and clear of the alert dot and the alias line.
public enum DockWindowTagGeometry {
    /// Tag point size by station diameter: 8.5 u (u = d / 52) with a 6.5 pt floor, i.e. S 6.5, M 7.2, L 8.5.
    public static func pointSize(diameter: CGFloat) -> CGFloat { max(6.5, 8.5 * diameter / 52) }
    /// The tag's rectangle: it ends `gap` left of the number and shares the number's centre line, so the baselines agree.
    /// Nil when it would touch the alert dot or the alias line. The tag may reach past the readout box on the left; the box
    /// is a text frame, not a hit area.
    public static func rect(readout: CGRect, numberAdvance: CGFloat, tagAdvance: CGFloat, tagHeight: CGFloat, gap: CGFloat,
                            avoiding others: [CGRect]) -> CGRect? {
        guard readout.width > 0, readout.height > 0, numberAdvance.isFinite, tagAdvance.isFinite, tagAdvance > 0,
              tagHeight.isFinite, tagHeight > 0 else { return nil }
        let width = ceil(tagAdvance) + 1
        let frame = CGRect(x: readout.midX - numberAdvance / 2 - gap - width, y: readout.midY - tagHeight / 2, width: width, height: tagHeight)
        return others.contains(where: { $0.intersects(frame) }) ? nil : frame
    }
}
