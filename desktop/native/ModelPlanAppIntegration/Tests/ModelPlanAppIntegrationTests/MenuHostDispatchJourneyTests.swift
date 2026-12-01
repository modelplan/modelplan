// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// MENU-13: requests from the status menu and Settings reach the host at normal entry.
/// Login is covered by CommunityLoginServiceAdapterTests; shortcuts by SET905ShortcutRegistrationJourneyTests.
@MainActor final class MenuHostDispatchJourneyTests: XCTestCase {
    private func makeApp() throws -> EngineDockMenuApplication {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("menu-host-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        return EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"]),
            createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment,
            makeClient: { _, store in SettingsJourneyClient(store: store, rows: rows) }, activateSettings: {})
    }

    func testStatusMenuAndSettingsLinksReachTheHostOpener() async throws {
        let app = try makeApp(); defer { app.composition.dock.close() }
        var opened: [URL] = []
        app.openPublicURL = { opened.append($0) }
        app.confirmFeedback = { _ in true }; app.copyToClipboard = { _ in }; app.showFeedbackNote = { _ in }
        await app.prepare()
        app.renderMenu()
        // MENU-50 (WP-09): the public links left the status menu; Settings still reaches them through the host opener.
        let menu = try XCTUnwrap(app.liveStatusMenu)
        for title in ["Website", "Methodology", "Privacy"] { XCTAssertNil(menu.items.first { $0.title == title }, title) }
        let editor = app.settingsHost.application.editor
        try editor.request(.openLink(.repository))
        try editor.request(.openLink(.feedback))
        // D534: Feedback opens the empty issue form; the diagnostics ride on the clipboard, not in the link.
        XCTAssertEqual(opened.count, 2)
        XCTAssertEqual(opened.first, SettingsPublicLink.repository.url)
        XCTAssertTrue(opened.last?.absoluteString.hasPrefix(SettingsFeedbackIssue.newIssueURL + "?template=" + SettingsFeedbackIssue.template) ?? false)
        XCTAssertFalse(opened.last?.absoluteString.contains("diagnostics") ?? true)
    }

    func testFeedbackSendsNothingUntilConfirmedAndCopiesDiagnosticsOnConfirm() async throws {
        let app = try makeApp(); defer { app.composition.dock.close() }
        var opened: [URL] = [], copied: [String] = [], notes: [String] = []
        app.openPublicURL = { opened.append($0) }; app.copyToClipboard = { copied.append($0) }; app.showFeedbackNote = { notes.append($0) }
        await app.prepare()
        app.confirmFeedback = { _ in false }
        app.openFeedback()
        XCTAssertTrue(opened.isEmpty && copied.isEmpty && notes.isEmpty, "cancel sends and copies nothing")
        app.confirmFeedback = { _ in true }
        app.openFeedback()
        XCTAssertEqual(opened.count, 1)
        XCTAssertEqual(opened.first?.query?.hasPrefix("template=beta-feedback.yml"), true)
        XCTAssertTrue(copied.first?.contains("app=") == true)
        XCTAssertTrue(notes.first?.contains("诊断信息已复制") == true)
    }

    func testUnexpectedQuitPromptAsksOnceAndDismissOpensNoBrowser() async throws {
        let app = try makeApp(); defer { app.composition.dock.close() }
        var opened: [URL] = [], prompts = 0
        app.openPublicURL = { opened.append($0) }
        app.confirmFeedback = { _ in true }; app.copyToClipboard = { _ in }; app.showFeedbackNote = { _ in }
        var choice = CrashPromptChoice.dismiss
        app.crashPrompt = { _ in prompts += 1; return choice }
        await app.prepare()
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crash-check-" + UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        let marker = UncleanQuitMarker(directory: dir)
        let boot = Date(timeIntervalSince1970: 1_800_000_000)
        await app.runCrashFeedbackCheck(marker: marker, bootTime: boot, delay: .milliseconds(1))
        XCTAssertEqual(prompts, 0, "first launch, no prompt")
        await app.runCrashFeedbackCheck(marker: marker, bootTime: boot, delay: .milliseconds(1))
        XCTAssertEqual(prompts, 1, "a leftover marker asks once"); XCTAssertTrue(opened.isEmpty, "dismiss opens no browser")
        marker.endRun()
        await app.runCrashFeedbackCheck(marker: marker, bootTime: boot, delay: .milliseconds(1))
        XCTAssertEqual(prompts, 1, "a normal quit does not ask")
        await app.runCrashFeedbackCheck(marker: marker, bootTime: boot.addingTimeInterval(600), delay: .milliseconds(1))
        XCTAssertEqual(prompts, 1, "a reboot does not ask")
        choice = .send
        await app.runCrashFeedbackCheck(marker: marker, bootTime: boot.addingTimeInterval(600), delay: .milliseconds(1))
        XCTAssertEqual(prompts, 2); XCTAssertEqual(opened.count, 1, "only Send Feedback opens the browser")
    }

    func testNotificationConsentFromSettingsAsksTheSystemOnce() async throws {
        let app = try makeApp(); defer { app.composition.dock.close() }
        let notifications = JourneyNotificationService()
        app.notificationAuthorizationService = notifications
        await app.prepare()
        let editor = app.settingsHost.application.editor
        try await editor.commit(SettingsB22Edit.notificationConsent(true))
        for _ in 0..<500 where editor.context.notificationAuthorization != .authorized { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(notifications.requests, 1)
        XCTAssertEqual(editor.context.notificationAuthorization, .authorized)
        try await editor.commit(SettingsB22Edit.notificationConsent(false))
        try await editor.commit(SettingsB22Edit.notificationConsent(true))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(notifications.requests, 1, "an answered system prompt is not asked again")
    }
}
