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
        func start() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
        func retry() async throws -> EngineDeliveryContext { throw EngineClientError.notReady }
        func stop() async {}
        func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
            grants.append(request); return .init(requestID: .string(request.requestId))
        }
        func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
        func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    }

    /// #2976: on the first-run page each tool waits for its own consent, also one whose local history is read already, and
    /// one press sends one grant with that tool's one disclosed path.
    @MainActor func testOnTheFirstRunPageOneAllowIsOneToolsOnePath() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-first-run-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")))
        await editor.reload()
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireConsentFacts.json")
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        object["scopes"] = [("codex.local_history", "codex", "local_log", "allowed"), ("codex.runtime_usage", "codex", "runtime_rpc", "unset"),
                            ("cursor.account_usage.saved_login", "cursor", "saved_login_api", "unset"),
                            ("kiro.runtime_usage", "kiro", "runtime_rpc", "allowed")].map { id, tool, route, state -> [String: Any] in
            var scope = base
            scope["scope"] = id; scope["tool"] = tool; scope["route"] = route; scope["state"] = state; scope["detected"] = true
            scope["retired"] = false; scope["defaultCheck"] = false; scope["cleanupPending"] = false
            scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            return scope
        }
        let client = PageClient(), entry = ScopeConsentEntry(client: client, ready: { true })
        entry.controller.receiveAcceptedFacts(try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object)))
        let page = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil, firstRun: true)
        let tools = try XCTUnwrap(page.snapshot()["subscriptionTools"] as? [[String: Any]])
        for (id, offered) in [("codex", true), ("cursor", true), ("kiro", false)] {
            let row = try XCTUnwrap(tools.first { $0["id"] as? String == id }, id)
            XCTAssertEqual(try XCTUnwrap(row["actions"] as? [String]).contains("allow"), offered, id)
        }
        let before = await client.grants
        XCTAssertTrue(before.isEmpty, "opening the page allows nothing")
        page.perform(tool: "codex", action: "allow", window: NSWindow())
        var grants: [WireConsentGrantParams] = []
        for _ in 0..<300 where grants.isEmpty { try await Task.sleep(for: .milliseconds(10)); grants = await client.grants }
        XCTAssertEqual(grants.map(\.allow), [["codex.runtime_usage"]])
        XCTAssertEqual(grants.first?.deny ?? [], [])
    }
}
