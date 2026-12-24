// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

public enum EngineStopReason: Sendable, Equatable {
    case requested, crashLimit, protocolMismatch, consumerUnavailable, processCleanupFailed
}

public enum EngineConnectionState: Sendable, Equatable {
    case idle, starting
    case ready(EngineDeliveryContext)
    case restarting(attempt: Int, delay: Duration)
    case stopped(EngineStopReason)
}

public enum EngineInvalidationReason: Sendable, Equatable {
    case generationAdvanced, epochChanged, connectionLost, stopped, protocolFault
}

public enum EngineFeature: Sendable, Equatable {
    case rows, consent, history, cockpit, publication, pluginInstall, diagnostics, historyImport, readerKey, unread, surfaces, desktopNotices
}

/// D90: the manual-key methods. The key travels only in the request params.
/// P2-54: `handoff` gives the file's key once to the app that keeps it in the Keychain; `moved` drops the
/// file's key after the item was read back, and `kept` records a newly pasted key that is already in its item.
public enum EngineReaderKeyMethod: String, Sendable, Equatable {
    case set = "readerkey/set", test = "readerkey/test", remove = "readerkey/remove", status = "readerkey/status"
    case handoff = "readerkey/handoff", moved = "readerkey/moved", kept = "readerkey/kept"
}

public enum EngineRequestDisposition: Sendable, Equatable {
    case notSent, cancelled, connectionLost, outcomeUnknown, supersededEpoch
}

/// Bounded local/RPC error categories. No raw frames, stderr or credential payloads.
public enum EngineClientError: Error, Sendable {
    case notReady, localBusy, invalidConfiguration, unsupportedCapability
    case deadlineExceeded(EngineRequestDisposition)
    case interrupted(EngineRequestDisposition)
    case mutationOutcomeUnknown(requestID: String, expected: EngineConsentFloor)
    /// A validated commit remains known even if consumer delivery is interrupted.
    case receiptDeliveryInterrupted(requestID: String, committedAt: EngineConsentFloor)
    case supersededEpoch(requestID: String?)
    case staleValue, protocolViolation, protocolMismatch
    case featureDecode(EngineFeature)
    case rpc(code: Int, context: WireErrorContext)
}

/// Response values have a single ordered delivery path, never a second Task-return path.
public enum EngineResponse: Sendable {
    case rows(EngineReply<WireRowsSnapshot>, invalidRowCount: Int)
    case consent(EngineReply<WireConsentFacts>)
    case grant(EngineGrantResult)
    case refresh(EngineReply<[WireRefreshScheduled]>)
    case memberRefresh(EngineReply<WireMemberRefreshResult>)
    case unreadAcknowledged
    case desktopNoticesConfigured
    case history(EngineReply<WireHistoryPage>)
    case cockpit(EngineReply<WireCockpitData>)
    case pluginInstall(EngineReply<WirePluginInstallResult>)
    case publication(EngineReply<WirePublicationResult>)
    case diagnostics(EngineReply<WireDiagnostics>)
    case readerKey(EngineReply<WireReaderKeyResult>)
    /// Carries a key: for the one caller that asked, never kept as state. Its description is redacted.
    case readerKeyHandoff(EngineReply<WireReaderKeyHandoff>)
    case historyImport(EngineReply<WireHistoryImportStatus>)
    case surfaces(EngineReply<WireSurfaces>)
}

public enum EngineClientEvent: Sendable {
    case connection(EngineConnectionState)
    case clearPrivateViews(EngineInvalidation)
    case context(EngineDeliveryContext)
    case response(requestID: WireRequestID, EngineResponse)
    case rowsChanged(EngineReply<WireRowsSnapshot>, invalidRowCount: Int)
    case consentChanged(EngineReply<WireConsentFacts>)
    case health(EngineReply<WireHealth>)
    case featureFailure(EngineFeature, EngineClientError)
}

/// M0's EngineStore consumes serially, normally on MainActor.
/// Returning acknowledges the event. Clear every private view/cache/cockpit value
/// before returning from clearPrivateViews. consume must not await an RPC whose
/// response requires this same consumer; start follow-up RPCs outside that turn. Do not retain response Tasks as a
/// second private-value publication path. The package owns all protocol gating.
public protocol EngineClientEventConsumer: Sendable {
    func consume(_ event: EngineClientEvent) async
}

/// Protocol only: M0 supplies the Security.framework adapter in U7.
/// Background calls must not prompt. Logical cancellation does not claim to
/// cancel an OS call; the client discards late or mismatched results.
/// Results travel only to the private credentials/result writer, never UI events.
public protocol CredentialAgent: Sendable {
    func handle(_ operation: EngineCredentialOperation) async -> WireCredentialResult
}

/// The single protocol/supervision boundary implemented by ProcessEngineClient.
///
/// The implementation alone owns sessions, sequence, equality-only epochs,
/// generation floors, bounded framing/queues, deadlines and process supervision.
/// It acknowledges clearPrivateViews before delivering higher-stamp responses or
/// completing their requests. Requests return completion only after the ordered
/// consumer acknowledges their response; private values arrive solely as events.
///
/// Every old-child waiter completes exactly once on restart. Sent mutations with
/// no validated receipt report outcomeUnknown, never success. No automatic replay
/// of mutations, plugin operations, credentials or old cursors is implied.
/// Task cancellation sends a bounded $/cancel for the original wire id when sent.
/// nil timeouts select bounded method defaults, not unlimited waits.
public protocol EngineClient: Actor {
    /// A synchronous, thread-safe point-in-time veto for credential callbacks.
    /// True only for the accepted session, epoch, generation and revision after
    /// clear acknowledgement. False during invalidation, stop or restart.
    /// This does not grant scope, reserve validity or cancel an OS operation.
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool
    func supportsCapability(_ capability: String) async -> Bool
    /// The server version from the accepted initialize reply of the current session; nil until one is accepted.
    func acceptedServerVersion() async -> String?
    func start() async throws -> EngineDeliveryContext
    func stop() async
    func retry() async throws -> EngineDeliveryContext
    /// Reports a wake, an unlock or a network change, also while no engine runs. Never waits for the engine.
    func system(_ signal: EngineSystemSignal, at instant: ContinuousClock.Instant) async
    /// Replaces the list of subscriptions the engine must not read (hidden in the app), also while no engine runs.
    /// A request made after this returns is sent after the list. Never waits for the engine.
    func exclude(_ members: [String], revision: UInt64) async
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?,
               timeout: Duration?) async throws -> EngineRequestCompletion
    func refresh(_ request: WireRefreshRequestParams,
                 timeout: Duration?) async throws -> EngineRequestCompletion
    /// Observe the allocated request ID before the request is enqueued. The callback
    /// cannot send a request and is awaited before any bytes of this call are written.
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?,
                 prepared: @escaping @Sendable (WireRequestID) async -> Void) async throws -> EngineRequestCompletion
    func history(_ query: WireHistoryQueryParams,
                 timeout: Duration?) async throws -> EngineRequestCompletion
    func acknowledgeUnread(_ request: WireUnreadAcknowledgeParams, in context: EngineDeliveryContext,
                           timeout: Duration?) async throws -> EngineRequestCompletion
    func configureDesktopNotices(_ policy: WireDesktopNoticeSettings, in context: EngineDeliveryContext) async throws
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion
    /// The same query, with the verified subscriptions the app hides: the comparison's "all" scope leaves them out (AUD-05).
    func cockpit(hiddenSubscriptions: [String], timeout: Duration?) async throws -> EngineRequestCompletion
    /// The finished rows of the native Glance and widget (`surfacesV1`); the reply is a `.surfaces` response.
    func surfaces(_ query: WireSurfacesQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion
    func pluginInstall(_ request: WirePluginInstallParams,
                       timeout: Duration?) async throws -> EngineRequestCompletion
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion
    func readerKey(_ method: EngineReaderKeyMethod, _ params: WireReaderKeyParams,
                   timeout: Duration?) async throws -> EngineRequestCompletion
    /// Local usage-history import (metadata only). Start answers at once with the running status;
    /// poll `historyImportStatus`; cancel stops it without writing; remove deletes exactly the
    /// imported rows. Each reply is a `.historyImport` response.
    func historyImportStart(_ request: WireHistoryImportStartParams, timeout: Duration?) async throws -> EngineRequestCompletion
    func historyImportStatus(timeout: Duration?) async throws -> EngineRequestCompletion
    func historyImportCancel(timeout: Duration?) async throws -> EngineRequestCompletion
    func historyImportRemove(timeout: Duration?) async throws -> EngineRequestCompletion
}

extension EngineClient {
    public func cockpit(hiddenSubscriptions: [String], timeout: Duration?) async throws -> EngineRequestCompletion {
        try await cockpit(timeout: timeout)
    }
    public func configureDesktopNotices(_ policy: WireDesktopNoticeSettings, in context: EngineDeliveryContext) async throws {
        throw EngineClientError.unsupportedCapability
    }
    public func acknowledgeUnread(_ request: WireUnreadAcknowledgeParams, in context: EngineDeliveryContext,
                                  timeout: Duration?) async throws -> EngineRequestCompletion {
        throw EngineClientError.unsupportedCapability
    }
    /// A client without the native-forms query reports it unsupported.
    public func surfaces(_ query: WireSurfacesQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        throw EngineClientError.unsupportedCapability
    }
    /// A client without the manual-key methods reports them unsupported.
    public func readerKey(_ method: EngineReaderKeyMethod, _ params: WireReaderKeyParams,
                          timeout: Duration?) async throws -> EngineRequestCompletion {
        throw EngineClientError.unsupportedCapability
    }
    public func supportsCapability(_ capability: String) async -> Bool { false }
    public func system(_ signal: EngineSystemSignal, at instant: ContinuousClock.Instant) async {}
    public func exclude(_ members: [String], revision: UInt64) async {}
    public func acceptedServerVersion() async -> String? { nil }
    public func historyImportStart(_ request: WireHistoryImportStartParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    public func historyImportStatus(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    public func historyImportCancel(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    public func historyImportRemove(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    public func refresh(_ request: WireRefreshRequestParams, timeout: Duration?,
                        prepared: @escaping @Sendable (WireRequestID) async -> Void) async throws -> EngineRequestCompletion {
        // A client without the pre-send seam must not invent a correlation ID.
        throw EngineClientError.unsupportedCapability
    }
}
