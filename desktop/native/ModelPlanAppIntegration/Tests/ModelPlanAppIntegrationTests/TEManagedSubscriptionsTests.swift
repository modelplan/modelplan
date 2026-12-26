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

    @MainActor func testReadingNoticeFollowsVisibilityAndConsentInBothLanguages() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-retry-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture.appendingPathComponent("WireRowsSnapshot.json")))
        let data = try Data(contentsOf: fixture.appendingPathComponent("WireConsentFacts.json"))
        var facts = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var scopes = try XCTUnwrap(facts["scopes"] as? [[String: Any]])
        scopes[0]["detected"] = true
        scopes[0].removeValue(forKey: "disabledReason")
        facts["scopes"] = scopes
        let on = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: facts))
        scopes[0]["state"] = "denied"
        facts["scopes"] = scopes
        let off = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: facts))
        let scope = try XCTUnwrap(off.scopes.first)
        let tool = scope.tool
        let scheduled = try WireRefreshScheduled(scope: scope.scope, at: .init("2026-12-25T14:05:07Z"))
        let answer = try XCTUnwrap(RetryNotice.reply([scheduled], tool: tool))
        var context = SettingsPageContext()
        context.subscriptions = [.init(id: tool, name: .init("Test", "Test"), source: .stale,
                                       causeCode: "timeout", tool: tool, observedAt: Date().addingTimeInterval(-3600))]
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")), context: context)
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        entry.controller.onRetryTool = { [weak controller = entry.controller] in controller?.setRetryNotice(answer, tool: $0) }
        let panel = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil)
        func row() throws -> [String: Any] {
            let tools = try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
            return try XCTUnwrap(tools.first { $0["id"] as? String == tool })
        }
        for language in [SettingsLanguage.english, .chinese] {
            try await editor.store.update { $0.language = language; $0.subscriptions.hiddenIDs = [] }
            await editor.reload()
            entry.controller.receiveAcceptedFacts(on)
            entry.controller.onRetryTool?(tool)
            XCTAssertEqual(try row()["notice"] as? String, answer.short.value(language))
            XCTAssertFalse(try XCTUnwrap(row()["last"] as? String).isEmpty)
            try await editor.store.update { $0.subscriptions.hiddenIDs = [tool] }
            await editor.reload()
            XCTAssertNil(try row()["notice"])
            try await editor.store.update { $0.subscriptions.hiddenIDs = [] }
            await editor.reload()
            entry.controller.onRetryTool?(tool)
            XCTAssertEqual(try row()["notice"] as? String, answer.short.value(language))
            entry.controller.receiveAcceptedFacts(off)
            XCTAssertFalse(entry.controller.isToolReading(tool))
            XCTAssertNil(try row()["notice"])
            entry.controller.clearAcceptedPrivateState()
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
}
