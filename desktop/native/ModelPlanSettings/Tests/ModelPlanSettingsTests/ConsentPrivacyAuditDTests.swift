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
        let retry = FirstRunCopy.refused(controller.firstRunRefusals, savedOthers: true, retrying: true)
        XCTAssertEqual(page.errorMessage, retry.value(try XCTUnwrap(editor.snapshot).preferences.language))
        XCTAssertFalse(retry.english.contains("finish without"))
        XCTAssertFalse(retry.chinese.contains("跳过"))
        controller.chooseFirstRunTool("cursor", chosen: false)
        XCTAssertEqual(page.errorMessage, message)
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
    /// One first-run Done whose committed receipt names these refused tools, in the client's order: the clear for the new
    /// generation, the receipt, the end of the request, then the new facts. Returns the request and whether Done finished.
    private func partlySavedDone(_ controller: ScopeConsentController, _ engine: ScopeConsentTestClient, refused: [String],
                                 then after: WireConsentFacts) async throws -> (sent: WireConsentGrantParams, finished: Bool) {
        let before = await engine.recordedGrants()
        await engine.holdGrant()
        let done = Task { await controller.commitFirstRunChoices() }
        var grants = before
        for _ in 0..<500 {
            grants = await engine.recordedGrants()
            if grants.count > before.count { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(grants.count, before.count + 1, "Done sends one grant")
        let sent = try XCTUnwrap(grants.last)
        controller.clearAcceptedPrivateState()
        let floor = EngineConsentFloor(storeEpoch: "synthetic", generation: 2)
        let refusals = try refused.map { tool -> WireConsentRefusal in try WireConsentRefusal(tool: tool, reason: "reader_unavailable") }
        let receipt = try WireConsentReceipt(requestId: sent.requestId, committed: true, committedGeneration: 2, code: .ok, refused: refusals)
        controller.receiveAcceptedGrant(.init(receipt: receipt, committedAt: floor,
                                              delivery: .init(sessionID: "synthetic", floor: floor, revision: 1), supersededByLaterConsent: false))
        await engine.finishGrant()
        let finished = await done.value
        controller.receiveAcceptedFacts(after)
        return (sent, finished)
    }

    /// Issue #2984: the user ticked only Cursor, which the engine refused. The page says that Done finishes without it, so
    /// Done must be free although nothing is ticked, and it must not allow anything.
    func testDoneFinishesWithoutTheRefusedToolWhenEveryOtherWasUnticked() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, gemini = ScopeConsentFixtures.gemini
        controller.receiveAcceptedFacts(try facts([(cursor, "cursor", .unset), (gemini, "gemini", .unset)]))
        controller.chooseFirstRunTool("gemini", chosen: false)
        let first = try await partlySavedDone(controller, engine, refused: ["cursor"], then: try facts([(cursor, "cursor", .unset), (gemini, "gemini", .denied)]))
        XCTAssertEqual(first.sent.allow, [cursor]); XCTAssertEqual(first.sent.deny, [gemini]); XCTAssertFalse(first.finished)
        XCTAssertFalse(controller.isFirstRunToolChosen("cursor")); XCTAssertFalse(controller.isFirstRunToolChosen("gemini"))
        XCTAssertTrue(controller.firstRunCanFinish, "the page says that Done finishes without it")
        let finished = await controller.commitFirstRunChoices()
        XCTAssertTrue(finished)
        let grants = await engine.recordedGrants()
        XCTAssertEqual(grants.count, 1, "nothing is left to send, so no tool is allowed")
    }

    /// Issue #2984: the page was closed and opened again. Gemini is denied already, so the Done that the engine refuses for
    /// Cursor saves nothing at all. Done must still finish setup, without a second request and without allowing anything.
    func testDoneFinishesAfterARefusalThatSavedNothing() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, gemini = ScopeConsentFixtures.gemini
        controller.receiveAcceptedFacts(try facts([(cursor, "cursor", .unset), (gemini, "gemini", .denied)]))
        XCTAssertTrue(controller.beginFirstRunDraft())
        await engine.holdGrant()
        let done = Task { await controller.commitFirstRunChoices() }
        await engine.waitForGrantStart()
        let sent = await engine.recordedGrants()
        XCTAssertEqual(sent.last?.allow, [cursor]); XCTAssertEqual(sent.last?.deny, [])
        controller.receiveAcceptedGrant(try refusedCursor(try XCTUnwrap(sent.last?.requestId), savedOthers: false))
        await engine.finishGrant()
        let first = await done.value
        XCTAssertFalse(first, "the page stays open to name the refused tool")
        XCTAssertEqual(controller.firstRunRefusals, [.init(tool: "cursor", reason: "reader_unavailable")])
        XCTAssertTrue(controller.firstRunCanFinish)
        XCTAssertFalse(controller.isFirstRunToolChosen("cursor")); XCTAssertFalse(controller.isFirstRunToolChosen("gemini"))
        let second = await controller.commitFirstRunChoices()
        XCTAssertTrue(second, "the next Done closes")
        let grants = await engine.recordedGrants()
        XCTAssertEqual(grants.count, 1, "no second grant, so nothing is allowed that the user did not tick")
    }

    /// Issue #2984: the message fits several refused tools, and does not say that a tool which stays on is left out.
    func testTheRefusalTextFitsSeveralToolsAndAToolThatIsOnByDefault() async throws {
        let cursor = FirstRunRefusal(tool: "cursor", reason: "reader_unavailable"), grok = FirstRunRefusal(tool: "grok", reason: "unknown_tool")
        let one = FirstRunCopy.refused([cursor], savedOthers: true)
        XCTAssertTrue(one.english.hasSuffix("Press Done to finish without it, or tick it to try again."), one.english)
        let two = FirstRunCopy.refused([cursor, grok], savedOthers: true)
        XCTAssertTrue(two.english.hasSuffix("Press Done to finish without them, or tick them to try again."), two.english)
        XCTAssertTrue(two.chinese.contains("跳过它们"), two.chinese)
        for text in [one, two] { XCTAssertFalse(text.english.contains("unchanged")); XCTAssertFalse(text.chinese.contains("设置没有改变")) }
        // Cursor is on by default on this Mac; the refusal carries that to the text.
        let engine = ScopeConsentTestClient(), controller = controller(engine)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: true))
        _ = try await partlySavedDone(controller, engine, refused: ["cursor"], then: try ScopeConsentFixtures.facts(cursorDefault: true))
        XCTAssertEqual(controller.firstRunRefusals.map(\.onByDefault), [true])
        for refusals in [controller.firstRunRefusals, controller.firstRunRefusals + [grok]] {
            let text = FirstRunCopy.refused(refusals, savedOthers: true)
            XCTAssertTrue(text.english.contains("its setting is unchanged"), text.english); XCTAssertTrue(text.chinese.contains("设置没有改变"), text.chinese)
            XCTAssertFalse(text.english.contains("finish without"), text.english); XCTAssertFalse(text.chinese.contains("跳过"), text.chinese)
            XCTAssertTrue(text.english.hasSuffix(refusals.count > 1 ? "or tick them to try again." : "or tick it to try again."), text.english)
        }
    }

    func testTickingOnlyZCodeSignInRetriesARefusedSave() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine)
        let zai = "zai.account_usage.api_key", login = "zai.account_usage.saved_login", gemini = ScopeConsentFixtures.gemini
        controller.receiveAcceptedFacts(try facts([(zai, "zai", .unset), (login, "zai", .unset), (gemini, "gemini", .unset)]))
        let first = try await partlySavedDone(controller, engine, refused: ["zai"],
            then: try facts([(zai, "zai", .unset), (login, "zai", .unset), (gemini, "gemini", .allowed)]))
        XCTAssertFalse(first.finished)
        XCTAssertTrue(first.sent.allow.contains(zai))
        XCTAssertFalse(first.sent.allow.contains(login))
        XCTAssertTrue(controller.isFirstRunRefused("zai"))
        XCTAssertNil(controller.firstRunChoiceIntent())

        controller.chooseFirstRunOptIn(login, chosen: true)
        XCTAssertTrue(controller.isFirstRunOptInChosen(login))
        let retry = try await partlySavedDone(controller, engine, refused: [],
            then: try facts([(zai, "zai", .allowed), (login, "zai", .allowed), (gemini, "gemini", .allowed)]))
        XCTAssertTrue(retry.finished)
        XCTAssertEqual(retry.sent.allow, [zai, login])
        XCTAssertEqual(retry.sent.deny, [])
    }

    private func refusedZCode() async throws -> ScopeConsentController {
        let engine = ScopeConsentTestClient(), controller = controller(engine)
        let zai = "zai.account_usage.api_key", login = "zai.account_usage.saved_login", gemini = ScopeConsentFixtures.gemini
        controller.receiveAcceptedFacts(try facts([(zai, "zai", .unset), (login, "zai", .unset), (gemini, "gemini", .unset)]))
        let first = try await partlySavedDone(controller, engine, refused: ["zai"],
            then: try facts([(zai, "zai", .unset), (login, "zai", .unset), (gemini, "gemini", .allowed)]))
        XCTAssertFalse(first.finished)
        XCTAssertTrue(controller.isFirstRunRefused("zai"))
        return controller
    }

    func testUntickingOnlyZCodeSignInRestoresTheRefusedRow() async throws {
        let controller = try await refusedZCode()
        let login = "zai.account_usage.saved_login"
        controller.chooseFirstRunOptIn(login, chosen: true)
        XCTAssertTrue(controller.isFirstRunToolChosen("zai"))
        XCTAssertFalse(controller.isFirstRunRefused("zai"))
        controller.chooseFirstRunOptIn(login, chosen: false)
        XCTAssertFalse(controller.isFirstRunOptInChosen(login))
        XCTAssertTrue(controller.isFirstRunRefused("zai"))
        XCTAssertFalse(controller.isFirstRunToolChosen("zai"))
        XCTAssertEqual(controller.firstRunToolStatus("zai"), .notSaved)
        XCTAssertNil(controller.firstRunChoiceIntent())
    }

    func testTickingZCodeItselfKeepsTheRowChosenWhenSignInIsUnticked() async throws {
        let controller = try await refusedZCode()
        let login = "zai.account_usage.saved_login"
        controller.chooseFirstRunOptIn(login, chosen: true)
        controller.chooseFirstRunTool("zai", chosen: true)
        controller.chooseFirstRunOptIn(login, chosen: false)
        XCTAssertFalse(controller.isFirstRunRefused("zai"))
        XCTAssertTrue(controller.isFirstRunToolChosen("zai"))
        XCTAssertEqual(controller.firstRunChoiceIntent()?.allowIDs, ["zai.account_usage.api_key"])
    }

    /// Issue #2984: ZCode's sign-in was saved with the tool, and the page stays open for Cursor. Unticking ZCode withdraws
    /// the sign-in too, and only ZCode: the row says "Not read", so nothing of it may stay allowed.
    func testUntickingAJustSavedToolWithdrawsItsSavedLogin() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, gemini = ScopeConsentFixtures.gemini
        let zai = "zai.account_usage.api_key", login = "zai.account_usage.saved_login"
        controller.receiveAcceptedFacts(try facts([(zai, "zai", .unset), (login, "zai", .unset), (cursor, "cursor", .unset), (gemini, "gemini", .unset)]))
        controller.setRowForTesting("zai", state: .needsConsent, code: "consent_required")
        let first = try await partlySavedDone(controller, engine, refused: ["cursor"],
            then: try facts([(zai, "zai", .allowed), (login, "zai", .allowed), (cursor, "cursor", .unset), (gemini, "gemini", .allowed)]))
        XCTAssertTrue(first.sent.allow.contains(login), "the sign-in is the route, so the tool's tick allowed it"); XCTAssertFalse(first.finished)
        controller.setRowForTesting("zai", state: .fresh)
        XCTAssertFalse(controller.savedLoginFollowsTool("zai"))
        XCTAssertNil(controller.firstRunChoiceIntent(), "nothing was unticked, so nothing is denied")
        controller.chooseFirstRunTool("zai", chosen: false)
        let intent = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertEqual(intent.denyIDs, [zai, login], "both paths, and not Gemini or Cursor"); XCTAssertEqual(intent.allowIDs, [])
        controller.chooseFirstRunTool("zai", chosen: true)
        XCTAssertNil(controller.firstRunChoiceIntent(), "ticked again before Done: nothing is withdrawn")
        controller.chooseFirstRunTool("gemini", chosen: false)
        XCTAssertEqual(controller.firstRunChoiceIntent()?.denyIDs, [gemini], "another tool's untick leaves ZCode allowed")
    }

    /// Issue #2984: the same for OpenCode's stored key, which only its own tick allows.
    func testUntickingAJustSavedToolWithdrawsItsStoredKey() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, gemini = ScopeConsentFixtures.gemini
        let key = "opencodego.account_usage.api_key", store = "opencodego.account_usage.opencode_store"
        let before: [Path] = [(key, "opencodego", .unset), (store, "opencodego", .unset), (cursor, "cursor", .unset), (gemini, "gemini", .unset)]
        controller.receiveAcceptedFacts(try facts(before))
        controller.chooseFirstRunTool("opencodego", chosen: false)
        XCTAssertEqual(controller.firstRunChoiceIntent()?.denyIDs, [key], "a stored key that was never allowed stays undecided")
        controller.chooseFirstRunTool("opencodego", chosen: true)
        controller.chooseFirstRunOptIn(store, chosen: true)
        let first = try await partlySavedDone(controller, engine, refused: ["cursor"],
            then: try facts([(key, "opencodego", .allowed), (store, "opencodego", .allowed), (cursor, "cursor", .unset), (gemini, "gemini", .allowed)]))
        XCTAssertTrue(first.sent.allow.contains(store)); XCTAssertFalse(first.finished)
        XCTAssertNil(controller.firstRunChoiceIntent(), "nothing was unticked, so nothing is denied")
        controller.chooseFirstRunTool("opencodego", chosen: false)
        let intent = try XCTUnwrap(controller.firstRunChoiceIntent())
        XCTAssertEqual(intent.denyIDs, [key, store], "both paths, and not Gemini or Cursor"); XCTAssertEqual(intent.allowIDs, [])
    }

    /// Issue #2984: "Later" on the Keychain question holds after a partial save; the next Done does not turn it into an allow.
    func testKeychainLaterHoldsAfterAPartialSave() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, claude = "claude.account_usage.saved_login"
        controller.receiveAcceptedFacts(try facts([(claude, "claude", .unset), (cursor, "cursor", .unset)]))
        XCTAssertTrue(controller.firstRunKeychainChoiceOpen)
        controller.chooseKeychainLater()
        let first = try await partlySavedDone(controller, engine, refused: ["cursor"], then: try facts([(claude, "claude", .allowed), (cursor, "cursor", .unset)]))
        XCTAssertTrue(first.sent.allow.contains(claude)); XCTAssertNil(first.sent.keychain?[claude])
        XCTAssertTrue(controller.isFirstRunToolChosen("claude"))
        XCTAssertFalse(controller.firstRunKeychainChoiceOpen, "the question was answered with Later")
        XCTAssertEqual(controller.firstRunChoiceIntent()?.keychainIDs ?? [], [], "no Keychain read without Allow")
        controller.chooseFirstRunTool("claude", chosen: true)
        XCTAssertEqual(controller.firstRunChoiceIntent()?.keychainIDs ?? [], [], "ticking the tool again is not Allow either")
    }

    /// Issue #2984: a tool that the user ticked although its row says there is nothing to read now stays saved: the next Done
    /// does not revoke it.
    func testTheNextDoneDoesNotRevokeAChoiceThatWasJustSaved() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, gemini = ScopeConsentFixtures.gemini
        controller.receiveAcceptedFacts(try facts([(cursor, "cursor", .unset), (gemini, "gemini", .unset)]))
        controller.setRowForTesting("gemini", state: .failed, code: "login_expired")
        XCTAssertFalse(controller.isFirstRunToolChosen("gemini"), "nothing to read: unticked until the user ticks it")
        controller.chooseFirstRunTool("gemini", chosen: true)
        let first = try await partlySavedDone(controller, engine, refused: ["cursor"], then: try facts([(cursor, "cursor", .unset), (gemini, "gemini", .allowed)]))
        XCTAssertTrue(first.sent.allow.contains(gemini))
        controller.setRowForTesting("gemini", state: .failed, code: "login_expired")
        XCTAssertTrue(controller.isFirstRunToolChosen("gemini"), "still shown ticked")
        XCTAssertEqual(controller.firstRunChoiceIntent()?.denyIDs ?? [], [])
        // The user can still take it back, and then one tool must be ticked again (D61).
        controller.chooseFirstRunTool("gemini", chosen: false)
        XCTAssertEqual(controller.firstRunChoiceIntent()?.denyIDs, [gemini]); XCTAssertFalse(controller.firstRunCanFinish)
    }

    /// Issue #2984: what the page keeps never widens a consent. An answer that Done could not send stays the user's answer,
    /// and a choice withdrawn elsewhere after the save is not sent again.
    func testKeptAnswersNeverWidenAConsent() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, gemini = ScopeConsentFixtures.gemini
        let grok = "grok.account_usage.saved_login"
        controller.receiveAcceptedFacts(try facts([(cursor, "cursor", .unset), (gemini, "gemini", .unset), (grok, "grok", .unset)]))
        controller.chooseFirstRunTool("grok", chosen: false)
        controller.setRowForTesting("grok", state: .failed, code: "not_signed_in") // not readable now, so Done leaves it out
        let first = try await partlySavedDone(controller, engine, refused: ["cursor"], then: try facts([(cursor, "cursor", .unset), (gemini, "gemini", .allowed), (grok, "grok", .unset)]))
        XCTAssertFalse(first.sent.allow.contains(grok)); XCTAssertFalse(first.sent.deny.contains(grok))
        XCTAssertFalse(controller.isFirstRunToolChosen("grok"), "unticked by the user, and readable again")
        XCTAssertFalse(controller.firstRunChoiceIntent()?.allowIDs.contains(grok) ?? false)
        // Gemini is revoked elsewhere; the clear for that generation comes first.
        controller.clearAcceptedPrivateState()
        controller.receiveAcceptedFacts(try facts([(cursor, "cursor", .unset), (gemini, "gemini", .denied), (grok, "grok", .unset)]))
        XCTAssertFalse(controller.isFirstRunToolChosen("gemini"))
        XCTAssertEqual(controller.firstRunChoiceIntent()?.allowIDs ?? [], [], "a revoked consent stays revoked")
    }

    /// Issue #2984: trying one refused tool again leaves the other refused one as it was: not saved, and not sent.
    func testRetryingOneRefusedToolKeepsTheOtherRefused() async throws {
        let engine = ScopeConsentTestClient(), controller = controller(engine), cursor = ScopeConsentFixtures.cursor, gemini = ScopeConsentFixtures.gemini
        let grok = "grok.account_usage.saved_login"
        controller.receiveAcceptedFacts(try facts([(cursor, "cursor", .unset), (gemini, "gemini", .unset), (grok, "grok", .unset)]))
        let after = try facts([(cursor, "cursor", .unset), (gemini, "gemini", .allowed), (grok, "grok", .unset)])
        _ = try await partlySavedDone(controller, engine, refused: ["cursor", "grok"], then: after)
        controller.chooseFirstRunTool("cursor", chosen: true)
        let retry = try await partlySavedDone(controller, engine, refused: ["cursor"], then: after)
        XCTAssertEqual(retry.sent.allow, [cursor])
        XCTAssertEqual(controller.firstRunRefusals.map(\.tool), ["cursor"], "the page names what this Done could not save")
        XCTAssertEqual(controller.firstRunToolStatus("grok"), .notSaved); XCTAssertEqual(controller.firstRunToolStatus("cursor"), .notSaved)
        XCTAssertFalse(controller.firstRunChoiceIntent()?.allowIDs.contains(grok) ?? false)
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
