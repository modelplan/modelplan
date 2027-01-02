// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

struct ClientRuntime: Sendable {
    var consumerTimeout: Duration = .seconds(30)
    var requestTimeout: Duration = .seconds(30)
    var writeTimeout: Double = 10
    /// Request deadlines are independent of the supervisor and retry sleeps.
    var requestDeadlineSleep: @Sendable (String, Duration) async throws -> Void = { _, delay in try await Task.sleep(for: delay) }
    var now: @Sendable () -> Double = { ProcessInfo.processInfo.systemUptime }
    var sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    /// Ends a child and reports whether it was reaped. Tests inject a failing first cleanup (recovery step 5).
    var reap: @Sendable (EngineProcess) async -> Bool = { await $0.finish() }
}

struct ClientPending {
    enum Purpose { case initialize, epochProbe, credentialProbe, bootstrap, credentialResult, request }
    let id: WireRequestID
    let method: String
    let purpose: Purpose
    let grant: WireConsentGrantParams?
    var continuation: CheckedContinuation<EngineRequestCompletion, Error>?
    var timeout: Task<Void, Never>?
    var pluginTool: WirePluginTool? = nil
    var memberRefresh = false
    var sent = false
    var receiptKnown = false
    var committedAt: EngineConsentFloor? = nil
    var credentialOperation: String? = nil
    var waitsForSequence: UInt64? = nil
}
struct ClientWrite {
    let data: Data
    let key: String?
    let credentialOperation: String?
    /// Set only for a frame that carries a login.
    var handover: CredentialHandover? = nil
    /// Set only for a refresh of one named subscription (#2672).
    var member: String? = nil
}
struct ClientDelivery {
    let id = UUID()
    var event: EngineClientEvent
    let bytes: Int
    let revision: UInt64?
    let epoch: String?
    let requestKey: String?
    var isData: Bool = false
    var clearRevision: UInt64? = nil
    var ready: Bool = false
    var receiptMetadata = false
    var completionError: EngineClientError? = nil
}

/// App-side protocol client. UI state and Security.framework remain with its consumers.
public actor ProcessEngineClient: EngineClient {
    nonisolated let deliveryAuthority: DeliveryAuthority
    /// Tells this client's lines apart in the app log (the cockpit and the rows each run their own engine child).
    nonisolated let logTag = String(UUID().uuidString.prefix(8)).lowercased()
    let configuration: EngineClientConfiguration
    let consumer: any EngineClientEventConsumer
    let credentialAgent: (any CredentialAgent)?
    /// P2-54: answers for ModelPlan's own pasted keys only (`ownKeyScopes`), never for another app's login.
    let readerKeyAgent: (any CredentialAgent)?
    let runtime: ClientRuntime
    var child: EngineProcess?
    var unreapedProcess: EngineProcess?
    var stoppingTask: Task<Void, Never>?
    var sessionID = ""
    var floor: EngineConsentFloor?
    var revision: UInt64 = 0
    var sequence: UInt64?
    var deliveredSequence: UInt64?
    var deliveredRowRevision: UInt64?
    var deliveredConsentRevision: UInt64?
    var capabilities: Set<String> = []
    var serverVersion: String?
    var handshaken = false
    var gateClosed = true
    var epochUncertain = false
    var clearWaiting: UInt64?
    var epochProbe: String?
    var retiredEpochs: Set<String> = []
    var stopped = false
    var requiresRetry = false
    var fatalMismatch = false
    var stopping = false
    var consumerBlocked = false
    var requestCounter: UInt64 = 0
    var pending: [String: ClientPending] = [:]
    var starts: [UUID: CheckedContinuation<EngineDeliveryContext, Error>] = [:]
    var writes: [ClientWrite] = []
    var controlWrites: [ClientWrite] = []
    var writerRunning = false
    var deliveries: [ClientDelivery] = []
    var controls: [ClientDelivery] = []
    var delivering: ClientDelivery?
    var deliveryTask: Task<Void, Never>?
    var deliveryTimer: Task<Void, Never>?
    var restartTask: Task<Void, Never>?
    var rowsBootstrapRetry: Task<Void, Never>?
    var rowsBootstrapBusyCount = 0
    /// Recovery contract: a failed or timed-out epoch probe is retried with a capped backoff, never left closed.
    var epochProbeRetry: Task<Void, Never>?
    var epochProbeAttempts = 0
    /// Recovery contract: a stalled consumer stops the child; once its outstanding consume returns, a fresh session starts.
    var stallRecoveryPending = false
    /// The supervisor's outstanding restart decision: the earliest monotonic time a fresh child may spawn, and whether
    /// that spawn is the half-open attempt after a cooldown. It survives a failed reap of the old child, so a child
    /// that is hard to reap can never respawn before its backoff or cooldown (macrev2-994-1, macrev2-994-2).
    var pendingRelaunch: (notBefore: Double, halfOpen: Bool)?
    var budget = RestartBudget()
    var facts: WireEnvelope<WireConsentFacts>?
    var intents: [String: CredentialIntent] = [:]
    var usedActions: [UUID: Double] = [:]
    var interactiveRequestIDs: [String: Double] = [:]
    var seenCredentialOperations: Set<String> = []
    var credentialRequests: [String: CredentialWaiting] = [:]
    var credentialWorkers: [String: CredentialWorker] = [:]
    /// WP-17: public calls answered by the session's own bootstrap request instead of a second one (test seam).
    var coalescedRequests = 0
    /// SystemSignals.swift: what the app reported, and what the running engine was told of it.
    var wokeAt: ContinuousClock.Instant?, networkChangedAt: ContinuousClock.Instant?, networkLost = false
    var announcedWake: ContinuousClock.Instant?, announcedLoss = false
    /// ReadExclusions.swift: the app's do-not-read list, and the one the running engine was told.
    var exclusions: (members: [String], revision: UInt64)?, announcedExclusions: [String] = []
    var unlockedAt: ContinuousClock.Instant?, announcedUnlock: ContinuousClock.Instant?

    public init(configuration: EngineClientConfiguration, initialFloor: EngineConsentFloor? = nil,
                credentialAgent: (any CredentialAgent)? = nil,
                readerKeyAgent: (any CredentialAgent)? = nil,
                consumer: any EngineClientEventConsumer) {
        self.deliveryAuthority = DeliveryAuthority()
        self.configuration = configuration; self.floor = initialFloor
        self.credentialAgent = credentialAgent; self.readerKeyAgent = readerKeyAgent; self.consumer = consumer
        self.runtime = ClientRuntime()
    }
    /// Construct the agents with this client's own synchronous delivery fence, without retaining the client.
    public init(configuration: EngineClientConfiguration, initialFloor: EngineConsentFloor? = nil,
                makeCredentialAgent: (@escaping @Sendable (EngineDeliveryContext) -> Bool) -> (any CredentialAgent)?,
                makeReaderKeyAgent: (@escaping @Sendable (EngineDeliveryContext) -> Bool) -> (any CredentialAgent)? = { _ in nil },
                consumer: any EngineClientEventConsumer) {
        let authority = DeliveryAuthority()
        self.deliveryAuthority = authority
        self.configuration = configuration; self.floor = initialFloor
        self.credentialAgent = makeCredentialAgent { authority.isCurrent($0) }
        self.readerKeyAgent = makeReaderKeyAgent { authority.isCurrent($0) }
        self.consumer = consumer; self.runtime = ClientRuntime()
    }
    init(configuration: EngineClientConfiguration, initialFloor: EngineConsentFloor? = nil,
         credentialAgent: (any CredentialAgent)? = nil, readerKeyAgent: (any CredentialAgent)? = nil,
         consumer: any EngineClientEventConsumer,
         runtime: ClientRuntime) {
        self.deliveryAuthority = DeliveryAuthority()
        self.configuration = configuration; self.floor = initialFloor
        self.credentialAgent = credentialAgent; self.readerKeyAgent = readerKeyAgent; self.consumer = consumer; self.runtime = runtime
    }
    deinit {
        restartTask?.cancel(); rowsBootstrapRetry?.cancel(); epochProbeRetry?.cancel(); deliveryTask?.cancel(); deliveryTimer?.cancel()
        let current = child
        let abandoned = unreapedProcess
        if let current { Task { _ = await current.finish() } }
        else if let abandoned { Task { _ = await abandoned.finish() } }
    }
    func hasOpenFloor(_ value: EngineConsentFloor) -> Bool { floor == value && !gateClosed }
    func consumerHasStopped() -> Bool { consumerBlocked && stopped }
    func confirmationIsPendingOrFailed() -> Bool { epochUncertain && epochProbe == nil }
    var processIdentifier: Int32? { child?.process.processIdentifier }
    var context: EngineDeliveryContext? {
        floor.map { EngineDeliveryContext(sessionID: sessionID, floor: $0, revision: revision) }
    }

    public nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool {
        deliveryAuthority.isCurrent(context)
    }

    public func supportsCapability(_ capability: String) async -> Bool {
        handshaken && !gateClosed && capabilities.contains(capability)
    }

    public func acceptedServerVersion() async -> String? {
        handshaken && !gateClosed ? serverVersion : nil
    }

    public func start() async throws -> EngineDeliveryContext {
        if Task.isCancelled { throw EngineClientError.interrupted(.notSent) }
        guard !consumerBlocked && !requiresRetry && !stopping else { throw EngineClientError.notReady }
        if handshaken && !gateClosed, let current = context { return current }
        guard starts.count < 16 else { throw EngineClientError.localBusy }
        let id = UUID(); let cancellation = RequestCancellation()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                starts[id] = continuation
                cancellation.install { [weak self] in Task { await self?.cancelStart(id) } }
                if child == nil && restartTask == nil { stopped = false; launch() }
            }
        } onCancel: { cancellation.cancel() }
    }
    func cancelStart(_ id: UUID) { starts.removeValue(forKey: id)?.resume(throwing: EngineClientError.interrupted(.cancelled)) }
    public func retry() async throws -> EngineDeliveryContext {
        if fatalMismatch { throw EngineClientError.protocolMismatch }
        guard !consumerBlocked else { throw EngineClientError.notReady }
        guard !stopping else { throw EngineClientError.notReady }
        await stop()
        guard unreapedProcess == nil else { throw EngineClientError.interrupted(.connectionLost) }
        stopped = false; stopping = false; requiresRetry = false; budget = RestartBudget()
        return try await start()
    }
    public func stop() async {
        deliveryAuthority.replace(with: nil)
        if let stoppingTask { await stoppingTask.value; return }
        stopped = true; stopping = true; stallRecoveryPending = false; pendingRelaunch = nil
        rowsBootstrapRetry?.cancel(); rowsBootstrapRetry = nil; rowsBootstrapBusyCount = 0
        epochProbeRetry?.cancel(); epochProbeRetry = nil; epochProbeAttempts = 0
        let retiring = restartTask
        retiring?.cancel(); restartTask = nil
        let process = child ?? unreapedProcess
        let wasWriting = writerRunning
        child = nil; handshaken = false
        writes.removeAll(); controlWrites.removeAll(); writerRunning = false
        failRequests(EngineClientError.interrupted(.cancelled))
        failStarts(EngineClientError.interrupted(.cancelled))
        invalidate(.stopped, next: floor)
        let task = Task { [weak self] in
            // Join retirement before a retry may spawn another child.
            await retiring?.value
            var reaped = true
            if let process {
                if !wasWriting, let data = try? encodedRequest("shutdown", id: .string("shutdown-" + UUID().uuidString), params: .object([:])) {
                    _ = try? await process.send(data, timeout: 2)
                }
                reaped = await process.finish()
            }
            await self?.stopFinished(process: process, reaped: reaped)
        }
        stoppingTask = task
        await task.value
    }
    func stopFinished(process: EngineProcess?, reaped: Bool) {
        if !reaped, let process { unreapedProcess = process; requiresRetry = true }
        else if let process, unreapedProcess?.id == process.id { unreapedProcess = nil }
        stopping = false; stoppingTask = nil
        emit(.connection(.stopped(unreapedProcess == nil ? .requested : .processCleanupFailed)))
    }

    /// Capabilities the client declares in `initialize`. The server only attaches an opt-in field (for example
    /// `rows.Account.Today`, which feeds the today tokens and t/s) when the client lists its capability, so a
    /// feature the app renders must be listed here. scripts/tests/capability-handshake.test.mjs checks this list
    /// against the server's advertised capabilities.
    static func declaredCapabilities(withCredentials: Bool, withReaderKeys: Bool = false) -> [String] {
        ["rows", "consent", "diagnostics", "refresh", "history", "cockpit", "cockpitDetailsV1", "cockpitForecastV1", "cockpitHistoryV1", "cockpitQuotaDaysV1", "cockpitDisplayCoverageV1", "cockpitLocalCountsV1", "cockpitModelsV1", "cockpitSessionsV1", "cockpitPeaksV1", "cockpitPeakCalendarV1", "cockpitPublicationStateV1", "cockpitVisibleScopeV1", "displayMessagesV1", "displayEventsV1", "publication", "plugin_install", "history_import_v1", "reader_key", "resetEvents", "resetArrivalsV1", "memberRefreshV1", "windowSourcesV1", "resetEventLinksV1", "accountTodayV1", "apiAccountsV1", "windowDeadlinesV1", "unreadRecordsV1", "quotaDisplayV1", "quotaConclusionV1", "surfacesV1", "widgetRefillV1", "windowExpiryV1", "localUsageV1", "lastCauseV1", "causeFactsV1", "desktopNoticesV1", "partialGrantV1"] + (withCredentials ? ["credentials", "credentialRecoveryV1"] : []) + (withReaderKeys ? ["readerKeyVaultV1", "keySaveUnconfirmedV1", "keyRemovalUnfinishedV1"] : [])
    }
    /// Issue #2157: the engine takes `temporarily_unavailable` and the `unlock` signal only when it advertises this.
    static let credentialRecovery = "credentialRecoveryV1"
    /// Issue #4292: the engine takes `save_unconfirmed` for a pasted key only when it advertises this.
    static let keySaveUnconfirmed = "keySaveUnconfirmedV1"
    static let keyRemovalUnfinished = "keyRemovalUnfinishedV1"
    /// Issue #2984: the engine takes `partial` in consent/grant only when it advertises this.
    static let partialGrant = "partialGrantV1"

    func launch() {
        guard child == nil && unreapedProcess == nil && !stopped && !consumerBlocked && !stopping else { return }
        deliveryAuthority.replace(with: nil)
        do {
            try validateConfiguration()
            sessionID = "s-" + UUID().uuidString.lowercased()
            let token = UUID()
            handshaken = false; sequence = nil; deliveredSequence = nil; deliveredRowRevision = nil; deliveredConsentRevision = nil; gateClosed = true
            retiredEpochs.removeAll(); capabilities.removeAll(); serverVersion = nil; facts = nil
            seenCredentialOperations.removeAll()
            emit(.connection(.starting))
            let process = try EngineProcess(id: token, configuration: configuration, writeTimeout: runtime.writeTimeout,
                frame: { [weak self] id, bytes in await self?.receive(id, bytes: bytes) },
                ended: { [weak self] id, badFrame in await self?.ended(id, protocolFault: badFrame) })
            child = process
            LaunchTimingLog.shared.mark("engine-spawn")
            let params = try WireInitializeParams(sessionId: sessionID, protocolVersion: WireProtocol.version,
                appVersion: configuration.applicationVersion,
                capabilities: Self.declaredCapabilities(withCredentials: credentialAgent != nil, withReaderKeys: readerKeyAgent != nil), signals: launchSignals(), doNotRead: launchExclusions())
            _ = try enqueue("initialize", params: wireJSON(params), purpose: .initialize, timeout: runtime.requestTimeout)
        } catch {
            failStarts(error as? EngineClientError ?? .invalidConfiguration)
            if let process = child { ended(process.id, protocolFault: false) }
            else if case EngineClientError.invalidConfiguration = error { stopped = true; emit(.connection(.stopped(.requested))) }
            // Recovery contract: a child that could not be spawned is a crash for the budget, not a stop.
            else { superviseCrash(reaping: nil, planned: false) }
        }
    }
    func validateConfiguration() throws {
        guard configuration.executableURL.isFileURL,
              FileManager.default.isExecutableFile(atPath: configuration.executableURL.path),
              !configuration.applicationVersion.isEmpty,
              configuration.allowedEnvironment.allSatisfy({ WireChildEnvironment.allows(key: $0.key, value: $0.value) }),
              let home = configuration.allowedEnvironment["HOME"], !home.isEmpty,
              let temporary = configuration.allowedEnvironment["TMPDIR"], !temporary.isEmpty else { throw EngineClientError.invalidConfiguration }
    }

    func ended(_ id: UUID, protocolFault: Bool, planned: Bool = false) {
        guard let process = child, process.id == id else { return }
        deliveryAuthority.replace(with: nil)
        child = nil; handshaken = false; writerRunning = false
        rowsBootstrapRetry?.cancel(); rowsBootstrapRetry = nil; rowsBootstrapBusyCount = 0
        epochProbeRetry?.cancel(); epochProbeRetry = nil; epochProbeAttempts = 0
        writes.removeAll(); controlWrites.removeAll(); epochProbe = nil
        failRequests(.interrupted(.connectionLost)); failStarts(.interrupted(.connectionLost))
        invalidate(protocolFault ? .protocolFault : .connectionLost, next: floor)
        // Stopped (a stalled consumer): only reap. A later stall recovery records its decision and relaunches once the
        // old child is gone.
        guard !stopped && !stopping else { reapThenRelaunch(process); return }
        superviseCrash(reaping: process, planned: planned)
    }
    /// The engine supervisor (recovery contract, step 5): records the budget's decision, reaps the old child, then
    /// restarts when the decision is due; past the crash limit, a cooldown and then one automatic half-open attempt.
    /// `.stopped(.crashLimit)` still tells the app the engine is cooling down; start() refuses until the half-open
    /// attempt (retry() skips the wait).
    func superviseCrash(reaping process: EngineProcess?, planned: Bool) {
        decideRelaunch(planned: planned)
        reapThenRelaunch(process)
    }
    func decideRelaunch(planned: Bool) {
        let now = runtime.now()
        let decision: RestartBudget.Decision = planned ? .restart(after: 0) : budget.recordCrash(at: now)
        switch decision {
        case .restart(let after):
            pendingRelaunch = (now + after, false)
            emit(.connection(.restarting(attempt: after == 0 ? 0 : Int(log2(after)) + 1, delay: .seconds(after))))
        case .cooldown(let after):
            pendingRelaunch = (now + after, true); requiresRetry = true
            emit(.connection(.stopped(.crashLimit)))
        }
    }
    /// Never two children: the old one is reaped before another can be spawned. A failed reap hands over to the re-reap
    /// loop, which keeps the pending decision.
    func reapThenRelaunch(_ process: EngineProcess?) {
        let reap = runtime.reap
        restartTask = Task { [weak self] in
            if let process, !(await reap(process)) { await self?.cleanupFailed(process); return }
            await self?.relaunchWhenDue()
        }
    }
    /// Waits out whatever is left of the pending decision's backoff or cooldown, then spawns.
    func relaunchWhenDue() {
        restartTask = nil
        guard let pending = pendingRelaunch, !stopping else { return }
        let wait = max(0, pending.notBefore - runtime.now()), sleep = runtime.sleep
        restartTask = Task { [weak self] in
            do { try await sleep(.seconds(wait)); try Task.checkCancellation() }
            catch { await self?.restartFinished(launch: false); return }
            await self?.restartFinished(launch: true)
        }
    }
    /// A child that would not exit is re-reaped with a capped backoff; once it is gone the pending decision proceeds.
    func cleanupFailed(_ process: EngineProcess) {
        deliveryAuthority.replace(with: nil)
        unreapedProcess = process; requiresRetry = true; restartTask = nil
        emit(.connection(.stopped(.processCleanupFailed)))
        scheduleReap(process, attempt: 0)
    }
    func scheduleReap(_ process: EngineProcess, attempt: Int) {
        guard !stopping else { return }
        let sleep = runtime.sleep, reap = runtime.reap, delay = min(60, 5 * pow(2, Double(min(attempt, 6))))
        restartTask = Task { [weak self] in
            do { try await sleep(.seconds(delay)); try Task.checkCancellation() } catch { return }
            let reaped = await reap(process)
            await self?.reapFinished(process, reaped: reaped, attempt: attempt)
        }
    }
    func reapFinished(_ process: EngineProcess, reaped: Bool, attempt: Int) {
        restartTask = nil
        guard unreapedProcess?.id == process.id, !stopping else { return }
        guard reaped else { scheduleReap(process, attempt: attempt + 1); return }
        unreapedProcess = nil
        // The cooldown chosen before the failed reap still holds: start() keeps refusing until its half-open attempt.
        requiresRetry = pendingRelaunch?.halfOpen ?? false
        relaunchWhenDue()
    }
    func restartFinished(launch shouldLaunch: Bool) {
        restartTask = nil
        guard shouldLaunch, let pending = pendingRelaunch else { return }
        pendingRelaunch = nil
        if pending.halfOpen { requiresRetry = false }
        if !stopped && !consumerBlocked { launch() }
    }
    func initializationFailed(_ id: UUID, error: EngineClientError) {
        guard child?.id == id else { return }
        // Public start continuations are separate from the internal initialize
        // request. Resolve them before normal retirement cancels that request.
        failStarts(error)
        ended(id, protocolFault: false)
    }
    func protocolMismatch() {
        deliveryAuthority.replace(with: nil)
        stopped = true; requiresRetry = true; fatalMismatch = true
        failStarts(.protocolMismatch)
        if let process = child { ended(process.id, protocolFault: false) }
        emit(.connection(.stopped(.protocolMismatch)))
    }
    func failStarts(_ error: EngineClientError) {
        let waiters = starts; starts.removeAll()
        for waiter in waiters.values { waiter.resume(throwing: error) }
    }
    func nextID() throws -> WireRequestID {
        guard requestCounter < UInt64.max else { throw EngineClientError.localBusy }
        requestCounter += 1
        return .string("r-" + String(requestCounter))
    }
    func isControl(_ method: String) -> Bool {
        ["initialize", "shutdown", "consent/grant", "consent/get", "credentials/result", "$/cancel"].contains(method)
    }
    @discardableResult
    func enqueue(_ method: String, params: WireJSONValue, purpose: ClientPending.Purpose,
                 grant: WireConsentGrantParams? = nil, pluginTool: WirePluginTool? = nil, timeout: Duration,
                 reservedID: WireRequestID? = nil,
                 continuation: CheckedContinuation<EngineRequestCompletion, Error>? = nil) throws -> String {
        guard child != nil else { throw EngineClientError.notReady }
        let control = isControl(method)
        let normal = pending.values.filter { !isControl($0.method) || $0.method == "consent/get" }.count
        let queries = pending.values.filter { ["history/query", "cockpit/query", "surfaces/query"].contains($0.method) }.count
        let privileged = control && method != "consent/get" || purpose == .epochProbe || purpose == .credentialProbe
        guard privileged ? pending.count < 256 : normal < 16,
              !["history/query", "cockpit/query", "surfaces/query"].contains(method) || queries < 2 else { throw EngineClientError.localBusy }
        if ["rows/subscribe", "history/query", "cockpit/query", "surfaces/query", "publication/get", "plugin/install"].contains(method) {
            let reserved = pending.values.filter { ["rows/subscribe", "history/query", "cockpit/query", "surfaces/query", "publication/get", "plugin/install"].contains($0.method) }.count * WireProtocol.maxFrameBytes
            guard reserved + deliveries.reduce(0, { $0 + $1.bytes }) + WireProtocol.maxFrameBytes <= 32 << 20 else { throw EngineClientError.localBusy }
        }
        let id = try reservedID ?? nextID(); let key = requestKey(id)
        let data = try encodedRequest(method, id: id, params: params)
        let current = control ? controlWrites : writes
        guard current.count < (control ? 256 : 64), current.reduce(0, { $0 + $1.data.count }) + data.count <= (control ? 4 << 20 : 32 << 20) else { throw EngineClientError.localBusy }
        var entry = ClientPending(id: id, method: method, purpose: purpose, grant: grant, continuation: continuation)
        entry.pluginTool = pluginTool
        if method == "refresh/request", case .object(let fields) = params { entry.memberRefresh = fields["member"] != nil }
        let token = child!.id, sleep = runtime.requestDeadlineSleep
        entry.timeout = Task { [weak self] in
            do { try await sleep(method, timeout); try Task.checkCancellation(); await self?.timedOut(key, child: token) } catch {}
        }
        pending[key] = entry
        var message = ClientWrite(data: data, key: key, credentialOperation: nil)
        if method == "refresh/request" { message.member = Self.memberID(of: params) }
        if control { controlWrites.append(message) } else { writes.append(message) }
        pumpWriter()
        return key
    }
    func pumpWriter() {
        guard !writerRunning, let process = child else { return }
        writerRunning = true
        let authority = deliveryAuthority
        Task { [weak self] in
            while let message = await self?.nextWrite(process.id) {
                // A login waits for its own turn, then for the engine's answer, and only then is written (#2891).
                if let handover = message.handover, !handover.confirmed {
                    await self?.confirmHandover(message, child: process.id); continue
                }
                let delivery = message.handover?.operation.delivery
                do {
                    let member = message.member
                    let wrote = try await process.send(message.data, admit: {
                        (delivery.map(authority.isCurrent) ?? true) && !(member.map(authority.isHidden) ?? false)
                    })
                    if wrote { await self?.writeCompleted(message, child: process.id) }
                    else if message.member != nil { await self?.hiddenWithdrawn(message, child: process.id) }
                    else { await self?.handoverWithdrawn(message, child: process.id) }
                }
                catch { await self?.ended(process.id, protocolFault: false); return }
            }
        }
    }
    func nextWrite(_ id: UUID) -> ClientWrite? {
        guard child?.id == id else { return nil }
        while !controlWrites.isEmpty || !writes.isEmpty {
            let message = !controlWrites.isEmpty ? controlWrites.removeFirst() : writes.removeFirst()
            if let key = message.key {
                guard pending[key] != nil else { continue }
                pending[key]?.sent = true
            }
            if let operation = message.credentialOperation, !credentialIsCurrent(operation) {
                if let key = message.key { finishRequest(key, error: .interrupted(.cancelled)) }
                continue
            }
            return message
        }
        writerRunning = false
        return nil
    }
    func writeCompleted(_ message: ClientWrite, child id: UUID) {
        guard child?.id == id, let operation = message.credentialOperation else { return }
        for (provider, waiting) in credentialRequests where waiting.request.operationId == operation {
            waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider)
        }
    }
    func sendCancel(_ original: WireRequestID) {
        guard let process = child else { return }
        guard controlWrites.count < 256,
              let params = try? WireCancelParams(id: original),
              let data = try? encodedRequest("$/cancel", id: nil, params: wireJSON(params)),
              controlWrites.reduce(0, { $0 + $1.data.count }) + data.count <= 4 << 20 else { ended(process.id, protocolFault: false); return }
        controlWrites.append(ClientWrite(data: data, key: nil, credentialOperation: nil))
        pumpWriter()
    }
    func timedOut(_ key: String, child id: UUID) {
        guard child?.id == id, let entry = pending[key] else { return }
        if entry.sent { sendCancel(entry.id) }
        let error: EngineClientError = (entry.receiptKnown ? nil : entry.grant).map { .mutationOutcomeUnknown(requestID: $0.requestId, expected: EngineConsentFloor(storeEpoch: $0.expectStoreEpoch, generation: $0.expectGeneration)) } ?? .deadlineExceeded(entry.sent ? (entry.method == "plugin/install" ? .outcomeUnknown : .cancelled) : .notSent)
        finishRequest(key, error: error)
        if entry.purpose == .initialize { initializationFailed(id, error: error) }
        if entry.purpose == .epochProbe { epochProbe = nil; emit(.featureFailure(.consent, .staleValue)); scheduleEpochProbeRetry() }
    }
    /// A cancelled caller that was answered by a bootstrap request lets it go on without it.
    func detachCoalesced(_ key: String) {
        guard let continuation = pending[key]?.continuation else { return }
        pending[key]?.continuation = nil
        continuation.resume(throwing: EngineClientError.interrupted(.cancelled))
    }
    func cancelRequest(_ key: String) {
        guard let entry = pending[key] else { return }
        if entry.sent { sendCancel(entry.id) }
        let error: EngineClientError
        if entry.sent, let grant = entry.grant, !entry.receiptKnown { error = .mutationOutcomeUnknown(requestID: grant.requestId, expected: EngineConsentFloor(storeEpoch: grant.expectStoreEpoch, generation: grant.expectGeneration)) }
        else { error = .interrupted(entry.sent && entry.method == "plugin/install" ? .outcomeUnknown : .cancelled) }
        finishRequest(key, error: error)
    }
    func finishRequest(_ key: String, error: EngineClientError? = nil) {
        guard let entry = pending.removeValue(forKey: key) else { return }
        entry.timeout?.cancel()
        if let error, entry.method == "rows/subscribe" || entry.method == "consent/get",
           entry.purpose == .bootstrap || entry.purpose == .request {
            switch error {
            case .rpc(let code, _) where code == WireErrorCode.busy || code == WireErrorCode.consentChanged:
                if let id = child?.id { retryBusyRowsBootstrap(id, error: error) }
            case .deadlineExceeded, .staleValue, .localBusy, .interrupted:
                if let id = child?.id { retryBusyRowsBootstrap(id, error: error) }
            default: break
            }
        }
        if let grant = entry.grant { retireIntent(requestID: grant.requestId, unlessCommitted: error == nil) }
        guard let continuation = entry.continuation else { return }
        if let error {
            if let committed = entry.committedAt, let grant = entry.grant {
                if floor?.storeEpoch != committed.storeEpoch { continuation.resume(throwing: EngineClientError.supersededEpoch(requestID: grant.requestId)) }
                else { continuation.resume(throwing: EngineClientError.receiptDeliveryInterrupted(requestID: grant.requestId, committedAt: committed)) }
            } else { continuation.resume(throwing: error) }
        } else { continuation.resume(returning: EngineRequestCompletion(requestID: entry.id)) }
    }
    func failRequests(_ reason: EngineClientError) {
        for key in Array(pending.keys) {
            guard let entry = pending[key] else { continue }
            if entry.sent, let grant = entry.grant, !entry.receiptKnown {
                finishRequest(key, error: .mutationOutcomeUnknown(requestID: grant.requestId, expected: EngineConsentFloor(storeEpoch: grant.expectStoreEpoch, generation: grant.expectGeneration)))
            } else if entry.sent && entry.method == "plugin/install" { finishRequest(key, error: .interrupted(.outcomeUnknown)) }
            else { finishRequest(key, error: reason) }
        }
    }

    func request<T: Encodable & Sendable>(_ method: String, _ params: T, timeout: Duration?, grant: WireConsentGrantParams? = nil, userAction: EngineUserAction? = nil, pluginTool: WirePluginTool? = nil, prepared: (@Sendable (WireRequestID) async -> Void)? = nil, purpose: ClientPending.Purpose = .request) async throws -> EngineRequestCompletion {
        guard handshaken, child != nil, epochProbe == nil, !epochUncertain else { throw EngineClientError.notReady }
        if let capability = ["rows/subscribe": "rows", "consent/get": "consent", "consent/grant": "consent", "history/query": "history", "cockpit/query": "cockpit", "surfaces/query": "surfacesV1", "unread/acknowledge": "unreadRecordsV1", "desktopNotices/configure": "desktopNoticesV1", "publication/get": "publication", "plugin/install": "plugin_install", "readerkey/set": "reader_key", "readerkey/test": "reader_key", "readerkey/remove": "reader_key", "readerkey/status": "reader_key", "readerkey/handoff": "readerKeyVaultV1", "readerkey/moved": "readerKeyVaultV1", "readerkey/kept": "readerKeyVaultV1", "history/import_start": "history_import_v1", "history/import_status": "history_import_v1", "history/import_cancel": "history_import_v1", "history/import_remove": "history_import_v1", "refresh/request": "refresh", "diagnostics/get": "diagnostics"][method], !capabilities.contains(capability) { throw EngineClientError.unsupportedCapability }
        if Task.isCancelled { throw EngineClientError.interrupted(.notSent) }
        let maximum: Duration = method == "plugin/install" ? .seconds(120) : runtime.requestTimeout
        let bound = min(timeout ?? maximum, maximum)
        guard bound > .zero else { throw EngineClientError.deadlineExceeded(.notSent) }
        if let refresh = params as? WireRefreshRequestParams, refresh.member != nil, !capabilities.contains("memberRefreshV1") {
            throw EngineClientError.unsupportedCapability
        }
        // WP-17: right after start() the session's own bootstrap has already asked for the rows and the consent facts.
        // A caller asking the same thing with no deadline of its own (EngineDockMenuComposition.start) waits for that
        // request's completion instead of sending a duplicate and waiting for its delivery too. Same request, same
        // ordered delivery and consent fence; a cancelled caller only detaches, the bootstrap keeps going.
        if timeout == nil, grant == nil, prepared == nil, method == "rows/subscribe" || method == "consent/get",
           let key = pending.first(where: { $0.value.method == method && $0.value.purpose == .bootstrap && $0.value.continuation == nil })?.key {
            let processID = child!.id
            let cancellation = RequestCancellation()
            do {
                return try await withTaskCancellationHandler {
                    try await withCheckedThrowingContinuation { continuation in
                        pending[key]?.continuation = continuation
                        coalescedRequests += 1
                        cancellation.install { [weak self] in Task { await self?.detachCoalesced(key) } }
                    }
                } onCancel: { cancellation.cancel() }
            } catch EngineClientError.rpc(let code, _) where method == "rows/subscribe" && code == WireErrorCode.busy {
                // The background retry cannot complete this caller. Fall through to one ordinary
                // subscription so the lifecycle can reach readiness on this same session.
                if Task.isCancelled { throw EngineClientError.interrupted(.notSent) }
                guard handshaken, child?.id == processID, epochProbe == nil, !epochUncertain else { throw EngineClientError.notReady }
            }
        }
        let parameters = try wireJSON(params)
        if let grant, let userAction { try registerIntent(grant, action: userAction) }
        let cancellation = RequestCancellation()
        let reservedID: WireRequestID?
        if let prepared {
            let processID = child!.id
            let id = try nextID()
            reservedID = id
            await prepared(id)
            guard handshaken, child?.id == processID, epochProbe == nil, !epochUncertain else { throw EngineClientError.notReady }
            if Task.isCancelled { throw EngineClientError.interrupted(.notSent) }
        } else { reservedID = nil }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                do {
                    let key = try enqueue(method, params: parameters, purpose: purpose, grant: grant, pluginTool: pluginTool, timeout: bound, reservedID: reservedID, continuation: continuation)
                    cancellation.install { [weak self] in Task { await self?.cancelRequest(key) } }
                } catch {
                    if let grant { retireIntent(requestID: grant.requestId, unlessCommitted: false) }
                    continuation.resume(throwing: error)
                }
            }
        } onCancel: { cancellation.cancel() }
    }
    public func subscribeRows(timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("rows/subscribe", WireEmpty(), timeout: timeout) }
    public func consent(timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("consent/get", WireEmpty(), timeout: timeout) }
    /// An engine without the capability rejects the unknown field, so it gets the grant that is saved whole or not at all.
    static func supported(_ value: WireConsentGrantParams, by capabilities: Set<String>) throws -> WireConsentGrantParams {
        guard value.partial != nil, !capabilities.contains(partialGrant) else { return value }
        return try WireConsentGrantParams(requestId: value.requestId, expectStoreEpoch: value.expectStoreEpoch, expectGeneration: value.expectGeneration,
            consentTextVersion: value.consentTextVersion, allow: value.allow, deny: value.deny, stopHistory: value.stopHistory, forget: value.forget, keychain: value.keychain)
    }
    public func grant(_ requested: WireConsentGrantParams, userAction: EngineUserAction? = nil, timeout: Duration? = nil) async throws -> EngineRequestCompletion {
        let value = try Self.supported(requested, by: capabilities)
        // Scope ids only: no account, key or keychain value.
        func ids(_ list: [String]?) -> String { "[" + (list ?? []).map(DiagnosticsLog.safeID).joined(separator: ",") + "]" }
        let scopes = "allow=\(ids(value.allow)) deny=\(ids(value.deny)) forget=\(ids(value.forget)) client=\(logTag)"
        DiagnosticsLog.shared.notice("consent", "grant requested " + scopes)
        do {
            let completion = try await request("consent/grant", value, timeout: timeout, grant: value, userAction: userAction)
            DiagnosticsLog.shared.notice("consent", "grant accepted " + scopes)
            return completion
        } catch {
            DiagnosticsLog.shared.notice("consent", "grant failed error=\(DiagnosticsLog.errorName(error)) " + scopes)
            throw error
        }
    }
    public func refresh(_ value: WireRefreshRequestParams, timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("refresh/request", value, timeout: timeout) }
    public func refresh(_ value: WireRefreshRequestParams, timeout: Duration? = nil,
                        prepared: @escaping @Sendable (WireRequestID) async -> Void) async throws -> EngineRequestCompletion {
        try await request("refresh/request", value, timeout: timeout, prepared: prepared)
    }
    public func history(_ value: WireHistoryQueryParams, timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("history/query", value, timeout: timeout) }
    public func diagnostics(timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("diagnostics/get", WireEmpty(), timeout: timeout) }
    public func acknowledgeUnread(_ value: WireUnreadAcknowledgeParams, in context: EngineDeliveryContext,
                                  timeout: Duration? = nil) async throws -> EngineRequestCompletion {
        guard isCurrent(context) else { throw EngineClientError.staleValue }
        return try await request("unread/acknowledge", value, timeout: timeout)
    }
    public func configureDesktopNotices(_ policy: WireDesktopNoticeSettings, in context: EngineDeliveryContext) async throws {
        guard isCurrent(context) else { throw EngineClientError.staleValue }
        _ = try await request("desktopNotices/configure", policy, timeout: nil)
    }
    public func cockpit(timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("cockpit/query", WireEmpty(), timeout: timeout) }
    public func cockpit(hiddenSubscriptions: [String], timeout: Duration?) async throws -> EngineRequestCompletion {
        // An engine without the capability rejects the parameter. Its reply names no hidden subscription, and the page reads that.
        guard !hiddenSubscriptions.isEmpty, capabilities.contains("cockpitVisibleScopeV1") else { return try await cockpit(timeout: timeout) }
        return try await request("cockpit/query", WireCockpitQueryParams(hiddenSubscriptions: hiddenSubscriptions), timeout: timeout)
    }
    public func surfaces(_ value: WireSurfacesQueryParams, timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("surfaces/query", value, timeout: timeout) }
    public func pluginInstall(_ value: WirePluginInstallParams, timeout: Duration? = nil) async throws -> EngineRequestCompletion {
        try await request("plugin/install", value, timeout: timeout, pluginTool: value.tool)
    }
    public func readerKey(_ method: EngineReaderKeyMethod, _ params: WireReaderKeyParams, timeout: Duration? = nil) async throws -> EngineRequestCompletion {
        try await request(method.rawValue, params, timeout: timeout)
    }
    public func publication(timeout: Duration? = nil) async throws -> EngineRequestCompletion {
        try await request("publication/get", WireEmpty(), timeout: timeout)
    }
    public func historyImportStart(_ value: WireHistoryImportStartParams, timeout: Duration? = nil) async throws -> EngineRequestCompletion {
        try await request("history/import_start", value, timeout: timeout)
    }
    public func historyImportStatus(timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("history/import_status", WireEmpty(), timeout: timeout) }
    public func historyImportCancel(timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("history/import_cancel", WireEmpty(), timeout: timeout) }
    public func historyImportRemove(timeout: Duration? = nil) async throws -> EngineRequestCompletion { try await request("history/import_remove", WireEmpty(), timeout: timeout) }
}

final class RequestCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private var action: (@Sendable () -> Void)?
    func install(_ action: @escaping @Sendable () -> Void) {
        lock.lock(); self.action = action; let run = cancelled; lock.unlock()
        if run { action() }
    }
    func cancel() {
        lock.lock(); cancelled = true; let run = action; lock.unlock(); run?()
    }
}
