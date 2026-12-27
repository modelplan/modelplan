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
    final class KeyWindow: NSWindow {
        override var isKeyWindow: Bool { true }
    }

    @MainActor static func manager(_ state: WireConsentState, error: EngineClientError? = nil,
                                    language: SettingsLanguage = .english) async throws
        -> (TEManagedSubscriptions, ScopeConsentEntry, SettingsJourneyClient) {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        var context = SettingsPageContext()
        context.subscriptions = [.init(id: "0000000000000011", name: .init("Codex", "Codex"),
                                       source: state == .denied ? .denied : .fresh, tool: "codex", readRoute: .runtimeRpc)]
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        try await editor.store.update { $0.language = language }
        await editor.reload()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let client = SettingsJourneyClient(store: EngineStore(), rows: rows, grantError: error)
        let entry = ScopeConsentEntry(client: client, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1,
                      consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs,
                      stopHistory: intent.stopHistoryIDs, forget: intent.forgetIDs)
        })
        let runtime = try WireConsentScope(scope: "codex.runtime_usage", tool: "codex", route: .runtimeRpc,
            detected: true, retired: false, state: state, defaultCheck: false, cleanupPending: false)
        let login = try WireConsentScope(scope: "codex.account_usage.saved_login", tool: "codex", route: .savedLoginApi,
            detected: true, retired: false, state: .denied, defaultCheck: true, cleanupPending: false)
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [runtime, login]))
        let panel = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        entry.controller.observe { [weak panel] in panel?.factsChanged() }
        return (panel, entry, client)
    }

    @MainActor func testStopOutcomesStayOnTheirRowAndAreSpokenOnce() async throws {
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        for (error, unknown) in [(refused, false), (.interrupted(.notSent), false), (.interrupted(.outcomeUnknown), true)] {
            let (panel, entry, client) = try await Self.manager(.allowed, error: error)
            let window = KeyWindow(contentRect: .zero, styleMask: .titled, backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            var spoken: [String] = []
            panel.announce = { _, message in spoken.append(message) }
            let id = "0000000000000011"
            panel.perform(tool: id, action: "revoke", window: window)
            XCTAssertNotNil(panel.snapshot()["subscriptionPending"])
            panel.perform(tool: id, action: "confirm", window: window)
            for _ in 0..<100 where spoken.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
            let expected = unknown ? "Not sure yet whether reading stopped. Checking." : "Reading was not stopped. Try again."
            XCTAssertEqual(spoken, ["Codex. " + expected])
            XCTAssertTrue(entry.controller.isAllowed("codex.runtime_usage"))
            XCTAssertNil(panel.snapshot()["subscriptionPending"])
            let facts = try XCTUnwrap(entry.controller.facts)
            panel.factsChanged()
            let row = try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
            XCTAssertEqual(row["notice"] as? String, expected)
            panel.perform(tool: id, action: "confirm", window: window)
            let calls = await client.grantCount()
            XCTAssertEqual(calls, 1)
            entry.acceptedFacts(facts)
            let after = try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
            XCTAssertEqual(after["notice"] as? String, unknown ? nil : expected)
            panel.perform(tool: id, action: "revoke", window: window)
            let next = try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
            XCTAssertNil(next["notice"])
        }
    }

    @MainActor func testRemovedAccountAfterRestartCanAskAgainWithoutLiftingDenial() async throws {
        let (original, before, removing) = try await Self.manager(.allowed)
        let removal = try XCTUnwrap(before.controller.requestRemoval(forTool: "codex"))
        XCTAssertTrue(removal.intent.forgetIDs.contains("codex.runtime_usage"))
        let result = await before.controller.confirm(removal.id)
        XCTAssertEqual(result, .sent)
        let removals = await removing.grantCount()
        XCTAssertEqual(removals, 1)
        let (panel, entry, client) = try await Self.manager(.denied)
        before.acceptedFacts(try XCTUnwrap(entry.controller.facts))
        let removed = try XCTUnwrap((original.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
        XCTAssertEqual(removed["attached"] as? Bool, false)
        let row = try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first)
        XCTAssertEqual(row["attached"] as? Bool, false)
        XCTAssertTrue(try XCTUnwrap(row["actions"] as? [String]).contains("allow"))
        let prompt = try XCTUnwrap(entry.controller.requestDeckQuota(forTool: "codex", disclosedSources: ["runtime"]))
        XCTAssertEqual(prompt.intent.allowIDs, ["codex.runtime_usage"])
        entry.controller.cancelConfirmation(id: prompt.id)
        XCTAssertFalse(entry.controller.isReading("codex.runtime_usage"))
        let calls = await client.grantCount()
        XCTAssertEqual(calls, 0)
        let accepted = try XCTUnwrap(entry.controller.requestDeckQuota(forTool: "codex", disclosedSources: ["runtime"]))
        let sent = await entry.controller.confirm(accepted.id)
        XCTAssertEqual(sent, .sent)
        let grants = await client.grantCount()
        XCTAssertEqual(grants, 1)
        XCTAssertFalse(entry.controller.isReading("codex.account_usage.saved_login"))
    }

    @MainActor func testD831RemoveAlertHasNoDefaultKey() {
        let alert = TEManagedSubscriptions.removalAlert(name: "Codex", language: .english, hasLocalHistory: true)
        XCTAssertEqual(alert.buttons.map(\.title), ["Remove", "Hide Instead", "Cancel"])
        XCTAssertEqual(alert.buttons[0].keyEquivalent, "", "Return never confirms the removal")
        XCTAssertEqual(alert.buttons[1].keyEquivalent, "")
        XCTAssertFalse(TEManagedSubscriptions.removalAlert(name: "Codex", language: .english, hasLocalHistory: true, canHide: false).buttons[1].isEnabled)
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
            for history in [true, false] {
                let body = TEManagedSubscriptions.removalAlert(name: "Codex", language: language, hasLocalHistory: history).informativeText
                XCTAssertTrue(body.contains(page + " › " + TEAuxiliaryPanel.addKeyTitle(chinese: chinese)), body)
                XCTAssertTrue(body.contains(pauses), body)
            }
        }
    }

    /// #3621: the sheet says local usage history is kept only where the tool has some.
    @MainActor func testRemoveAlertSaysUsageHistoryIsKeptOnlyWhereThereIsSome() {
        for (language, deletes, keeps) in [(SettingsLanguage.english, "quota records on this Mac", "local usage history"),
                                           (.chinese, "额度记录", "保留本地用量历史")] {
            let with = TEManagedSubscriptions.removalAlert(name: "Codex", language: language, hasLocalHistory: true).informativeText
            let without = TEManagedSubscriptions.removalAlert(name: "Codex", language: language, hasLocalHistory: false).informativeText
            XCTAssertTrue(with.contains(deletes) && with.contains(keeps), with)
            XCTAssertTrue(without.contains(deletes), without)
            XCTAssertFalse(without.contains(keeps), without)
        }
        XCTAssertTrue(TEManagedSubscriptions.removalAlert(name: "Codex", language: .english, hasLocalHistory: false).informativeText
            .hasPrefix("This stops all reading and deletes its quota records on this Mac. You can reconnect it from"))
        XCTAssertTrue(TEManagedSubscriptions.removalAlert(name: "Codex", language: .chinese, hasLocalHistory: false).informativeText
            .hasPrefix("停止所有读取，删除它在这台 Mac 上的额度记录。以后可以在"))
    }

    /// #3621: history is there when a history path is read now, or was stopped with its saved usage kept.
    @MainActor func testLocalHistoryIsReadNowOrKeptFromAStop() throws {
        func scope(_ id: String, _ state: WireConsentState, kept: Bool? = nil) throws -> WireConsentScope {
            try WireConsentScope(scope: id, tool: "codex", route: .localLog, detected: true, retired: false, state: state,
                                 defaultCheck: false, cleanupPending: false, historyKept: kept)
        }
        let allowed = try scope("codex.local_history", .allowed)
        let neverAllowed = try scope("codex.local_history", .unset)
        let erased = try scope("codex.local_history", .denied)
        let kept = try scope("codex.local_history", .denied, kept: true)
        let quota = try scope("codex.runtime_usage", .allowed)
        let has = { (scopes: [WireConsentScope]) in
            TEManagedSubscriptions.hasLocalHistory(scopes) { id in scopes.contains { $0.scope == id && $0.state == .allowed } }
        }
        XCTAssertTrue(has([quota, allowed]))
        XCTAssertTrue(has([quota, kept]))
        XCTAssertFalse(has([quota, neverAllowed]))
        XCTAssertFalse(has([quota, erased]))
        XCTAssertFalse(has([quota]), "a key account has no local history path")
    }
}
