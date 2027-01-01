// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

private actor D41Engine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, facts: WireConsentFacts, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "d41", floor: .init(storeEpoch: "d41", generation: 1), revision: 1)
    var grants: [WireConsentGrantParams] = [], actions: [EngineUserAction?] = []
    init(store: EngineStore, facts: WireConsentFacts, rows: WireRowsSnapshot) { self.store = store; self.facts = facts; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.consentChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: facts), delivery: context)))
        return context
    }
    func recorded() -> [WireConsentGrantParams] { grants }
    func userActions() -> Int { actions.compactMap { $0 }.count }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {}
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion {
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return .init(requestID: .string("d41-rows"))
    }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("d41-facts")) }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
        grants.append(request); actions.append(userAction); return .init(requestID: .string(request.requestId))
    }
    private var refreshes = 0
    func refreshCount() -> Int { refreshes }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { refreshes += 1; throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// D41 through the normal entry: the first-run line asks once, the macOS dialog can only follow
/// Allow (the engine's foreground read follows the grant), and Later or a refusal leaves a
/// standing state on the Claude row and in Data & Privacy, with no further prompt.
@MainActor final class D41KeychainJourneyTests: XCTestCase {
    private static let scope = "claude.account_usage.saved_login"

    private func captures() -> URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures", isDirectory: true).standardizedFileURL
    }
    private func facts(keychain: String) throws -> WireConsentFacts {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures().appendingPathComponent("WireConsentFacts.json"))) as? [String: Any])
        var scope = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        scope["scope"] = Self.scope; scope["tool"] = "claude"; scope["route"] = "saved_login_api"; scope["state"] = "unset"
        scope["detected"] = true; scope["retired"] = false; scope["defaultCheck"] = true; scope["cleanupPending"] = false
        scope["keychain"] = keychain; scope.removeValue(forKey: "disabledReason")
        object["scopes"] = [scope]
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }
    private func rows(state: String, code: String) throws -> WireRowsSnapshot {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures().appendingPathComponent("WireRowsSnapshot.json"))) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        row["id"] = "claude"; row["vendorKey"] = "claude"; row["name"] = ["en": "Claude Code", "zh": "Claude Code"]
        row["state"] = state; row["consent"] = "implicit"
        if state == "needs_keychain" {
            // What the engine emits since G3-38: no value, so no Dock ring. The Keychain prompt is
            // reached through Settings and the menu (D87 puts fix actions in Settings rows).
            row["surfaces"] = ["menu", "settings"]; row["accounts"] = []
            row["nextStep"] = ["action": "open_settings_keychain", "text": ["en": "Allow Keychain for Claude Code in Settings", "zh": "在设置中允许 Claude Code 访问钥匙串"]]
        } else if state == "pending" {
            // G3-38: a tool waiting for its first read has no ring; the Dock summary says so at t=0.
            row["surfaces"] = ["menu", "settings"]; row["accounts"] = []
            row["nextStep"] = ["action": "none", "text": ["en": "Wait for the next available reading", "zh": "等待下一次可用读数"]]
            projection["rowsSummary"] = ["state": "pending", "reason": ["code": "not_read_yet", "text": ["en": "Waiting for the first reading", "zh": "等待首次读取"]],
                                         "text": ["en": "Reading Claude Code…", "zh": "正在读取 Claude Code…"], "nextStep": NSNull()]
        } else {
            row["surfaces"] = ["dock", "menu", "settings"]; row.removeValue(forKey: "nextStep")
        }
        row["reason"] = ["code": code, "text": ["en": "engine text", "zh": "engine text"]]
        row["expiresAt"] = "2099-01-01T00:00:00Z"; row.removeValue(forKey: "stateAfterExpiry")
        projection["rows"] = [row]
        json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }
    private func launch(keychain: String, rowState: String = "needs_keychain", code: String = "keychain_unset") async throws -> (EngineDockMenuApplication, D41Engine) {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("d41-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let consent = try facts(keychain: keychain)
        let snapshot: WireRowsSnapshot
        let wall: Date
        if rowState == "stale" {
            _ = try await store.update { preferences in
                preferences.showDock = true
                for _ in 0..<16 { preferences.onboarding.next() }
            }
            // A timeout retains the previous week. A first timeout without a reading
            // has no ring, and a fresh account cannot carry a failed row.
            let cause = try XCTUnwrap(CauseWords.of("claude").first { $0.code == code })
            let entry = CauseWords.Entry(tools: ["claude"], code: cause.code, class: cause.class,
                                         text: cause.text, nextStep: cause.nextStep, paused: cause.paused)
            snapshot = try CauseWordsTests.rows(entry, names: ["Claude Code"]).snapshot
            wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-16T01:00:00Z"))
        } else {
            snapshot = try rows(state: rowState, code: code)
            wall = Date()
        }
        final class Holder: @unchecked Sendable { var engine: D41Engine? }
        let holder = Holder()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]),
            settingsStore: store, createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment,
            deadlineNow: { wall }, makeClient: { _, target in let value = D41Engine(store: target, facts: consent, rows: snapshot); holder.engine = value; return value }, activateSettings: {})
        tearDownOnMain { await app.prepareForTermination() }
        if rowState == "stale" {
            let row = try XCTUnwrap(snapshot.projection.rows.first)
            let account = try XCTUnwrap(row.accounts.first)
            let last = try XCTUnwrap(account.lastFailure)
            let key = try causeCardKey(code, XCTUnwrap(last.text).en, XCTUnwrap(last.nextStep).en)
            let answer = try teCardRow(teHoverCard(key), id: XCTUnwrap(account.subscriptionRef), tool: row.id)
            app.composition.contentProvider.surfaceRows = { [answer] }
        }
        await app.prepare(); await app.composition.start()
        let controller = app.scopeConsentEntry.controller
        for _ in 0..<500 {
            let members = app.composition.accountMembers.members
            if controller.facts != nil && controller.rowsSummary != nil &&
                (rowState != "fresh" && rowState != "stale" || !members.isEmpty) { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertNotNil(controller.facts)
        return (app, try XCTUnwrap(holder.engine))
    }
    private func views(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap(views) }
    private func view(_ id: String, in root: NSView) -> NSView? { views(root).first { $0.accessibilityIdentifier() == id } }
    private func card(_ app: EngineDockMenuApplication) throws -> DockCardContent {
        let member = try XCTUnwrap(app.composition.accountMembers.members.first?.id)
        return try XCTUnwrap(try app.composition.dock.cardContent(for: member))
    }

    /// #2976, D41: "Allow reading" on the first-run page is the Keychain consent for Claude Code, sent with the user's own
    /// action. Opening the page asks nothing of the system.
    func testAllowOnTheFirstRunPageIsTheOnlyThingThatSendsTheKeychainGrant() async throws {
        let (app, engine) = try await launch(keychain: "unset")
        let page = TEManagedSubscriptions(entry: app.scopeConsentEntry, editor: app.settingsHost.application.editor, focus: "claude", firstRun: true)
        let rows = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
        let row = try XCTUnwrap(rows.first { $0["id"] as? String == "claude" })
        XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("allow"))
        let before = await engine.recorded()
        XCTAssertTrue(before.isEmpty, "presenting the page asks nothing of the system")
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        defer { window.close() }
        page.perform(tool: "claude", action: "allow", window: window)
        var grants: [WireConsentGrantParams] = []
        for _ in 0..<300 where grants.isEmpty { try await Task.sleep(for: .milliseconds(10)); grants = await engine.recorded() }
        XCTAssertEqual(grants.count, 1)
        XCTAssertEqual(grants.first?.allow, [Self.scope])
        XCTAssertEqual(grants.first?.deny ?? [], [])
        XCTAssertEqual(grants.first?.keychain?[Self.scope], .allow)
        let actions = await engine.userActions()
        XCTAssertEqual(actions, 1, "the grant carries the user's action, which is what admits the foreground read")
    }

    /// Without that press no Keychain read is requested, and the standing need stays visible in Settings.
    func testAnUndecidedClaudeStatesTheNeedWithoutAKeychainRequest() async throws {
        let (app, engine) = try await launch(keychain: "unset")
        XCTAssertNotNil(view("scope.keychain.needed", in: app.scopeConsentEntry.view), "Data & Privacy states the need")
        XCTAssertNotNil(view("scope.keychain.allow", in: app.scopeConsentEntry.view), "with its button")
        XCTAssertTrue(app.scopeConsentEntry.controller.needsKeychainAccess, "the standing state is in Settings")
        XCTAssertTrue(app.composition.accountMembers.members.isEmpty, "an unreadable Claude row has no Dock ring or card")
        let grants = await engine.recorded()
        XCTAssertTrue(grants.isEmpty)
    }

    func testDeniedIsShownAndNotAskedAgain() async throws {
        let (app, engine) = try await launch(keychain: "deny", code: "keychain_denied")
        XCTAssertNotNil(view("scope.keychain.needed", in: app.scopeConsentEntry.view))
        XCTAssertNotNil(view("scope.keychain.allow", in: app.scopeConsentEntry.view), "Settings carries the button")
        let grants = await engine.recorded()
        XCTAssertTrue(grants.isEmpty)
        // The same button is how a refusal is reversed.
        await app.scopeConsentEntry.controller.allowKeychain()
        let after = await engine.recorded()
        XCTAssertEqual(after.first?.keychain?[Self.scope], .allow)
    }

    /// DOCK-3.8-53 (WP-15, replaces D87 slice 9's Settings link on the card): a card whose reading failed for a named cause
    /// says the cause and its one step, and its one button is "Read again": one foreground refresh. Only the Keychain card
    /// asks for the Keychain. The Settings row keeps the same reason from the shared table.
    func testACardCauseOffersReadAgain() async throws {
        let (app, engine) = try await launch(keychain: "allow", rowState: "stale", code: "timeout")
        let cause = try XCTUnwrap(CauseWords.of("claude").first { $0.code == "timeout" })
        let content = try card(app)
        XCTAssertEqual(content.actionLabel, "Read again")
        XCTAssertTrue(content.rows.contains { $0.value.contains(cause.text.en) })
        XCTAssertTrue(content.rows.contains { $0.value == cause.nextStep.en })
        XCTAssertEqual(content.rows.first { $0.kind == .quota }?.remainingFraction, 0.34)
        XCTAssertFalse(app.scopeConsentEntry.controller.needsKeychainAccess, "this card is not the Keychain card")
        let member = try XCTUnwrap(app.composition.accountMembers.members.first?.id)
        let dock = app.composition.dock
        app.allowDockPresentation()
        try presentSyntheticHostCard(dock, id: member)
        let button = try XCTUnwrap(view("dock.card.action", in: dock.card) as? NSButton)
        XCTAssertEqual(button.title, "Read again")
        XCTAssertTrue(button.accessibilityPerformPress())
        var refreshes = 0
        for _ in 0..<300 {
            refreshes = await engine.refreshCount()
            if refreshes > 0 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(refreshes, 1, "Read again asks the engine for one refresh")
        let grants = await engine.recorded()
        XCTAssertTrue(grants.isEmpty, "reading again asks the system for nothing")
        // #3313: this engine gives no reply, and the card that was pressed says so in place.
        let answer = RetryNotice.unanswered
        var answered = try card(app)
        for _ in 0..<300 {
            if answered.rows.contains(where: { $0.value == answer.text.english }) { break }
            try await Task.sleep(for: .milliseconds(10))
            answered = try card(app)
        }
        XCTAssertTrue(answered.rows.contains { $0.value == answer.text.english }, "the card shows the answer of its own button")
        XCTAssertEqual(answered.rows.first { $0.id == "te.retryAnswer" }?.value, answer.text.english)
        XCTAssertEqual(answered.actionLabel, "Read again", "and the button stays")
        let retained = try XCTUnwrap(view("dock.card.action", in: dock.card) as? NSButton)
        dock.setPresentationAllowed(false)
        _ = retained.accessibilityPerformPress()
        let readsAfterHide = await engine.refreshCount()
        XCTAssertEqual(readsAfterHide, 1)
    }

    /// #3313: the menu's Refresh owes every tool that failed an answer; the menu's one problem line gives it.
    func testTheMenusRefreshShowsItsAnswerInTheProblemLine() async throws {
        let (app, _) = try await launch(keychain: "allow", rowState: "failed", code: "timeout")
        func titles() -> [String] { app.liveStatusMenu?.items.map(\.title) ?? [] }
        app.renderMenu()
        XCTAssertTrue(titles().contains("Claude Code: Couldn't read · Details…"), "\(titles())")
        app.refreshRows()
        let answered = "Claude Code: " + RetryNotice.unanswered.short.english
        for _ in 0..<300 where !titles().contains(answered) { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(titles().contains(answered), "\(titles())")
    }

    func testALoginThatAlreadyReadsAsksNothing() async throws {
        let (app, _) = try await launch(keychain: "unset", rowState: "fresh", code: "ok")
        XCTAssertFalse(app.scopeConsentEntry.controller.needsKeychainAccess)
    }

    /// G3-38: at t=0 a tool waiting for its first read has no ring, and the Dock says it is being read
    /// rather than that no readings are available.
    func testDockSaysReadingAtTimeZero() async throws {
        let (app, _) = try await launch(keychain: "unset", rowState: "pending", code: "not_read_yet")
        XCTAssertTrue(app.composition.accountMembers.members.isEmpty, "no ring for a tool not read yet")
        let text = try XCTUnwrap(app.composition.presentedContent.emptyText)
        XCTAssertEqual(text, "Reading Claude Code…")
        XCTAssertFalse(text.contains("No readings"))
        XCTAssertFalse(text.contains("Settings"), "the reading summary does not send the user to consent settings")
    }
}
