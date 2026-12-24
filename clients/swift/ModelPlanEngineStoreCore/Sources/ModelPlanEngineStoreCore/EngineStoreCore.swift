// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineClient
import ModelPlanWire

public struct EngineStoreFeatureFailure: Sendable {
    public let feature: EngineFeature
    public let error: EngineClientError
}

/// Request identity and result from the same accepted response event.
public struct EngineAcceptedPluginInstall: Sendable {
    public let requestID: WireRequestID
    public let result: WirePluginInstallResult
}

/// Identity of the exact snapshot held by the store, including valid empty snapshots.
public struct RowsAcceptance: Sendable, Equatable {
    public let delivery: EngineDeliveryContext
    public let sequence: UInt64
}

/// UI-owned accepted values only. No credential payload or protocol reducer.
public struct EngineStoreSnapshot: Sendable {
    public internal(set) var connection: EngineConnectionState = .idle
    public internal(set) var delivery: EngineDeliveryContext?
    public internal(set) var lastResponseRequestID: WireRequestID?
    public internal(set) var rows: WireRowsSnapshot?
    public internal(set) var acceptedRows: RowsAcceptance?
    public internal(set) var invalidRowCount = 0
    public internal(set) var acceptedConsent: EngineReply<WireConsentFacts>?
    public var consent: WireConsentFacts? { acceptedConsent?.envelope.data }
    public internal(set) var history: WireHistoryPage?
    public internal(set) var cockpit: WireCockpitData?
    /// The finished Glance and widget rows; ask for them again at `nextChangeAt`, on `rows/changed` and on a preference change.
    public internal(set) var surfaces: WireSurfaces?
    public internal(set) var publication: WirePublicationResult?
    /// The latest local-history import status the engine reported (progress, outcome, coverage).
    public internal(set) var historyImport: WireHistoryImportStatus?
    public internal(set) var lastPluginInstall: EngineAcceptedPluginInstall?
    public var pluginInstall: WirePluginInstallResult? { lastPluginInstall?.result }
    public internal(set) var diagnostics: WireDiagnostics?
    public internal(set) var refresh: [WireRefreshScheduled]?
    public internal(set) var lastGrant: EngineGrantResult?
    public internal(set) var health: WireHealth?
    public internal(set) var failures: [EngineStoreFeatureFailure] = []
}

/// Applying values does not acknowledge the client's delivery barrier.
public enum EngineStoreEffect: Sendable {
    case none
    case clearPrivateViews(EngineInvalidation)
}

/// Pure storage of already-admitted events. The client owns protocol admission;
/// the native wrapper owns synchronous UI/cache clearing and acknowledgement.
public struct EngineStoreCore: Sendable {
    public private(set) var snapshot = EngineStoreSnapshot()

    public init() {}

    public mutating func apply(_ event: EngineClientEvent) -> EngineStoreEffect {
        switch event {
        case .connection(let connection):
            snapshot.connection = connection
        case .clearPrivateViews(let invalidation):
            let connection = snapshot.connection
            snapshot = EngineStoreSnapshot()
            snapshot.connection = connection
            return .clearPrivateViews(invalidation)
        case .context(let context):
            snapshot.delivery = context
        case .response(let requestID, let response):
            snapshot.lastResponseRequestID = requestID
            apply(response, requestID: requestID)
        case .rowsChanged(let reply, let count):
            acceptRows(reply, invalidRowCount: count)
        case .consentChanged(let reply):
            snapshot.acceptedConsent = reply
            succeeded(.consent)
        case .health(let reply):
            snapshot.health = reply.envelope.data
        case .featureFailure(let feature, let error):
            snapshot.failures.removeAll { $0.feature == feature }
            snapshot.failures.append(.init(feature: feature, error: error))
        }
        return .none
    }

    private mutating func apply(_ response: EngineResponse, requestID: WireRequestID) {
        switch response {
        case .rows(let reply, let count):
            acceptRows(reply, invalidRowCount: count)
        case .consent(let reply):
            snapshot.acceptedConsent = reply
            succeeded(.consent)
        case .grant(let result):
            // Historical receipts are transaction metadata, never current facts
            // or a replacement delivery context/authorization.
            snapshot.lastGrant = result
        case .refresh(let reply):
            snapshot.refresh = reply.envelope.data
        case .memberRefresh:
            break // delivered to the request-specific observer, never retained as global state
        case .desktopNoticesConfigured:
            succeeded(.desktopNotices)
        case .unreadAcknowledged:
            succeeded(.unread)
        case .history(let reply):
            snapshot.history = reply.envelope.data
            succeeded(.history)
        case .cockpit(let reply):
            snapshot.cockpit = reply.envelope.data
            succeeded(.cockpit)
        case .pluginInstall(let reply):
            snapshot.lastPluginInstall = .init(requestID: requestID, result: reply.envelope.data)
            succeeded(.pluginInstall)
        case .publication(let reply):
            snapshot.publication = reply.envelope.data
            succeeded(.publication)
        case .diagnostics(let reply):
            snapshot.diagnostics = reply.envelope.data
            succeeded(.diagnostics)
        case .readerKey, .readerKeyHandoff:
            succeeded(.readerKey) // delivered to the request-specific observer, never retained as global state
        case .surfaces(let reply):
            snapshot.surfaces = reply.envelope.data
            succeeded(.surfaces)
        case .historyImport(let reply):
            snapshot.historyImport = reply.envelope.data
            succeeded(.historyImport)
        }
    }

    private mutating func acceptRows(_ reply: EngineReply<WireRowsSnapshot>, invalidRowCount: Int) {
        snapshot.rows = reply.envelope.data
        snapshot.acceptedRows = .init(delivery: reply.delivery, sequence: reply.envelope.data.sequence)
        snapshot.invalidRowCount = invalidRowCount
        succeeded(.rows)
    }

    private mutating func succeeded(_ feature: EngineFeature) {
        snapshot.failures.removeAll { $0.feature == feature }
    }

}
