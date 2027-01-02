// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

struct CredentialIntent {
    let action: EngineUserAction
    let grant: WireConsentGrantParams
    let payload: Data
    let session: String
    let expires: Double
    var committed: EngineConsentFloor?
    var consumed = false
}
struct CredentialWaiting {
    let request: WireCredentialRequest
    let stamp: EngineConsentFloor
    let session: String
    let expires: Double
    var timer: Task<Void, Never>?
    // Retain the admission stamp until the write finishes, but never admit
    // another agent call or timeout reply after a result has been queued.
    var resultQueued = false
}
struct CredentialWorker {
    let operation: String
    let stamp: EngineConsentFloor
    let session: String
    let task: Task<Void, Never>
    var retired = false
}
/// A login on its way to the engine. The queued frame may be written only after `confirmed`: the engine answered a
/// consent probe while this frame was the next one to write.
struct CredentialHandover {
    let operation: EngineCredentialOperation
    let result: WireCredentialResult
    var confirmed = false
}

extension ProcessEngineClient {
    /// P2-54: the pasted keys ModelPlan keeps in its own Keychain items, one fixed scope each.
    static let ownKeyScopes = ["zai": "zai.account_usage.api_key", "opencodego": "opencodego.account_usage.api_key",
                               "deepseek": "deepseek.account_usage.api_key"]
    /// Whether the request names one of those keys under its own scope. The app's vault asks the same question.
    public static func isOwnKey(_ request: WireCredentialRequest) -> Bool { ownKeyScopes[request.provider] == request.scope }

    /// The other tools' saved logins the app may read from the Keychain, one fixed scope each (issue #2984). A grant's
    /// Keychain allow and an engine request are both checked against this one list.
    static let savedLoginScopes = ["claude": "claude.account_usage.saved_login", "zai": "zai.account_usage.saved_login"]
    /// Whether the request names one of those logins by its own provider and scope together.
    static func isSavedLogin(_ request: WireCredentialRequest) -> Bool { savedLoginScopes[request.provider] == request.scope }

    /// Whether the accepted consent lets the app answer the request. ModelPlan's own item needs the consent of its
    /// own scope alone: that scope carries no Keychain choice. Any other tool's login needs its Keychain choice too.
    static func permits(_ request: WireCredentialRequest, by fact: WireConsentScope) -> Bool {
        fact.scope == request.scope && fact.state.rawValue == "allowed" && (isOwnKey(request) || fact.keychain?.rawValue == "allow")
    }

    func registerIntent(_ grant: WireConsentGrantParams, action: EngineUserAction) throws {
        let scopes = (grant.keychain ?? [:]).filter { $0.value.rawValue == "allow" }.map(\.key)
        guard scopes.allSatisfy({ Self.savedLoginScopes.values.contains($0) && grant.allow.contains($0) }) else { throw EngineClientError.invalidConfiguration }
        guard !scopes.isEmpty else { return }
        let now = runtime.now()
        usedActions = usedActions.filter { $0.value > now }
        interactiveRequestIDs = interactiveRequestIDs.filter { $0.value > now }
        guard usedActions[action.id] == nil, usedActions.count < 256,
              grant.requestId.utf8.count <= 128, interactiveRequestIDs[grant.requestId] == nil, interactiveRequestIDs.count < 256,
              grant.expectGeneration == floor?.generation,
              scopes.allSatisfy({ intents[$0] == nil }), grant.expectStoreEpoch == floor?.storeEpoch else { throw EngineClientError.localBusy }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let payload = try encoder.encode(grant)
        usedActions[action.id] = now + 600
        interactiveRequestIDs[grant.requestId] = now + 600
        let session = sessionID
        for scope in scopes {
            intents[scope] = CredentialIntent(action: action, grant: grant, payload: payload, session: session, expires: now + 30)
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(30))
                await self?.expireIntent(scope, action: action.id, session: session)
            }
        }
    }
    func expireIntent(_ scope: String, action: UUID, session: String) {
        if intents[scope]?.action.id == action && intents[scope]?.session == session { intents.removeValue(forKey: scope) }
    }
    func retireIntent(requestID: String, unlessCommitted: Bool) {
        for (scope, intent) in intents where intent.grant.requestId == requestID {
            if !unlessCommitted || intent.committed == nil { intents.removeValue(forKey: scope) }
        }
    }
    func matchReceipt(_ grant: WireConsentGrantParams, receipt: WireEnvelope<WireConsentReceipt>, historical: Bool) {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        let payload = try? encoder.encode(grant)
        for (scope, var intent) in intents where intent.grant.requestId == receipt.data.requestId {
            // A tool that a partial grant refused was not saved: its Keychain item is not read.
            guard receipt.data.committed, !historical,
                  !(receipt.data.refused ?? []).contains(where: { scope.hasPrefix($0.tool + ".") }),
                  receipt.data.committedGeneration == receipt.consentGeneration,
                  intent.session == sessionID, intent.payload == payload,
                  intent.grant.expectStoreEpoch == receipt.storeEpoch,
                  runtime.now() < intent.expires else { intents.removeValue(forKey: scope); continue }
            intent.committed = EngineConsentFloor(storeEpoch: receipt.storeEpoch, generation: receipt.consentGeneration)
            intents[scope] = intent
        }
        attemptCredentials()
    }
    func validateIntentsAgainstFacts(_ facts: WireConsentFacts) {
        for (scope, intent) in intents {
            // Facts captured before this grant are the expected old decision,
            // not a revoke of its not-yet-committed explicit action.
            guard intent.committed != nil || (floor?.generation ?? 0) > intent.grant.expectGeneration else { continue }
            if let fact = facts.scopes.first(where: { $0.scope == scope }),
               fact.state.rawValue != "allowed" || fact.keychain?.rawValue != "allow" {
                intents.removeValue(forKey: scope)
            }
        }
    }
    func retireCredentials(reason: EngineInvalidationReason) {
        for (provider, worker) in credentialWorkers {
            if worker.stamp != floor || reason != .generationAdvanced {
                worker.task.cancel(); credentialWorkers[provider]?.retired = true
            }
        }
        for (provider, waiting) in credentialRequests {
            waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider)
        }
        for (scope, intent) in intents {
            if reason != .generationAdvanced || (intent.committed != nil && intent.committed != floor) {
                intents.removeValue(forKey: scope)
            }
        }
    }
    func credentialRequested(_ envelope: WireEnvelope<WireCredentialRequest>) {
        let request = envelope.data
        // An operation is single-use for this session. A duplicate must not
        // displace its legitimate pending result with a second error result.
        guard !seenCredentialOperations.contains(request.operationId) else { return }
        guard request.operationId.utf8.count <= 128, seenCredentialOperations.count < 256 else {
            if let process = child { ended(process.id, protocolFault: false, planned: true) }
            return
        }
        seenCredentialOperations.insert(request.operationId)
        // An own key is never read interactively: no grant of it carries a Keychain choice.
        guard Self.isSavedLogin(request) || Self.isOwnKey(request) && !request.interactive else {
            sendCredentialOutcome(request.operationId, outcome: "error"); return
        }
        guard credentialRequests[request.provider] == nil else {
            sendCredentialOutcome(request.operationId, outcome: "error"); return
        }
        guard credentialWorkers[request.provider] == nil else {
            // A logically retired, non-cancelable OS call still owns this slot.
            sendCredentialOutcome(request.operationId, outcome: "timeout"); return
        }
        let stamp = EngineConsentFloor(storeEpoch: envelope.storeEpoch, generation: envelope.consentGeneration)
        var waiting = CredentialWaiting(request: request, stamp: stamp, session: sessionID, expires: runtime.now() + 30)
        waiting.timer = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(30)); await self?.credentialExpired(request.provider, operation: request.operationId) } catch {}
        }
        credentialRequests[request.provider] = waiting
        if facts?.storeEpoch != stamp.storeEpoch || facts?.consentGeneration != stamp.generation {
            if !pending.values.contains(where: { $0.purpose == .credentialProbe }) {
                _ = try? enqueue("consent/get", params: .object([:]), purpose: .credentialProbe, timeout: runtime.requestTimeout)
            }
        }
        attemptCredentials()
    }
    func credentialExpired(_ provider: String, operation: String) {
        guard let waiting = credentialRequests[provider], waiting.request.operationId == operation else { return }
        credentialRequests.removeValue(forKey: provider)
        if let worker = credentialWorkers[provider], worker.operation == operation {
            worker.task.cancel(); credentialWorkers[provider]?.retired = true
        }
        intents.removeValue(forKey: waiting.request.scope)
        // Expiry still retires queued admission metadata, but cannot append a
        // second reply after the operation has claimed its result.
        if !waiting.resultQueued { sendCredentialOutcome(operation, outcome: "timeout") }
    }
    func attemptCredentials() {
        guard !gateClosed, let context, let floor else { return }
        for (provider, waiting) in credentialRequests {
            guard !waiting.resultQueued, credentialWorkers[provider] == nil else { continue }
            guard waiting.session == sessionID, waiting.stamp == floor, runtime.now() < waiting.expires else {
                credentialRequests.removeValue(forKey: provider); waiting.timer?.cancel(); continue
            }
            let ownKey = Self.isOwnKey(waiting.request)
            guard let agent = ownKey ? readerKeyAgent : credentialAgent else {
                waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider)
                sendCredentialOutcome(waiting.request.operationId, outcome: "interaction_required"); continue
            }
            guard let facts, facts.storeEpoch == floor.storeEpoch, facts.consentGeneration == floor.generation else { continue }
            guard let fact = facts.data.scopes.first(where: { $0.scope == waiting.request.scope }),
                  Self.permits(waiting.request, by: fact) else {
                waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider)
                sendCredentialOutcome(waiting.request.operationId, outcome: "denied"); continue
            }
            var action: EngineUserAction?
            if waiting.request.interactive {
                guard var intent = intents[waiting.request.scope], intent.session == sessionID,
                      runtime.now() < intent.expires, !intent.consumed else {
                    waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider)
                    sendCredentialOutcome(waiting.request.operationId, outcome: "interaction_required"); continue
                }
                // A valid operation can arrive before its grant receipt. Keep
                // one bounded request, with no OS interaction until exact match.
                guard let committed = intent.committed else { continue }
                guard committed == waiting.stamp else {
                    intents.removeValue(forKey: waiting.request.scope)
                    waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider)
                    sendCredentialOutcome(waiting.request.operationId, outcome: "interaction_required"); continue
                }
                intent.consumed = true; intents[waiting.request.scope] = intent
                action = intent.action
            }
            let request = waiting.request
            let deadline = ContinuousClock.now.advanced(by: .seconds(max(0, waiting.expires - runtime.now())))
            let operation = EngineCredentialOperation(request: request, delivery: context, deadline: deadline, userAction: action,
                confirmConsent: { [weak self] in
                    guard let self else { return false }
                    return await self.credentialConsentFailure(request, delivery: context, deadline: deadline) == nil
                })
            let task = Task { [weak self] in
                let result = await agent.handle(operation)
                await self?.credentialCompleted(provider, operation: operation, result: result)
            }
            credentialWorkers[provider] = CredentialWorker(operation: waiting.request.operationId,
                stamp: waiting.stamp, session: sessionID, task: task)
        }
    }
    func credentialIsCurrent(_ operation: String) -> Bool {
        credentialRequests.values.contains { $0.request.operationId == operation && $0.session == sessionID && $0.stamp == floor && runtime.now() < $0.expires }
    }
    private func credentialConsentFailure(_ credential: WireCredentialRequest, delivery: EngineDeliveryContext,
                                          deadline: ContinuousClock.Instant) async -> WireCredentialOutcome? {
        guard credentialIsCurrent(credential.operationId), !gateClosed, context == delivery else { return .denied }
        let remaining = ContinuousClock.now.duration(to: deadline)
        let checked = (try? await request("consent/get", WireEmpty(), timeout: remaining, purpose: .credentialProbe)) != nil
        guard credentialIsCurrent(credential.operationId), !gateClosed, context == delivery else { return .denied }
        guard checked else { return .error }
        guard facts?.storeEpoch == delivery.floor.storeEpoch, facts?.consentGeneration == delivery.floor.generation,
              facts?.data.scopes.contains(where: {
                  Self.permits(credential, by: $0) && $0.tool == credential.provider && !$0.cleanupPending && $0.disabledReason == nil
              }) == true else { return .denied }
        return nil
    }
    /// Issue #4292: an engine without `keySaveUnconfirmedV1` refuses that outcome; it gets the one it always had.
    static func supported(_ result: WireCredentialResult, by capabilities: Set<String>) -> WireCredentialResult {
        let unsupported = (result.outcome == .saveUnconfirmed && !capabilities.contains(keySaveUnconfirmed))
            || (result.outcome == .removalUnfinished && !capabilities.contains(keyRemovalUnfinished))
        guard unsupported else { return result }
        return try! WireCredentialResult(operationId: result.operationId, outcome: .interactionRequired) // no token: nothing to reject
    }
    func credentialCompleted(_ provider: String, operation: EngineCredentialOperation, result readResult: WireCredentialResult) async {
        guard let worker = credentialWorkers[provider], worker.operation == operation.request.operationId else { return }
        defer { credentialWorkers.removeValue(forKey: provider) }
        guard !worker.retired, credentialIsCurrent(worker.operation), !gateClosed else {
            denyRetiredCredential(worker, deadline: operation.deadline)
            return
        }
        var result = credentialResultAtCurrentTime(readResult, provider: provider)
        if result.outcome == .temporarilyUnavailable, !capabilities.contains(Self.credentialRecovery),
           let plain = try? WireCredentialResult(operationId: result.operationId, outcome: .error) {
            result = plain // An older engine refuses the typed outcome; it gets the one it always had.
        }
        result = Self.supported(result, by: capabilities)
        guard result.operationId == worker.operation,
              ["ok", "canceled", "denied", "not_found", "interaction_required", "timeout", "error", "login_expired", "temporarily_unavailable", "save_unconfirmed", "removal_unfinished"].contains(result.outcome.rawValue),
              result.outcome != .loginExpired || provider == "claude",
              result.outcome != .saveUnconfirmed || Self.isOwnKey(operation.request),
              result.outcome != .removalUnfinished || Self.isOwnKey(operation.request),
              (result.outcome.rawValue == "ok" ? validCredentialToken(result) : result.accessToken == nil && result.expiresAt == nil) else {
            sendCredentialOutcome(worker.operation, outcome: "error")
            if let waiting = credentialRequests.removeValue(forKey: provider) { waiting.timer?.cancel() }
            return
        }
        var reply = result
        if result.outcome.rawValue == "ok" {
            // A durable revoke can precede its Swift notification. Ask the engine for fresh
            // consent after the OS read and before encoding any credential on the pipe.
            let failure = await credentialConsentFailure(operation.request, delivery: operation.delivery, deadline: operation.deadline)
            guard credentialIsCurrent(worker.operation), !gateClosed, context == operation.delivery else {
                denyRetiredCredential(worker, deadline: operation.deadline)
                return
            }
            if let failure {
                reply = try! WireCredentialResult(operationId: worker.operation, outcome: failure)
            } else {
                reply = credentialResultAtCurrentTime(result, provider: provider)
            }
        }
        // Claim the sole result before dropping the worker. A later facts or clear
        // acknowledgement may try to admit the same operation again.
        credentialRequests[provider]?.resultQueued = true
        do {
            let key = try enqueue("credentials/result", params: wireJSON(reply), purpose: .credentialResult, timeout: runtime.requestTimeout)
            pending[key]?.credentialOperation = worker.operation
            // Revalidate before the writer begins this frame, not just at callback.
            if let index = controlWrites.firstIndex(where: { $0.key == key }) {
                controlWrites[index] = ClientWrite(data: controlWrites[index].data, key: key, credentialOperation: worker.operation,
                    handover: reply.outcome == .ok ? CredentialHandover(operation: operation, result: reply) : nil)
            }
        } catch { sendCredentialOutcome(worker.operation, outcome: "error") }
        intents.removeValue(forKey: operation.request.scope)
        // Keep matching metadata until writer admission, but never retain result.
    }
    private func denyRetiredCredential(_ worker: CredentialWorker, deadline: ContinuousClock.Instant) {
        denyRetiredCredential(worker.operation, session: worker.session, stamp: worker.stamp, deadline: deadline)
    }
    private func denyRetiredCredential(_ operation: String, session: String, stamp: EngineConsentFloor, deadline: ContinuousClock.Instant) {
        guard handshaken, sessionID == session, ContinuousClock.now < deadline,
              floor != stamp || epochUncertain else { return }
        sendCredentialOutcome(operation, outcome: "denied")
    }
    /// The writer reached a login that no probe has confirmed for this turn. The turn goes back to the queue, so the
    /// probe (and a revoke that is already queued) is written first; the login stays out of the queue meanwhile.
    func confirmHandover(_ message: ClientWrite, child id: UUID) {
        guard let key = message.key, let handover = message.handover else { return }
        pending[key]?.sent = false
        Task { [weak self] in await self?.finishHandover(message, key: key, handover: handover, child: id) }
    }
    private func finishHandover(_ message: ClientWrite, key: String, handover: CredentialHandover, child id: UUID) async {
        let operation = handover.operation
        let failure = await credentialConsentFailure(operation.request, delivery: operation.delivery, deadline: operation.deadline)
        // A finished request (timeout, disconnect, stop) has already dropped this login.
        guard child?.id == id, pending[key] != nil else { return }
        guard credentialIsCurrent(operation.request.operationId), !gateClosed, context == operation.delivery else {
            handoverWithdrawn(message, child: id)
            return
        }
        let outcome = failure ?? credentialResultAtCurrentTime(handover.result, provider: operation.request.provider).outcome
        guard outcome == .ok else {
            dropHandover(message)
            sendCredentialOutcome(operation.request.operationId, outcome: outcome.rawValue)
            return
        }
        // The answer admits an immediate write only. Behind a frame that is still being written, the login asks again
        // at its next turn; the operation's own expiry bounds that.
        var next = message
        next.handover?.confirmed = !writerRunning
        controlWrites.insert(next, at: 0)
        pumpWriter()
    }
    /// The permission, session or operation behind a login ended before its first byte was written.
    func handoverWithdrawn(_ message: ClientWrite, child id: UUID) {
        guard child?.id == id, let operation = message.handover?.operation else { return }
        dropHandover(message)
        denyRetiredCredential(operation.request.operationId, session: operation.delivery.sessionID,
                              stamp: operation.delivery.floor, deadline: operation.deadline)
    }
    private func dropHandover(_ message: ClientWrite) {
        if let key = message.key { finishRequest(key, error: .interrupted(.cancelled)) }
        for (provider, waiting) in credentialRequests where waiting.request.operationId == message.credentialOperation {
            waiting.timer?.cancel(); credentialRequests.removeValue(forKey: provider)
        }
    }
    private func credentialResultAtCurrentTime(_ result: WireCredentialResult, provider: String) -> WireCredentialResult {
        // The login can expire during the native callback or the consent probe. Send only the reason.
        guard provider == "claude", result.outcome == .ok, let token = result.accessToken, !token.isEmpty,
              token.utf8.count <= 64 << 10, let expiry = credentialExpiry(result), expiry <= Date(),
              let expired = try? WireCredentialResult(operationId: result.operationId, outcome: .loginExpired) else { return result }
        return expired
    }
    func validCredentialToken(_ result: WireCredentialResult) -> Bool {
        guard let token = result.accessToken, !token.isEmpty, token.utf8.count <= 64 << 10 else { return false }
        guard result.expiresAt != nil else { return true }
        return credentialExpiry(result).map { $0 > Date() } ?? false
    }
    private func credentialExpiry(_ result: WireCredentialResult) -> Date? {
        guard let expires = result.expiresAt else { return nil }
        let plain = ISO8601DateFormatter(); plain.formatOptions = [.withInternetDateTime]
        let fractional = ISO8601DateFormatter(); fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return plain.date(from: expires.rawValue) ?? fractional.date(from: expires.rawValue)
    }
    func sendCredentialOutcome(_ operation: String, outcome: String) {
        guard child != nil else { return }
        do {
            let value = try WireCredentialResult(operationId: operation, outcome: WireCredentialOutcome(rawValue: outcome))
            _ = try enqueue("credentials/result", params: wireJSON(value), purpose: .credentialResult, timeout: runtime.requestTimeout)
        } catch { if let process = child { ended(process.id, protocolFault: false) } }
    }
}
