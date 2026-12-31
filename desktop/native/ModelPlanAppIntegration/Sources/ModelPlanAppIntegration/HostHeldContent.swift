// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock

/// #2157 L4: the admitted content as it may be shown while the engine restarts under the same consent. It proves no
/// currency: every reading is stale, each window ends at the deadline it was admitted with, and data that carries no
/// window deadline (card rows, reset counts, forecasts, actions) is dropped.
enum HostHeldContent {
    static func deadline(_ window: DockQuotaWindowInput) -> Date? {
        switch window.validity {
        case .verifiedCurrent(let until): return until
        case .retained(_, let until): return until
        case .inheritAggregate, .unavailable: return nil
        }
    }

    /// One input under the held rule, and the ids of the windows that still have a number.
    static func bounded(_ source: DockInstrumentInput, now: Date) -> (input: DockInstrumentInput, live: Set<String>) {
        var input = source, live: Set<String> = []
        if input.dataState == .fresh { input.dataState = .stale }
        input.working = nil
        for index in input.windows.indices {
            let window = input.windows[index]
            if input.dataState == .stale, window.remainingPercent != nil,
               let until = deadline(window), now < until, window.resetsAt.map({ now < $0 }) ?? true {
                live.insert(window.id)
                continue
            }
            input.windows[index].remainingPercent = nil
            input.windows[index].resetsAt = nil
            input.windows[index].validity = .unavailable
        }
        return (input, live)
    }

    /// Nil when no window is left to show.
    static func make(_ content: DockContent, now: Date, showUsedPercent: Bool? = nil) -> DockContent? {
        let original = content.snapshot
        var live: [String: Set<String>] = [:]
        let inputs = original.inputs.map { source -> DockInstrumentInput in
            var next = bounded(source, now: now)
            next.input.showUsedPercent = showUsedPercent ?? source.showUsedPercent
            if !next.live.isEmpty { live[source.id, default: []].formUnion(next.live) }
            return next.input
        }
        guard !live.isEmpty else { return nil }
        var rows = original.presentationRows
        for input in inputs {
            guard let row = rows[input.id] else { continue }
            let shown = live[input.id] ?? []
            var next = DockContentRow(input: input, reason: row.reason, nextStep: row.nextStep,
                originalObservedAt: row.originalObservedAt, plan: row.plan, sourceName: row.sourceName,
                resetTimes: row.resetTimes.filter { shown.contains($0.key) && $0.value > now },
                windowDescriptions: row.windowDescriptions.filter { shown.contains($0.key) },
                additionalRows: row.additionalRows.filter { $0.kind == .notice && $0.id.hasPrefix("reset-event:") },
                links: row.links,
                windowObservations: row.windowObservations.map { $0.filter { shown.contains($0.key) } },
                cardReadingState: shown.isEmpty ? .error : (row.cardReadingState == .errorLastGood ? .errorLastGood : .stale),
                fullWindowIDs: row.fullWindowIDs.intersection(shown))
            next.expiryTimes = row.expiryTimes.filter { shown.contains($0.key) && $0.value > now }
            next.failureCause = row.failureCause
            next.cardFailure = row.cardFailure
            next.officialResets = row.officialResets
            // Published peaks are public and carry their own times (#3143).
            next.peaks = row.peaks
            next.hasPeakRules = row.hasPeakRules
            // How an account is paid and whether a window may run over are not currency claims: both stay.
            next.payAsYouGo = row.payAsYouGo
            next.mayRunOverWindowIDs = row.mayRunOverWindowIDs.intersection(shown)
            rows[input.id] = next
        }
        let snapshot = CommunityDockSnapshot(inputs: inputs, subscriptions: original.subscriptions,
            presentationRows: rows, unavailableReason: original.unavailableReason,
            readerDiagnostics: original.readerDiagnostics, emptyDiagnostic: original.emptyDiagnostic)
        let failures = Set(original.subscriptions.filter { $0.cause != nil }.map(\.id))
        let lines = inputs.map { input -> String in
            let reading = try? DockInstrumentProjection.evaluate(input, now: now)
            let step = failures.contains(input.id) ? rows[input.id]?.nextStep : nil
            let number = EngineMenuBarTitle.menuReadout(reading, input: input)
            return [reading?.alias ?? reading?.name ?? input.name, number, rows[input.id]?.reason, step]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }
        let signals = content.signals.map { original -> DockSubscriptionSignal in
            var signal = original
            signal.dataState = live[original.id] == nil ? .unavailable : .stale
            return signal
        }
        return .init(snapshot: snapshot, menuStatusLines: lines, emptyText: content.emptyText,
                     signals: signals, recomputeDeadline: content.recomputeDeadline)
    }
}
