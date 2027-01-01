// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

extension EngineClientEvent {
    public var hasFreshCodexRow: Bool {
        let snapshot: WireRowsSnapshot
        switch self {
        case .rowsChanged(let reply, _), .response(_, .rows(let reply, _)):
            snapshot = reply.envelope.data
        default: return false
        }
        return snapshot.projection.rows.contains {
            $0.kind == .tool && !$0.invalid && $0.id == "codex" && $0.state == .fresh
        }
    }
}

extension ProcessEngineClient {
    /// Connection changes, private-view clears and feature failures, by fixed name only, in the app log.
    func logDiagnostics(_ event: EngineClientEvent) {
        let tag = "client=" + logTag
        switch event {
        case .connection(let state):
            switch state {
            case .idle: DiagnosticsLog.shared.info("engine", "connection idle \(tag)")
            case .starting: DiagnosticsLog.shared.info("engine", "connection starting \(tag)")
            case .ready: DiagnosticsLog.shared.info("engine", "connection ready \(tag) server=\(DiagnosticsLog.safeID(serverVersion ?? "unknown"))")
            case .restarting(let attempt, let delay):
                let ms = delay.components.seconds * 1_000 + delay.components.attoseconds / 1_000_000_000_000_000
                DiagnosticsLog.shared.notice("engine", "connection lost; restart attempt=\(attempt) delayMs=\(ms) \(tag)")
            case .stopped(let reason):
                DiagnosticsLog.shared.record("engine", reason == .requested ? .info : .error, "connection stopped reason=\(reason) \(tag)")
            }
        case .clearPrivateViews(let invalidation):
            DiagnosticsLog.shared.info("engine", "clear views reason=\(invalidation.reason) revision=\(invalidation.revision) \(tag)")
        case .featureFailure(let feature, let error):
            DiagnosticsLog.shared.notice("engine", "feature failure feature=\(feature) error=\(DiagnosticsLog.errorName(error)) \(tag)")
        default: break
        }
    }
    func emit(_ event: EngineClientEvent, bytes: Int = 256, revision expected: UInt64? = nil,
              request key: String? = nil, error: EngineClientError? = nil, data: Bool = false, clear: UInt64? = nil,
              ready: Bool = false, receipt: Bool = false, epoch: String? = nil) {
        logDiagnostics(event)
        var item = ClientDelivery(event: event, bytes: bytes, revision: expected, epoch: epoch, requestKey: key)
        item.completionError = error
        item.isData = data; item.clearRevision = clear; item.ready = ready; item.receiptMetadata = receipt
        if data {
            if case .rowsChanged = event {
                deliveries.removeAll { if case .rowsChanged = $0.event { return true }; return false }
            }
            if deliveries.count >= 64 || deliveries.reduce(0, { $0 + $1.bytes }) + bytes > 32 << 20 {
                if let process = child { ended(process.id, protocolFault: true) }
                return
            }
            deliveries.append(item)
        } else {
            if controls.count >= 256 || controls.reduce(0, { $0 + $1.bytes }) + bytes > 4 << 20 {
                consumerStalled(); return
            }
            if clear != nil { controls.insert(item, at: 0) }
            else if case .context = event { controls.insert(item, at: 0) }
            else if ready { controls.insert(item, at: min(1, controls.count)) }
            else { controls.append(item) }
        }
        pumpDelivery()
    }
    func pumpDelivery() {
        guard delivering == nil else { return }
        while !controls.isEmpty || (!gateClosed && !deliveries.isEmpty) {
            let controlIndex = controls.firstIndex { !$0.receiptMetadata || !gateClosed }
            var item: ClientDelivery
            if let controlIndex { item = controls.remove(at: controlIndex) }
            else if !gateClosed && !deliveries.isEmpty { item = deliveries.removeFirst() }
            else { return }
            if item.receiptMetadata, case .response(let id, .grant(let grant)) = item.event, let current = context,
               item.epoch == current.floor.storeEpoch {
                item.event = .response(requestID: id, .grant(EngineGrantResult(receipt: grant.receipt,
                    committedAt: grant.committedAt, delivery: current,
                    supersededByLaterConsent: grant.committedAt.map { $0.generation < current.floor.generation } ?? grant.supersededByLaterConsent)))
            }
            if let expected = item.revision, expected != revision, !item.receiptMetadata {
                if let key = item.requestKey { finishRequest(key, error: .staleValue) }
                continue
            }
            if item.isData && gateClosed { deliveries.insert(item, at: 0); return }
            if item.receiptMetadata, let epoch = item.epoch, epoch != floor?.storeEpoch {
                if let key = item.requestKey { finishRequest(key, error: .supersededEpoch(requestID: pending[key]?.grant?.requestId)) }
                continue
            }
            if let key = item.requestKey, pending[key] == nil, !item.receiptMetadata { continue }
            delivering = item
            let consumer = self.consumer
            if LaunchTimingLog.startupProbe != nil && item.event.hasFreshCodexRow {
                LaunchTimingLog.shared.mark("codex-handoff")
            }
            deliveryTask = Task { [weak self] in
                await consumer.consume(item.event)
                await self?.deliveryAcknowledged(item.id)
            }
            deliveryTimer = Task { [weak self, timeout = runtime.consumerTimeout] in
                do { try await Task.sleep(for: timeout); await self?.consumerStalled(id: item.id) } catch {}
            }
            return
        }
    }
    func deliveryAcknowledged(_ id: UUID) {
        guard let item = delivering, item.id == id else { return }
        deliveryTimer?.cancel(); deliveryTimer = nil; deliveryTask = nil
        if let clear = item.clearRevision, clear == revision {
            if consumerBlocked { consumerBlocked = false }
            if epochProbe == nil, !epochUncertain, handshaken, let current = context, authoritative(current.floor.storeEpoch) {
                clearWaiting = nil; gateClosed = false
                if !stopped && !stopping && !requiresRetry && !consumerBlocked && child != nil {
                    deliveryAuthority.replace(with: current)
                }
                emit(.context(current), revision: revision)
                emit(.connection(.ready(current)), revision: revision, ready: true)
                attemptCredentials()
            }
        }
        if item.revision == revision {
            let delivered: UInt64?
            switch item.event {
            case .rowsChanged(let reply, _): delivered = reply.envelope.data.sequence
            case .response(_, .rows(let reply, _)): delivered = reply.envelope.data.sequence
            default: delivered = nil
            }
            switch item.event {
            case .consentChanged, .response(_, .consent): deliveredConsentRevision = revision
            default: break
            }
            if let delivered {
                deliveredSequence = delivered; deliveredRowRevision = revision
                for (key, waiting) in pending {
                    if let threshold = waiting.waitsForSequence, threshold <= delivered { finishRequest(key) }
                }
            }
        }
        if let key = item.requestKey { finishRequest(key, error: item.completionError) }
        if deliveredRowRevision == revision && deliveredConsentRevision == revision {
            rowsBootstrapRetry?.cancel(); rowsBootstrapRetry = nil; rowsBootstrapBusyCount = 0
        }
        if item.ready, let current = context, item.revision == revision, !gateClosed {
            let waiters = starts; starts.removeAll()
            for waiter in waiters.values { waiter.resume(returning: current) }
            bootstrap()
        }
        delivering = nil
        if stallRecoveryPending { resumeAfterStall() }
        pumpDelivery()
    }
    /// Recovery contract (step 5): the stalled consume has returned, so no second callback can overlap it. Start a
    /// fresh session through the supervisor's budget (a consumer that keeps stalling ends in its cooldown).
    func resumeAfterStall() {
        stallRecoveryPending = false
        guard !stopping, child == nil else { return }
        consumerBlocked = false; stopped = false; requiresRetry = false
        // The budget's decision for the stalled session (macrev2-994-1). The stalled child was being reaped since the
        // stall: if that reap (or its re-reap loop) is still running, it relaunches once the child is gone; otherwise
        // the relaunch waits out the decision now.
        decideRelaunch(planned: false)
        if unreapedProcess != nil { requiresRetry = true }
        if restartTask == nil && unreapedProcess == nil { relaunchWhenDue() }
    }
    func consumerStalled(id: UUID? = nil) {
        if let id, delivering?.id != id { return }
        guard !consumerBlocked else { return }
        deliveryAuthority.replace(with: nil)
        consumerBlocked = true; stopped = true; requiresRetry = true; stallRecoveryPending = true
        deliveryTask?.cancel(); deliveryTimer?.cancel()
        // The outstanding consume may be non-cooperative. Do not create another
        // concurrent callback. A sticky clear follows it when it eventually returns.
        failRequests(.interrupted(.cancelled)); failStarts(.interrupted(.cancelled))
        controls.removeAll(); deliveries.removeAll()
        if let process = child { ended(process.id, protocolFault: true) }
        else { invalidate(.protocolFault, next: floor) }
        emit(.connection(.stopped(.consumerUnavailable)))
    }
    func invalidate(_ reason: EngineInvalidationReason, next: EngineConsentFloor?) {
        deliveryAuthority.replace(with: nil)
        let previous = context
        if revision == UInt64.max { stopped = true; failRequests(.protocolViolation); return }
        revision += 1; gateClosed = true; clearWaiting = revision
        if let next { floor = next }
        facts = nil
        rowsBootstrapRetry?.cancel(); rowsBootstrapRetry = nil; rowsBootstrapBusyCount = 0
        for (key, waiting) in pending where waiting.waitsForSequence != nil { finishRequest(key, error: .staleValue) }
        retireCredentials(reason: reason)
        let obsolete = deliveries
        deliveries.removeAll()
        for item in obsolete { if let key = item.requestKey { finishRequest(key, error: .staleValue) } }
        emit(.clearPrivateViews(EngineInvalidation(revision: revision, reason: reason,
            previous: previous, nextFloor: next)), clear: revision)
    }
    func authoritative(_ epoch: String) -> Bool { !epoch.isEmpty && epoch != "unavailable" && epoch != "legacy" }
    func adopt(_ stamp: EngineConsentFloor) -> Bool {
        guard authoritative(stamp.storeEpoch), !retiredEpochs.contains(stamp.storeEpoch) else { return false }
        if let old = floor {
            if old.storeEpoch == stamp.storeEpoch {
                guard stamp.generation >= old.generation else { return false }
            } else { retiredEpochs.insert(old.storeEpoch) }
        }
        epochUncertain = false
        if floor != stamp || gateClosed {
            let changedEpoch = floor?.storeEpoch != stamp.storeEpoch
            invalidate(changedEpoch ? .epochChanged : .generationAdvanced, next: stamp)
        }
        return true
    }
    /// Header observation precedes id/sequence de-duplication and data decoding.
    func observe(_ stamp: EngineConsentFloor) -> Bool {
        guard authoritative(stamp.storeEpoch) else {
            epochUncertain = true
            if !gateClosed { invalidate(.epochChanged, next: nil) }
            return false
        }
        if retiredEpochs.contains(stamp.storeEpoch) { return false }
        guard let old = floor else { beginEpochProbe(); return false }
        if old.storeEpoch != stamp.storeEpoch {
            beginEpochProbe()
            return false
        }
        guard epochProbe == nil, !epochUncertain, stamp.generation >= old.generation else { return false }
        if stamp.generation > old.generation { invalidate(.generationAdvanced, next: stamp) }
        return true
    }
    func beginEpochProbe() {
        guard epochProbe == nil, child != nil, handshaken else { return }
        epochUncertain = true
        invalidate(.epochChanged, next: nil)
        // Invalidates old private waiters without replaying any of them. Grants
        // are reconciled separately; their old-epoch outcome is not new success.
        for (key, entry) in pending where entry.purpose == .request {
            finishRequest(key, error: .supersededEpoch(requestID: entry.grant?.requestId))
        }
        if retiredEpochs.count >= 16 {
            // A fresh pipe cannot contain queued frames from retired epochs.
            // This controlled reconnect uses the same clear/unknown-outcome rules.
            if let process = child { ended(process.id, protocolFault: false, planned: true) }
            return
        }
        do { epochProbe = try enqueue("consent/get", params: .object([:]), purpose: .epochProbe, timeout: runtime.requestTimeout) }
        catch { emit(.featureFailure(.consent, .staleValue)); scheduleEpochProbeRetry() }
    }
    /// Recovery contract (step 5): a failed or timed-out epoch probe is asked again after 1, 2, 4 ... at most 30 s, while
    /// the epoch stays uncertain on the same child. The delivery gate stays closed until it is confirmed.
    func scheduleEpochProbeRetry() {
        guard epochProbeRetry == nil, let id = child?.id, epochUncertain, !stopped, !stopping else { return }
        epochProbeAttempts += 1
        let delay = min(30, pow(2, Double(min(epochProbeAttempts - 1, 5)))), sleep = runtime.sleep
        epochProbeRetry = Task { [weak self] in
            do { try await sleep(.seconds(delay)); try Task.checkCancellation() } catch { return }
            await self?.retryEpochProbe(id)
        }
    }
    func retryEpochProbe(_ id: UUID) {
        epochProbeRetry = nil
        guard child?.id == id, handshaken, epochUncertain, epochProbe == nil, !stopped, !stopping else { return }
        do { epochProbe = try enqueue("consent/get", params: .object([:]), purpose: .epochProbe, timeout: runtime.requestTimeout) }
        catch { scheduleEpochProbeRetry() }
    }
    func bootstrap() {
        guard handshaken, !gateClosed, !stopped, !stopping, let id = child?.id else { return }
        // Acknowledged facts belong to one delivery revision. The session watermark survives a clear.
        for (method, accepted) in [("consent/get", deliveredConsentRevision), ("rows/subscribe", deliveredRowRevision)] {
            guard accepted != revision, !pending.values.contains(where: { $0.method == method }) else { continue }
            if method == "rows/subscribe", hasRowsForRevision { continue }
            do { _ = try enqueue(method, params: .object([:]), purpose: .bootstrap, timeout: runtime.requestTimeout) }
            catch { retryBusyRowsBootstrap(id, error: .localBusy) }
        }
    }

    /// Four quick retries, then 1, 2, 4 ... at most 30 s while accepted facts are missing.
    static func rowsBootstrapRetryDelay(attempt: Int) -> Duration {
        attempt <= 4 ? .milliseconds(250) : .seconds(min(30, pow(2, Double(min(attempt - 5, 5)))))
    }
    func retryBusyRowsBootstrap(_ id: UUID, error: EngineClientError) {
        guard child?.id == id, !gateClosed, !stopped, !stopping, rowsBootstrapRetry == nil,
              deliveredRowRevision != revision || deliveredConsentRevision != revision else { return }
        if rowsBootstrapBusyCount == 4 {
            if deliveredRowRevision != revision { emit(.featureFailure(.rows, error)) }
            if deliveredConsentRevision != revision { emit(.featureFailure(.consent, error)) }
        }
        rowsBootstrapBusyCount += 1
        let sleep = runtime.sleep, expected = revision
        let delay = Self.rowsBootstrapRetryDelay(attempt: rowsBootstrapBusyCount)
        rowsBootstrapRetry = Task { [weak self] in
            do { try await sleep(delay); try Task.checkCancellation() }
            catch { return }
            await self?.resumeRowsBootstrap(id, revision: expected)
        }
    }
    func resumeRowsBootstrap(_ id: UUID, revision expected: UInt64) {
        guard child?.id == id, revision == expected else { return }
        rowsBootstrapRetry = nil
        bootstrap()
    }

    func receive(_ id: UUID, bytes: Data) {
        guard child?.id == id else { return }
        do {
            switch try IncomingFrame(bytes) {
            case .success(let rpcID, let envelope):
                guard envelope.sessionId == sessionID else { return }
                let key = requestKey(rpcID)
                if let entry = pending[key], entry.purpose == .initialize {
                    if case .object(let fields) = envelope.data, case .string(let version) = fields["protocolVersion"],
                       version.split(separator: ".").first != WireProtocol.version.split(separator: ".").first {
                        protocolMismatch(); return
                    }
                    let result = try decodeEnvelope(envelope, as: WireInitializeResult.self).value
                    if let minimum = configuration.minimumServerVersion,
                       !meetsMinimumServerVersion(result.data.serverVersion, minimum: minimum) {
                        protocolMismatch(); return
                    }
                    capabilities = Set(result.data.capabilities); serverVersion = result.data.serverVersion; handshaken = true
                    LaunchTimingLog.shared.mark("engine-handshake")
                    finishRequest(key); sendSystemSignals(); sendExclusions()
                    if !adopt(EngineConsentFloor(storeEpoch: envelope.storeEpoch, generation: envelope.consentGeneration)) {
                        epochUncertain = true; invalidate(.epochChanged, next: nil)
                        emit(.featureFailure(.consent, .notReady))
                        initializationFailed(id, error: .notReady)
                    }
                    return
                }
                if let entry = pending[key], entry.purpose == .epochProbe, epochProbe == key {
                    let result = try decodeEnvelope(envelope, as: WireConsentFacts.self).value
                    epochProbe = nil; epochProbeAttempts = 0; finishRequest(key)
                    if adopt(EngineConsentFloor(storeEpoch: result.storeEpoch, generation: result.consentGeneration)) {
                        facts = result
                    } else { emit(.featureFailure(.consent, .staleValue)) }
                    return
                }
                let stamp = EngineConsentFloor(storeEpoch: envelope.storeEpoch, generation: envelope.consentGeneration)
                // Same-epoch historical receipts are validated metadata, not a
                // projection. They are the sole below-floor result exception.
                if let entry = pending[key], let grant = entry.grant, floor?.storeEpoch != stamp.storeEpoch {
                    _ = observe(stamp)
                    finishRequest(key, error: .supersededEpoch(requestID: grant.requestId))
                    return
                }
                let historical = pending[key]?.method == "consent/grant" && floor?.storeEpoch == stamp.storeEpoch && stamp.generation < (floor?.generation ?? 0)
                if !observe(stamp) && !historical {
                    if pending[key] != nil { finishRequest(key, error: .staleValue) }
                    return
                }
                guard let entry = pending[key], let current = context else { return }
                if entry.purpose == .credentialResult {
                    if let operation = entry.credentialOperation {
                        for (provider, waiting) in credentialRequests where waiting.request.operationId == operation { waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider) }
                    }
                    finishRequest(key); return
                }
                if entry.purpose == .credentialProbe {
                    facts = try decodeEnvelope(envelope, as: WireConsentFacts.self).value
                    finishRequest(key); attemptCredentials(); bootstrap(); return
                }
                try response(entry, key: key, envelope: envelope, context: current, bytes: bytes.count)
            case .failure(let failure):
                guard failure.error.data.sessionId == sessionID else { return }
                let key = failure.id.map(requestKey)
                if failure.error.code == WireErrorCode.protocolMismatch, let key, pending[key]?.purpose == .initialize { protocolMismatch(); return }
                if let epoch = failure.error.data.storeEpoch, let generation = failure.error.data.consentGeneration {
                    _ = observe(EngineConsentFloor(storeEpoch: epoch, generation: generation))
                }
                if let key, let entry = pending[key] {
                    let error = EngineClientError.rpc(code: failure.error.code, context: failure.error.data)
                    if (entry.method == "rows/subscribe" || entry.method == "consent/get"),
                       failure.error.code == WireErrorCode.consentChanged,
                       entry.purpose == .bootstrap || entry.purpose == .request {
                        if failure.error.data.storeEpoch == nil || failure.error.data.consentGeneration == nil {
                            beginEpochProbe()
                        }
                    }
                    if entry.purpose == .initialize { initializationFailed(id, error: error); return }
                    if entry.purpose == .epochProbe { epochProbe = nil; emit(.featureFailure(.consent, error)); scheduleEpochProbeRetry() }
                    if entry.purpose == .request, gateClosed {
                        emit(.featureFailure(entry.method == "history/query" ? .history : .consent, error), revision: revision, request: key, error: error)
                    } else { finishRequest(key, error: error) }
                }
            case .notification(let method, let envelope):
                guard envelope.sessionId == sessionID else { return }
                guard observe(EngineConsentFloor(storeEpoch: envelope.storeEpoch, generation: envelope.consentGeneration)), let current = context else { return }
                switch method {
                case "rows/changed":
                    let result = try decodeEnvelope(envelope, as: WireRowsSnapshot.self)
                    guard acceptSequence(result.value.data.sequence) else { return }
                    let event = EngineClientEvent.rowsChanged(EngineReply(envelope: result.value, delivery: current), invalidRowCount: result.invalidRowCount)
                    if LaunchTimingLog.startupProbe != nil && event.hasFreshCodexRow {
                        LaunchTimingLog.shared.mark("codex-decoded")
                    }
                    emit(event, bytes: bytes.count, revision: revision, data: true)
                case "consent/changed":
                    let result = try decodeEnvelope(envelope, as: WireConsentFacts.self).value
                    facts = result; validateIntentsAgainstFacts(result.data)
                    emit(.consentChanged(EngineReply(envelope: result, delivery: current)), bytes: bytes.count, revision: revision)
                    attemptCredentials()
                case "engine/health":
                    let result = try decodeEnvelope(envelope, as: WireHealth.self).value
                    emit(.health(EngineReply(envelope: result, delivery: current)), bytes: bytes.count, revision: revision)
                case "credentials/request":
                    let result = try decodeEnvelope(envelope, as: WireCredentialRequest.self).value
                    credentialRequested(result)
                default: break // Minor-version notification; header fencing still ran.
                }
            }
        } catch {
            if let error = error as? EngineClientError, case .featureDecode = error { return }
            ended(id, protocolFault: true)
        }
    }
    /// A snapshot already acknowledged or on its way to the ordered consumer for this revision.
    var hasRowsForRevision: Bool {
        if deliveredRowRevision == revision { return true }
        func containsRows(_ item: ClientDelivery) -> Bool {
            guard item.revision == revision else { return false }
            switch item.event {
            case .rowsChanged, .response(_, .rows): return true
            default: return false
            }
        }
        if let delivering, containsRows(delivering) { return true }
        return deliveries.contains { item in
            containsRows(item) && (item.requestKey.map { pending[$0] != nil } ?? true)
        }
    }
    func acceptSequence(_ next: UInt64, requestedSnapshot: Bool = false) -> Bool {
        if let sequence {
            if next < sequence { return false }
            if next == sequence && (!requestedSnapshot || hasRowsForRevision) { return false }
        }
        sequence = next
        return true
    }
    func response(_ entry: ClientPending, key: String, envelope: WireEnvelope<WireJSONValue>, context: EngineDeliveryContext, bytes: Int) throws {
        let feature: EngineFeature
        switch entry.method {
        case "rows/subscribe": feature = .rows
        case "consent/get", "consent/grant": feature = .consent
        case "history/query": feature = .history
        case "cockpit/query": feature = .cockpit
        case "unread/acknowledge": feature = .unread
        case "desktopNotices/configure": feature = .desktopNotices
        case "surfaces/query": feature = .surfaces
        case "publication/get": feature = .publication
        case "plugin/install": feature = .pluginInstall
        case "readerkey/set", "readerkey/test", "readerkey/remove", "readerkey/status", "readerkey/handoff", "readerkey/moved", "readerkey/kept": feature = .readerKey
        case "history/import_start", "history/import_status", "history/import_cancel", "history/import_remove": feature = .historyImport
        case "refresh/request": feature = .rows
        default: feature = .diagnostics
        }
        do {
            let result: EngineResponse
            var rowCount = 0
            var metadata = false
            switch entry.method {
            case "rows/subscribe":
                let decoded = try decodeEnvelope(envelope, as: WireRowsSnapshot.self)
                guard acceptSequence(decoded.value.data.sequence, requestedSnapshot: true) else {
                    if deliveredRowRevision == revision, let deliveredSequence, deliveredSequence >= decoded.value.data.sequence { finishRequest(key) }
                    else if hasRowsForRevision { pending[key]?.waitsForSequence = decoded.value.data.sequence }
                    else { finishRequest(key, error: .staleValue) }
                    return
                }
                rowCount = decoded.invalidRowCount
                LaunchTimingLog.shared.mark("engine-first-rows")
                result = .rows(EngineReply(envelope: decoded.value, delivery: context), invalidRowCount: rowCount)
                if LaunchTimingLog.startupProbe != nil && EngineClientEvent.response(requestID: entry.id, result).hasFreshCodexRow {
                    LaunchTimingLog.shared.mark("codex-decoded")
                }
            case "consent/get":
                let decoded = try decodeEnvelope(envelope, as: WireConsentFacts.self).value
                facts = decoded; validateIntentsAgainstFacts(decoded.data); attemptCredentials()
                result = .consent(EngineReply(envelope: decoded, delivery: context))
            case "consent/grant":
                let decoded = try decodeEnvelope(envelope, as: WireConsentReceipt.self).value
                guard let grant = entry.grant, decoded.data.requestId == grant.requestId,
                      !decoded.data.committed || decoded.data.committedGeneration == decoded.consentGeneration else { throw EngineClientError.protocolViolation }
                let committed = decoded.data.committed ? EngineConsentFloor(storeEpoch: decoded.storeEpoch, generation: decoded.data.committedGeneration!) : nil
                let historic = decoded.consentGeneration < context.floor.generation
                metadata = true; pending[key]?.receiptKnown = true; pending[key]?.committedAt = committed
                matchReceipt(grant, receipt: decoded, historical: historic)
                result = .grant(EngineGrantResult(receipt: decoded.data, committedAt: committed, delivery: context, supersededByLaterConsent: historic))
            case "refresh/request":
                if entry.memberRefresh {
                    result = .memberRefresh(EngineReply(envelope: try decodeEnvelope(envelope, as: WireMemberRefreshResult.self).value, delivery: context))
                } else {
                    result = .refresh(EngineReply(envelope: try decodeEnvelope(envelope, as: [WireRefreshScheduled].self).value, delivery: context))
                }
            case "unread/acknowledge":
                _ = try decodeEnvelope(envelope, as: WireEmpty.self)
                result = .unreadAcknowledged
            case "desktopNotices/configure":
                _ = try decodeEnvelope(envelope, as: WireEmpty.self)
                result = .desktopNoticesConfigured
            case "history/query": result = .history(EngineReply(envelope: try decodeEnvelope(envelope, as: WireHistoryPage.self).value, delivery: context))
            case "cockpit/query": result = .cockpit(EngineReply(envelope: try decodeEnvelope(envelope, as: WireCockpitData.self).value, delivery: context))
            case "surfaces/query": result = .surfaces(EngineReply(envelope: try decodeEnvelope(envelope, as: WireSurfaces.self).value, delivery: context))
            case "publication/get": result = .publication(EngineReply(envelope: try decodeEnvelope(envelope, as: WirePublicationResult.self).value, delivery: context))
            case "plugin/install":
                let decoded = try decodeEnvelope(envelope, as: WirePluginInstallResult.self).value
                guard decoded.data.tool == entry.pluginTool else { throw EngineClientError.protocolViolation }
                pending[key]?.receiptKnown = true
                result = .pluginInstall(EngineReply(envelope: decoded, delivery: context))
            case "readerkey/handoff":
                let decoded = try decodeEnvelope(envelope, as: WireReaderKeyHandoff.self).value
                pending[key]?.receiptKnown = true
                result = .readerKeyHandoff(EngineReply(envelope: decoded, delivery: context))
            case "readerkey/set", "readerkey/test", "readerkey/remove", "readerkey/status", "readerkey/moved", "readerkey/kept":
                let decoded = try decodeEnvelope(envelope, as: WireReaderKeyResult.self).value
                pending[key]?.receiptKnown = true
                result = .readerKey(EngineReply(envelope: decoded, delivery: context))
            case "history/import_start", "history/import_status", "history/import_cancel", "history/import_remove":
                result = .historyImport(EngineReply(envelope: try decodeEnvelope(envelope, as: WireHistoryImportStatus.self).value, delivery: context))
            case "diagnostics/get": result = .diagnostics(EngineReply(envelope: try decodeEnvelope(envelope, as: WireDiagnostics.self).value, delivery: context))
            default: throw EngineClientError.protocolViolation
            }
            emit(.response(requestID: entry.id, result), bytes: bytes, revision: revision, request: key,
                 data: ["rows/subscribe", "history/query", "cockpit/query", "surfaces/query", "publication/get", "plugin/install"].contains(entry.method), receipt: metadata, epoch: envelope.storeEpoch)
        } catch {
            if let grant = entry.grant, !entry.receiptKnown {
                finishRequest(key, error: .mutationOutcomeUnknown(requestID: grant.requestId, expected: EngineConsentFloor(storeEpoch: grant.expectStoreEpoch, generation: grant.expectGeneration)))
            } else { finishRequest(key, error: .featureDecode(feature)) }
            emit(.featureFailure(feature, .featureDecode(feature)))
            // Valid envelope / bad method data is isolated to this feature.
        }
    }
}
