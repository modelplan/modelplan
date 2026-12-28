// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

/// Audit D (consent, Settings and privacy): first-run completion after an engine rejection, the
/// first-run import trigger, removing coverage-only imported history, and the live login-item state.
@MainActor final class ConsentPrivacyAuditDTests: XCTestCase {
    private func controller(_ engine: ScopeConsentTestClient) -> ScopeConsentController {
        ScopeConsentController(commands: EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs, partial: intent.partial ? true : nil)
        }))
    }
    private func receipt(_ requestID: String, code: WireReceiptCode = .ok) throws -> EngineGrantResult {
        let floor = EngineConsentFloor(storeEpoch: "synthetic", generation: 2)
        return .init(receipt: try WireConsentReceipt(requestId: requestID, committed: true, committedGeneration: 2, code: code),
                     committedAt: floor, delivery: .init(sessionID: "synthetic", floor: floor, revision: 1), supersededByLaterConsent: false)
    }

    /// The codes of the refused saves in a log of this test alone, which is what the diagnostics export takes.
    private func refusalCodes() -> () throws -> [String] {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-refusal-" + UUID().uuidString + ".log")
        let log = RotatingLogFile(url: url)
        DiagnosticsLog.shared.configure(app: log, engine: nil)
        addTeardownBlock { DiagnosticsLog.shared.configure(app: nil, engine: nil); try? FileManager.default.removeItem(at: url) }
        return {
            log.flush()
            let marker = " notice [consent] save failed error="
            return ((try? String(contentsOf: url, encoding: .utf8)) ?? "").split(separator: "\n").compactMap { line in
                line.range(of: marker).map { String(line[$0.upperBound...]) }
            }
        }
    }
    /// The engine's answer to a partial grant that could not save the Cursor choice.
    private func refusedCursor(_ requestID: String, savedOthers: Bool) throws -> EngineGrantResult {
        let floor = EngineConsentFloor(storeEpoch: "synthetic", generation: savedOthers ? 2 : 1)
        let receipt = try WireConsentReceipt(requestId: requestID, committed: savedOthers, committedGeneration: savedOthers ? 2 : nil,
            code: savedOthers ? .ok : .rejected, refused: [try .init(tool: "cursor", reason: "reader_unavailable")])
        return .init(receipt: receipt, committedAt: savedOthers ? floor : nil,
                     delivery: .init(sessionID: "synthetic", floor: floor, revision: 1), supersededByLaterConsent: false)
    }

    private typealias Path = (scope: String, tool: String, state: WireConsentState)
    /// Accepted facts with these paths, all found on this Mac. Claude's saved login needs the Keychain, not decided yet.
    private func facts(_ paths: [Path]) throws -> WireConsentFacts {
        let scopes = try paths.map { path -> WireConsentScope in
            try WireConsentScope(scope: path.scope, tool: path.tool, route: .savedLoginApi, detected: true, retired: false, state: path.state,
                                 defaultCheck: false, keychain: path.tool == "claude" ? .unset : nil, cleanupPending: false)
        }
        return try WireConsentFacts(consentTextVersion: 17, scopes: scopes)
    }

    /// Finding 1: the same rejection from Settings is a failed request too, so the user can retry.
    func testEngineRejectedSettingsGrantIsAFailedRequest() async throws {
        let engine = ScopeConsentTestClient()
        await engine.failGrant(.rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic")))
        let controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true)
        let request = try XCTUnwrap(controller.requestAllow())
        await controller.confirm(request.id)
        if case .idle = controller.phase {} else { XCTFail("an explicit rejection leaves nothing pending") }
        if case .requestFailed = controller.notice {} else { XCTFail("an explicit rejection is not an unknown outcome") }
    }

    private final class ImportCommands: HistoryImportCommands {
        var ready = true
        var calls: [String] = []
        func start(days: Int) async throws { calls.append("start") }
        func status() async throws { calls.append("status") }
        func cancel() async throws { calls.append("cancel") }
        func remove() async throws { calls.append("remove") }
    }

    /// Finding 4: a recorded coverage span with no daily rows is still imported history: Remove deletes it.
    func testCoverageWithoutRowsCanBeRemoved() async throws {
        let commands = ImportCommands(), model = HistoryImportModel(commands: commands)
        let json = #"{"schemaVersion":1,"phase":"done","days":30,"filesDone":0,"filesTotal":0,"firstRunDone":false,"importedRows":0,"coverage":[{"source":"codex","from":"2026-10-10","through":"2026-11-08","rows":0}],"sources":[]}"#
        model.receive(try WireDecoder.decode(WireHistoryImportStatus.self, from: Data(json.utf8)))
        XCTAssertTrue(model.hasImported); XCTAssertTrue(model.canRemove)
        await model.remove()
        XCTAssertEqual(commands.calls, ["remove"])
        let empty = #"{"schemaVersion":1,"phase":"idle","days":30,"filesDone":0,"filesTotal":0,"firstRunDone":false,"importedRows":0,"coverage":[],"sources":[]}"#
        model.receive(try WireDecoder.decode(WireHistoryImportStatus.self, from: Data(empty.utf8)))
        XCTAssertFalse(model.hasImported); XCTAssertFalse(model.canRemove)
    }

    /// Finding 6: the login item was turned on outside ModelPlan after launch. Choosing Off in Settings
    /// is decided against the live state, so the unregister request goes out.
    func testExplicitLoginChoiceUsesTheLiveLoginItemState() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("audit-d-login-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        var context = SettingsPageContext(); context.capabilities.login = .notRegistered
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        await editor.reload()
        var live = LoginServiceState.notRegistered
        editor.observeLogin = { live }
        var requests: [SettingsHostRequest] = []
        editor.onHostRequest = { requests.append($0) }
        live = .enabled // changed in System Settings while ModelPlan runs
        try await editor.commit(SettingsB21Edit.login(false))
        XCTAssertEqual(requests.last?.intent, .action(.setLoginEnabled(false)))
        XCTAssertEqual(editor.context.capabilities.login, .enabled, "the shown state follows the live read")
        live = .notRegistered
        let count = requests.count
        try await editor.commit(SettingsB21Edit.login(false))
        XCTAssertEqual(requests.count, count, "nothing to change when the item is already off")
    }
}
