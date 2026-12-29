// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanSettings

@MainActor final class PrivacyWindowTests: XCTestCase {
    private final class Clipboard: SettingsDiagnosticClipboard {
        var accepted = true, writes = [String]()
        func writeDiagnostics(_ text: String) -> Bool { writes.append(text); return accepted }
    }
    /// Any alias text is now accepted (cut to the limit), so a failed save means a failed write.
    private var storeDirectory: URL?
    private func lockStore() throws {
        let directory = try XCTUnwrap(storeDirectory)
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        addTeardownBlock { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path) }
    }
    private func editor() async throws -> SettingsEditor {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("privacy-window-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        storeDirectory = directory
        let store = try SettingsStore(url: directory.appendingPathComponent("preferences.json"))
        try await store.update { $0.language = .english }
        let editor = SettingsEditor(store: store); await editor.reload(); return editor
    }
    private func strings(_ view: NSView) -> [String] {
        ((view as? NSTextField).map { [$0.stringValue] } ?? [])
            + ((view as? NSTextView).map { [$0.string] } ?? []) + view.subviews.flatMap(strings)
    }
    func testNotificationAndPrivacyChoicesHaveTruthfulObservedStateAndNoCLIMutation() async throws {
        let editor = try await editor()
        var context = editor.context; context.notificationAuthorization = .denied; editor.update(context: context)
        var requests = [SettingsHostRequest](); editor.onHostRequest = { requests.append($0) }
        let controller = SettingsWindowController(editor: editor, environmentProvider: { .init() }, clipboard: Clipboard())
        await controller.prepare(); controller.selectPane("notifications")
        let consent = try XCTUnwrap(controller.choice(key: .notificationConsent))
        consent.selectItem(at: 0); XCTAssertTrue(consent.sendAction(consent.action, to: consent.target))
        await controller.waitForPendingSave()
        XCTAssertTrue(editor.snapshot!.preferences.notifications.optedIn)
        XCTAssertTrue(strings(controller.window!.contentView!).contains(NotificationAuthorization.denied.settingsStatus.english))
        XCTAssertEqual(requests.last?.intent, .notificationConsentChanged(previous: false, enabled: true))
        controller.selectPane("privacy")
        let names = try XCTUnwrap(controller.choice(key: .projectNames))
        XCTAssertEqual(names.selectedItem?.representedObject as? String, "true")
        names.selectItem(at: 1); _ = names.sendAction(names.action, to: names.target); await controller.waitForPendingSave()
        XCTAssertFalse(editor.snapshot!.preferences.showProjectNames)
        XCTAssertNil(controller.actionControl(key: .clearCLI))
        XCTAssertFalse(try XCTUnwrap(controller.actionControl(key: .clearAppCache)).isEnabled)
        XCTAssertTrue(strings(controller.window!.contentView!).contains { $0.contains("35 days") && $0.contains("371 days") })
        controller.close()
    }
    func testAboutCopiesOnlyAllowlistedDiagnosticsAndLinksAreHostRequests() async throws {
        let editor = try await editor(), clipboard = Clipboard()
        try await editor.store.update { $0.subscriptionSettings["account-private"] = .init(alias: "private-name"); $0.readerConsent.gemini = true }
        var context = editor.context
        context.about = .init(appVersion: "1.2.3", cliVersion: "/private/credential")
        context.about.macOSVersion = "26.5.2"; context.about.enabledReaders = [.codex]
        context.about.architecture = .intelUntested
        context.licenseNotices = [.init(component: "Example", license: "MIT", text: "Example bundled notice text")]
        editor.update(context: context)
        var requests = [SettingsHostRequest](), commits = 0
        editor.onHostRequest = { requests.append($0) }; editor.onCommit = { _, _ in commits += 1 }
        let controller = SettingsWindowController(editor: editor, environmentProvider: { .init() }, clipboard: clipboard)
        await controller.prepare(); controller.selectPane("diagnostics")
        let revision = editor.snapshot!.revision
        let copy = try XCTUnwrap(controller.actionControl(key: .diagnostics))
        XCTAssertTrue(copy.sendAction(copy.action, to: copy.target))
        let late = copy.onInvoke
        let payload = try XCTUnwrap(clipboard.writes.last)
        XCTAssertTrue(payload.contains("app=1.2.3")); XCTAssertTrue(payload.contains("cli=unknown"))
        for secret in ["/private", "account-private", "private-name", "gemini"] { XCTAssertFalse(payload.contains(secret)) }
        controller.selectPane("about")
        XCTAssertTrue(strings(controller.window!.contentView!).contains(SettingsAbout.intelNote.english))
        XCTAssertTrue(strings(controller.window!.contentView!).contains { $0.contains("Example bundled notice text") })
        let link = try XCTUnwrap(controller.actionControl(key: .feedback))
        XCTAssertTrue(link.sendAction(link.action, to: link.target))
        XCTAssertEqual(requests.last?.intent, .openPublicLink(.feedback))
        XCTAssertEqual(editor.snapshot!.revision, revision); XCTAssertEqual(commits, 0)
        controller.selectPane("general"); late?(copy)
        XCTAssertEqual(clipboard.writes.count, 1, "retired copy control must not write again")
        controller.close()
    }
    func testAliasWarningClearsOnCancelOrRestoreAndPreservesClipboardErrors() async throws {
        let editor = try await editor(), clipboard = Clipboard(); clipboard.accepted = false
        var context = editor.context; context.subscriptions = [.init(id: "sample", name: .init("Sample", "示例"))]
        editor.update(context: context)
        let controller = SettingsWindowController(editor: editor, environmentProvider: { .init() }, clipboard: clipboard)
        await controller.prepare()
        controller.searchField.stringValue = "a"
        controller.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: controller.searchField))
        let field = try XCTUnwrap(controller.aliasControl(subscriptionID: "sample"))
        try lockStore()
        @MainActor func failAlias() async {
            field.stringValue = String(repeating: "x", count: 129)
            field.controlTextDidBeginEditing(Notification(name: NSControl.textDidBeginEditingNotification, object: field))
            field.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: field))
            await controller.waitForPendingSave()
        }
        await failAlias(); XCTAssertNotNil(controller.errorMessage)
        field.stringValue = ""
        field.controlTextDidBeginEditing(Notification(name: NSControl.textDidBeginEditingNotification, object: field))
        field.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: field))
        XCTAssertNil(controller.errorMessage, "restoring committed text must clear its alias warning")
        await failAlias()
        let copy = try XCTUnwrap(controller.actionControl(key: .diagnostics)); _ = copy.sendAction(copy.action, to: copy.target)
        let unrelated = try XCTUnwrap(controller.errorMessage)
        XCTAssertEqual(unrelated, "Could not copy diagnostics.")
        XCTAssertTrue(controller.window!.makeFirstResponder(field))
        let text = try XCTUnwrap(field.currentEditor() as? NSTextView)
        XCTAssertTrue(field.control(field, textView: text, doCommandBy: #selector(NSResponder.cancelOperation(_:))))
        XCTAssertEqual(controller.errorMessage, unrelated, "cancelling an alias cannot clear another operation's error")
        controller.close()
    }
}
