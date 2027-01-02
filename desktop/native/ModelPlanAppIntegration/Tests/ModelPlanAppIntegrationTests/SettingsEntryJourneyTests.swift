// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// #3151: the app's real entries (status menu, app menu, widget, Glance, Deck, "manage subscriptions", About, a notice and
/// Diagnostics) open the new Settings window on their section, with no switch set. First run's entries are in
/// G345SettingsToolRowsJourneyTests.
@MainActor final class SettingsEntryJourneyTests: XCTestCase {
    private func rows() throws -> WireRowsSnapshot {
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        return try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
    }

    private func app(makeClient: (@MainActor (EngineClientConfiguration, EngineStore) -> any EngineClient)? = nil) async throws -> EngineDockMenuApplication {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("settings-entry-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"])
        _ = try await store.update { $0.onboarding = .finished() }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment,
            makeClient: makeClient, activateSettings: {})
        // Retire the app before a queued menu, Deck or Glance action can start a new request.
        tearDownOnMain {
            app.settingsHost.window?.close()
            await app.prepareForTermination()
        }
        await app.prepare()
        return app
    }

    /// The section of the new window on screen; nil when no new window is.
    private func shownSection(_ app: EngineDockMenuApplication) -> String? {
        (app.settingsHost.window?.contentView as? TEWindowFrame)?.selectedSection
    }

    private func expect(_ section: String, after entry: String, in app: EngineDockMenuApplication,
                        file: StaticString = #filePath, line: UInt = #line) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(5))
        while shownSection(app) != section, clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(shownSection(app), section, entry, file: file, line: line)
    }

    /// Leaves the window closed on a section no entry under check asks for.
    private func reset(_ app: EngineDockMenuApplication) async throws {
        await app.settingsHost.present(paneID: "appearance")
        try await expect("section-appearance", after: "reset", in: app)
        app.settingsHost.window?.close()
        XCTAssertNil(app.settingsHost.window)
    }

    func testMenuWidgetAndDeckOpenTheNewWindow() async throws {
        let app = try await app()
        app.renderMenu()
        let menu = try XCTUnwrap(app.liveStatusMenu)
        menu.performActionForItem(at: try XCTUnwrap(menu.items.firstIndex { $0.title == "Settings…" }))
        try await expect("section-general", after: "status menu Settings…", in: app)

        // An entry that names no pane opens the window where it was.
        try await reset(app)
        let command = try XCTUnwrap(app.applicationMenu.items.first?.submenu?.items.first { $0.title == "Settings…" })
        XCTAssertTrue(NSApp.sendAction(try XCTUnwrap(command.action), to: command.target, from: command))
        try await expect("section-appearance", after: "app menu Settings…", in: app)

        try await reset(app)
        let application = try XCTUnwrap(app.applicationMenu.items.first?.submenu)
        application.performActionForItem(at: try XCTUnwrap(application.items.firstIndex { $0.title == "About ModelPlan" }))
        try await expect("section-about", after: "app menu About", in: app)

        try await reset(app)
        try XCTUnwrap(app.composition.dock.showSettings)()
        try await expect("section-appearance", after: "Quota Bar Settings", in: app)
        try await reset(app)
        try XCTUnwrap(app.composition.dock.showConsent)()
        try await expect("section-subs", after: "Widget consent", in: app)

        let owner = try XCTUnwrap(CommunityCockpitApplicationFactory.ownerForChecks)
        let deck = SharedEngineCockpitConsole(owner: owner, composition: app.composition, isForeground: { true }, activate: {})
        // The console takes an intent only from a Deck that is up.
        deck.wantsVisible = true
        let intents: [(CockpitIntent, String, String)] = [
            (.openSettings, "section-appearance", "Settings"),
            (.openSettingsSubscriptions, "section-subs", "manage subscriptions"),
            (.openSettingsRow("supported"), "section-subs", "a subscription row"),
            (.openSettingsRow("detected"), "section-subs", "a detected tool"),
            (.openSettingsRow("codex"), "section-subs", "a reading problem"),
        ]
        for (intent, section, name) in intents {
            try await reset(app)
            deck.handle(intent)
            try await expect(section, after: "Deck: " + name, in: app)
        }
        try await reset(app)
        deck.handle(.openSettingsUpdate)
        try await expect("section-general", after: "Deck: update", in: app)
    }

    func testNativeGlanceAddOpensSubscriptions() async throws {
        let app = try await app()
        try await reset(app)
        let glance = try XCTUnwrap(app.teGlanceContent as? TEGlanceNativeContent)
        glance.perform(.addSubscription)
        try await expect("section-subs", after: "Glance: add a subscription", in: app)
        try await reset(app)
        glance.perform(.manageSubscriptions)
        try await expect("section-subs", after: "Glance: manage subscriptions", in: app)
    }

    func testQuotaBarOrderAndSettingsConnectUseTheSameWindow() async throws {
        let app = try await app()
        await app.settingsHost.present(paneID: "dock")
        let window = try XCTUnwrap(app.settingsHost.window)
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        func controls(_ view: NSView) -> [NSButton] {
            (view as? NSButton).map { [$0] } ?? view.subviews.flatMap(controls)
        }
        XCTAssertFalse(controls(frame.bodyView).contains { $0.accessibilityLabel() == "Adjust the subscription order" })
        await app.settingsHost.present(paneID: "subscriptions")
        try await expect("section-subs", after: "Subscriptions", in: app)
        let add = try XCTUnwrap(controls(frame.bodyView).first { $0.accessibilityIdentifier() == "subscriptions.connect" })
        add.performClick(nil)
        XCTAssertTrue(app.settingsHost.window === window)
        XCTAssertEqual(frame.selectedSection, "section-subs")
    }

    func testANoticeOpensTheNewWindowOnDiagnostics() async throws {
        let rows = try rows()
        let app = try await app(makeClient: { _, target in SettingsJourneyClient(store: target, rows: rows) })
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: false)

        app.openDesktopNotice(.diagnostics, subscription: "")
        try await expect("section-diag", after: "a notification that asks for Diagnostics", in: app)

        try await reset(app)
        app.diagnosticsExportSaved(URL(fileURLWithPath: "/synthetic/diagnostics.zip"), from: nil)
        try await expect("section-diag", after: "diagnostics saved with no window", in: app)
    }
}
