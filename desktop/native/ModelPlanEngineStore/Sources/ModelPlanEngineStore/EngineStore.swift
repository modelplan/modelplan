// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanEngineStoreCore
import ModelPlanWire

// Keep the native facade stable while the portable package owns value storage.
public typealias RowsAcceptance = ModelPlanEngineStoreCore.RowsAcceptance
public typealias EngineStoreSnapshot = ModelPlanEngineStoreCore.EngineStoreSnapshot
public typealias EngineStoreFeatureFailure = ModelPlanEngineStoreCore.EngineStoreFeatureFailure

/// A view/cache owner clears synchronously, before consume acknowledges the barrier.
/// Implementations must not retain a Task that later republishes a prior snapshot.
@MainActor public protocol EngineStoreSink: AnyObject {
    func clearPrivateViews(_ invalidation: EngineInvalidation)
    func apply(_ snapshot: EngineStoreSnapshot)
}

/// Optional synchronous delivery of the exact accepted event, with its original request ID.
@MainActor public protocol EngineStoreEventSink: EngineStoreSink {
    func acceptedEvent(_ event: EngineClientEvent)
}

@MainActor private final class WeakSink {
    weak var value: (any EngineStoreSink)?
    init(_ value: any EngineStoreSink) { self.value = value }
}

/// Native UI fanout only. Core applies accepted values; EngineClient owns
/// protocol admission. UI sinks clear before this consumer acknowledges.
@MainActor public final class EngineStore: EngineClientEventConsumer {
    public let deliveryTrace = DeliveryTrace()
    private var core = EngineStoreCore()
    public var snapshot: EngineStoreSnapshot { core.snapshot }
    /// In attach order: the content provider attaches first, so it has decided what stays on screen before the
    /// lifecycle coordinator withdraws presentation for the same clear.
    private var sinks: [(id: UUID, sink: WeakSink)] = []
    private var readerLog = ReaderStateLog()
    /// WP-17 cold-start stages; tests inject their own clock and sink.
    var launchTiming: LaunchTimingLog = .shared
    private var startupDelivery = 0
    private var startupComplete = false
    private var refreshObservers: [UUID:(WireRequestID,[WireRefreshScheduled])->Void] = [:]

    public func observeRefreshReplies(_ observer:@escaping (WireRequestID,[WireRefreshScheduled])->Void) -> UUID {
        let token=UUID();refreshObservers[token]=observer;return token
    }
    public func removeRefreshReplyObserver(_ token:UUID) { refreshObservers.removeValue(forKey:token) }

    public init() {}

    @discardableResult
    public func attach(_ sink: any EngineStoreSink) -> UUID {
        let id = UUID()
        sinks.append((id, WeakSink(sink)))
        sink.apply(snapshot)
        return id
    }

    public func detach(_ id: UUID) { sinks.removeAll { $0.id == id } }

    public func consume(_ event: EngineClientEvent) async {
        // No suspension or RPC: the UI/cache barrier is acknowledged only
        // after Core reset, synchronous sink clearing, and empty-state fanout.
        let tracing = LaunchTimingLog.startupProbe != nil && !startupComplete
        let fresh = tracing && event.hasFreshCodexRow
        if fresh { launchTiming.mark("codex-store-entry") }
        let effect = core.apply(event)
        if fresh { launchTiming.mark("codex-store-applied") }
        deliveryTrace.observe(event)
        switch event {
        case .rowsChanged, .clearPrivateViews:
            for line in readerLog.changes(core.snapshot.rows) { DiagnosticsLog.shared.info("readers", line) }
        default: break
        }
        // WP-17: every event that can hand the store rows, the bootstrap `rows/subscribe` reply included.
        if LaunchReadingStages.delivers(event) { LaunchReadingStages.mark(core.snapshot.rows, log: launchTiming) }
        if case .response(let requestID,.refresh(let reply))=event {
            for observer in Array(refreshObservers.values) { observer(requestID,reply.envelope.data) }
        }
        if case .clearPrivateViews(let invalidation) = effect {
            for sink in liveSinks() { sink.clearPrivateViews(invalidation) }
        }
        if tracing { startupDelivery += 1 }
        for (index, sink) in liveSinks().enumerated() {
            let start = tracing ? ProcessInfo.processInfo.systemUptime : 0
            (sink as? any EngineStoreEventSink)?.acceptedEvent(event)
            sink.apply(snapshot)
            if tracing {
                let elapsed = (ProcessInfo.processInfo.systemUptime - start) * 1000
                launchTiming.mark("sink.\(startupDelivery).\(index + 1)", detail: "durationMs=\(Int(elapsed.rounded()))")
            }
        }
        if fresh {
            startupComplete = true
            launchTiming.mark("codex-sinks-complete")
        }
    }

    private func liveSinks() -> [any EngineStoreSink] {
        sinks.removeAll { $0.sink.value == nil }
        return sinks.compactMap { $0.sink.value }
    }
}

/// WP-17 (G3-123): the cold-start stages per tool, once per process: the first reading the app holds (`stale`, the
/// cached one, or `fresh`) and the first fresh one. Tool ids only; measurement, nothing waits on it.
enum LaunchReadingStages {
    /// The events after which `EngineStoreCore` holds rows it did not hold before: a `rows/changed` notification and an
    /// accepted rows reply (the bootstrap `rows/subscribe`). Every other event leaves `snapshot.rows` as it was or clears it.
    static func delivers(_ event: EngineClientEvent) -> Bool {
        switch event {
        case .rowsChanged: return true
        case .response(_, .rows): return true
        default: return false
        }
    }
    static func mark(_ rows: WireRowsSnapshot?, log: LaunchTimingLog = .shared) {
        guard let rows else { return }
        for row in rows.projection.rows where row.kind == .tool && !row.invalid {
            switch row.state {
            case .fresh: log.mark("first-reading", tool: row.id); log.mark("first-fresh", tool: row.id)
            case .stale: log.mark("first-reading", tool: row.id)
            default: break
            }
        }
    }
}

/// One app-log line per tool reader whose state or cause changes: tool id, state and cause code only. Declared
/// rows (whose ids the user chose) and account values are never logged.
struct ReaderStateLog {
    private var last: [String: String] = [:]
    mutating func changes(_ rows: WireRowsSnapshot?) -> [String] {
        guard let rows else { last = [:]; return [] } // the clear itself is logged by the engine client
        var next: [String: String] = [:], lines: [String] = []
        for row in rows.projection.rows where row.kind == .tool && !row.invalid {
            let tool = DiagnosticsLog.safeID(row.id)
            let value = "state=" + DiagnosticsLog.safeID(row.state.rawValue) + " cause=" + DiagnosticsLog.safeID(row.reason.code.rawValue)
            if next[tool] != nil { continue }
            next[tool] = value
            if last[tool] != value { lines.append("reader tool=" + tool + " " + value + (last[tool].map { " was " + $0 } ?? "")) }
        }
        for tool in last.keys.sorted() where next[tool] == nil { lines.append("reader tool=" + tool + " gone") }
        last = next
        return lines
    }
}
