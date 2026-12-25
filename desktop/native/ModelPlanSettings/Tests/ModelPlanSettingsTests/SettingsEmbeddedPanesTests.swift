// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanSettings

/// #3151: the Subscriptions content of the new window commits the same edits as the former window's rows.
@MainActor final class SettingsEmbeddedPanesTests: XCTestCase {
    private func waitUntil(_ condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(3))
        while !condition(), clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition())
    }

    private func editor() async throws -> SettingsEditor {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("embedded-panes-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let store = try SettingsStore(url: directory.appendingPathComponent("preferences.json"))
        try await store.update { $0.language = .english; $0.followsSystemLanguage = false }
        let editor = SettingsEditor(store: store)
        await editor.reload()
        var context = editor.context
        context.subscriptions = [.init(id: "0000000000000011", name: .init("Codex", "Codex"), source: .fresh, tool: "codex")]
        editor.update(context: context)
        return editor
    }

    func testSubscriptionRowsSaveVisibilityAndAliasAndSurviveASecondPresentation() async throws {
        let editor = try await editor()
        let entry = ScopeConsentEntry(client: ScopeConsentTestClient(), ready: { true }, language: .english)
        let id = "0000000000000011"
        _ = SettingsSubscriptionsPane(editor: editor, entry: entry)
        // A later window draws the rows again with alias fields of its own; the first pane is gone.
        let pane = SettingsSubscriptionsPane(editor: editor, entry: entry)
        entry.view.rowActions.setVisible?(id, false)
        try await waitUntil { editor.snapshot?.preferences.subscriptions.hiddenIDs.contains(id) == true }
        try await waitUntil { pane.aliasControl(subscriptionID: id)?.isEnabled == true }
        let field = try XCTUnwrap(entry.view.rowActions.aliasField?(id) as? SettingsAliasControl)
        XCTAssertTrue(field === pane.aliasControl(subscriptionID: id))
        field.controlTextDidBeginEditing(Notification(name: NSControl.textDidBeginEditingNotification, object: field))
        field.stringValue = "Work"
        field.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: field))
        try await waitUntil { editor.snapshot?.preferences.subscriptionSettings[id]?.alias == "Work" }
    }
}
