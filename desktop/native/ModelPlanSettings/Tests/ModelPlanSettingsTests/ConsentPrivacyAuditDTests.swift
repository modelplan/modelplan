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

    /// Finding 1: the engine answers consent/grant with an error only when nothing was committed
    /// (consent_rejected, stale facts). First-run Done then keeps the page open with the choices.
    func testEngineRejectedFirstRunGrantDoesNotCompleteFirstRun() async throws {
        let engine = ScopeConsentTestClient()
        await engine.failGrant(.rpc(code: -32021, context: try WireErrorContext(sessionId: "synthetic")))
        let controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.chooseFirstRunTool("cursor", chosen: false)
        let committed = await controller.commitFirstRunChoices()
        XCTAssertFalse(committed, "a rejected grant is not a finished first run")
        if case .idle = controller.phase {} else { XCTFail("nothing is pending after an explicit rejection") }
        if case .requestFailed = controller.notice {} else { XCTFail("the rejection is a failed request, not an unknown outcome") }
        let sent = await engine.recordedGrants()
        XCTAssertEqual(sent.count, 1, "the grant is never replayed on its own")
        XCTAssertEqual(sent.first?.deny.contains(ScopeConsentFixtures.cursor), true)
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

    /// Issue #2984: the engine saves the others and names one tool it could not. Done stays open and says which and why;
    /// that tool is neither allowed nor refused, and the next Done finishes without it unless the user ticks it again.
    func testOneRefusedToolIsNamedWhileTheOthersAreSaved() async throws {
        let codes = refusalCodes(), engine = ScopeConsentTestClient(), directory = FileManager.default.temporaryDirectory.appendingPathComponent("partial-save-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let entry = ScopeConsentEntry(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, partial: intent.partial ? true : nil)
        })
        let controller = entry.controller, cursor = ScopeConsentFixtures.cursor
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")))
        let page = SettingsFirstRunController(editor: editor, scopeConsentEntry: entry)
        page.presence = FirstRunPresenceDetector(home: "/h", searchDirectories: []) { _ in false }
        await page.prepare()
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        await engine.holdGrant()
        page.doneButton.performClick(nil)
        await engine.waitForGrantStart()
        let first = await engine.recordedGrants()
        let sent = try XCTUnwrap(first.last)
        XCTAssertEqual(sent.partial, true); XCTAssertTrue(sent.allow.contains(cursor)); XCTAssertTrue(sent.allow.contains(ScopeConsentFixtures.gemini))
        // The client's order: the clear for the new generation, the receipt, then the end of the request.
        controller.clearAcceptedPrivateState()
        let answer = try refusedCursor(sent.requestId, savedOthers: true)
        controller.receiveAcceptedGrant(answer)
        XCTAssertTrue(controller.takeCommittedFirstRunGrant(answer), "the saved choices start the import")
        await engine.finishGrant()
        await page.waitForCompletion()
        let message = try XCTUnwrap(page.errorMessage)
        XCTAssertTrue(message.contains("Cursor"), message)
        let expected = FirstRunCopy.refused([.init(tool: "cursor", reason: "reader_unavailable")], savedOthers: true)
        XCTAssertTrue([expected.english, expected.chinese].contains(message), message)
        XCTAssertTrue(expected.english.contains(FirstRunCopy.reason("reader_unavailable").english)); XCTAssertTrue(expected.english.contains("other choices are saved"))
        XCTAssertEqual(editor.snapshot?.preferences.onboarding.completed, false, "the page stays open")
        XCTAssertEqual(try codes(), ["reader_unavailable tool=cursor"])
        // The engine's new facts: Gemini is allowed, Cursor is as it was.
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(grantedGemini: true))
        XCTAssertFalse(controller.isAllowed(cursor)); XCTAssertFalse(controller.isFirstRunToolChosen("cursor"))
        XCTAssertEqual(controller.firstRunToolStatus("cursor"), .notSaved); XCTAssertTrue(controller.firstRunCanFinish)
        let rest = controller.firstRunChoiceIntent()
        XCTAssertFalse(rest?.allowIDs.contains(cursor) ?? false, "not sent again on its own")
        XCTAssertFalse(rest?.denyIDs.contains(cursor) ?? false, "not recorded as the user's refusal")
        controller.chooseFirstRunTool("cursor", chosen: true)
        XCTAssertTrue(try XCTUnwrap(controller.firstRunChoiceIntent()).allowIDs.contains(cursor), "a new tick tries again")
    }

    /// Issue #2984: when the one choice is refused nothing is saved: Done is free again and does not say otherwise.
    func testARefusedOnlyChoiceSavesNothingAndLeavesDoneFree() async throws {
        let codes = refusalCodes(), engine = ScopeConsentTestClient(), controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        await engine.holdGrant()
        let done = Task { await controller.commitFirstRunChoices() }
        await engine.waitForGrantStart()
        let sent = await engine.recordedGrants()
        let answer = try refusedCursor(try XCTUnwrap(sent.last?.requestId), savedOthers: false)
        controller.receiveAcceptedGrant(answer)
        XCTAssertFalse(controller.takeCommittedFirstRunGrant(answer), "nothing was saved, so no import")
        await engine.finishGrant()
        let saved = await done.value
        XCTAssertFalse(saved); XCTAssertFalse(controller.firstRunSavedOthers)
        if case .idle = controller.phase {} else { XCTFail("no new facts follow, so nothing is waited for") }
        XCTAssertFalse(FirstRunCopy.refused(controller.firstRunRefusals, savedOthers: false).english.contains("are saved"))
        XCTAssertEqual(try codes(), ["reader_unavailable tool=cursor"])
    }

    /// Issue #2984: only first-run Done is saved in part. A permission changed in Settings is saved whole or not at all.
    func testOnlyFirstRunDoneAsksForAPartialSave() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertEqual(controller.firstRunChoiceIntent()?.partial, true)
        XCTAssertEqual(try XCTUnwrap(controller.requestToolChoice("gemini", on: true)).intent.partial, false)
        // A factory that adds it to such a request is refused before anything is sent.
        let widened = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, partial: true)
        })
        do {
            _ = try await widened.grant(.init(mutation: .allow(scopes: [ScopeConsentFixtures.cursor], keychain: [])), userAction: .init(id: UUID()))
            XCTFail("a widened request was sent")
        } catch { XCTAssertEqual(error as? ScopeConsentCommandFailure, .intentMismatch) }
        let sent = await engine.recordedGrants()
        XCTAssertTrue(sent.isEmpty)
    }

    /// Issue #2984: whatever refuses Done, the log that the diagnostics export takes names it by one fixed code.
    func testARefusedFirstRunLeavesItsCodeInTheDiagnosticsLog() async throws {
        let codes = refusalCodes()
        func done(_ controller: ScopeConsentController) async throws -> Bool {
            controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
            controller.chooseFirstRunTool("cursor", chosen: false)
            return await controller.commitFirstRunChoices()
        }
        // Refused by the client, by the engine, and by the factory before the client is asked.
        let refusals: [(EngineClientError, String)] = [(.invalidConfiguration, "invalidConfiguration"),
            (.rpc(code: -32021, context: try WireErrorContext(sessionId: "synthetic")), "rpc.-32021")]
        for (error, code) in refusals {
            let engine = ScopeConsentTestClient(); await engine.failGrant(error)
            let saved = try await done(controller(engine))
            XCTAssertFalse(saved); XCTAssertEqual(try codes().last, code)
        }
        let stale = ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true },
            makeGrant: { _ in throw EngineConsentGrantError.staleConsentFacts }))
        let staleSaved = try await done(stale)
        XCTAssertFalse(staleSaved); XCTAssertEqual(try codes().last, "staleConsentFacts")
        // Not sent at all: the engine is not ready, or a privacy clear dropped the choices.
        let waiting = ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { false }))
        let waitingSaved = try await done(waiting)
        XCTAssertFalse(waitingSaved); XCTAssertEqual(try codes().last, "notReady")
        waiting.clearAcceptedPrivateState()
        let clearedSaved = await waiting.commitFirstRunChoices()
        XCTAssertFalse(clearedSaved); XCTAssertEqual(try codes().last, "factsCleared")
        XCTAssertEqual(try codes().count, 5, "one line for each refusal")
        // A saved choice logs none.
        let saved = try await done(controller(ScopeConsentTestClient()))
        XCTAssertTrue(saved); XCTAssertEqual(try codes().count, 5)
    }

    /// macrev2-858-1: another writer advances the consent generation while Done's grant is in flight.
    /// The client clears private state for the newer floor in the error before the grant finishes
    /// with the rejection; first run must still stay open, with nothing replayed or restored.
    func testRejectionAfterAPrivacyClearStillKeepsFirstRunOpen() async throws {
        let engine = ScopeConsentTestClient()
        await engine.holdGrant()
        await engine.failGrant(.rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic", storeEpoch: "synthetic", consentGeneration: 2)))
        let controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.chooseFirstRunTool("cursor", chosen: false)
        let done = Task { await controller.commitFirstRunChoices() }
        await engine.waitForGrantStart()
        controller.clearAcceptedPrivateState() // the privacy barrier for the error's newer floor
        await engine.finishGrant()
        let committed = await done.value
        XCTAssertFalse(committed, "a rejected grant is not a finished first run, even after a privacy clear")
        let sent = await engine.recordedGrants()
        XCTAssertEqual(sent.count, 1, "the grant is never replayed on its own")
        XCTAssertNil(controller.facts, "cleared facts are not restored")
        // Post-merge sampling (#858): pressing Done again before replacement facts must not pass.
        XCTAssertFalse(controller.firstRunChoiceSatisfied, "Done stays disabled while the facts are gone")
        let again = await controller.commitFirstRunChoices()
        XCTAssertFalse(again, "a retry without facts must not complete first run without sending choices")
        let sentAfter = await engine.recordedGrants()
        XCTAssertEqual(sentAfter.count, 1)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertFalse(controller.factsClearedSinceAccepted, "fresh facts re-open Done")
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

    /// Finding 5: only the committed receipt of the first-run Done grant starts the first-run import,
    /// once. A later Settings revoke (or any other ordinary receipt) never does.
    func testOnlyTheFirstRunGrantReceiptStartsTheFirstRunImport() async throws {
        let engine = ScopeConsentTestClient()
        let controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertFalse(controller.takeCommittedFirstRunGrant(try receipt("before-first-run")), "no first run yet")
        let committed = await controller.commitFirstRunChoices()
        XCTAssertTrue(committed)
        let afterDone = await engine.recordedGrants()
        let firstRun = try XCTUnwrap(afterDone.last?.requestId)
        XCTAssertFalse(controller.takeCommittedFirstRunGrant(try receipt("unrelated")))
        XCTAssertTrue(controller.takeCommittedFirstRunGrant(try receipt(firstRun)), "the first-run consent starts the import")
        XCTAssertFalse(controller.takeCommittedFirstRunGrant(try receipt(firstRun)), "once")
        // Later, in Settings: turn one tool off. Its committed receipt is not a first-run consent.
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let revoke = try XCTUnwrap(controller.requestToolChoice("cursor", on: false))
        await controller.confirm(revoke.id)
        let afterRevoke = await engine.recordedGrants()
        let settings = try XCTUnwrap(afterRevoke.last?.requestId)
        XCTAssertNotEqual(settings, firstRun)
        XCTAssertFalse(controller.takeCommittedFirstRunGrant(try receipt(settings)))
    }

    /// Finding 5: a first-run grant the engine did not apply cleanly starts nothing.
    func testRejectedFirstRunReceiptStartsNoImport() async throws {
        let engine = ScopeConsentTestClient()
        let controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        _ = await controller.commitFirstRunChoices()
        let afterDone = await engine.recordedGrants()
        let firstRun = try XCTUnwrap(afterDone.last?.requestId)
        XCTAssertFalse(controller.takeCommittedFirstRunGrant(try receipt(firstRun, code: .rejected)))
    }

    private final class ImportCommands: HistoryImportCommands {
        var ready = true
        var calls: [String] = []
        func start(days: Int, firstRun: Bool) async throws { calls.append("start") }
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
