// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import WebKit
@testable import ModelPlanCockpitWeb
import ModelPlanTEShell
import ModelPlanTEWindowLayout
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

final class TEManagedSubscriptionsTests: XCTestCase {
    @MainActor func testSubscriptionsReopenAfterWebFailure() async throws {
        _ = NSApplication.shared
        let look = TEWindowLook.forced
        TEWindowLook.forced = false
        defer { TEWindowLook.forced = look }
        let layout = try XCTUnwrap(TEWindowLayoutResource.url)
        let surface = try XCTUnwrap(TELayout.decode(Data(contentsOf: layout)).surfaces.first { $0.id == "subscriptions" })
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let html = Data("""
            <!doctype html><body><script>
            window.modelPlanTEPanel = { receive(state) {
                document.body.textContent = state.locale;
                return true;
            }};
            window.webkit.messageHandlers.tePanelReady.postMessage('{"action":"ready"}');
            </script></body>
            """.utf8)
        try html.write(to: root.appendingPathComponent("index.html"))
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schemaVersion": 1, "edition": "community", "interfaceOnly": true,
            "files": ["index.html": VerifiedCockpitBundle.digest(html)]
        ])
        try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
        let panel = try XCTUnwrap(TEAuxiliaryPanel(bundle: bundle, surface: surface))
        defer { panel.close() }
        var closed = 0
        panel.onClose = { _ in closed += 1 }
        var fallbacks = 0
        panel.onRetryFailure = { fallbacks += 1 }
        func open() throws -> WKWebView {
            XCTAssertTrue(panel.show(state: ["locale": "en"]))
            return try XCTUnwrap(panel.window?.contentView?.subviews.compactMap { $0 as? WKWebView }.first)
        }
        func waitForContent(_ web: WKWebView) async throws {
            for _ in 0..<200 {
                let text = try? await web.callAsyncJavaScript("return document.body.textContent", arguments: [:],
                                                              in: nil, contentWorld: .page)
                let key = web.window?.contentView?.subviews.compactMap { $0 as? NSButton }
                    .first { $0.title == TEAuxiliaryPanel.addKeyTitle(chinese: false) }
                if text as? String == "en", key?.isEnabled == true { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTFail("The page did not receive the unchanged snapshot")
        }

        let first = try open()
        panel.webViewWebContentProcessDidTerminate(first)
        XCTAssertNil(panel.window)
        let second = try open()
        XCTAssertFalse(first === second)
        try await waitForContent(second)
        panel.webViewWebContentProcessDidTerminate(second)
        XCTAssertNil(panel.window)
        let third = try open()
        XCTAssertFalse(second === third)
        try await waitForContent(third)
        panel.webViewWebContentProcessDidTerminate(second)
        let posted = try await second.callAsyncJavaScript("""
            const handler = window.webkit?.messageHandlers?.tePanel;
            handler?.postMessage('{"action":"close"}');
            return !!handler;
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(posted as? Bool, false)
        XCTAssertTrue(third.window === panel.window)
        XCTAssertEqual(closed, 2)

        let error = URLError(.cannotLoadFromNetwork)
        panel.webView(third, didFail: nil, withError: error)
        XCTAssertNil(panel.window)
        XCTAssertEqual(fallbacks, 0)
        let fourth = try open()
        panel.webView(fourth, didFailProvisionalNavigation: nil, withError: error)
        XCTAssertNil(panel.window)
        XCTAssertEqual(closed, 4)
        XCTAssertEqual(fallbacks, 1)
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
