// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
import ModelPlanEngineStoreCore

final class EngineStoreCoreTests: XCTestCase {
    private let features: [EngineFeature] = [.rows, .consent, .history, .cockpit, .publication, .pluginInstall, .diagnostics]

    private func capture<T: Decodable>(_ type: T.Type, _ file: String) throws -> T {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
        return try WireDecoder.decode(type, from: Data(contentsOf: root.appendingPathComponent(file)))
    }

    private func bytes<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(value)
    }

    private func context(_ generation: UInt64 = 7, epoch: String = "synthetic-store-epoch") -> EngineDeliveryContext {
        .init(sessionID: "synthetic-store-session", floor: .init(storeEpoch: epoch, generation: generation), revision: generation)
    }

    private func reply<T: Codable & Sendable>(_ value: T, _ generation: UInt64 = 7) throws -> EngineReply<T> {
        let current = context(generation)
        return .init(envelope: try .init(sessionId: current.sessionID, storeEpoch: current.floor.storeEpoch,
                                        consentGeneration: generation, data: value), delivery: current)
    }

    private func seed() throws -> [EngineClientEvent] {
        let current = context()
        let grant = EngineGrantResult(receipt: try capture(WireConsentReceipt.self, "WireConsentReceipt.json"),
                                      committedAt: current.floor, delivery: current, supersededByLaterConsent: false)
        return [
            .connection(.ready(current)), .context(current),
            .rowsChanged(try reply(capture(WireRowsSnapshot.self, "WireRowsSnapshot.json")), invalidRowCount: 2),
            .consentChanged(try reply(capture(WireConsentFacts.self, "WireConsentFacts.json"))),
            .response(requestID: .string("history"), .history(try reply(capture(WireHistoryPage.self, "WireHistoryPage.json")))),
            .response(requestID: .string("cockpit"), .cockpit(try reply(capture(WireCockpitData.self, "WireCockpitData.json")))),
            .response(requestID: .string("publication"), .publication(try reply(capture(WirePublicationResult.self, "WirePublicationResult.json")))),
            .response(requestID: .string("plugin"), .pluginInstall(try reply(capture(WirePluginInstallResult.self, "WirePluginInstallResult.json")))),
            .response(requestID: .string("diagnostics"), .diagnostics(try reply(capture(WireDiagnostics.self, "WireDiagnostics.json")))),
            .response(requestID: .string("refresh"), .refresh(try reply([capture(WireRefreshScheduled.self, "WireRefreshScheduled.json")]))),
            .response(requestID: .string("grant"), .grant(grant)),
            .health(try reply(capture(WireHealth.self, "WireHealth.json")))
        ]
    }

    private func assertEmptyPrivate(_ snapshot: EngineStoreSnapshot, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertNil(snapshot.delivery, file: file, line: line)
        XCTAssertNil(snapshot.lastResponseRequestID, file: file, line: line)
        XCTAssertNil(snapshot.acceptedRows, file: file, line: line)
        XCTAssertNil(snapshot.rows, file: file, line: line)
        XCTAssertEqual(snapshot.invalidRowCount, 0, file: file, line: line)
        XCTAssertNil(snapshot.consent, file: file, line: line)
        XCTAssertNil(snapshot.acceptedConsent, file: file, line: line)
        XCTAssertNil(snapshot.history, file: file, line: line)
        XCTAssertNil(snapshot.cockpit, file: file, line: line)
        XCTAssertNil(snapshot.publication, file: file, line: line)
        XCTAssertNil(snapshot.pluginInstall, file: file, line: line)
        XCTAssertNil(snapshot.lastPluginInstall, file: file, line: line)
        XCTAssertNil(snapshot.diagnostics, file: file, line: line)
        XCTAssertNil(snapshot.refresh, file: file, line: line)
        XCTAssertNil(snapshot.lastGrant, file: file, line: line)
        XCTAssertNil(snapshot.health, file: file, line: line)
        XCTAssertTrue(snapshot.failures.isEmpty, file: file, line: line)
    }

    func testPluginInstallPairSequenceCannotBorrowAnUnrelatedResponseID() throws {
        let result = try capture(WirePluginInstallResult.self, "WirePluginInstallResult.json")
        let diagnostics = try capture(WireDiagnostics.self, "WireDiagnostics.json")
        let ids: [WireRequestID] = [.string("install-a"), .signed(9_007_199_254_740_993), .unsigned(UInt64.max)]
        var core = EngineStoreCore()
        XCTAssertNil(core.snapshot.lastPluginInstall)
        for id in ids {
            _ = core.apply(.response(requestID: id, .pluginInstall(try reply(result))))
            let pair = try XCTUnwrap(core.snapshot.lastPluginInstall)
            XCTAssertEqual(pair.requestID, id)
            XCTAssertEqual(try bytes(pair.result), try bytes(result))
            // This used to make lastResponseRequestID + pluginInstall a false pair.
            _ = core.apply(.response(requestID: .string("unrelated"), .diagnostics(try reply(diagnostics))))
            XCTAssertEqual(core.snapshot.lastResponseRequestID, .string("unrelated"))
            XCTAssertEqual(core.snapshot.lastPluginInstall?.requestID, id)
            XCTAssertEqual(try bytes(core.snapshot.lastPluginInstall?.result), try bytes(result))
            XCTAssertEqual(try bytes(core.snapshot.pluginInstall), try bytes(result))
            XCTAssertEqual(pair.requestID, id, "previous snapshot pair is a value")
        }
        _ = core.apply(.clearPrivateViews(.init(revision: 8, reason: .generationAdvanced,
                                                previous: context(), nextFloor: context(8).floor)))
        XCTAssertNil(core.snapshot.lastPluginInstall)
        XCTAssertNil(core.snapshot.pluginInstall)
        _ = core.apply(.response(requestID: .string("after-clear"), .diagnostics(try reply(diagnostics, 8))))
        XCTAssertNil(core.snapshot.lastPluginInstall)
    }

    func testLiveFactoryUsesAcceptedConsentEventsAndClearWithdrawsAuthority() async throws {
        let current = context(), next = context(8)
        let facts = try capture(WireConsentFacts.self, "WireConsentFacts.json")
        let accepted = try reply(facts), fresh = try reply(facts, 8)
        let invalidation = EngineInvalidation(revision: 8, reason: .generationAdvanced, previous: current, nextFloor: next.floor)
        try await MainActor.run {
            var core = EngineStoreCore()
            let factory = EngineConsentGrantFactory { (core.snapshot.delivery, core.snapshot.acceptedConsent) }
            struct Intent: EngineConsentGrantIntent {
                let requestID = "settings-gesture"
                let allowIDs: [String]
                let denyIDs: [String] = [], forgetIDs: [String] = [], keychainIDs: [String] = []
            }
            let intent = Intent(allowIDs: [facts.scopes[0].scope])
            _ = core.apply(.context(current))
            XCTAssertThrowsError(try factory.make(intent)) { XCTAssertEqual($0 as? EngineConsentGrantError, .missingConsentFacts) }
            _ = core.apply(.consentChanged(accepted))
            XCTAssertEqual(try factory.make(intent).expectGeneration, 7)
            XCTAssertEqual(try factory.make(intent).consentTextVersion, facts.consentTextVersion)
            _ = core.apply(.context(next))
            XCTAssertThrowsError(try factory.make(intent)) { XCTAssertEqual($0 as? EngineConsentGrantError, .staleConsentFacts) }
            _ = core.apply(.response(requestID: .string("current-consent"), .consent(fresh)))
            XCTAssertEqual(try factory.make(intent).expectGeneration, 8)
            _ = core.apply(.clearPrivateViews(invalidation))
            XCTAssertNil(core.snapshot.acceptedConsent)
            XCTAssertThrowsError(try factory.make(intent)) { XCTAssertEqual($0 as? EngineConsentGrantError, .missingContext) }
        }
    }

    func testInitialStateAndConnectionEventsTable() {
        var core = EngineStoreCore()
        XCTAssertEqual(core.snapshot.connection, .idle)
        assertEmptyPrivate(core.snapshot)
        let states: [EngineConnectionState] = [.starting, .ready(context()), .restarting(attempt: 1, delay: .seconds(1)), .stopped(.requested), .idle]
        for state in states {
            guard case .none = core.apply(.connection(state)) else { return XCTFail("connection must not request a clear") }
            XCTAssertEqual(core.snapshot.connection, state)
            assertEmptyPrivate(core.snapshot)
        }
    }

    func testCapturedValueEventSequencePreservesEveryDonorField() throws {
        var core = EngineStoreCore()
        for event in try seed() {
            guard case .none = core.apply(event) else { return XCTFail("ordinary values must not request a clear") }
        }
        let snapshot = core.snapshot
        XCTAssertEqual(snapshot.connection, .ready(context()))
        XCTAssertEqual(snapshot.delivery, context())
        XCTAssertEqual(snapshot.lastResponseRequestID, .string("grant"))
        XCTAssertEqual(try bytes(snapshot.rows), try bytes(capture(WireRowsSnapshot.self, "WireRowsSnapshot.json")))
        XCTAssertEqual(snapshot.acceptedRows?.delivery, context())
        XCTAssertEqual(snapshot.acceptedRows?.sequence, snapshot.rows?.sequence)
        XCTAssertEqual(snapshot.invalidRowCount, 2)
        XCTAssertEqual(try bytes(snapshot.consent), try bytes(capture(WireConsentFacts.self, "WireConsentFacts.json")))
        XCTAssertEqual(try bytes(snapshot.history), try bytes(capture(WireHistoryPage.self, "WireHistoryPage.json")))
        XCTAssertEqual(try bytes(snapshot.cockpit), try bytes(capture(WireCockpitData.self, "WireCockpitData.json")))
        XCTAssertEqual(try bytes(snapshot.publication), try bytes(capture(WirePublicationResult.self, "WirePublicationResult.json")))
        XCTAssertEqual(try bytes(snapshot.pluginInstall), try bytes(capture(WirePluginInstallResult.self, "WirePluginInstallResult.json")))
        XCTAssertEqual(try bytes(snapshot.diagnostics), try bytes(capture(WireDiagnostics.self, "WireDiagnostics.json")))
        XCTAssertEqual(try bytes(snapshot.refresh), try bytes([capture(WireRefreshScheduled.self, "WireRefreshScheduled.json")]))
        XCTAssertEqual(try bytes(snapshot.lastGrant?.receipt), try bytes(capture(WireConsentReceipt.self, "WireConsentReceipt.json")))
        XCTAssertEqual(snapshot.lastGrant?.committedAt, context().floor)
        XCTAssertEqual(try bytes(snapshot.health), try bytes(capture(WireHealth.self, "WireHealth.json")))
    }

    func testClearTableResetsEveryPrivateFieldBeforeReturningEffect() throws {
        let reasons: [EngineInvalidationReason] = [.generationAdvanced, .epochChanged, .connectionLost, .stopped, .protocolFault]
        for reason in reasons {
            var core = EngineStoreCore()
            for event in try seed() { _ = core.apply(event) }
            for feature in features { _ = core.apply(.featureFailure(feature, .featureDecode(feature))) }
            XCTAssertNotNil(core.snapshot.rows)
            XCTAssertEqual(core.snapshot.failures.count, features.count)
            let invalidation = EngineInvalidation(revision: 8, reason: reason, previous: context(), nextFloor: context(8).floor)
            let effect = core.apply(.clearPrivateViews(invalidation))
            // Immediate state, before a native wrapper handles the returned effect.
            assertEmptyPrivate(core.snapshot)
            XCTAssertEqual(core.snapshot.connection, .ready(context()))
            guard case .clearPrivateViews(let returned) = effect else { XCTFail("missing clear effect: \(reason)"); continue }
            XCTAssertEqual(returned.revision, invalidation.revision)
            XCTAssertEqual(returned.reason, reason)
            XCTAssertEqual(returned.previous, invalidation.previous)
            XCTAssertEqual(returned.nextFloor, invalidation.nextFloor)
        }
    }

    func testFailureAndRecoverySequenceTableKeepsIndependentRows() throws {
        let rows = try capture(WireRowsSnapshot.self, "WireRowsSnapshot.json")
        let consent = try capture(WireConsentFacts.self, "WireConsentFacts.json")
        let history = try capture(WireHistoryPage.self, "WireHistoryPage.json")
        let diagnostics = try capture(WireDiagnostics.self, "WireDiagnostics.json")
        let cockpit = try capture(WireCockpitData.self, "WireCockpitData.json")
        let publication = try capture(WirePublicationResult.self, "WirePublicationResult.json")
        let plugin = try capture(WirePluginInstallResult.self, "WirePluginInstallResult.json")
        let recoveries: [(EngineFeature, EngineClientEvent)] = [
            (.rows, .rowsChanged(try reply(rows), invalidRowCount: 3)),
            (.rows, .response(requestID: .string("rows"), .rows(try reply(rows), invalidRowCount: 3))),
            (.consent, .consentChanged(try reply(consent))),
            (.consent, .response(requestID: .string("consent"), .consent(try reply(consent)))),
            (.history, .response(requestID: .string("history"), .history(try reply(history)))),
            (.cockpit, .response(requestID: .string("cockpit"), .cockpit(try reply(cockpit)))),
            (.publication, .response(requestID: .string("publication"), .publication(try reply(publication)))),
            (.pluginInstall, .response(requestID: .string("plugin"), .pluginInstall(try reply(plugin)))),
            (.diagnostics, .response(requestID: .string("diagnostics"), .diagnostics(try reply(diagnostics))))
        ]
        for (recovered, recovery) in recoveries {
            var core = EngineStoreCore()
            for event in try seed() { _ = core.apply(event) }
            for feature in features {
                _ = core.apply(.featureFailure(feature, .featureDecode(feature)))
                _ = core.apply(.featureFailure(feature, .unsupportedCapability))
                XCTAssertEqual(try bytes(core.snapshot.rows), try bytes(rows), "independent rows changed: \(feature)")
                XCTAssertEqual(try bytes(core.snapshot.history), try bytes(history))
            }
            XCTAssertEqual(core.snapshot.failures.map(\.feature), features)
            for failure in core.snapshot.failures {
                guard case .unsupportedCapability = failure.error else { return XCTFail("latest failure was lost") }
            }
            _ = core.apply(recovery)
            XCTAssertEqual(core.snapshot.failures.map(\.feature), features.filter { $0 != recovered })
            XCTAssertEqual(try bytes(core.snapshot.rows), try bytes(rows))
        }
    }

    func testHistoricalReceiptSequenceTableNeverReplacesCurrentFactsOrContext() throws {
        let current = context(9)
        let facts = try capture(WireConsentFacts.self, "WireConsentFacts.json")
        let receipt = try capture(WireConsentReceipt.self, "WireConsentReceipt.json")
        let requests: [(WireRequestID, EngineConsentFloor?)] = [
            (.string("historical"), context(7).floor),
            (.signed(9_007_199_254_740_993), context(8).floor),
            (.unsigned(UInt64.max), nil)
        ]
        var core = EngineStoreCore()
        for event in try seed() { _ = core.apply(event) }
        _ = core.apply(.context(current))
        _ = core.apply(.consentChanged(try reply(facts, 9)))
        let originalRows = try bytes(core.snapshot.rows)
        for (id, committedAt) in requests {
            let result = EngineGrantResult(receipt: receipt, committedAt: committedAt, delivery: current,
                                           supersededByLaterConsent: true)
            _ = core.apply(.response(requestID: id, .grant(result)))
            XCTAssertEqual(core.snapshot.delivery, current)
            XCTAssertEqual(try bytes(core.snapshot.consent), try bytes(facts))
            XCTAssertEqual(try bytes(core.snapshot.rows), originalRows)
            XCTAssertEqual(core.snapshot.lastResponseRequestID, id)
            XCTAssertEqual(core.snapshot.lastGrant?.committedAt, committedAt)
            XCTAssertEqual(core.snapshot.lastGrant?.delivery, current)
            XCTAssertEqual(core.snapshot.lastGrant?.supersededByLaterConsent, true)
        }
    }

    func testClearThenFreshValuesSequenceDoesNotRestoreOtherPrivateFeatures() throws {
        var core = EngineStoreCore()
        for event in try seed() { _ = core.apply(event) }
        _ = core.apply(.clearPrivateViews(.init(revision: 8, reason: .epochChanged,
                                              previous: context(), nextFloor: context(1, epoch: "new-epoch").floor)))
        assertEmptyPrivate(core.snapshot)
        let fresh = context(1, epoch: "new-epoch")
        _ = core.apply(.context(fresh))
        let rows = try capture(WireRowsSnapshot.self, "WireRowsSnapshot.json")
        let response = EngineReply(envelope: try WireEnvelope(sessionId: fresh.sessionID,
                                    storeEpoch: fresh.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: fresh)
        _ = core.apply(.response(requestID: .signed(42), .rows(response, invalidRowCount: 0)))
        XCTAssertEqual(core.snapshot.delivery, fresh)
        XCTAssertEqual(core.snapshot.acceptedRows?.delivery, fresh)
        XCTAssertEqual(core.snapshot.acceptedRows?.sequence, rows.sequence)
        XCTAssertEqual(try bytes(core.snapshot.rows), try bytes(rows))
        XCTAssertNil(core.snapshot.history)
        XCTAssertNil(core.snapshot.consent)
        XCTAssertNil(core.snapshot.cockpit)
        XCTAssertNil(core.snapshot.publication)
        XCTAssertNil(core.snapshot.pluginInstall)
        XCTAssertNil(core.snapshot.lastGrant)
        XCTAssertNil(core.snapshot.diagnostics)
        XCTAssertNil(core.snapshot.refresh)
        XCTAssertNil(core.snapshot.health)
        XCTAssertTrue(core.snapshot.failures.isEmpty)
    }

    func testRepeatedEmptyClearStillRequestsNativeViewClearing() {
        var core = EngineStoreCore()
        for revision in [UInt64(1), UInt64(2)] {
            let invalidation = EngineInvalidation(revision: revision, reason: .connectionLost, previous: nil, nextFloor: nil)
            let effect = core.apply(.clearPrivateViews(invalidation))
            assertEmptyPrivate(core.snapshot)
            XCTAssertEqual(core.snapshot.connection, .idle)
            guard case .clearPrivateViews(let returned) = effect else { XCTFail("empty clear lost its effect"); continue }
            XCTAssertEqual(returned.revision, revision)
            XCTAssertNil(returned.previous)
            XCTAssertNil(returned.nextFloor)
        }
    }

    func testReceiptAloneCannotCreateCurrentConsentOrContext() throws {
        var core = EngineStoreCore()
        let result = EngineGrantResult(receipt: try capture(WireConsentReceipt.self, "WireConsentReceipt.json"),
                                      committedAt: context(7).floor, delivery: context(9), supersededByLaterConsent: true)
        _ = core.apply(.response(requestID: .string("metadata-only"), .grant(result)))
        XCTAssertNil(core.snapshot.delivery)
        XCTAssertNil(core.snapshot.consent)
        XCTAssertNil(core.snapshot.rows)
        XCTAssertEqual(core.snapshot.lastGrant?.committedAt, context(7).floor)
        XCTAssertEqual(core.snapshot.lastResponseRequestID, .string("metadata-only"))
    }
}
