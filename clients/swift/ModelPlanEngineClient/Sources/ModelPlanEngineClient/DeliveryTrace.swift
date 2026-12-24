// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// Process-local diagnostics. The event itself cannot contain a session ID,
/// account reference, raw request ID, a payload, or free-form error text.
public struct DeliveryTraceEvent: Sendable {
    public enum Stage: String, Equatable, Sendable {
        case intent, engineReady, consentAccepted, rowsAccepted, projectionInstalled, projectionAbandoned, queryStarted, queryAccepted, pageRendered
    }
    public enum Surface: String, Hashable, Sendable { case widget, menu, settings, deck, glance }
    public enum Outcome: String, Sendable { case running, withdrawn, terminating, accepted, installed, rendered, rejected, failed, dropped }

    public let stage: Stage
    public let sessionOrdinal: UInt64?
    public let intentRevision: UInt64
    public let deliveryRevision: UInt64?
    public let rowsSequence: UInt64?
    public let surface: Surface?
    public let rowCount: Int?
    public let outcome: Outcome
    public let elapsedMilliseconds: Int64

    fileprivate var line: String {
        let session = sessionOrdinal.map(String.init) ?? "-"
        let revision = deliveryRevision.map(String.init) ?? "-"
        let sequence = rowsSequence.map(String.init) ?? "-"
        let rows = rowCount.map(String.init) ?? "-"
        return "stage=\(stage.rawValue) session=\(session) intent=\(intentRevision) revision=\(revision) sequence=\(sequence)"
            + " surface=\(surface?.rawValue ?? "-") rows=\(rows) outcome=\(outcome.rawValue) elapsedMs=\(elapsedMilliseconds)"
    }
}

/// A passive observer shared by the accepted store and the presentation hosts.
/// It neither admits values nor schedules recovery.
@MainActor public final class DeliveryTrace {
    public enum Intent: Equatable, Sendable { case running, withdrawn, terminating }

    /// The row sequence is the query trigger, even when a newer snapshot
    /// arrives before the query answers. The mark holds no reading data.
    public struct QueryMark: Equatable, Sendable {
        fileprivate let sessionOrdinal: UInt64
        fileprivate let intentRevision: UInt64
        fileprivate let deliveryRevision: UInt64
        fileprivate let rowsSequence: UInt64?
        fileprivate let rowCount: Int?
    }

    /// Why a submitted display will not be rendered: the page refused it, the call to the page failed, or the
    /// delivery queue refused or discarded it before the page took it.
    public enum Abandonment: Sendable { case rejected, failed, dropped }

    /// Attached only to a display the surface actually submits to its bridge.
    /// The delivery queue marks it installed when it admits the display. It then ends at most once: rendered by a
    /// verified acknowledgement, or abandoned. A display that was never admitted is abandoned without an installation.
    @MainActor public final class DisplayReceipt {
        private weak var trace: DeliveryTrace?
        private let mark: QueryMark
        private let surface: DeliveryTraceEvent.Surface
        private var isInstalled = false
        private var isEnded = false

        fileprivate init(trace: DeliveryTrace, mark: QueryMark, surface: DeliveryTraceEvent.Surface) {
            self.trace = trace; self.mark = mark; self.surface = surface
        }
        public func installed() {
            guard !isInstalled, !isEnded else { return }
            isInstalled = true
            trace?.record(.projectionInstalled, mark: mark, surface: surface, outcome: .installed)
        }
        public func rendered() {
            guard isInstalled, !isEnded else { return }
            isEnded = true
            trace?.record(.pageRendered, mark: mark, surface: surface, outcome: .rendered)
        }
        public func abandoned(_ reason: Abandonment) {
            guard !isEnded else { return }
            isEnded = true
            let outcome: DeliveryTraceEvent.Outcome
            switch reason {
            case .rejected: outcome = .rejected
            case .failed: outcome = .failed
            case .dropped: outcome = .dropped
            }
            trace?.record(.projectionAbandoned, mark: mark, surface: surface, outcome: outcome)
        }
    }

    private let log: DiagnosticsLog?
    private let sink: (@MainActor (DeliveryTraceEvent) -> Void)?
    private let started = ContinuousClock.now
    private var intentRevision: UInt64 = 0
    private var desired: Intent?
    private var sessionOrdinal: UInt64 = 0
    private var session: String?
    private var delivery: EngineDeliveryContext?
    private var rows: (sequence: UInt64, count: Int)?
    private var installedProjections: [DeliveryTraceEvent.Surface: QueryMark] = [:]

    public init(log: DiagnosticsLog? = .shared, sink: (@MainActor (DeliveryTraceEvent) -> Void)? = nil) {
        self.log = log; self.sink = sink
    }

    public func intent(_ intent: Intent) {
        guard desired != intent, desired != .terminating else { return }
        desired = intent
        intentRevision &+= 1
        let outcome: DeliveryTraceEvent.Outcome
        switch intent {
        case .running: outcome = .running
        case .withdrawn: outcome = .withdrawn
        case .terminating: outcome = .terminating
        }
        emit(.intent, mark: delivery.flatMap { mark(for: $0) }, outcome: outcome)
    }

    /// Called after the store accepts the event, before its synchronous fanout.
    public func observe(_ event: EngineClientEvent) {
        switch event {
        case .clearPrivateViews:
            delivery = nil; rows = nil
            installedProjections.removeAll()
        case .context(let context):
            adopt(context)
        case .connection(.ready(let context)):
            adopt(context)
            record(.engineReady, mark: mark(for: context), outcome: .accepted)
        case .consentChanged(let reply), .response(_, .consent(let reply)):
            record(.consentAccepted, mark: mark(for: reply.delivery), outcome: .accepted)
        case .rowsChanged(let reply, _), .response(_, .rows(let reply, _)):
            guard reply.delivery == delivery else { return }
            let snapshot = reply.envelope.data
            rows = (snapshot.sequence, snapshot.projection.rows.count)
            record(.rowsAccepted, mark: mark(for: reply.delivery), outcome: .accepted)
        default: break
        }
    }

    public func projectionInstalled(_ surface: DeliveryTraceEvent.Surface, delivery: EngineDeliveryContext, rowsSequence: UInt64) {
        guard rows?.sequence == rowsSequence, let mark = mark(for: delivery), installedProjections[surface] != mark else { return }
        installedProjections[surface] = mark
        record(.projectionInstalled, mark: mark, surface: surface, outcome: .installed)
    }

    public func queryStarted(for delivery: EngineDeliveryContext, surface: DeliveryTraceEvent.Surface) -> QueryMark? {
        let mark = mark(for: delivery)
        record(.queryStarted, mark: mark, surface: surface, outcome: .accepted)
        return mark
    }

    public func queryAccepted(_ mark: QueryMark?, surface: DeliveryTraceEvent.Surface) {
        record(.queryAccepted, mark: mark, surface: surface, outcome: .accepted)
    }

    public func displayReceipt(_ mark: QueryMark?, surface: DeliveryTraceEvent.Surface) -> DisplayReceipt? {
        guard let mark else { return nil }
        return DisplayReceipt(trace: self, mark: mark, surface: surface)
    }

    private func adopt(_ context: EngineDeliveryContext) {
        if session != context.sessionID {
            session = context.sessionID
            sessionOrdinal &+= 1
        }
        if delivery != context { rows = nil }
        delivery = context
    }

    private func mark(for context: EngineDeliveryContext) -> QueryMark? {
        guard context == delivery else { return nil }
        return .init(sessionOrdinal: sessionOrdinal, intentRevision: intentRevision,
                     deliveryRevision: context.revision, rowsSequence: rows?.sequence, rowCount: rows?.count)
    }

    private func record(_ stage: DeliveryTraceEvent.Stage, mark: QueryMark?,
                        surface: DeliveryTraceEvent.Surface? = nil, outcome: DeliveryTraceEvent.Outcome) {
        guard let mark, mark.sessionOrdinal == sessionOrdinal, mark.intentRevision == intentRevision,
              mark.deliveryRevision == delivery?.revision else { return }
        emit(stage, mark: mark, surface: surface, outcome: outcome)
    }

    private func emit(_ stage: DeliveryTraceEvent.Stage, mark: QueryMark?,
                      surface: DeliveryTraceEvent.Surface? = nil, outcome: DeliveryTraceEvent.Outcome) {
        let elapsed = started.duration(to: ContinuousClock.now).components
        let event = DeliveryTraceEvent(stage: stage, sessionOrdinal: mark?.sessionOrdinal,
            intentRevision: intentRevision, deliveryRevision: mark?.deliveryRevision, rowsSequence: mark?.rowsSequence,
            surface: surface, rowCount: mark?.rowCount, outcome: outcome,
            elapsedMilliseconds: elapsed.seconds * 1_000 + elapsed.attoseconds / 1_000_000_000_000_000)
        sink?(event)
        log?.info("delivery", event.line)
    }
}
