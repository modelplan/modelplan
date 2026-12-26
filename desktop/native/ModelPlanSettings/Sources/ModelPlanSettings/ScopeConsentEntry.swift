// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire

/// Retained presentation boundary for the product entry's already-admitted events.
/// The owner supplies the existing client and, when available, its authoritative
/// grant factory. Constructing the entry does not start a client or send a request.
@MainActor public final class ScopeConsentEntry {
    public let controller: ScopeConsentController
    public let view: SettingsScopeConsentView
    /// The product entry attaches the local-history import here; Settings shows it when present.
    public var historyImport: HistoryImportModel?
    /// G3-45: vendor marks for the tool rows; the app supplies its checked marks.
    public var markImage: (@MainActor (String) -> NSImage?)? { didSet { view.setMarkImage(markImage) } }
    /// D90: the engine seam for the optional manual key. Setting it shows the key area in Settings.
    public var readerKeys: ReaderKeyBackend? { didSet { view.readerKeys = readerKeys } }

    public init(client: any EngineClient, ready: @escaping @MainActor () -> Bool,
                makeGrant: (@MainActor (ScopeConsentIntent) throws -> WireConsentGrantParams)? = nil,
                language: SettingsLanguage = .fallback,buildSigning:ScopeConsentBuildSigning = .current) {
        let commands = EngineClientScopeConsentCommands(client: client, ready: ready, makeGrant: makeGrant)
        let controller = ScopeConsentController(commands: commands)
        self.controller = controller
        self.view = SettingsScopeConsentView(controller: controller, language: language,buildSigning:buildSigning,compactTools:true)
    }
    /// The native Settings renderer and non-windowed journey share this replacement boundary.
    public func retainingNonConsentRows(_ rows:[SettingsRow]) -> [SettingsRow] {
        rows.filter{$0.key != .detectedReaders && $0.key != .optionalReaders}
    }

    /// Only call from the owner’s accepted event fanout, synchronously on the main actor.
    public func acceptedFacts(_ facts: WireConsentFacts) { controller.receiveAcceptedFacts(facts) }
    public func acceptedHistoryImport(_ status: WireHistoryImportStatus) { historyImport?.receive(status) }
    public func acceptedRows(_ rows: WireRowsSnapshot) { controller.receiveAcceptedRows(rows) }
    public func acceptedPluginResult(requestID: WireRequestID, result: WirePluginInstallResult) {
        controller.receiveAcceptedPluginResult(requestID: requestID, result: result)
    }
    /// Clear on the owner's delivery turn before it acknowledges invalidation.
    public func clearPrivateViews() { controller.clearAcceptedPrivateState(); historyImport?.invalidate() }
    public func suspend() { view.suspend() }
}
