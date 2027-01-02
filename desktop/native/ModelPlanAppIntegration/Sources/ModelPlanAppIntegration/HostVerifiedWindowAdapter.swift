// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

/// A value-only copy of a proof from one accepted Provider projection.
struct HostVerifiedWindowFact: Equatable, Sendable {
    let memberID: String
    let windowID: String
    let remainingPercent: Double
    let resetsAt: Date?
    let issuedAt: Date
    let until: Date
}

/// A value-only copy of a kept (retained) reading from the same accepted Provider projection (WP-15, DOCK-3.2-50).
/// It never proves currency: it is shown only for a stale, stable member and only before `until`.
struct HostRetainedWindowFact: Equatable, Sendable {
    let memberID: String
    let windowID: String
    let remainingPercent: Double
    let resetsAt: Date?
    let observedAt: Date
    let until: Date
}

/// One synchronous accepted Provider result, captured with the Host generation and evaluation time.
struct HostVerifiedContentFacts: Sendable {
    let content: DockContent
    let deadline: DockContentRecomputeDeadline?
    let verifiedWindows: [HostVerifiedWindowFact]
    var retainedWindows: [HostRetainedWindowFact] = []
    let evaluatedAt: Date
    let sourceToken: UInt64
    var language: String = "en"
}

enum HostVerifiedWindowError: Error, Equatable {
    case staleSnapshot, invalidProof, duplicateIdentity, unmatchedIdentity, inadmissibleSource
}

/// M2 consumes proofs; only the Provider can issue them. Never creates membership,
/// invents an unknown deadline or upgrades an aggregate stale source to fresh.
@MainActor enum HostVerifiedWindowAdapter {
    private struct Key: Hashable { let member: String, window: String }

    static func apply(_ content: DockContent, proofs: [HostVerifiedWindowFact], retained: [HostRetainedWindowFact] = [], now: Date,
                      sourceToken: UInt64, language: String = "en", sourceIsCurrent: @MainActor (UInt64) -> Bool) throws -> DockContent {
        guard sourceIsCurrent(sourceToken) else { throw HostVerifiedWindowError.staleSnapshot }
        guard now.timeIntervalSinceReferenceDate.isFinite else { throw HostVerifiedWindowError.invalidProof }
        let original = content.snapshot
        guard Set(original.inputs.map(\.id)).count == original.inputs.count,
              Set(original.subscriptions.map(\.id)).count == original.subscriptions.count else {
            throw HostVerifiedWindowError.duplicateIdentity
        }
        var facts: [Key: HostVerifiedWindowFact] = [:]
        for proof in proofs {
            guard !proof.memberID.isEmpty, !proof.windowID.isEmpty,
                  proof.remainingPercent.isFinite, (0...100).contains(proof.remainingPercent),
                  proof.issuedAt.timeIntervalSinceReferenceDate.isFinite, proof.issuedAt == now,
                  proof.until.timeIntervalSinceReferenceDate.isFinite, proof.until > proof.issuedAt,
                  proof.resetsAt.map({ $0.timeIntervalSinceReferenceDate.isFinite }) ?? true else {
                throw HostVerifiedWindowError.invalidProof
            }
            let key = Key(member: proof.memberID, window: proof.windowID)
            guard facts.updateValue(proof, forKey: key) == nil else { throw HostVerifiedWindowError.duplicateIdentity }
        }
        var pending = Set(facts.keys)
        var kept: [Key: HostRetainedWindowFact] = [:]
        for fact in retained {
            guard !fact.memberID.isEmpty, !fact.windowID.isEmpty,
                  fact.remainingPercent.isFinite, (0...100).contains(fact.remainingPercent),
                  fact.observedAt.timeIntervalSinceReferenceDate.isFinite, fact.until.timeIntervalSinceReferenceDate.isFinite,
                  fact.observedAt < fact.until, fact.resetsAt.map({ $0.timeIntervalSinceReferenceDate.isFinite }) ?? true else {
                throw HostVerifiedWindowError.invalidProof
            }
            let key = Key(member: fact.memberID, window: fact.windowID)
            guard facts[key] == nil, kept.updateValue(fact, forKey: key) == nil else { throw HostVerifiedWindowError.duplicateIdentity }
        }
        var keptIDsByMember: [String: Set<String>] = [:]
        let subscriptions = Dictionary(uniqueKeysWithValues: original.subscriptions.map { ($0.id, $0) })
        var inputs: [DockInstrumentInput] = []
        for var input in original.inputs {
            guard Set(input.windows.map(\.id)).count == input.windows.count else { throw HostVerifiedWindowError.duplicateIdentity }
            let memberFacts = facts.filter { $0.key.member == input.id }
            let subscription = subscriptions[input.id]
            if !memberFacts.isEmpty {
                guard let subscription, !subscription.isUnstable,
                      subscription.source == .fresh || subscription.source == .stale,
                      input.dataState != .loading else { throw HostVerifiedWindowError.inadmissibleSource }
            }
            if subscription?.source == .stale { input.dataState = .stale }
            if subscription == nil || subscription?.source == .denied || subscription?.source == .readerDisabled || subscription?.source == .unavailable {
                input.dataState = .unavailable
            }
            for index in input.windows.indices {
                let key = Key(member: input.id, window: input.windows[index].id)
                guard let proof = facts[key] else {
                    // DOCK-3.2-50: a kept reading of this same stale, stable member stays until its window resets. It is
                    // not proof of currency: the input stays stale, so it never alerts or lights a notice.
                    if let fact = kept[key], let subscription, !subscription.isUnstable, subscription.source == .stale,
                       input.dataState == .stale, fact.observedAt <= now, now < fact.until,
                       input.windows[index].remainingPercent == fact.remainingPercent {
                        input.windows[index].resetsAt = fact.resetsAt
                        input.windows[index].validity = .retained(observedAt: fact.observedAt, until: fact.until)
                        keptIDsByMember[input.id, default: []].insert(fact.windowID)
                        continue
                    }
                    // A raw window value is not proof, even when its aggregate row says fresh.
                    input.windows[index].remainingPercent = nil; input.windows[index].resetsAt = nil
                    input.windows[index].validity = .unavailable
                    continue
                }
                pending.remove(key)
                // Never render a proof after its own deadline, even if a timer is late.
                guard now < proof.until else {
                    input.windows[index].remainingPercent = nil; input.windows[index].resetsAt = nil
                    input.windows[index].validity = .unavailable
                    continue
                }
                if let existing = input.windows[index].remainingPercent, existing != proof.remainingPercent {
                    throw HostVerifiedWindowError.invalidProof
                }
                if let existing = input.windows[index].resetsAt, existing != proof.resetsAt {
                    throw HostVerifiedWindowError.invalidProof
                }
                input.windows[index].remainingPercent = proof.remainingPercent
                input.windows[index].resetsAt = proof.resetsAt
                input.windows[index].validity = .verifiedCurrent(until: proof.until)
            }
            let hasCurrentWindow = input.windows.contains { window in
                guard case .verifiedCurrent(let until) = window.validity else { return false }
                return now < until && window.remainingPercent != nil
            }
            if input.dataState == .fresh && !input.windows.isEmpty && !hasCurrentWindow {
                input.dataState = .unavailable
            }
            inputs.append(input)
        }
        guard pending.isEmpty else { throw HostVerifiedWindowError.unmatchedIdentity }
        var rows = original.presentationRows
        for input in inputs {
            guard let row = rows[input.id] else { continue }
            let provenIDs = Set(input.windows.compactMap { window -> String? in
                guard case .verifiedCurrent(let until) = window.validity, now < until,
                      window.remainingPercent != nil else { return nil }
                return window.id
            })
            let keptIDs = keptIDsByMember[input.id] ?? []
            let shownIDs = provenIDs.union(keptIDs)
            let safeResetTimes = row.resetTimes.filter { shownIDs.contains($0.key) && $0.value > now }
            let subscription = subscriptions[input.id]
            let admitted = subscription.map {
                !$0.isUnstable && ($0.source == .fresh || $0.source == .stale)
            } ?? false
            // A failed read leaves the account without a reading, not without the date of its last good one (#4291).
            let failedAfterRead = subscription.map { !$0.isUnstable && $0.source == .unavailable } == true
                && row.failureCause.map { $0.code != "ok" } == true
            let unproved = input.dataState == .unavailable && subscription?.source == .fresh
            let reason = unproved ? "" : row.reason
            let nextStep = unproved ? "" : row.nextStep
            rows[input.id] = .init(input: input, reason: reason, nextStep: nextStep,
                originalObservedAt: admitted || failedAfterRead ? row.originalObservedAt : nil,
                plan: admitted ? row.plan : "", sourceName: admitted ? row.sourceName : "",
                resetTimes: safeResetTimes,
                windowDescriptions: row.windowDescriptions.filter { shownIDs.contains($0.key) },
                // Public reset notices are independently admitted by the Provider;
                // missing private quota proof must not erase that public status.
                additionalRows: admitted ? row.additionalRows : row.additionalRows.filter { $0.kind == .notice && $0.id.hasPrefix("reset-event:") },
                resetCountExpiry: admitted ? row.resetCountExpiry : nil,
                links: row.links,
                windowObservations: row.windowObservations.map { observations in
                    admitted ? observations.filter { shownIDs.contains($0.key) || $0.value.verifiedRetained } : [:]
                },
                cardReadingState: unproved ? .error : (admitted || row.cardReadingState == .loading ? row.cardReadingState : .error),
                // A forecast is about a current reading only.
                runOutTimes: row.runOutTimes.filter { provenIDs.contains($0.key) },
                fullWindowIDs: row.fullWindowIDs.intersection(provenIDs))
            rows[input.id]?.monthlyCreditsUntil = admitted ? row.monthlyCreditsUntil : nil
            rows[input.id]?.resetNoticeUntil = row.resetNoticeUntil
            // A finished line is indivisible. Reject the whole card if any value in it has
            // lost its proof. Matching the member alone would allow a previous account's text.
            // A missing timestamp can still have an engine explanation without a figure.
            let spendOnly = row.surfaceCard.map { row.admitsSpendOnly && subscriptionIsSpendOnly(subscription, $0) } ?? false
            let wrongSpend = row.surfaceCard?.hasSpend == true && subscription?.payAsYouGo != true
            if wrongSpend, let subscription, !subscription.isUnstable, subscription.source != .denied {
                rows[input.id]?.spendUnavailable = true
            }
            if let card = row.surfaceCard, !wrongSpend,
               (admitted && !unproved || !card.hasFigures || spendOnly),
               card.matches(input, now: now, preview: false, missing: row.missingWindowDeadlines) {
                rows[input.id]?.surfaceCard = card
                rows[input.id]?.missingWindowDeadlines = row.missingWindowDeadlines
                rows[input.id]?.actionLabel = row.actionLabel
                let line = card.menuText(for: input, now: now)
                rows[input.id]?.admittedMenuLine = language == "en" ? line.en : line.zh
                if let main = card.mainWindowId, shownIDs.contains(main) {
                    rows[input.id]?.heldMenuLine = language == "en" ? card.heldMenuLine.en : card.heldMenuLine.zh
                    rows[input.id]?.heldUsedMenuLine = language == "en" ? card.heldUsedMenuLine.en : card.heldUsedMenuLine.zh
                    rows[input.id]?.heldMenuWindowID = main
                }
                // The preview may change a number, but cannot introduce a window that this
                // same subscription's live answer did not prove.
                if admitted, !unproved, let preview = row.previewCard, !preview.hasSpend || subscription?.payAsYouGo == true,
                   preview.matches(input, now: now, preview: true, missing: row.missingWindowDeadlines) {
                    rows[input.id]?.previewCard = preview
                }
            }
            if let subscription, !subscription.isUnstable,
               subscription.source == .unavailable || admitted {
                rows[input.id]?.cardFailure = row.cardFailure
                rows[input.id]?.failureCause = row.failureCause
            }
            rows[input.id]?.expiryTimes = row.expiryTimes.filter { shownIDs.contains($0.key) && $0.value > now }
            // b8-owner-65: an announced official reset is public, like the reset notice above: kept without quota proof.
            rows[input.id]?.officialResets = row.officialResets
            // #3143: so are the published peak windows and whether the plan has peak rules.
            rows[input.id]?.peaks = row.peaks
            rows[input.id]?.hasPeakRules = row.hasPeakRules
            // #2088 / #2392: the facts the widget and its card read from the row. A forecast and a refill are about a
            // current reading only; the may-run-over mark holds for a kept reading too.
            rows[input.id]?.mayRunOverWindowIDs = row.mayRunOverWindowIDs.intersection(shownIDs)
            rows[input.id]?.lastingWindowIDs = row.lastingWindowIDs.intersection(provenIDs)
            rows[input.id]?.widgetRefill = row.widgetRefill.flatMap { provenIDs.contains($0.windowID) ? $0 : nil }
            rows[input.id]?.payAsYouGo = admitted && row.payAsYouGo
            rows[input.id]?.walletObservedAt = admitted ? row.walletObservedAt : nil
            rows[input.id]?.paidToday = admitted ? row.paidToday : nil
            rows[input.id]?.paidWeek = admitted ? row.paidWeek : nil
        }
        let snapshot = CommunityDockSnapshot(inputs: inputs, subscriptions: original.subscriptions,
            presentationRows: rows, unavailableReason: original.unavailableReason,
            readerDiagnostics: original.readerDiagnostics, emptyDiagnostic: original.emptyDiagnostic)
        guard sourceIsCurrent(sourceToken) else { throw HostVerifiedWindowError.staleSnapshot }
        let states = Dictionary(uniqueKeysWithValues: inputs.map { ($0.id, $0.dataState) })
        let provenMembers = Set(inputs.filter { input in
            input.windows.contains { window in
                guard case .verifiedCurrent(let until) = window.validity else { return false }
                return now < until && window.remainingPercent != nil
            }
        }.map(\.id))
        let signals = content.signals.compactMap { original -> DockSubscriptionSignal? in
            guard let state = states[original.id] else { return nil }
            var signal = original; signal.dataState = provenMembers.contains(original.id) ? state : .unavailable; return signal
        }
        let lines = inputs.compactMap { rows[$0.id]?.admittedMenuLine }
        return .init(snapshot: snapshot, menuStatusLines: lines.isEmpty ? (content.emptyText.map { [$0] } ?? []) : lines,
                     emptyText: content.emptyText, signals: signals, recomputeDeadline: content.recomputeDeadline)
    }
    /// `content`, `deadline` and `proofs` must be mapped synchronously from the
    /// same accepted Provider pair; no later side-channel read is admissible.
    static func candidate(_ facts: HostVerifiedContentFacts,
                          sourceIsCurrent: @MainActor (UInt64) -> Bool) throws -> HostDeadlineDriver<DockContent>.Candidate {
        let content = facts.content, deadline = facts.deadline, proofs = facts.verifiedWindows
        let now = facts.evaluatedAt, sourceToken = facts.sourceToken
        let checked = try apply(content, proofs: proofs, retained: facts.retainedWindows, now: now, sourceToken: sourceToken, language: facts.language, sourceIsCurrent: sourceIsCurrent)
        let active = proofs.filter { now < $0.until }
        let bounded: DockContentRecomputeDeadline?
        switch deadline {
        case .some(.scheduled(let date, let unknown)):
            guard date.timeIntervalSinceReferenceDate.isFinite, now < date else { throw HostVerifiedWindowError.invalidProof }
            let earliestProof = active.map(\.until).min()
            bounded = .scheduled(earliestProof.map { min($0, date) } ?? date, hasUnknownDeadline: unknown)
        case .some(.unknown), .some(.none), .none:
            // A current proof has a known future boundary and cannot be paired with no timer fact.
            guard active.isEmpty else { throw HostVerifiedWindowError.invalidProof }
            bounded = deadline
        }
        guard sourceIsCurrent(sourceToken) else { throw HostVerifiedWindowError.staleSnapshot }
        let bound = DockContent(snapshot: checked.snapshot, menuStatusLines: checked.menuStatusLines,
            emptyText: checked.emptyText, signals: checked.signals, recomputeDeadline: bounded)
        return .init(value: bound, sourceToken: sourceToken, deadline: bounded)
    }

}

private func subscriptionIsSpendOnly(_ subscription: SettingsSubscription?, _ card: WireSurfaceCard) -> Bool {
    guard let subscription, !subscription.isUnstable, subscription.source == .unavailable, subscription.payAsYouGo,
          card.readingState == "ok", card.windows.isEmpty, card.mainWindowId == nil, card.reserve == nil,
          card.hoverReserve == nil, card.walletMenu == nil, card.balance.en.isEmpty, card.balance.zh.isEmpty,
          card.legendQuota.en.isEmpty, card.legendQuota.zh.isEmpty, card.legendTime.en.isEmpty, card.legendTime.zh.isEmpty else { return false }
    return !card.today.en.isEmpty || !card.sevenDays.en.isEmpty
}

extension WireSurfaceCard {
    /// The engine supplies both counts for the starting balance. Only the matching ring can use them.
    func menuText(for input: DockInstrumentInput, now: Date) -> RowsText {
        if let wallet = walletMenu, let balance = input.balanceReadout,
           balance == self.balance.en, balance == self.balance.zh,
           input.startingBalanceText == wallet.startingBalance,
           let ring = input.windows.first(where: { $0.id == DockInstrumentProjection.apiBalanceWindowID }),
           DockInstrumentProjection.admittedRemaining(ring, in: input, now: now) == Double(wallet.percent) {
            return input.showUsedPercent ? wallet.used : wallet.remaining
        }
        return input.showUsedPercent ? usedMenuLine : menuLine
    }

    var hasSpend: Bool {
        !today.en.isEmpty || !today.zh.isEmpty || !sevenDays.en.isEmpty || !sevenDays.zh.isEmpty
    }

    /// A local presentation locator can identify an explanation, but cannot prove a quota, balance or spend.
    var hasFigures: Bool {
        !windows.isEmpty || mainWindowId != nil || hoverReserve != nil || reserve != nil ||
            hasSpend || walletMenu != nil || [balance, legendQuota, legendTime].contains { !$0.en.isEmpty || !$0.zh.isEmpty }
    }

    /// A preview can advance an admitted window, never supply a new one. The live answer must also match its value.
    func matches(_ input: DockInstrumentInput, now: Date, preview: Bool, missing: [String: Date] = [:]) -> Bool {
        let ids = Set(windows.compactMap(\.windowId))
        guard ids.count == windows.count, mainWindowId.map(ids.contains) ?? true else { return false }
        return windows.allSatisfy { window in
            guard let hover = window.hover, let fact = input.windows.first(where: { $0.id == window.windowId }) else { return false }
            if window.remainingFraction == nil {
                return missing[fact.id].map { now < $0 } == true && fact.id != mainWindowId && fact.remainingPercent == nil &&
                    window.bar == nil && hover.value.en == "--" && hover.value.zh == "--" &&
                    hover.detail.en.isEmpty && hover.detail.zh.isEmpty
            }
            guard let fraction = window.remainingFraction, (0...1).contains(fraction),
                  let value = DockInstrumentProjection.admittedRemaining(fact, in: input, now: now) else { return false }
            if preview { return true }
            if window.detailOnly == true, let count = fact.mcpRemaining {
                guard hover.value.en == String(count), hover.value.zh == String(count) else { return false }
            }
            return fraction == value / 100
        }
    }
}
