// SPDX-License-Identifier: MIT
import AppKit
import Network
import Observation
import ModelPlanCore
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanShell

struct AppLifecycleState: Equatable {
    enum Unavailability: Equatable { case engine, rows, consent }
    enum ConsentReadiness: Equatable {
        case awaiting, accepted(EngineDeliveryContext), unavailable(Unavailability)
    }
    enum Presentation: Equatable {
        case withdrawn, recovering, ready, unavailable(Unavailability)
    }

    let pauseReasons: Set<LifecycleCoordinator.PauseReason>
    let intentRevision: UInt64
    let connection: EngineConnectionState
    let delivery: EngineDeliveryContext?
    let acceptedRows: RowsAcceptance?
    let consentReadiness: ConsentReadiness
    let presentation: Presentation
    let osGateOpen: Bool
    let terminating: Bool
}

extension AppLifecycleState {
    /// Why the presentation is what it is, in fixed words for the log and the paused widget (#2587).
    enum Reason: String, Equatable {
        case ready, preparing, paused, terminating
        case engineStarting = "engine-starting", awaitingRows = "awaiting-rows", awaitingConsent = "awaiting-consent"
        case engineUnavailable = "engine-unavailable", consentUnavailable = "consent-unavailable"
        case rowsUnavailable = "rows-unavailable"
    }
    var reason: Reason {
        if terminating { return .terminating }
        if !osGateOpen { return .paused }
        switch presentation {
        case .withdrawn: return .preparing
        case .ready: return .ready
        case .unavailable(.engine): return .engineUnavailable
        case .unavailable(.consent): return .consentUnavailable
        case .unavailable(.rows): return .rowsUnavailable
        case .recovering:
            guard let delivery, connection == .ready(delivery) else { return .engineStarting }
            if acceptedRows?.delivery != delivery { return .awaitingRows }
            // Both are in: only a pending engine restart holds the presentation back.
            return consentReadiness == .accepted(delivery) ? .engineStarting : .awaitingConsent
        }
    }
}

/// Owns app execution intent and derives readiness from the store's admitted facts.
@MainActor @Observable final class AppLifecycleCoordinator: EngineStoreSink {
    private let store: EngineStore
    private let client: any EngineClient
    private var attachment: UUID?
    private var events: SystemEvents?
    private var path: NWPathMonitor?
    private var pauseReasons: Set<LifecycleCoordinator.PauseReason> = []
    private var observing = false
    private var executionEnabled = false
    private var presentationEnabled = false
    private var terminating = false
    private var wantsEngine = false
    private var intentRevision: UInt64 = 0
    private var engineRequested = false
    private var retireEngine = false
    private var startFailed = false
    private var wokeAt: ContinuousClock.Instant?
    private var displayRecovery: Task<Void, Never>?
    private var reconciliation: Task<Void, Never>?
    // Cancels only the start caller. The loop still joins the client's process retirement.
    private var startWait: Task<Void, Never>?
    private var loggedPresentation = ""

    private(set) var state = AppLifecycleState(
        pauseReasons: [], intentRevision: 0, connection: .idle, delivery: nil,
        acceptedRows: nil, consentReadiness: .awaiting, presentation: .withdrawn,
        osGateOpen: false, terminating: false
    )
    var onStateChange: ((AppLifecycleState, AppLifecycleState) -> Void)?
    var onClockChange: (() -> Void)?
    /// Awaited before every engine start: what the engine must know ahead of its first automatic read. False means that the
    /// engine may not start (#2976); the launch then shows as failed and a retry asks again.
    var beforeStart: (@MainActor () async -> Bool)?

    init(store: EngineStore, client: any EngineClient) {
        self.store = store
        self.client = client
        attachment = store.attach(self)
    }

    func observeSystem(workspace: NotificationCenter, local: NotificationCenter, lockEvents: NotificationCenter,
                       displayIDs: @escaping @MainActor () -> Set<UInt32>,
                       onConsole: @escaping @MainActor () -> Bool?,
                       displaysAsleep: @escaping @MainActor (Set<UInt32>) -> Bool,
                       screenLocked: (@MainActor () -> Bool?)?,
                       onSignal: @escaping @MainActor (SystemSignal) -> Void) {
        let events = SystemEvents(gate: SystemGate(self), workspace: workspace, local: local,
                                  distributed: lockEvents, displayIDs: displayIDs, onConsole: onConsole,
                                  displaysAsleep: displaysAsleep, screenLocked: screenLocked)
        self.events = events
        _ = events.subscribe { [weak self] signal in
            if signal == .wake || signal == .screensWake { self?.wokeAt = .now }
            if signal == .unlock, let client = self?.client {
                // The client keeps it for the engine that this unlock starts.
                let now = ContinuousClock.now
                Task { await client.system(.unlock, at: now) }
            }
            onSignal(signal)
        }
        events.start()
        let path = NWPathMonitor()
        let client = self.client
        path.pathUpdateHandler = { update in
            // A VPN on demand can connect when used.
            let signal: EngineSystemSignal = update.status == .unsatisfied ? .networkLost : .networkReturned
            let now = ContinuousClock.now
            Task { await client.system(signal, at: now) }
        }
        path.start(queue: .main)
        self.path = path
    }

    func enableEarlyExecution() {
        guard !terminating else { return }
        executionEnabled = true
        updateIntent()
    }

    func finishPreparation() {
        guard !terminating else { return }
        presentationEnabled = true
        enableEarlyExecution()
    }

    private var osGateOpen: Bool {
        observing && pauseReasons.isEmpty && displayRecovery == nil && !terminating
    }

    private func updateIntent() {
        let desired = executionEnabled && osGateOpen
        if wantsEngine != desired {
            wantsEngine = desired
            intentRevision &+= 1
            store.deliveryTrace.intent(desired ? .running : .withdrawn)
            if !desired {
                retireEngine = engineRequested
                startWait?.cancel()
            }
        }
        apply(store.snapshot)
        reconcile()
    }

    private func reconcile() {
        guard reconciliation == nil, retireEngine || (wantsEngine && !engineRequested) else { return }
        reconciliation = Task { @MainActor in
            while true {
                if self.retireEngine {
                    self.retireEngine = false
                    self.engineRequested = false
                    await self.client.stop()
                    continue
                }
                guard self.wantsEngine, !self.engineRequested else { break }
                if let wokeAt = self.wokeAt {
                    let revision = self.intentRevision
                    await self.client.system(.wake, at: wokeAt)
                    guard revision == self.intentRevision, self.wokeAt == wokeAt else { continue }
                }
                if let beforeStart = self.beforeStart {
                    let revision = self.intentRevision
                    let admitted = await beforeStart()
                    guard revision == self.intentRevision else { continue }
                    guard admitted else {
                        self.engineRequested = true
                        self.startFailed = true
                        self.apply(self.store.snapshot)
                        continue
                    }
                }
                self.engineRequested = true
                self.startFailed = false
                let revision = self.intentRevision
                let wait = Task { @MainActor in
                    do {
                        try Task.checkCancellation()
                        do { _ = try await self.client.start() }
                        catch EngineClientError.notReady {
                            try Task.checkCancellation()
                            _ = try await self.client.retry()
                        }
                    } catch {
                        guard !Task.isCancelled, revision == self.intentRevision else { return }
                        self.startFailed = true
                        self.apply(self.store.snapshot)
                    }
                }
                self.startWait = wait
                await wait.value
                self.startWait = nil
            }
            self.reconciliation = nil
        }
    }

    func retryPending() {
        guard wantsEngine, state.presentation != .ready else { return }
        restart()
    }

    private func restart() {
        guard wantsEngine, engineRequested, !retireEngine else { return }
        intentRevision &+= 1
        store.deliveryTrace.intent(.running)
        retireEngine = true
        startFailed = false
        startWait?.cancel()
        apply(store.snapshot)
        reconcile()
    }

    func setActivityPaused(_ paused: Bool) { set(.activity, blocked: paused) }

    func beginTermination() {
        guard !terminating else { return }
        terminating = true
        displayRecovery?.cancel()
        displayRecovery = nil
        path?.cancel()
        path = nil
        events?.stop()
        events = nil
        updateIntent()
        store.deliveryTrace.intent(.terminating)
    }

    func stop() async {
        beginTermination()
        await reconciliation?.value
        if let attachment { store.detach(attachment); self.attachment = nil }
    }

    func clearPrivateViews(_ invalidation: EngineInvalidation) {
        // Core already cleared the facts. Withdraw synchronously before acknowledging the barrier.
        apply(store.snapshot)
    }

    func apply(_ snapshot: EngineStoreSnapshot) {
        let delivery = snapshot.delivery
        let current = delivery.map { client.isCurrent($0) && snapshot.connection == .ready($0) } ?? false
        let consent: AppLifecycleState.ConsentReadiness
        if current, let delivery, snapshot.acceptedConsent?.delivery == delivery {
            consent = .accepted(delivery)
        } else if snapshot.failures.contains(where: { $0.feature == .consent }) {
            consent = .unavailable(.consent)
        } else {
            consent = .awaiting
        }
        let presentation: AppLifecycleState.Presentation
        if !osGateOpen || !presentationEnabled {
            presentation = .withdrawn
        } else if engineRequested, !retireEngine, current, let delivery,
                  snapshot.acceptedRows?.delivery == delivery, consent == .accepted(delivery) {
            presentation = .ready
        } else if case .stopped(let reason) = snapshot.connection, reason != .requested {
            presentation = .unavailable(.engine)
        } else if startFailed {
            presentation = .unavailable(.engine)
        } else if consent == .unavailable(.consent) {
            presentation = .unavailable(.consent)
        } else if snapshot.failures.contains(where: { $0.feature == .rows }) {
            presentation = .unavailable(.rows)
        } else {
            presentation = .recovering
        }
        let next = AppLifecycleState(
            pauseReasons: pauseReasons, intentRevision: intentRevision, connection: snapshot.connection,
            delivery: delivery, acceptedRows: snapshot.acceptedRows, consentReadiness: consent,
            presentation: presentation, osGateOpen: osGateOpen, terminating: terminating
        )
        guard state != next else { return }
        let previous = state
        state = next
        // Before the callback, which can apply again and would otherwise write the newer state first.
        logPresentation(next)
        onStateChange?(previous, next)
    }

    /// #2587: one line per presentation state and reason. Fixed words only: no ids, names or reading values.
    private func logPresentation(_ state: AppLifecycleState) {
        guard observing else { return }
        let presentation = switch state.presentation {
        case .withdrawn: "withdrawn"
        case .recovering: "recovering"
        case .ready: "ready"
        case .unavailable: "unavailable"
        }
        let consent = switch state.consentReadiness {
        case .awaiting: "awaiting"
        case .accepted: "accepted"
        case .unavailable: "unavailable"
        }
        let rows = state.acceptedRows.map { $0.delivery == state.delivery ? "current" : "earlier" } ?? "none"
        var line = "presentation=\(presentation) reason=\(state.reason.rawValue) consent=\(consent) rows=\(rows)"
        var pauses = pauseReasons.map { String(describing: $0) }
        if displayRecovery != nil { pauses.append("displayRecovery") }
        if !pauses.isEmpty { line += " pause=" + pauses.sorted().joined(separator: ",") }
        guard line != loggedPresentation else { return }
        loggedPresentation = line
        DiagnosticsLog.shared.info("lifecycle", line)
    }

    private func set(_ reason: LifecycleCoordinator.PauseReason, blocked: Bool) {
        guard !terminating else { return }
        let changed = blocked ? pauseReasons.insert(reason).inserted : pauseReasons.remove(reason) != nil
        if changed { updateIntent() }
    }

    private func displayRemoved() {
        guard !terminating, displayRecovery == nil else { return }
        displayRecovery = Task { @MainActor [weak self] in
            await Task.yield()
            guard let self, !self.terminating else { return }
            self.displayRecovery = nil
            self.updateIntent()
        }
        updateIntent()
    }

    /// SystemEvents also supports the snapshot-only app's existing gate.
    private final class SystemGate: SystemEventsGate {
        weak var coordinator: AppLifecycleCoordinator?
        init(_ coordinator: AppLifecycleCoordinator) { self.coordinator = coordinator }
        func start() {
            coordinator?.observing = true
            coordinator?.updateIntent()
        }
        func set(_ reason: LifecycleCoordinator.PauseReason, blocked: Bool) {
            coordinator?.set(reason, blocked: blocked)
        }
        func displayRemoved() { coordinator?.displayRemoved() }
        func clockChanged() {
            coordinator?.onClockChange?()
            coordinator?.restart()
        }
    }
}
