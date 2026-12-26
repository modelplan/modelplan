// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

final class TEManagedSubscriptionsTests: XCTestCase {
    @MainActor func testD831RemoveAlertHasNoDefaultKey() {
        let alert = TEManagedSubscriptions.removalAlert(name: "Codex", language: .english)
        XCTAssertEqual(alert.buttons.map(\.title), ["Remove", "Hide Instead", "Cancel"])
        XCTAssertEqual(alert.buttons[0].keyEquivalent, "", "Return never confirms the removal")
        XCTAssertEqual(alert.buttons[1].keyEquivalent, "")
        XCTAssertFalse(TEManagedSubscriptions.removalAlert(name: "Codex", language: .english, canHide: false).buttons[1].isEnabled)
        XCTAssertEqual(alert.buttons.last?.keyEquivalent, "\u{1b}")
        XCTAssertNil(alert.window.defaultButtonCell)
    }

    /// #3001: a paused tool whose last read ended signed out is shown as signed out, not as a failed reading.
    @MainActor func testAPausedToolThatWasSignedOutReadsAsSignedOut() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-paused-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        func paused(_ tool: String, _ name: String, lastCause: String) -> SettingsSubscription {
            SettingsSubscription(id: tool, name: .init(name, name), source: .unavailable, isUnstable: true,
                                 causeCode: "never_read", tool: tool, lastCauseCode: lastCause)
        }
        var context = SettingsPageContext()
        context.subscriptions = [paused("kiro", "Kiro", lastCause: "not_signed_in"), paused("cursor", "Cursor", lastCause: "network")]
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        await editor.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        entry.controller.onRetryTool = { _ in }
        let panel = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        let tools = try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
        for (id, status) in [("kiro", "signed-out"), ("cursor", "failed")] {
            let row = try XCTUnwrap(tools.first { $0["id"] as? String == id }, id)
            XCTAssertEqual(row["status"] as? String, status, id)
            XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("retry"), id)
        }
    }

    @MainActor func testRemoveAlertNamesTheRealAddKeyAndSaysHidingPausesReading() {
        for (language, chinese, page, pauses) in [(SettingsLanguage.english, false, "Subscriptions", "pauses reading"),
                                                  (.chinese, true, "订阅", "暂停读取")] {
            let body = TEManagedSubscriptions.removalAlert(name: "Codex", language: language).informativeText
            XCTAssertTrue(body.contains(page + " › " + TEAuxiliaryPanel.addKeyTitle(chinese: chinese)), body)
            XCTAssertTrue(body.contains(pauses), body)
        }
    }

    private actor PageClient: EngineClient {
        nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
        private(set) var grants: [WireConsentGrantParams] = []
        private var held = false, waiting: CheckedContinuation<Void, Never>?
        private var failure: EngineClientError?
        func failGrants(_ error: EngineClientError?) { failure = error }
        func holdGrants() { held = true }
        func answerGrant() { held = false; waiting?.resume(); waiting = nil }
        func start() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
        func retry() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
        func stop() async {}
        func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
            grants.append(request)
            if held { await withCheckedContinuation { waiting = $0 } }
            if let failure { throw failure }
            return .init(requestID: .string(request.requestId))
        }
        func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    }

    private typealias Path = (scope: String, route: String, state: String, defaultCheck: Bool)
    private static func capture(_ name: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/" + name)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }
    private static func facts(_ paths: [Path]) throws -> WireConsentFacts {
        var object = try capture("WireConsentFacts.json")
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        object["scopes"] = paths.map { path -> [String: Any] in
            var scope = base
            scope["scope"] = path.scope; scope["tool"] = String(path.scope.prefix { $0 != "." }); scope["route"] = path.route
            scope["state"] = path.state; scope["detected"] = true; scope["retired"] = false
            scope["defaultCheck"] = path.defaultCheck; scope["cleanupPending"] = false
            scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            return scope
        }
        object["readerRoutes"] = [[String: Any]]()
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }
    /// The first-run page over an engine that can take a grant.
    @MainActor private func firstRunPage(_ client: PageClient) async throws -> (TEManagedSubscriptions, ScopeConsentEntry) {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-first-run-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")))
        await editor.reload()
        let entry = ScopeConsentEntry(client: client, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs, keychain: nil)
        })
        return (TEManagedSubscriptions(entry: entry, editor: editor, focus: nil, firstRun: true), entry)
    }
    @MainActor private func row(_ id: String, _ page: TEManagedSubscriptions) throws -> (status: String?, consent: String?, asks: Bool) {
        let tools = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
        let row = try XCTUnwrap(tools.first { $0["id"] as? String == id }, id)
        return (row["status"] as? String, row["quotaConsent"] as? String, try XCTUnwrap(row["actions"] as? [String]).contains("allow"))
    }

    /// #2976: on the first-run page each tool waits for its own consent, also one whose local history is read already, and
    /// one press sends one grant with that tool's one disclosed path. While that grant is on its way the other tool still
    /// waits for consent: only its key is away.
    @MainActor func testOnTheFirstRunPageOneAllowIsOneToolsOnePath() async throws {
        func paths(codex: String) -> [Path] {
            [("codex.local_history", "local_log", "allowed", false), ("codex.runtime_usage", "runtime_rpc", codex, false),
             ("cursor.account_usage.saved_login", "saved_login_api", "unset", false), ("kiro.runtime_usage", "runtime_rpc", "allowed", false),
             ("gemini.local_history", "local_log", "unset", false)]
        }
        let client = PageClient(), (page, entry) = try await firstRunPage(client)
        entry.controller.receiveAcceptedFacts(try Self.facts(paths(codex: "unset")))
        for (id, status, consent, asks) in [("codex", "waiting", "ask", true), ("cursor", "waiting", "ask", true),
                                            ("kiro", "reading", "allowed", false), ("gemini", "waiting", "none", false)] {
            let shown = try row(id, page)
            XCTAssertEqual(shown.status, status, id); XCTAssertEqual(shown.consent, consent, id); XCTAssertEqual(shown.asks, asks, id)
        }
        let before = await client.grants
        XCTAssertTrue(before.isEmpty, "opening the page allows nothing")
        await client.holdGrants()
        page.perform(tool: "codex", action: "allow", window: NSWindow())
        var grants: [WireConsentGrantParams] = []
        for _ in 0..<300 where grants.isEmpty { try await Task.sleep(for: .milliseconds(10)); grants = await client.grants }
        XCTAssertEqual(grants.map(\.allow), [["codex.runtime_usage"]])
        XCTAssertEqual(grants.first?.deny ?? [], [])
        for id in ["codex", "cursor"] {
            let held = try row(id, page)
            XCTAssertEqual(held.status, "waiting", id); XCTAssertEqual(held.consent, "ask", id)
            XCTAssertFalse(held.asks, "\(id): no second grant while the first is on its way")
        }
        await client.answerGrant()
        entry.controller.receiveAcceptedFacts(try Self.facts(paths(codex: "allowed")))
        for _ in 0..<300 where !entry.controller.canMutate { try await Task.sleep(for: .milliseconds(10)) }
        let codex = try row("codex", page), cursor = try row("cursor", page)
        XCTAssertEqual(codex.status, "reading"); XCTAssertEqual(codex.consent, "allowed")
        XCTAssertEqual(cursor.status, "waiting"); XCTAssertTrue(cursor.asks)
    }

    /// #2976: a press on "Allow reading" that the engine refuses is said on that tool's row, and only there, until a press
    /// is saved.
    @MainActor func testARefusedAllowIsSaidOnItsRowUntilOneIsSaved() async throws {
        let client = PageClient(), (page, entry) = try await firstRunPage(client)
        entry.controller.receiveAcceptedFacts(try Self.facts([("claude.account_usage.saved_login", "saved_login_api", "unset", false),
                                                              ("codex.runtime_usage", "runtime_rpc", "unset", false)]))
        func notSaved(_ id: String) throws -> Bool {
            let tools = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
            return try XCTUnwrap(tools.first { $0["id"] as? String == id }, id)["notSaved"] as? Bool ?? false
        }
        func press(_ count: Int) async throws {
            page.perform(tool: "claude", action: "allow", window: NSWindow())
            var sent = 0
            for _ in 0..<300 where sent < count { try await Task.sleep(for: .milliseconds(10)); sent = await client.grants.count }
            XCTAssertEqual(sent, count)
        }
        XCTAssertFalse(try notSaved("claude"))
        await client.failGrants(.rpc(code: -32020, context: try WireErrorContext(sessionId: "synthetic")))
        try await press(1)
        for _ in 0..<300 where try !notSaved("claude") { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(try notSaved("claude")); XCTAssertFalse(try notSaved("codex"))
        XCTAssertTrue(try row("claude", page).asks, "the user can try again")
        await client.failGrants(nil)
        try await press(2)
        for _ in 0..<300 where try notSaved("claude") { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(try notSaved("claude"))
    }

    /// #2976: a path that is on by default without a decision is not an allowed one. It offers its consent, and is called
    /// read only when the engine's rows say that it is.
    @MainActor func testAPathThatIsOnlyOnByDefaultStillOffersItsConsent() async throws {
        let (page, entry) = try await firstRunPage(PageClient())
        entry.controller.receiveAcceptedFacts(try Self.facts([("codex.local_history", "local_log", "unset", true),
                                                              ("codex.runtime_usage", "runtime_rpc", "unset", true)]))
        let early = try row("codex", page)
        XCTAssertEqual(early.status, "waiting"); XCTAssertEqual(early.consent, "ask"); XCTAssertTrue(early.asks)
        var object = try Self.capture("WireRowsSnapshot.json")
        var projection = try XCTUnwrap(object["projection"] as? [String: Any])
        projection["rows"] = try XCTUnwrap(projection["rows"] as? [[String: Any]]).map { row -> [String: Any] in
            var row = row
            if row["id"] as? String == "codex" { row["consent"] = "implicit" }
            return row
        }
        object["projection"] = projection
        entry.controller.receiveAcceptedRows(try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object)))
        let read = try row("codex", page)
        XCTAssertEqual(read.status, "waiting"); XCTAssertEqual(read.consent, "default"); XCTAssertTrue(read.asks)
    }
}
