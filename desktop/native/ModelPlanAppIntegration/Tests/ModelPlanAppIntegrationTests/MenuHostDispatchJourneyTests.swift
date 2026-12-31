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
    private func makeApp(languages: [String] = ["en"], official: Bool = false) throws -> EngineDockMenuApplication {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("menu-host-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        return EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: languages),
            createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment, edition: official ? .official : .current,
            makeClient: { _, store in SettingsJourneyClient(store: store, rows: rows) }, activateSettings: {})
    }

    func testStatusMenuAndSettingsLinksReachTheHostOpener() async throws {
        let app = try makeApp(); defer { app.composition.dock.close() }
        var opened: [URL] = []
        app.openPublicURL = { opened.append($0) }
        app.confirmFeedback = { _, _, reply in reply(true) }
        await app.prepare()
        app.renderMenu()
        // MENU-50 (WP-09): the public links left the status menu; Settings still reaches them through the host opener.
        let menu = try XCTUnwrap(app.liveStatusMenu)
        for title in ["Website", "Methodology", "Privacy"] { XCTAssertNil(menu.items.first { $0.title == title }, title) }
        let editor = app.settingsHost.application.editor
        try editor.request(.openLink(.repository))
        try editor.request(.openLink(.feedback))
        // D534: Feedback opens the prefilled issue form after the confirm dialog.
        XCTAssertEqual(opened.count, 2)
        XCTAssertEqual(opened.first, SettingsPublicLink.repository.url)
        XCTAssertTrue(opened.last?.absoluteString.hasPrefix(SettingsFeedbackIssue.newIssueURL + "?template=" + SettingsFeedbackIssue.template) ?? false)
    }

    func testD534TEStatusMenuSendsFeedbackOnlyAfterConfirmation() async throws {
        for (language, title) in [("en", "Send Feedback…"), ("zh-CN", "发送反馈…")] {
            let app = try makeApp(languages: [language], official: true)
            defer { app.composition.dock.close() }
            var opened: [URL] = []
            var confirmations = 0
            var confirmed = false
            app.openPublicURL = { opened.append($0) }
            app.confirmFeedback = { _, _, reply in confirmations += 1; reply(confirmed) }
            await app.prepare()
            app.usesPackagedTEDeck = true
            app.renderMenu()
            let menu = try XCTUnwrap(app.liveStatusMenu)
            XCTAssertTrue(menu.items.contains { $0.accessibilityIdentifier() == "status.openDeck" })
            let index = try XCTUnwrap(menu.items.firstIndex { $0.accessibilityIdentifier() == "status.sendFeedback" })
            XCTAssertEqual(menu.items[index].title, title)
            XCTAssertTrue(menu.items[index].isEnabled)

            menu.performActionForItem(at: index)
            XCTAssertEqual(confirmations, 1)
            XCTAssertTrue(opened.isEmpty)
            confirmed = true
            menu.performActionForItem(at: index)
            XCTAssertEqual(confirmations, 2)
            XCTAssertEqual(opened.count, 1)
            XCTAssertTrue(opened.first?.absoluteString.hasPrefix(SettingsFeedbackIssue.newIssueURL + "?template=") == true)
        }
    }

    /// macrevb-1392-7: cancel opens nothing; confirm opens a link holding exactly the fields the dialog showed.
    func testFeedbackSendsNothingUntilConfirmedAndTheLinkEqualsTheShownFields() async throws {
        let app = try makeApp(); defer { app.composition.dock.close() }
        var opened: [URL] = [], shown: [SettingsFeedbackIssue.Confirmation] = []
        app.openPublicURL = { opened.append($0) }
        await app.prepare()
        app.confirmFeedback = { confirmation, _, reply in shown.append(confirmation); reply(false) }
        app.openFeedback()
        XCTAssertEqual(shown.count, 1); XCTAssertTrue(opened.isEmpty, "cancel opens nothing")
        app.confirmFeedback = { confirmation, _, reply in shown.append(confirmation); reply(true) }
        app.openFeedback()
        let url = try XCTUnwrap(opened.first); XCTAssertEqual(opened.count, 1)
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(items.first?.name, "template"); XCTAssertEqual(items.first?.value, SettingsFeedbackIssue.template)
        let carried = items.dropFirst().map { "\($0.name): \($0.value ?? "")" }.joined(separator: "\n")
        XCTAssertEqual(carried, shown.last?.shownText, "the link holds exactly the shown fields and nothing else")
        XCTAssertTrue(shown.last?.shownText.hasPrefix("title: Feedback\n") == true)
        XCTAssertTrue(shown.last?.shownText.contains("\napp: ") == true, "the safe fields are shown and carried")
    }

    /// macrevb-1392-6: the confirm dialog uses the app language only, through the normal Send Feedback action.
    func testFeedbackConfirmUsesTheAppLanguageOnly() async throws {
        for (languages, buttons, other) in [(["en"], ["Open Form", "Cancel"], "[一-鿿]"), (["zh-CN"], ["打开表单", "取消"], "[A-Za-z]{2,}")] {
            let app = try makeApp(languages: languages); defer { app.composition.dock.close() }
            var shown: [SettingsFeedbackIssue.Confirmation] = []
            app.openPublicURL = { _ in }
            app.confirmFeedback = { confirmation, _, reply in shown.append(confirmation); reply(false) }
            await app.prepare()
            try app.settingsHost.application.editor.request(.openLink(.feedback))
            let confirmation = try XCTUnwrap(shown.first, "\(languages)")
            XCTAssertEqual(confirmation.buttons, buttons)
            let copy = confirmation.message + confirmation.detail + confirmation.buttons.joined()
            XCTAssertNil(copy.range(of: other, options: .regularExpression), "\(languages): \(copy)")
        }
    }

    /// macrevb-1392-4: the launch hook's restart check (startCrashFeedbackCheck, the call applicationDidFinishLaunching makes) runs headless; the AppKit launch journey is CrashLaunchHookJourneyTests on the GUI lane. Each launch is a fresh app on the same synthetic
    /// marker; the prompt and the browser are observed only.
    func testLaunchCrashCheckAsksOnceAfterAnUnexpectedQuitOnly() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crash-launch-" + UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        let marker = UncleanQuitMarker(directory: dir)
        let boot = Date(timeIntervalSince1970: 1_800_000_000)
        var prompts = 0, opened: [URL] = []
        /// Starts the launch check through the injected launch seam, lets the check run, then quits cleanly or not.
        func run(boot: Date, cleanQuit: Bool, expectPrompt: Bool = false) async throws {
            let app = try makeApp(); defer { app.composition.dock.close() }
            app.openPublicURL = { opened.append($0) }
            app.confirmFeedback = { _, _, reply in reply(true) }
            app.crashPrompt = { _ in prompts += 1; return .dismiss }
            app.crashCheckLaunch = { EngineDockMenuApplication.CrashCheckLaunch(marker: marker, bootTime: boot, delay: .milliseconds(1)) }
            app.setActivityPaused(true)
            app.startCrashFeedbackCheck()
            let before = prompts
            let end = ContinuousClock.now + .seconds(expectPrompt ? 20 : 0.3)
            while !(expectPrompt && prompts > before), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
            await app.prepareForTermination()
            if cleanQuit { marker.endRun() }
        }
        try await run(boot: boot, cleanQuit: false)
        XCTAssertEqual(prompts, 0, "first launch, no prompt")
        XCTAssertTrue(FileManager.default.fileExists(atPath: marker.url.path), "the launch check wrote the marker")
        try await run(boot: boot, cleanQuit: true, expectPrompt: true)
        XCTAssertEqual(prompts, 1, "same-boot restart after an unexpected quit asks once")
        XCTAssertTrue(opened.isEmpty, "dismiss opens no browser")
        XCTAssertFalse(FileManager.default.fileExists(atPath: marker.url.path), "a clean quit removes the marker")
        try await run(boot: boot, cleanQuit: false)
        XCTAssertEqual(prompts, 1, "after a clean quit, no prompt")
        try await run(boot: boot.addingTimeInterval(600), cleanQuit: true)
        XCTAssertEqual(prompts, 1, "after a reboot, no prompt")
        XCTAssertTrue(opened.isEmpty)
    }

    func testUnexpectedQuitPromptAsksOnceAndDismissOpensNoBrowser() async throws {
        let app = try makeApp(); defer { app.composition.dock.close() }
        var opened: [URL] = [], prompts = 0
        app.openPublicURL = { opened.append($0) }
        app.confirmFeedback = { _, _, reply in reply(true) }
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

    /// #4053: the question is awaited. Its answer leads on, unless the app began to quit while it was open.
    func testTheAnswerIsFollowedUnlessTheAppIsQuitting() async throws {
        for quits in [false, true] {
            for (choice, links, exports) in [(CrashPromptChoice.send, 1, 0), (.exportDiagnostics, 0, 1), (.dismiss, 0, 0)] {
                let app = try makeApp(); defer { app.composition.dock.close() }
                var opened = 0, exported = 0, prompts = 0
                var open: CheckedContinuation<Void, Never>?
                app.openPublicURL = { _ in opened += 1 }
                app.confirmFeedback = { _, _, reply in reply(true) }
                app.exportDiagnostics = { _, _, _ in exported += 1 }
                app.crashPrompt = { _ in
                    prompts += 1
                    await withCheckedContinuation { open = $0 }
                    return choice
                }
                await app.prepare()
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crash-quit-" + UUID().uuidString, isDirectory: true)
                addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
                let marker = UncleanQuitMarker(directory: dir), boot = Date(timeIntervalSince1970: 1_800_000_000)
                XCTAssertFalse(marker.beginRun(bootTime: boot))
                let check = Task { await app.runCrashFeedbackCheck(marker: marker, bootTime: boot, delay: .milliseconds(1)) }
                for _ in 0..<500 where open == nil { try await Task.sleep(for: .milliseconds(10)) }
                let question = try XCTUnwrap(open, "the question opened")
                if quits { await app.prepareForTermination() }
                question.resume()
                await check.value
                XCTAssertEqual(prompts, 1)
                XCTAssertEqual(opened, quits ? 0 : links, "\(choice) quits=\(quits)")
                XCTAssertEqual(exported, quits ? 0 : exports, "\(choice) quits=\(quits)")
            }
        }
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
