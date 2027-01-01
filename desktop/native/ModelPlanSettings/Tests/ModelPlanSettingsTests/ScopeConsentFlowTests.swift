// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanSettings

@MainActor final class ScopeConsentFlowTests: XCTestCase {
    func testRemoveSeparatesLocalHistoryFromQuotaCleanup() {
        let history = "tool.local_history"
        let quota = "tool.runtime_usage"
        let remove = ScopeConsentIntent(mutation: .remove(scopes: [history, quota]))
        XCTAssertEqual(remove.stopHistoryIDs, [history])
        XCTAssertEqual(remove.forgetIDs, [quota])
        XCTAssertTrue(remove.denyIDs.isEmpty)
        let erase = ScopeConsentIntent(mutation: .forget(scopes: [history]))
        XCTAssertEqual(erase.forgetIDs, [history])
        XCTAssertTrue(erase.stopHistoryIDs.isEmpty)
    }

    func testChangingSurfaceLanguagePreservesDraft() throws {
        let commands = EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.gemini, selected: true)
        let selected = controller.selectedIDs
        let view = SettingsScopeConsentView(controller: controller, language: .chinese)
        view.apply(language: .english)
        XCTAssertTrue(viewTexts(view).contains("Reading permissions"))
        XCTAssertEqual(controller.selectedIDs, selected)
    }
    func testStaleGrantFactoryFailsBeforeDispatchWithoutUnknownOutcome() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { _ in
            throw EngineConsentGrantError.staleConsentFacts
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let request = try XCTUnwrap(controller.requestAllow())
        await controller.confirm(request.id)
        if case .idle = controller.phase {} else { XCTFail("A local factory refusal cannot be a sent mutation") }
        if case .requestFailed = controller.notice {} else { XCTFail("The caller can safely refresh and retry") }
        let sent = await engine.recordedGrants(); XCTAssertTrue(sent.isEmpty)
    }
    func testDeckRequestRequiresNativeConfirmationOfUnchangedToolScopes() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        let runtime = try WireConsentScope(scope: "kiro.runtime_usage", tool: "kiro", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let status = try WireConsentScope(scope: "cursor.status", tool: "cursor", route: .statusLine,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let codex = try WireConsentScope(scope: "codex.runtime_usage", tool: "codex", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let savedLogin = try WireConsentScope(scope: CodexSavedLogin.scope, tool: "codex", route: .savedLoginApi,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        controller.receiveAcceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [runtime, status, codex, savedLogin]))
        XCTAssertEqual(controller.deckQuotaSources(forTool: "kiro"), ["runtime"])
        XCTAssertEqual(controller.deckQuotaSources(forTool: "cursor"), ["status"])
        XCTAssertEqual(controller.deckQuotaSources(forTool: "codex"), [])
        XCTAssertNil(controller.requestDeckQuota(forTool: "all", disclosedSources: ["runtime", "status"]))
        XCTAssertNil(controller.requestDeckQuota(forTool: "kiro", disclosedSources: ["status"]))
        XCTAssertNil(controller.requestDeckQuota(forTool: "codex", disclosedSources: ["runtime"]))

        let canceled = try XCTUnwrap(controller.requestDeckQuota(forTool: "kiro", disclosedSources: ["runtime"]))
        let before = await engine.recordedGrants()
        XCTAssertTrue(before.isEmpty)
        controller.cancelConfirmation()
        await controller.confirm(canceled.id)

        let outdated = try XCTUnwrap(controller.requestDeckQuota(forTool: "kiro", disclosedSources: ["runtime"]))
        let extra = try WireConsentScope(scope: "kiro.other_runtime", tool: "kiro", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        controller.receiveAcceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [runtime, status, codex, savedLogin, extra]))
        await controller.confirm(outdated.id)
        let afterInvalidation = await engine.recordedGrants()
        XCTAssertTrue(afterInvalidation.isEmpty)

        let current = try XCTUnwrap(controller.requestDeckQuota(forTool: "kiro", disclosedSources: ["runtime"]))
        XCTAssertEqual(current.intent.allowIDs, [extra.scope, runtime.scope])
        await controller.confirm(current.id)
        await controller.confirm(current.id)
        let sent = await engine.recordedGrants()
        XCTAssertEqual(sent.map(\.allow), [[extra.scope, runtime.scope]])
        XCTAssertEqual(sent.map(\.deny), [[]])
    }
    func testNewConsentTextVersionRetiresOldConfirmation() throws {
        let commands = EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        let original = try ScopeConsentFixtures.facts()
        controller.receiveAcceptedFacts(original)
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        XCTAssertNotNil(controller.requestAllow())
        controller.receiveAcceptedFacts(try WireConsentFacts(consentTextVersion: original.consentTextVersion + 1, scopes: original.scopes))
        if case .idle = controller.phase {} else { XCTFail("A new consent text requires a new confirmation") }
    }
    func testSavedLoginScopesStayOptInAndExplainSignedBuildGate() throws {
        let commands = EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: true))
        XCTAssertFalse(controller.selectedIDs.contains(ScopeConsentFixtures.cursor))
        XCTAssertFalse(controller.selectedIDs.contains(ScopeConsentFixtures.local), "Settings does not pre-select a default path (G3-67)")
        let view = SettingsScopeConsentView(controller: controller, language: .english,buildSigning:.unsigned)
        XCTAssertTrue(viewTexts(view).contains { $0.localizedCaseInsensitiveContains("needs the signed app") })
        for signing in [ScopeConsentBuildSigning.signed,.unknown] {
            let signed=SettingsScopeConsentView(controller:controller,language:.english,buildSigning:signing)
            XCTAssertFalse(viewTexts(signed).contains{$0.localizedCaseInsensitiveContains("needs the signed app")})
        }
    }
    func testGrantFactoryReadsAcceptedFactsForIntent() throws {
        let facts = try ScopeConsentFixtures.facts()
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "epoch", generation: 3), revision: 1)
        let reply = EngineReply(envelope: try WireEnvelope(sessionId: "synthetic", storeEpoch: "epoch", consentGeneration: 3, data: facts), delivery: context)
        var current: EngineReply<WireConsentFacts>? = nil
        let factory = EngineConsentGrantFactory(accepted: { (context, current) })
        let intent = ScopeConsentIntent(mutation: .allow(scopes: [ScopeConsentFixtures.local], keychain: []))
        XCTAssertThrowsError(try factory.make(intent))
        current = reply
        let value = try factory.make(intent)
        XCTAssertEqual(value.consentTextVersion, facts.consentTextVersion)
        XCTAssertEqual(value.requestId, intent.requestID)
        XCTAssertEqual(value.allow, [ScopeConsentFixtures.local])
        current = nil
        XCTAssertThrowsError(try factory.make(intent), "Factory must read the live provider on every invocation")
    }
    /// macrev2-1462-4: an unset, default-on local-history scope on a healthy row is not a problem; only an explicit refusal is.
    func testCapabilityFactsReportOnlyAnExplicitRefusal() throws {
        let unset = ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, language: .english)
        unset.acceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertTrue(unset.controller.capabilityFacts.isEmpty, "unset + default-on is silent")
        let denied = ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, language: .english)
        denied.acceptedFacts(try ScopeConsentFixtures.facts(deniedLocal: true))
        XCTAssertEqual(denied.controller.capabilityFacts["gemini"]?[.history]?.code, "consent_denied")
    }
    /// #2991: the accepted rows carry the engine's local usage state to Settings; a refusal of the scope still wins, and
    /// clearing the private state forgets it.
    func testRowsCarryTheLocalUsageStateToTheCapabilityFacts() throws {
        func rows(_ states: [String: String]) throws -> WireRowsSnapshot {
            var url = URL(fileURLWithPath: #filePath)
            for _ in 0..<6 { url.deleteLastPathComponent() }
            let file = url.appendingPathComponent("schema/app-cli/captures/WireRowsSnapshot.json")
            var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
            var projection = try XCTUnwrap(json["projection"] as? [String: Any])
            let base = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
            projection["rows"] = states.sorted { $0.key < $1.key }.map { id, state -> [String: Any] in
                var row = base
                row["id"] = id; row["kind"] = "tool"; row["localUsage"] = state
                return row
            }
            json["projection"] = projection
            return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
        }
        let entry = ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, language: .english)
        entry.acceptedFacts(try ScopeConsentFixtures.facts(deniedLocal: true))
        entry.acceptedRows(try rows(["antigravity": "consent_required", "gemini": "empty", "grok": "not_counted"]))
        let facts = entry.controller.capabilityFacts
        XCTAssertEqual(facts["grok"]?[.history], CapabilityFacts(localUsage: "not_counted"))
        XCTAssertEqual(facts["antigravity"]?[.history], CapabilityFacts(state: .needsConsent, code: "consent_required"))
        XCTAssertEqual(facts["gemini"]?[.history]?.code, "consent_denied", "an explicit refusal keeps its own fact")
        let sub = SettingsSubscription(id: "antigravity", name: .init("Antigravity", "Antigravity"), vendor: "antigravity", source: .fresh)
        let tool = FirstRunTool(tool: "antigravity", scopes: ["antigravity.runtime_usage", "antigravity.local_history"], routes: [], block: nil, promptsKeychain: false)
        let cells = SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: ["antigravity"], hiddenIDs: [], tools: [tool],
                                               facts: ["antigravity": ToolRowFacts(consent: .allowed, state: .fresh)], isReading: { _ in true },
                                               capabilityFacts: facts, name: { .init($0, $0) }).added[0].capability?.cells
        XCTAssertEqual(cells?[1].word.chinese, "需要授权", "a quota permission is no usage permission")
        entry.clearPrivateViews()
        XCTAssertTrue(entry.controller.capabilityFacts.isEmpty)
    }
    /// macrevb-1568-2: the Settings entry hands settingsTools and capabilityFacts together to the row model. A refused
    /// codex.local_history with cleanup pending drops out of the tool's scopes but both supported cells keep the refusal,
    /// before and after the cleanup clears; Kiro stays an unsupported control.
    func testRefusedLocalHistoryKeepsBothCellsWhileCleanupIsPending() throws {
        for pending in [true, false] {
            let entry = ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, language: .english)
            entry.acceptedFacts(try ScopeConsentFixtures.facts(codexLocal: (state: "denied", cleanupPending: pending)))
            let sub = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "codex", source: .fresh)
            let model = SubscriptionRowModel.build(
                subscriptions: [sub], orderedIDs: ["codex"], hiddenIDs: [], tools: entry.controller.settingsTools,
                facts: ["codex": ToolRowFacts(consent: .allowed, state: .fresh)], isReading: { _ in true },
                capabilityFacts: entry.controller.capabilityFacts, name: { .init($0, $0) })
            XCTAssertEqual(model.added[0].capability?.cells.map(\.word.chinese), ["已同步", "需要授权", "需要授权"], "cleanupPending=\(pending)")
        }
    }
    /// macrevb-1568-1: a permitted, fresh quota row with no session reading never shows Sessions as Synced.
    func testSessionsNeedTheirOwnReadingThroughTheRowModel() {
        let sub = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "codex", source: .fresh)
        let tool = FirstRunTool(tool: "codex", scopes: ["codex.runtime_usage", "codex.local_history"], routes: [], block: nil, promptsKeychain: false)
        func cells(_ facts: [String: [ReaderCapability: CapabilityFacts]]) -> [CapabilityCell]? {
            SubscriptionRowModel.build(subscriptions: [sub], orderedIDs: ["codex"], hiddenIDs: [], tools: [tool],
                                       facts: ["codex": ToolRowFacts(consent: .allowed, state: .fresh)], isReading: { _ in true },
                                       capabilityFacts: facts, name: { .init($0, $0) }).added[0].capability?.cells
        }
        let without = cells([:])
        XCTAssertEqual(without?.map(\.word.chinese), ["已同步", "已同步", "—"])
        let with = cells(["codex": [.session: .init(state: .fresh)]])
        XCTAssertEqual(with?.map(\.word.chinese), ["已同步", "已同步", "已同步"])
        XCTAssertEqual(with?[0], without?[0], "only Sessions changes")
    }
    func testEntryConsumesAcceptedFactsAndClearsWithoutAFactory() throws {
        let entry = ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, language: .english)
        entry.acceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertNotNil(entry.controller.facts)
        XCTAssertFalse(entry.controller.canMutate, "Absent authoritative parameters must disable mutation")
        XCTAssertEqual(entry.view.accessibilityIdentifier(), "settings.scopeConsent")
        entry.clearPrivateViews()
        XCTAssertNil(entry.controller.facts)
        XCTAssertTrue(entry.controller.selectedIDs.isEmpty)
    }
    private func optionalControl(_ root: NSView, _ id: String) -> NSButton? {
        func find(_ view: NSView) -> NSButton? {
            if let value = view as? NSButton, value.accessibilityIdentifier() == id { return value }
            return view.subviews.lazy.compactMap(find).first
        }
        return find(root)
    }
    private func control(_ root: NSView, _ id: String) throws -> NSButton {
        try XCTUnwrap(optionalControl(root,id))
    }
    private func activate(_ root: NSView, _ id: String) async throws {
        let button = try control(root, id)
        if let asynchronous = button as? ScopeConsentButton { await asynchronous.invoke?() }
        else if let synchronous = button as? ConnectionButton { synchronous.invoke?() }
        else { XCTFail("Unexpected scope control") }
    }
    func testAcceptedClearDuringSendingNotificationPreventsCommandDispatch() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let request = try XCTUnwrap(controller.requestAllow())
        let observer = controller.observe {
            if case .sending = controller.phase { controller.clearAcceptedPrivateState() }
        }
        await controller.confirm(request.id)
        controller.removeObserver(observer)
        let grants = await engine.recordedGrants()
        XCTAssertTrue(grants.isEmpty, "A cleared UI intent must not cross the command seam")
        XCTAssertNil(controller.facts)
    }
    func testLateRPCCompletionCannotRestoreClearedUIPresentation() async throws {
        let engine = ScopeConsentTestClient(); await engine.holdGrant()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let request = try XCTUnwrap(controller.requestAllow())
        let task = Task { await controller.confirm(request.id) }
        await engine.waitForGrantStart()
        controller.clearAcceptedPrivateState()
        await engine.finishGrant(); await task.value
        XCTAssertNil(controller.facts)
        XCTAssertTrue(controller.selectedIDs.isEmpty)
        if case .idle = controller.phase {} else { XCTFail("Late completion must not replace the cleared UI state") }
    }
    func testAcceptedMetadataRefreshPreservesLocalChoicesAndDoesNotSelectO() throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        let initial = try ScopeConsentFixtures.facts()
        controller.receiveAcceptedFacts(initial)
        controller.choose(ScopeConsentFixtures.gemini, selected: true)
        controller.choose(ScopeConsentFixtures.local, selected: false)
        let request = try XCTUnwrap(controller.requestAllow())
        controller.receiveAcceptedFacts(initial)
        XCTAssertEqual(controller.selectedIDs, [ScopeConsentFixtures.gemini])
        if case .confirmation(let current) = controller.phase { XCTAssertEqual(current.id, request.id) }
        else { XCTFail("Unchanged store fanout must not erase a visible draft") }
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: true))
        XCTAssertEqual(controller.selectedIDs, [ScopeConsentFixtures.gemini], "New metadata cannot replace already-present intent defaults")
        if case .idle = controller.phase {} else { XCTFail("A changed visible basis retires its old confirmation") }
    }
    func testUndetectedRetiredPathCanBeRevokedAndForgottenWithSeparateConfirmations() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs,
                forget: intent.forgetIDs.isEmpty ? nil : intent.forgetIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(grantedGemini: true, retiredGemini: true))
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        XCTAssertFalse(try control(view, "scope.allow." + ScopeConsentFixtures.gemini).isEnabled)
        try await activate(view, "scope.revoke." + ScopeConsentFixtures.gemini)
        let before = await engine.recordedGrants(); XCTAssertTrue(before.isEmpty)
        try await activate(view, "scope.confirm")
        let revoked = await engine.recordedGrants()
        XCTAssertEqual(revoked.first?.deny, [ScopeConsentFixtures.gemini])
        XCTAssertEqual(revoked.first?.allow, [])
        XCTAssertTrue(controller.isAllowed(ScopeConsentFixtures.gemini), "RPC completion is not a deny receipt")
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(retiredGemini: true))
        try await activate(view, "scope.forget." + ScopeConsentFixtures.gemini)
        try await activate(view, "scope.confirm")
        let forgotten = await engine.recordedGrants()
        XCTAssertEqual(forgotten.count, 2)
        XCTAssertEqual(forgotten.last?.forget, [ScopeConsentFixtures.gemini])
        XCTAssertEqual(forgotten.last?.deny, [])
        XCTAssertEqual(forgotten.last?.allow, [])
    }
    func testUnknownMutationOutcomeRequiresReadbackAndNeverReplaysGrant() async throws {
        let engine = ScopeConsentTestClient()
        await engine.failGrant(.mutationOutcomeUnknown(requestID: "opaque", expected: .init(storeEpoch: "epoch", generation: 7)))
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.allowSelected"); try await activate(view, "scope.confirm")
        XCTAssertFalse(try control(view, "scope.allowSelected").isEnabled)
        XCTAssertTrue(viewTexts(view).contains { $0.contains("outcome is unknown") })
        try await activate(view, "scope.inspect")
        let readCount = await engine.inspectionCount(); XCTAssertEqual(readCount, 1)
        let grants = await engine.recordedGrants(); XCTAssertEqual(grants.count, 1)
        XCTAssertFalse(controller.canMutate, "Read completion without accepted facts cannot unblock a mutation")
        XCTAssertFalse(controller.isAllowed(ScopeConsentFixtures.gemini))
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertTrue(controller.canMutate)
    }
    private func viewTexts(_ root: NSView) -> [String] {
        ([ (root as? NSTextField)?.stringValue ].compactMap { $0 }) + root.subviews.flatMap(viewTexts)
    }
    func testExplicitSelectAllIncludesOPerScopeWithoutSendingBeforeConfirmation() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.selectAll")
        XCTAssertEqual(controller.selectedIDs, [ScopeConsentFixtures.local, ScopeConsentFixtures.gemini, ScopeConsentFixtures.cursor])
        let before = await engine.recordedGrants(); XCTAssertTrue(before.isEmpty)
        try await activate(view, "scope.allowSelected"); try await activate(view, "scope.confirm")
        let sent = await engine.recordedGrants()
        XCTAssertEqual(Set(sent.first?.allow ?? []), [ScopeConsentFixtures.local, ScopeConsentFixtures.gemini, ScopeConsentFixtures.cursor])
        XCTAssertFalse(controller.isAllowed(ScopeConsentFixtures.cursor))
    }
    func testDiagnosticsCopyContainsOnlyAllowlistedReportAndClearWithdrawsIt() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true })
        let controller = ScopeConsentController(commands: commands)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        controller.receiveAcceptedDiagnostics(try .init(protocolVersion: "/private/secret-path", serverVersion: "token-canary",
            uptimeSeconds: 12, scopes: [], lastErrorClass: "private-account-canary"))
        XCTAssertTrue(viewTexts(view).contains { $0.contains("12") })
        XCTAssertFalse(viewTexts(view).joined().contains("canary"))
        XCTAssertFalse(viewTexts(view).joined().contains("secret-path"))
        XCTAssertNil(optionalControl(view, "scope.copyDiagnostics"), "Copy diagnostics belongs to About")
        controller.clearAcceptedPrivateState()
        XCTAssertFalse(viewTexts(view).contains { $0.contains("Uptime seconds: 12") })
        var copied: [String] = []
        let withCopy = ScopeConsentController(commands: commands, copyReport: { copied.append($0) })
        let copyView = SettingsScopeConsentView(controller: withCopy, language: .english)
        withCopy.receiveAcceptedDiagnostics(try .init(protocolVersion: "path-canary", serverVersion: "token-canary", uptimeSeconds: 12, scopes: [], lastErrorClass: "account-canary"))
        XCTAssertNil(optionalControl(copyView, "scope.copyDiagnostics"), "Even a supplied adapter must not add a second Copy button")
        withCopy.copyDiagnostics()
        XCTAssertEqual(copied, ["ModelPlan engine diagnostics\nScope count: 0\nUptime seconds: 12"])
        withCopy.clearAcceptedPrivateState()
        XCTAssertFalse(withCopy.canCopyDiagnostics)
        XCTAssertNil(optionalControl(copyView, "scope.copyDiagnostics"))
    }
    func testD831RemovingOneToolSendsItsScopesInOneGrant() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(grantedGemini: true))
        XCTAssertNil(controller.requestForget(scopes: [ScopeConsentFixtures.gemini, ScopeConsentFixtures.cursor]))
        let scopes = [ScopeConsentFixtures.gemini, ScopeConsentFixtures.local].sorted()
        let removal = try XCTUnwrap(controller.requestForget(scopes: scopes))
        await controller.confirm(removal.id)
        let grants = await engine.recordedGrants()
        XCTAssertEqual(grants.count, 1)
        XCTAssertEqual(grants.first?.forget, scopes)
        XCTAssertEqual(grants.first?.allow, [])
    }

    func testAcceptedCleanupReceiptIsStatusOnlyAndHistoricalReceiptCannotRestoreIt() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(grantedGemini: true))
        let request = try XCTUnwrap(controller.requestForget(ScopeConsentFixtures.gemini))
        await controller.confirm(request.id)
        let receipt = try WireConsentReceipt(requestId: request.intent.requestID, committed: true, committedGeneration: 8,
            cleanupPending: [ScopeConsentFixtures.gemini], code: .cleanupPending)
        let floor = EngineConsentFloor(storeEpoch: "epoch", generation: 8)
        let delivery = EngineDeliveryContext(sessionID: "session", floor: floor, revision: 1)
        controller.receiveAcceptedGrant(.init(receipt: receipt, committedAt: floor, delivery: delivery, supersededByLaterConsent: false))
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        XCTAssertTrue(viewTexts(view).contains { $0.contains("cleanup is pending") })
        XCTAssertTrue(controller.isAllowed(ScopeConsentFixtures.gemini), "Even a receipt cannot replace canonical facts")
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.receiveAcceptedGrant(.init(receipt: receipt, committedAt: floor, delivery: delivery, supersededByLaterConsent: true))
        XCTAssertFalse(viewTexts(view).contains { $0.contains("cleanup is pending") })
        XCTAssertFalse(controller.isAllowed(ScopeConsentFixtures.gemini))
        controller.clearAcceptedPrivateState()
        controller.receiveAcceptedGrant(.init(receipt: receipt, committedAt: floor, delivery: delivery, supersededByLaterConsent: false))
        XCTAssertNil(controller.facts)
        XCTAssertFalse(viewTexts(view).contains { $0.contains("cleanup is pending") })
    }
    func testPluginUsesEngineClientAfterConfirmationAndMissingResultNeverClaimsInstalled() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true })
        let controller = ScopeConsentController(commands: commands)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.plugin.codex")
        let before = await engine.recordedPlugins(); XCTAssertTrue(before.isEmpty)
        try await activate(view, "scope.plugin.confirm")
        let sent = await engine.recordedPlugins()
        XCTAssertEqual(sent.count, 1); XCTAssertEqual(sent.first?.tool, .codex)
        XCTAssertTrue(viewTexts(view).contains { $0.contains("Could not confirm the plugin was installed") })
        XCTAssertFalse(viewTexts(view).contains { $0 == "Installed" })
        XCTAssertNil(controller.facts)
    }
    func testFuturePathCannotBeAllowedButSavedPermissionCanStillBeTightened() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(unknownGeminiRoute: true))
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        XCTAssertFalse(try control(view, "scope.allow." + ScopeConsentFixtures.gemini).isEnabled)
        XCTAssertTrue(viewTexts(view).contains { $0.contains("Update the app") })
        XCTAssertFalse(viewTexts(view).joined().contains("future-route-canary"))
        try await activate(view, "scope.revoke." + ScopeConsentFixtures.gemini)
        try await activate(view, "scope.confirm")
        let sent = await engine.recordedGrants(); XCTAssertEqual(sent.first?.deny, [ScopeConsentFixtures.gemini])
    }
    func testRetiredSurfaceWithdrawsDraftAndCapturedConfirmationBeforeAnyCommand() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.allowSelected")
        let old = try XCTUnwrap(control(view, "scope.confirm") as? ScopeConsentButton)
        let captured = old.invoke
        view.suspend()
        XCTAssertNil(controller.facts); XCTAssertTrue(controller.selectedIDs.isEmpty)
        XCTAssertTrue(viewTexts(view).isEmpty)
        await captured?()
        let sent = await engine.recordedGrants(); XCTAssertTrue(sent.isEmpty)
        XCTAssertFalse(old.isEnabled)
    }
    func testAcceptedBasisChangeBeforeDispatchInvalidatesCapturedAllow() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let request = try XCTUnwrap(controller.requestAllow())
        let changed = try ScopeConsentFixtures.facts(grantedGemini: true)
        var delivered = false
        let observer = controller.observe {
            if case .sending = controller.phase, !delivered {
                delivered = true; controller.receiveAcceptedFacts(changed)
            }
        }
        await controller.confirm(request.id)
        controller.removeObserver(observer)
        let sent = await engine.recordedGrants(); XCTAssertTrue(sent.isEmpty)
        XCTAssertTrue(controller.canMutate, "A withdrawn pre-dispatch intent must not leave a stuck Sending UI")
    }
    func testValidatedCommitWithInterruptedDeliveryShowsReadbackNeededNotUnknownOutcome() async throws {
        let engine = ScopeConsentTestClient()
        await engine.failGrant(.receiptDeliveryInterrupted(requestID: "opaque", committedAt: .init(storeEpoch: "epoch", generation: 8)))
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.allowSelected"); try await activate(view, "scope.confirm")
        XCTAssertTrue(viewTexts(view).contains { $0.contains("engine recorded the change") })
        XCTAssertFalse(viewTexts(view).contains { $0.contains("outcome is unknown") })
        XCTAssertFalse(controller.canMutate)
        XCTAssertFalse(controller.isAllowed(ScopeConsentFixtures.gemini))
    }
    func testMissingMetadataDisablesMutationsAndParameterFactoryCannotExpandGesture() async throws {
        let engine = ScopeConsentTestClient()
        let missing = EngineClientScopeConsentCommands(client: engine, ready: { true })
        let controller = ScopeConsentController(commands: missing)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        XCTAssertFalse(try control(view, "scope.allowSelected").isEnabled)
        XCTAssertTrue(try control(view, "scope.inspect").isEnabled)
        XCTAssertTrue(viewTexts(view).contains { $0.contains("Permission changes are unavailable") })
        try await activate(view, "scope.allowSelected")
        XCTAssertNil(controller.requestAllow())
        let expanded = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: [ScopeConsentFixtures.local, ScopeConsentFixtures.gemini], deny: [])
        })
        let intent = ScopeConsentIntent(mutation: .allow(scopes: [ScopeConsentFixtures.local], keychain: []))
        do { _ = try await expanded.grant(intent, userAction: .init(id: UUID())); XCTFail("Factory cannot widen a confirmed gesture") }
        catch ScopeConsentCommandFailure.intentMismatch {} catch { XCTFail("Unexpected bounded failure") }
        let sent = await engine.recordedGrants(); XCTAssertTrue(sent.isEmpty)
    }
    func testEmptyAcceptedCatalogueShowsRecoveryAndNoEnabledAllowAction() throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try .init(consentTextVersion: ScopeConsentFixtures.facts().consentTextVersion, scopes: []))
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        XCTAssertFalse(try control(view, "scope.allowSelected").isEnabled)
        XCTAssertTrue(try control(view, "scope.inspect").isEnabled)
        XCTAssertTrue(viewTexts(view).contains { $0.contains("No saved or detected reading paths") })
    }
    func testCancelConfirmationInvalidatesItsCapturedCallbackWithoutGranting() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.allowSelected")
        let captured = try XCTUnwrap(control(view, "scope.confirm") as? ScopeConsentButton).invoke
        try await activate(view, "scope.cancel")
        await captured?()
        let sent = await engine.recordedGrants(); XCTAssertTrue(sent.isEmpty)
        XCTAssertNotNil(controller.facts)
        if case .idle = controller.phase {} else { XCTFail("Cancel must leave the confirmation") }
    }
    func testAcceptedPluginPlanIsCorrelatedBeforeCompletionAndShownAfterward() async throws {
        let engine = ScopeConsentTestClient(); await engine.holdPlugin()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true })
        let controller = ScopeConsentController(commands: commands)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.plugin.codex")
        let confirm = try XCTUnwrap(control(view, "scope.plugin.confirm") as? ScopeConsentButton)
        let task = Task { await confirm.invoke?() }
        await engine.waitForPluginStart()
        let result = try WirePluginInstallResult(schemaVersion: 1, tool: .codex, status: .planned,
            commands: [["codex", "one"], ["codex", "two"]], completed: 0, docs: "https://example.invalid")
        controller.receiveAcceptedPluginResult(requestID: .string("rpc-u8"), result: result)
        XCTAssertFalse(viewTexts(view).contains { $0.contains("to finish installing") }, "The request ID is not correlated until completion")
        await engine.finishPlugin(); await task.value
        XCTAssertTrue(viewTexts(view).contains { $0.contains("to finish installing") })
        XCTAssertFalse(viewTexts(view).contains { $0 == "Installed" })
    }
    func testAcceptedPluginResultRejectsOtherRequestAndClearWithdrawsState() async throws {
        let engine = ScopeConsentTestClient(); await engine.holdPlugin()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true })
        let controller = ScopeConsentController(commands: commands)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        try await activate(view, "scope.plugin.codex")
        let confirm = try XCTUnwrap(control(view, "scope.plugin.confirm") as? ScopeConsentButton)
        let task = Task { await confirm.invoke?() }; await engine.waitForPluginStart()
        let result = try WirePluginInstallResult(schemaVersion: 1, tool: .codex, status: .installed,
            commands: [["codex", "one"], ["codex", "two"]], completed: 2, docs: "https://example.invalid")
        controller.receiveAcceptedPluginResult(requestID: .string("other-request"), result: result)
        await engine.finishPlugin(); await task.value
        let hint = "Installed. Open Codex and allow the ModelPlan hook to get quota hints."
        XCTAssertFalse(viewTexts(view).contains(hint))
        controller.receiveAcceptedPluginResult(requestID: .string("other-request"), result: result)
        XCTAssertFalse(viewTexts(view).contains(hint))
        controller.receiveAcceptedPluginResult(requestID: .string("rpc-u8"), result: result)
        XCTAssertTrue(viewTexts(view).contains(hint))
        controller.clearAcceptedPrivateState()
        controller.receiveAcceptedPluginResult(requestID: .string("rpc-u8"), result: result)
        XCTAssertFalse(viewTexts(view).contains(hint))
    }
    func testPluginRowsShowQuotaNotesAndOnlyCodexNeedsHookApproval() async throws {
        for tool in [WirePluginTool.codex, .claudeCode] {
            let engine = ScopeConsentTestClient()
            await engine.holdPlugin()
            let controller = ScopeConsentController(commands: EngineClientScopeConsentCommands(client: engine, ready: { true }))
            let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
            view.setSubscriptionRows(.init(subscriptions: [], orderedIDs: [], hiddenIDs: [], canSave: false))
            let id = tool == .codex ? "codex" : "claude"
            try await activate(view, "scope.plugin." + id)
            let confirm = try XCTUnwrap(control(view, "scope.plugin.confirm") as? ScopeConsentButton)
            let task = Task { await confirm.invoke?() }
            await engine.waitForPluginStart()
            let result = try WirePluginInstallResult(schemaVersion: 1, tool: tool, status: .installed,
                commands: [["one"], ["two"]], completed: 2, docs: "https://example.invalid")
            controller.receiveAcceptedPluginResult(requestID: .string("rpc-u8"), result: result)
            XCTAssertFalse(viewTexts(view).contains { $0.contains("ModelPlan hook") })
            await engine.finishPlugin()
            await task.value
            for language in [SettingsLanguage.english, .chinese] {
                view.apply(language: language)
                let english = language == .english
                for name in ["Codex", "Claude Code"] {
                    let note = english
                        ? "\(name) can warn you before your quota runs out, and suggest a stronger model when there is room."
                        : "让 \(name) 自己知道额度：快用完时提醒，宽裕时建议用更强的模型。"
                    XCTAssertTrue(viewTexts(view).contains(note))
                }
                let hint = english ? "Installed. Open Codex and allow the ModelPlan hook to get quota hints."
                    : "已安装。打开 Codex，允许 ModelPlan 的钩子，就会有额度提醒。"
                XCTAssertEqual(viewTexts(view).contains(hint), tool == .codex)
                if tool == .claudeCode {
                    XCTAssertTrue(viewTexts(view).contains(english ? "The plugin is installed. Check it in that tool." : "插件装好了，请在那个工具里看一下。"))
                }
            }
        }
    }
    func testOffscreenScopeControlRequiresConfirmationAndOnlyAcceptedFactsAuthorize() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic-epoch", expectGeneration: 7,
                consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs,
                forget: intent.forgetIDs.isEmpty ? nil : intent.forgetIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        controller.choose(ScopeConsentFixtures.local, selected: true) // Settings no longer pre-selects (G3-67)
        let view = SettingsScopeConsentView(controller: controller, language: .english)
        XCTAssertEqual(try control(view, "scope.allow." + ScopeConsentFixtures.local).state, .on, "chosen above")
        XCTAssertEqual(try control(view, "scope.allow." + ScopeConsentFixtures.gemini).state, .off)
        XCTAssertEqual(try control(view, "scope.allow." + ScopeConsentFixtures.cursor).state, .off)
        let initial = await engine.recordedGrants(); XCTAssertTrue(initial.isEmpty)
        try await activate(view, "scope.allow." + ScopeConsentFixtures.gemini)
        try await activate(view, "scope.allowSelected")
        let unconfirmed = await engine.recordedGrants(); XCTAssertTrue(unconfirmed.isEmpty)
        try await activate(view, "scope.confirm")
        let sent = await engine.recordedGrants()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(Set(sent.first?.allow ?? []), [ScopeConsentFixtures.local, ScopeConsentFixtures.gemini])
        XCTAssertEqual(sent.first?.consentTextVersion, 17)
        XCTAssertEqual(sent.first?.expectGeneration, 7)
        XCTAssertFalse(controller.isAllowed(ScopeConsentFixtures.gemini), "RPC completion cannot create current authorization")
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(grantedGemini: true))
        XCTAssertTrue(controller.isAllowed(ScopeConsentFixtures.gemini))
        XCTAssertNil(view.window, "Offscreen command binding is not real input or L2")
    }
}

/// D89: dropping a row's grip on another row moves it there; a row that cannot be edited does not accept drops.
@MainActor final class SubscriptionRowDropTests: XCTestCase {
    func testDroppingOnAnotherRowMovesByTheDistanceAndPendingRowsHaveNoControls() throws {
        let commands = EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        var moves: [String] = []
        view.rowActions.move = { id, delta in moves.append("\(id):\(delta)") }
        view.setSubscriptionRows(SubscriptionRowsContext(
            subscriptions: ["a", "b", "c"].map { SettingsSubscription(id: $0, name: .init($0, $0), vendor: "v" + $0, source: .fresh) },
            orderedIDs: ["a", "b", "c"], hiddenIDs: [], canSave: true))
        func all(_ v: NSView) -> [NSView] { [v] + v.subviews.flatMap(all) }
        let rows = all(view).compactMap { $0 as? SubscriptionDropRow }
        let a = try XCTUnwrap(rows.first { $0.rowID == "a" }), c = try XCTUnwrap(rows.first { $0.rowID == "c" })
        a.onDrop?("c", "a"); c.onDrop?("a", "c"); a.onDrop?("a", "a")
        XCTAssertEqual(moves, ["c:-2", "a:2"], "the distance in the shared order; dropping on itself does nothing")
        XCTAssertNotNil(all(view).first { $0.accessibilityIdentifier() == "subscriptions.drag.b" })
    }

    /// macrev2-804-4: the host commits moves against the verified subscriptions only, so with an unverified row in
    /// between, drop distances and up/down availability are counted in that same verified order.
    func testMovesSkipUnverifiedRows() throws {
        let commands = EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        var moves: [String] = []
        view.rowActions.move = { id, delta in moves.append("\(id):\(delta)") }
        view.setSubscriptionRows(SubscriptionRowsContext(
            subscriptions: [SettingsSubscription(id: "a", name: .init("a", "a"), vendor: "va", source: .fresh),
                            SettingsSubscription(id: "u", name: .init("u", "u"), vendor: "vu", source: .fresh, isUnstable: true),
                            SettingsSubscription(id: "b", name: .init("b", "b"), vendor: "vb", source: .fresh)],
            orderedIDs: ["a", "u", "b"], hiddenIDs: [], canSave: true))
        func all(_ v: NSView) -> [NSView] { [v] + v.subviews.flatMap(all) }
        func button(_ id: String) throws -> NSButton { try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == id } as? NSButton, id) }
        let rows = all(view).compactMap { $0 as? SubscriptionDropRow }
        let a = try XCTUnwrap(rows.first { $0.rowID == "a" }), u = try XCTUnwrap(rows.first { $0.rowID == "u" })
        a.onDrop?("b", "a"); u.onDrop?("a", "u")
        XCTAssertEqual(moves, ["b:-1"], "b is one place after a among the verified rows; an unverified row is no target")
        XCTAssertFalse(try button("subscriptions.up.a").isEnabled); XCTAssertTrue(try button("subscriptions.down.a").isEnabled)
        XCTAssertTrue(try button("subscriptions.up.b").isEnabled); XCTAssertFalse(try button("subscriptions.down.b").isEnabled)
        XCTAssertFalse(try button("subscriptions.up.u").isEnabled); XCTAssertFalse(try button("subscriptions.down.u").isEnabled)
        let model = SubscriptionRowModel.build(subscriptions: [SettingsSubscription(id: "a", name: .init("a", "a")),
                                                               SettingsSubscription(id: "u", name: .init("u", "u"), isUnstable: true),
                                                               SettingsSubscription(id: "b", name: .init("b", "b"))],
                                               orderedIDs: ["a", "u", "b"], hiddenIDs: [], tools: [], facts: [:], isReading: { _ in false },
                                               name: { .init($0, $0) })
        let order = SubscriptionRowsView.movableOrder(model) { $0 == "u" }
        XCTAssertEqual(order, ["a", "b"])
        XCTAssertEqual(SubscriptionRowsView.moveDelta(source: "b", target: "a", in: order), -1)
        XCTAssertNil(SubscriptionRowsView.moveDelta(source: "a", target: "u", in: order))
    }
}
