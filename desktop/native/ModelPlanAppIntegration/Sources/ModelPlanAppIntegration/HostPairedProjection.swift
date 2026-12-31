// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanDock

/// Captures the provider pair and reset events from one accepted Store delivery.
/// It does not create a reader or promote retained facts to fresh.
@MainActor final class HostPairedProjection {
    private let store: EngineStore
    private let source: EngineDockMenuProvider
    private let provider: EngineDockContentProvider
    private let client: any EngineClient
    private var pinnedEvents: EngineRowsEventState?
    var isProjecting: Bool { pinnedEvents != nil }
    private var captured: HostRowsSnapshotFence.Capture?
    var acceptedDelivery: EngineDeliveryContext? { captured?.delivery }
    private(set) var evaluatedAt: Date?
    private(set) var generation: UInt64 = 0

    init(store: EngineStore, source: EngineDockMenuProvider,
         provider: EngineDockContentProvider, client: any EngineClient) {
        self.store = store; self.source = source; self.provider = provider; self.client = client
        provider.resetEventState = { [weak self] in
            guard let self else { return .absentFromSchema }
            return self.pinnedEvents ?? EngineRowsEventDecoder.decode(self.store.snapshot.rows)
        }
    }

    func invalidate() { generation &+= 1; captured = nil; evaluatedAt = nil }
    func isCurrent(_ token: UInt64) -> Bool {
        guard token == generation, let captured else { return false }
        return (try? HostRowsSnapshotFence.check(captured, snapshot: store.snapshot,
            projection: source.dockContent, generation: generation, isCurrent: client.isCurrent)) != nil
    }

    func make(_ context: DockContentContext) throws -> HostDeadlineDriver<DockContent>.Candidate {
        // A nested projection cannot borrow an outer pass's reset facts.
        guard pinnedEvents == nil else { throw HostVerifiedWindowError.staleSnapshot }
        let token = generation
        let first = try HostRowsSnapshotFence.capture(snapshot: store.snapshot,
            projection: source.dockContent, generation: token, isCurrent: client.isCurrent)
        pinnedEvents = first.resetEvents
        defer { pinnedEvents = nil }
        let pair = provider.makeContentAndDeadline(context)
        try HostRowsSnapshotFence.check(first, snapshot: store.snapshot,
            projection: source.dockContent, generation: generation, isCurrent: client.isCurrent)
        captured = first
        let deadline: DockContentRecomputeDeadline
        switch pair.deadline {
        case .scheduled(let date, let unknown): deadline = .scheduled(date, hasUnknownDeadline: unknown)
        case .unknown: deadline = .unknown
        case .none: deadline = .none
        }
        let proofs = pair.verifiedWindows.map { fact in
            HostVerifiedWindowFact(memberID: fact.memberID, windowID: fact.windowID,
                remainingPercent: fact.remainingPercent, resetsAt: fact.resetsAt,
                issuedAt: fact.issuedAt, until: fact.until)
        }
        let retained = pair.retainedWindows.map { fact in
            HostRetainedWindowFact(memberID: fact.memberID, windowID: fact.windowID, remainingPercent: fact.remainingPercent,
                resetsAt: fact.resetsAt, observedAt: fact.observedAt, until: fact.until)
        }
        do {
            let result = try HostVerifiedWindowAdapter.candidate(.init(content: pair.content,
                deadline: deadline, verifiedWindows: proofs, retainedWindows: retained, evaluatedAt: context.now,
                sourceToken: token, language: provider.language), sourceIsCurrent: isCurrent)
            guard isCurrent(token) else { throw HostVerifiedWindowError.staleSnapshot }
            evaluatedAt = context.now
            return result
        } catch {
            captured = nil; evaluatedAt = nil
            throw error
        }
    }
}

/// Only an admitted pair inside its evaluated clock interval can be read.
/// A late timer or clock rollback clears before synchronously requesting a new pass.
@MainActor final class HostPairedContentCache: DockContentProvider {
    private var value: DockContent?
    private var evaluatedAt: Date?
    /// Set while the content is kept across an engine restart (`hold`).
    private var heldSince: Date?
    var isCurrent: (@MainActor () -> Bool)?
    var onStale: (@MainActor () -> Void)?
    var fallbackText: (@MainActor () -> String?)?
    /// The counting preference can change while the engine is disconnected.
    var heldShowUsedPercent: (@MainActor () -> Bool)?
    func install(_ value: DockContent, evaluatedAt: Date) {
        self.value = value; self.evaluatedAt = evaluatedAt; heldSince = nil
    }
    func clear() { value = nil; evaluatedAt = nil; heldSince = nil }
    /// #2157 L4 (b8-owner-63 kept, bounded): keeps the admitted content while the engine restarts under the same consent.
    /// It is marked stale and each window lasts only until the deadline it was admitted with. False, and empty, when no
    /// window is left to show; a cleared cache is never revived.
    func hold(at now: Date) -> Bool {
        if heldSince != nil { return held(at: now) != nil }
        guard let evaluatedAt, now >= evaluatedAt, value != nil else { clear(); return false }
        heldSince = now
        return held(at: now) != nil
    }
    /// The next instant at which a held window expires.
    func nextHeldDeadline(after now: Date) -> Date? {
        guard heldSince != nil else { return nil }
        return value?.snapshot.inputs.flatMap(\.windows).compactMap { HostHeldContent.deadline($0) }.filter { $0 > now }.min()
    }
    /// The held content at `now`. An expired window is removed from the cache itself, so a later read with an earlier
    /// clock cannot bring it back; a clock behind the start of the hold withdraws everything.
    private func held(at now: Date) -> DockContent? {
        guard let value, let heldSince, now.timeIntervalSinceReferenceDate.isFinite, now >= heldSince,
              let next = HostHeldContent.make(value, now: now, showUsedPercent: heldShowUsedPercent?()) else { clear(); return nil }
        self.value = next
        return next
    }
    /// B9: whether a content is admitted now (false between a clear and the next install). No side effects: a
    /// provider that wraps this cache asks it after `makeContent`, which already dropped a stale value.
    var hasAdmittedContent: Bool { value != nil && evaluatedAt != nil }
    /// A presentation-only re-projection may retain the current card only
    /// while the same delivery and its original deadline remain valid.
    func isAdmissible(at now: Date) -> Bool {
        guard let value, let evaluatedAt else { return false }
        return valid(value, evaluatedAt: evaluatedAt, now: now)
    }
    func makeContent(_ context: DockContentContext) -> DockContent {
        admittedContent(context) ?? empty()
    }
    /// The admitted content, or nil while none is admitted (between a clear and the next install). G3-122: the menu
    /// bar title tells this gap apart from an admitted content that has no number.
    func admittedContent(_ context: DockContentContext) -> DockContent? {
        guard let value, let evaluatedAt else { return nil }
        if heldSince != nil { return held(at: context.now) }
        guard valid(value, evaluatedAt: evaluatedAt, now: context.now) else {
            clear(); onStale?()
            if let replacement = self.value, let at = self.evaluatedAt,
               valid(replacement, evaluatedAt: at, now: context.now) { return replacement }
            return nil
        }
        return value
    }
    private func valid(_ value: DockContent, evaluatedAt: Date, now: Date) -> Bool {
        guard now.timeIntervalSinceReferenceDate.isFinite,
              evaluatedAt.timeIntervalSinceReferenceDate.isFinite, now >= evaluatedAt,
              isCurrent?() == true else { return false }
        if case .some(.scheduled(let date, _)) = value.recomputeDeadline {
            return date.timeIntervalSinceReferenceDate.isFinite && now < date
        }
        return true
    }
    private func empty() -> DockContent {
        let text = fallbackText?()
        return DockContent(snapshot: .init(inputs: []), menuStatusLines: text.map { [$0] } ?? [], emptyText: text)
    }
}
