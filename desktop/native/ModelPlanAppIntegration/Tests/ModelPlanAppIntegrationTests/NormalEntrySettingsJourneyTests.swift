// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import XCTest
import ModelPlanSettings
import ModelPlanDock
import ModelPlanShell
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanAppIntegration

actor SettingsJourneyClient: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    let rows: WireRowsSnapshot
    private(set) var grantRequests: [WireConsentGrantParams] = []
    func grantCount() -> Int { grantRequests.count }
    let context = EngineDeliveryContext(sessionID: "synthetic-entry", floor: .init(storeEpoch: "synthetic-entry", generation: 1), revision: 1)
    private let grantError: EngineClientError?
    private let checkError: EngineClientError?
    private let inspection = AsyncStream<Void>.makeStream()
    nonisolated func finishInspection() { inspection.continuation.finish() }
    private(set) var checks = 0
    private(set) var pluginRequests: [WirePluginInstallParams] = []
    func pluginRequestCount() -> Int { pluginRequests.count }
    private let pluginAnswers: Bool
    private let holdsPlugin: Bool
    private let installation = AsyncStream<Void>.makeStream()
    nonisolated func finishPlugin() { installation.continuation.finish() }
    init(store: EngineStore, rows: WireRowsSnapshot, grantError: EngineClientError? = nil,
         checkError: EngineClientError? = .unsupportedCapability, pluginAnswers: Bool = false, holdsPlugin: Bool = false) {
        self.store = store; self.rows = rows; self.grantError = grantError
        self.checkError = checkError
        self.pluginAnswers = pluginAnswers; self.holdsPlugin = holdsPlugin
    }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context)))
        await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion {
        checks += 1
        if let checkError { throw checkError }
        // Hold the read open until the test supplies its accepted facts.
        for await _ in inspection.stream {}
        return .init(requestID: .string("synthetic-check"))
    }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
        grantRequests.append(request)
        if let grantError { throw grantError }
        return .init(requestID: .string(request.requestId))
    }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-refresh")) }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        pluginRequests.append(request)
        guard pluginAnswers else { throw EngineClientError.unsupportedCapability }
        // Hold the request open until the test ends the installation.
        if holdsPlugin { for await _ in installation.stream {} }
        return .init(requestID: .string("synthetic-plugin"))
    }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor final class JourneyLoginService: PulseLoginService {
    var state: PulseLoginState = .off
    private(set) var registrations = 0
    func register() throws { registrations += 1; state = .on }
    func unregister() throws { state = .off }
}

@MainActor final class JourneyNotificationService: SettingsNotificationAuthorizationServing {
    var state: NotificationAuthorization = .notDetermined
    private(set) var requests = 0
    func authorization() async -> NotificationAuthorization { state }
    func requestAuthorization() async -> NotificationAuthorization { requests += 1; state = .authorized; return state }
}

@MainActor final class JourneyFirstRunSurface: SettingsWindowSurface {
    private(set) var shows = 0
    func prepare() async {}
    func show(paneID: String?) { shows += 1 }
    func hide() {}
}

@MainActor final class JourneyAppearanceConsumer: EngineRowsConsoleSurface {
    var applied: EffectiveSettings?
    private(set) var shows = 0
    func show() { shows += 1 }
    func render() {}
    func hide() {}
    func applySettings(_ value: SettingsApplication) { applied = value.effective }
}

@MainActor final class NormalEntrySettingsJourneyTests: XCTestCase {
    /// SET-9-43 / MENU-05 (G3-93): untouched settings follow the current default. A profile written by an older build stored
    /// every key at once, including the then-default "icon"; that value is dropped once. A choice made after the change stays.
    func testSET_9_43DefaultsFollowTheCurrentDefaultAndOnlyAChosenIconStays() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("g393-sparse-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        func open() throws -> SettingsStore { try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"]) }
        // Fresh profile: the tightest number.
        var store = try open()
        var shown = await store.snapshot().preferences.menuDisplay
        XCTAssertEqual(shown, .automatic, "a fresh profile follows the automatic display (D377)")
        try FileManager.default.removeItem(at: profile)
        // An old profile: every key written, menuDisplay "icon" only because it was the default then.
        var old = SettingsPreferences(); old.menuDisplay = .icon; old.theme = .night
        let values = try JSONSerialization.jsonObject(with: JSONEncoder().encode(old))
        let core = try JSONSerialization.jsonObject(with: JSONEncoder().encode(FoundationCorePreferences()))
        let location = try FoundationPreferenceLocation(applicationSupport: profile, product: .community)
        try FileManager.default.createDirectory(at: location.directory, withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "settings": values, "core": core]).write(to: location.target)
        store = try open()
        shown = await store.snapshot().preferences.menuDisplay
        XCTAssertEqual(shown, .automatic, "the auto-written icon is dropped by the one-time migration")
        let theme = await store.snapshot().preferences.theme
        XCTAssertEqual(theme, .night, "every other stored value is kept")
        // The user chooses icon after the change: it is written and stays, and untouched keys are not written.
        _ = try await store.update { $0.menuDisplay = .icon }
        store = try open()
        shown = await store.snapshot().preferences.menuDisplay
        XCTAssertEqual(shown, .icon, "an explicit icon choice stays")
        let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: location.target)) as? [String: Any])
        let settings = try XCTUnwrap(saved["settings"] as? [String: Any])
        XCTAssertEqual(settings["menuDisplay"] as? String, "icon")
        XCTAssertNil(settings["automaticUpdates"], "an untouched key is not written")
        // Choosing the default again stops pinning it.
        _ = try await store.update { $0.menuDisplay = .automatic }
        let again = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: location.target)) as? [String: Any])
        XCTAssertNil((again["settings"] as? [String: Any])?["menuDisplay"])
    }

    /// macrevc-884-1 / -2: the first import of an old settings-v1.json goes through the same rule once. A marked (sparse)
    /// legacy file keeps its explicit icon and its other values; an unmarked one loses only the auto-written icon.
    /// The published file carries the marker so the rule does not run a second time on the next open.
    func testSET_9_43LegacyImportKeepsAMarkedIconAndDropsAnUnmarkedOne() async throws {
        for (marked, expected) in [(true, MenuDisplay.icon), (false, .automatic)] {
            let profile = FileManager.default.temporaryDirectory.appendingPathComponent("g393-import-" + UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: profile) }
            let location = try FoundationPreferenceLocation(applicationSupport: profile, product: .community)
            let legacy = location.directory.appendingPathComponent("Native/settings-v1.json")
            try FileManager.default.createDirectory(at: legacy.deletingLastPathComponent(), withIntermediateDirectories: true)
            var envelope: [String: Any] = ["schemaVersion": 1, "preferences": ["menuDisplay": "icon", "theme": "night"]]
            if marked { envelope["sparse"] = true }
            try JSONSerialization.data(withJSONObject: envelope).write(to: legacy)
            for _ in 0..<2 {
                let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
                let preferences = await store.snapshot().preferences
                XCTAssertEqual(preferences.menuDisplay, expected, "marked: \(marked)")
                XCTAssertEqual(preferences.theme, .night, "other stored values survive the import")
            }
            let published = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: location.target)) as? [String: Any])
            XCTAssertEqual(published["sparse"] as? Bool, true, "the imported file carries the marker")
        }
    }

    func testV17NormalEntryDefaultsToTightestAndRetainsExplicitMenuChoice() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("v17-settings-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let config = EngineClientConfiguration(executableURL: profile.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let app = EngineRowsEntry.make(configuration: config, settingsStore: store, createsNativePanels: false,
            bundleURL: profile.appendingPathComponent("Synthetic.app"), dockEnvironment: normalEntryTestEnvironment,
            activateSettings: {})
        await app.prepare()
        defer { app.composition.dock.close() }
        let editor = app.settingsHost.application.editor
        XCTAssertEqual(try XCTUnwrap(editor.snapshot).preferences.menuDisplay, .automatic,
                       "A fresh normal entry follows the automatic display (D377)")
        for choice in [MenuDisplay.icon, .twoWindows, .tightest] {
            _ = try await store.update { $0.menuDisplay = choice }
            let reopened = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
            let relaunched = EngineRowsEntry.make(configuration: config, settingsStore: reopened, createsNativePanels: false,
                bundleURL: profile.appendingPathComponent("Synthetic.app"), dockEnvironment: normalEntryTestEnvironment,
                activateSettings: {})
            await relaunched.prepare()
            XCTAssertEqual(try XCTUnwrap(relaunched.settingsHost.application.editor.snapshot).preferences.menuDisplay,
                           choice, "Explicit choices must survive reconstruction through the normal entry")
            relaunched.composition.dock.close()
        }
    }

    func testNormalEntrySettingsAndDragUpdateTheDockAndSurviveRelaunch() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("settings-journey-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]
        rows[0]["expiresAt"] = "2027-01-01T00:00:00Z"
        projection["rows"] = rows; root["projection"] = projection
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let configuration = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let appearanceConsumer = JourneyAppearanceConsumer()
        func makeApp() throws -> EngineDockMenuApplication {
            EngineRowsEntry.make(configuration: configuration,
                settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
                createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment:normalEntryTestEnvironment,
                makeClient: { _, store in SettingsJourneyClient(store: store, rows: fixture) },
                makeConsole: { _ in appearanceConsumer },
                activateSettings: {})
        }

        let first = try makeApp(), firstRun = JourneyFirstRunSurface()
        first.makeFirstRunSurface = { _ in firstRun }
        first.displayList = { [] } // D635: one display, so no Move to items
        let login = JourneyLoginService()
        let notifications = JourneyNotificationService()
        first.notificationAuthorizationService = notifications
        first.loginServiceAdapter = CommunityLoginServiceAdapter(item: .init(isAppBundle: true, service: login))
        await first.prepare()
        first.composition.dock.setPresentationAllowed(true)
        await first.composition.start()
        let consentCapture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireConsentFacts.json").standardizedFileURL
        var consentObject = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: consentCapture)) as? [String: Any])
        let baseScope = try XCTUnwrap((consentObject["scopes"] as? [[String: Any]])?.first)
        consentObject["scopes"] = [("codex.local_history", "local_log"), ("cursor.saved_login", "saved_login_api"), ("cursor.browser_session", "browser_session"), ("cursor.unknown_path", "unknown")].map { id, route in
            var scope = baseScope; scope["scope"] = id; scope["tool"] = id.hasPrefix("codex") ? "codex" : "cursor"
            scope["route"] = route; scope["state"] = "unset"; scope["detected"] = true; scope["retired"] = false
            scope["defaultCheck"] = true; scope["cleanupPending"] = false; scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            return scope
        }
        let facts = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: consentObject))
        let delivery = try XCTUnwrap(first.composition.store.snapshot.delivery)
        await first.composition.store.consume(.response(requestID: .string("synthetic-consent"), .consent(.init(envelope: try .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation, data: facts), delivery: delivery))))
        XCTAssertEqual(first.settingsHost.application.editor.snapshot?.preferences.onboarding.completed, false)
        await first.restoreFirstRunIfNeeded()
        XCTAssertEqual(firstRun.shows, 1)
        XCTAssertTrue(first.scopeConsentEntry.controller.selectedIDs.isEmpty, "Restoration must not select or grant any scope")
        XCTAssertTrue(first.scopeConsentEntry.controller.isOnByDefault("codex.local_history"))
        XCTAssertFalse(first.scopeConsentEntry.controller.isOnByDefault("cursor.browser_session"), "browser sessions ask when first needed")
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        // Settings lists the default-on reader as on, with an on switch; turning it off is a confirmed revoke.
        first.scopeConsentEntry.view.setPathDetailsExpanded(true) // the per-path rows sit behind a disclosure
        let settingsViews = descendants(first.scopeConsentEntry.view)
        let settingsSwitch = try XCTUnwrap(settingsViews.first { $0.accessibilityIdentifier() == "scope.allow.codex.local_history" } as? NSButton)
        XCTAssertEqual(settingsSwitch.state, .on, "a default-on reader shows on in Settings")
        XCTAssertTrue(settingsViews.compactMap { $0 as? NSTextField }.contains { $0.stringValue.hasPrefix("On by default") || $0.stringValue.hasPrefix("默认开启") })
        let browserSwitch = try XCTUnwrap(settingsViews.first { $0.accessibilityIdentifier() == "scope.allow.cursor.browser_session" } as? NSButton)
        XCTAssertEqual(browserSwitch.state, .off, "a sensitive reader stays off until the user allows it")
        let syntheticClient = try XCTUnwrap(first.composition.client as? SettingsJourneyClient)
        let grantsBeforeConfirmation = await syntheticClient.grantCount()
        XCTAssertEqual(grantsBeforeConfirmation, 0, "Showing the first run must not send a grant")
        let dock = first.composition.dock
        XCTAssertTrue(dock.interactionBindingInstalled, "Normal entry must install the real host port")
        XCTAssertTrue(dock.interactionEnvironment().active, "The normal entry must expose the official interaction projection")
        XCTAssertNotNil(dock.dockView.registeredHullPath)
        let cockpitButton = try XCTUnwrap(dock.dockView.superview?.subviews.compactMap { $0 as? NSButton }.first)
        XCTAssertEqual(cockpitButton.accessibilityLabel(), "Open Deck")
        let englishMenu = try XCTUnwrap(first.liveStatusMenu)
        XCTAssertTrue(englishMenu.delegate is DockStatusMenu, "The normal status menu must use the shared component")
        let englishDockMenu = dock.menu()
        XCTAssertTrue(englishDockMenu.delegate is DockSliverMenu, "The Dock menu must use the shared component")
        XCTAssertEqual(englishMenu.items.filter { !$0.isSeparatorItem }.map(\.title), ["Open Deck", "Open Glance", "Show Quota Bar", "Find Quota Bar", "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "Quit ModelPlan"])
        XCTAssertNil(englishMenu.items.first?.view)
        XCTAssertEqual(englishDockMenu.items.filter { !$0.isSeparatorItem }.map(\.title), ["Size", "Auto-collapse", "Hide Quota Bar", "Settings…", "Help…"])
        let statusCockpit = try XCTUnwrap(englishMenu.items.first { $0.title == "Open Deck" })
        _ = (try XCTUnwrap(statusCockpit.target as? NSObject)).perform(try XCTUnwrap(statusCockpit.action), with: statusCockpit)
        XCTAssertEqual(appearanceConsumer.shows, 1, "The status menu dispatches the retained cockpit route")
        // #3391: "Open Deck" at the end of the first run takes the same entry.
        try XCTUnwrap(first.settingsHost.onFirstRunOpenDeck)()
        XCTAssertEqual(appearanceConsumer.shows, 2, "the first-run page's key opens the Deck")
        XCTAssertTrue(englishMenu.items.contains { $0.title == "Settings…" })
        XCTAssertTrue(englishMenu.items.contains { $0.title == "Open Deck" })
        XCTAssertFalse(englishMenu.items.contains { $0.title.contains(" / ") })
        let editor = first.settingsHost.application.editor
        XCTAssertEqual(editor.snapshot?.preferences.language, .english, "A fresh install follows the macOS preferred language")
        XCTAssertEqual(login.registrations, 0, "Restoring settings must not register an OS service")
        XCTAssertEqual(notifications.requests, 0, "Restoration must not request notification authorization")
        _ = try await editor.commit(SettingsB22Edit.notificationConsent(true))
        try await waitForSettings(editor) { editor.context.notificationAuthorization == .authorized }
        XCTAssertEqual(notifications.requests, 1, "Only explicit opt-in requests notification authorization")
        XCTAssertEqual(editor.context.notificationAuthorization, .authorized)
        _ = try await editor.commit(SettingsB22Edit.notificationConsent(true))
        XCTAssertEqual(notifications.requests, 1, "Repeated opt-in must not prompt again")
        _ = try await editor.commit(SettingsB21Edit.login(true))
        XCTAssertEqual(login.registrations, 1, "An explicit login choice reaches the system-service adapter")
        XCTAssertEqual(editor.context.capabilities.login, .enabled, "Settings reports the observed service result")
        XCTAssertTrue(editor.canPresentFirstRun, "The normal entry must route the first-run action")
        XCTAssertTrue(editor.context.capabilities.firstRunPreviewAvailable, "First-run navigation must be available from Settings")
        first.showConsole()
        var syntheticSystem = editor.environment
        syntheticSystem.reduceMotion = true; syntheticSystem.reduceTransparency = true
        first.updateSystemAccessibility(syntheticSystem)
        XCTAssertEqual(appearanceConsumer.applied?.reduceMotion, true)
        XCTAssertEqual(appearanceConsumer.applied?.reduceTransparency, true)
        syntheticSystem.reduceMotion = false; syntheticSystem.reduceTransparency = false
        first.updateSystemAccessibility(syntheticSystem)
        _ = try await editor.commit(SettingsB20Edit.motion(.on))
        _ = try await editor.commit(SettingsB20Edit.transparency(.on))
        XCTAssertEqual(appearanceConsumer.applied?.reduceMotion, true)
        XCTAssertEqual(appearanceConsumer.applied?.reduceTransparency, true)
        XCTAssertEqual(first.composition.latestSettings?.effective.reduceMotion, true)
        XCTAssertEqual(first.composition.latestSettings?.effective.reduceTransparency, true)
        XCTAssertTrue(editor.context.v1NormalEntry)
        XCTAssertTrue(try XCTUnwrap(editor.effective).darkAppearance)
        XCTAssertEqual(try XCTUnwrap(editor.effective).opening, .quick)
        let visible = try SettingsCatalogue.rows(preferences: try XCTUnwrap(editor.snapshot).preferences, context: editor.context)
        XCTAssertFalse(visible.contains { [.theme, .opening, .countdown].contains($0.key) })
        XCTAssertEqual(visible.first { $0.key == .motion }?.availability, .available)
        XCTAssertEqual(visible.first { $0.key == .transparency }?.availability, .available)
        XCTAssertEqual(visible.first { $0.key == .openShortcut }?.availability, .serviceUnavailable)
        XCTAssertEqual(visible.first { $0.key == .openShortcut }?.subtitle.english, "Shortcuts are unavailable right now.")
        for key in [SettingKey.login, .notificationConsent, .feedback, .websiteLink, .methodologyLink, .privacyLink, .repositoryLink] {
            XCTAssertEqual(visible.first { $0.key == key }?.availability, .available, "Connected S3 services must enable their controls: \(key)")
        }
        XCTAssertEqual(first.composition.provider.dockContent.dockRows.map(\.id), ["codex"])
        // Member identity rule: Settings now receives the verified subscription member ID.
        XCTAssertTrue(editor.context.subscriptions.contains { $0.id == "0123456789abcdef" }, "The Settings catalogue must reflect the Dock's detected subscription")
        XCTAssertEqual(editor.snapshot?.preferences.language, .english, "A fresh install follows the macOS preferred language")
        XCTAssertEqual(editor.snapshot?.preferences.percentageMode, .remaining)
        _ = try await editor.commit(SettingsB20Edit.percentageMode(.used))
        XCTAssertEqual(dock.currentMenuBarPreferences?.percentageMode, .used)
        let initialNozzle = dock.dockView.requestedNozzleDiameter
        _ = try await editor.commit(SettingsB20Edit.size(.large))
        XCTAssertEqual(dock.currentMenuBarPreferences?.size, .large)
        XCTAssertNotEqual(dock.dockView.requestedNozzleDiameter, initialNozzle, "A Settings size edit changes the retained Dock presentation")

        // The host receives the same committed-placement event its real drag controller produces.
        dock.commitDisplayPlacement?("synthetic-display", .left, 0.3)
        try await waitForSettings(editor) {
            !editor.isSaving && editor.snapshot?.preferences.dockEdge == .left && editor.snapshot?.preferences.dockDisplayID == "synthetic-display"
        }
        XCTAssertFalse(editor.isSaving, "The placement commit must finish before the next Settings edit")
        XCTAssertEqual(editor.snapshot?.preferences.dockDisplayID, "synthetic-display")
        XCTAssertEqual(dock.currentMenuBarPreferences?.dockEdge, .left, "The dragged edge applies without a restart")
        _ = try await editor.commit(SettingsB21Edit.language(.chinese))
        await editor.reload()
        let shown = await first.foundationStore.snapshot()
        XCTAssertTrue(shown.preferences.onboarding.completed, "Showing the page is saved")
        XCTAssertEqual(login.registrations, 1, "The first run must not repeat an already applied login choice")
        let grantsAfterEdits = await syntheticClient.grantCount()
        XCTAssertEqual(grantsAfterEdits, 0, "No Settings edit and no shown page grants a reader")
        XCTAssertEqual(cockpitButton.accessibilityLabel(), "打开完整面板")
        let chineseMenu = try XCTUnwrap(first.liveStatusMenu)
        XCTAssertTrue(chineseMenu.delegate is DockStatusMenu)
        let chineseDockMenu = dock.menu()
        XCTAssertTrue(chineseDockMenu.delegate is DockSliverMenu)
        XCTAssertEqual(chineseMenu.items.filter { !$0.isSeparatorItem }.map(\.title), ["打开完整面板", "打开速览", "显示额度条", "找到额度条", "设置…", "关于 ModelPlan", "帮助…", "发送反馈…", "退出 ModelPlan"])
        XCTAssertEqual(chineseDockMenu.items.filter { !$0.isSeparatorItem }.map(\.title), ["大小", "自动收起", "隐藏额度条", "设置…", "帮助…"])
        XCTAssertTrue(chineseMenu.items.contains { $0.title == "设置…" })
        XCTAssertTrue(chineseMenu.items.contains { $0.title == "打开完整面板" })
        XCTAssertFalse(chineseMenu.items.contains { $0.title.contains(" / ") || $0.title.contains("Dock") })
        await first.composition.stop()

        let reopened = try makeApp()
        let reopenedLogin = JourneyLoginService()
        let reopenedNotifications = JourneyNotificationService()
        let reopenedFirstRun = JourneyFirstRunSurface()
        reopened.notificationAuthorizationService = reopenedNotifications
        reopened.loginServiceAdapter = CommunityLoginServiceAdapter(item: .init(isAppBundle: true, service: reopenedLogin))
        reopened.makeFirstRunSurface = { _ in reopenedFirstRun }
        await reopened.prepare()
        reopened.composition.dock.setPresentationAllowed(true)
        await reopened.composition.start()
        await reopened.restoreFirstRunIfNeeded()
        XCTAssertEqual(reopenedFirstRun.shows, 0, "Completed first run stays completed after relaunch")
        XCTAssertEqual(reopenedLogin.registrations, 0, "Restoration must not register the login service")
        XCTAssertEqual(reopenedNotifications.requests, 0, "Restoration must not request notification authorization")
        let saved = await reopened.foundationStore.snapshot()
        XCTAssertEqual(saved.preferences.size, .large)
        XCTAssertEqual(saved.preferences.language, .chinese, "An explicit choice survives relaunch even when the OS prefers English")
        XCTAssertEqual(saved.preferences.language, .chinese, "An explicit choice survives relaunch")
        XCTAssertEqual(saved.preferences.percentageMode, .used)
        XCTAssertEqual(saved.preferences.motion, .on)
        XCTAssertEqual(saved.preferences.transparency, .on)
        XCTAssertEqual(EngineRowsText.readingsTitle.value(.chinese), "额度条读数")
        XCTAssertEqual(EngineRowsText.waiting.value(.chinese), "等待读数")
        XCTAssertEqual(saved.preferences.dockEdge, .left)
        XCTAssertEqual(saved.preferences.dockDisplayID, "synthetic-display")
        XCTAssertEqual(saved.preferences.dockAlongFraction, 0.3, accuracy: 0.0001)
        XCTAssertEqual(reopened.composition.dock.currentMenuBarPreferences?.dockEdge, .left)
        XCTAssertEqual(reopened.composition.dock.dockView.requestedNozzleDiameter, dock.dockView.requestedNozzleDiameter)
        await reopened.composition.stop()

        let unavailable = EngineRowsEntry.make(configuration: configuration,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile.appendingPathComponent("unavailable"), preferredLanguages: ["en-US"]),
            createsNativePanels: false, dockEnvironment:normalEntryTestEnvironment, makeClient: { _, store in SettingsJourneyClient(store: store, rows: fixture) }, activateSettings: {})
        let unavailableLogin = JourneyLoginService(); unavailableLogin.state = .unavailable
        let unavailableNotifications = JourneyNotificationService(); unavailableNotifications.state = .unavailable
        unavailable.loginServiceAdapter = CommunityLoginServiceAdapter(item: .init(isAppBundle: true, service: unavailableLogin))
        unavailable.notificationAuthorizationService = unavailableNotifications
        await unavailable.prepare()
        let unavailableEditor = unavailable.settingsHost.application.editor
        let unavailableRows = try SettingsCatalogue.rows(preferences: try XCTUnwrap(unavailableEditor.snapshot).preferences, context: unavailableEditor.context)
        let unavailableWords: [SettingKey: String] = [
            .login: "Not available in this copy. Use Login Items in System Settings",
            .notificationConsent: "Not available in this copy. Use Notifications in System Settings",
        ]
        for (key, words) in unavailableWords {
            XCTAssertEqual(unavailableRows.first { $0.key == key }?.availability, .serviceUnavailable)
            XCTAssertEqual(unavailableRows.first { $0.key == key }?.subtitle.english, words)
        }
        XCTAssertEqual(unavailableLogin.registrations, 0); XCTAssertEqual(unavailableNotifications.requests, 0)
        await unavailable.composition.stop()

        let otherProfile = profile.appendingPathComponent("system-language")
        let chineseStore = try EngineRowsEntry.makeSettingsStore(applicationSupport: otherProfile,
            preferredLanguages: ["zh-Hans", "en-US"])
        let chinese = await chineseStore.snapshot()
        XCTAssertEqual(chinese.preferences.language, .chinese, "Use Chinese when the Mac prefers Chinese")
        let otherLanguage = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile.appendingPathComponent("other-language"),
            preferredLanguages: ["fr-FR", "zh-Hans", "en-US"])
        let otherSnapshot = await otherLanguage.snapshot()
        XCTAssertEqual(otherSnapshot.preferences.language, .chinese, "The whole preferred list is walked: the first zh or en entry wins (SET-9-39)")
        XCTAssertTrue(otherSnapshot.preferences.followsSystemLanguage, "A fresh install follows the system language")
        let unsupported = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile.appendingPathComponent("unsupported-language"),
            preferredLanguages: ["fr-FR", "de-DE"])
        let unsupportedSnapshot = await unsupported.snapshot()
        XCTAssertEqual(unsupportedSnapshot.preferences.language, .english, "No zh or en entry falls back to English")
        let noLanguage = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile.appendingPathComponent("no-language"), preferredLanguages: [])
        let noLanguageSnapshot = await noLanguage.snapshot()
        XCTAssertEqual(noLanguageSnapshot.preferences.language, .english, "A missing Mac preference defaults to English")
        let legacyProfile = profile.appendingPathComponent("legacy-language")
        let legacyFile = legacyProfile.appendingPathComponent("ModelPlan/Native/settings-v1.json")
        try FileManager.default.createDirectory(at: legacyFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        let legacyBytes = Data(#"{"schemaVersion":1,"preferences":{"language":"zh-CN"}}"#.utf8)
        try legacyBytes.write(to: legacyFile)
        let migrated = try EngineRowsEntry.makeSettingsStore(applicationSupport: legacyProfile, preferredLanguages: ["en-US"])
        let migratedSnapshot = await migrated.snapshot()
        XCTAssertEqual(migratedSnapshot.preferences.language, .chinese,
                       "A migrated language choice takes precedence over the system default")
        XCTAssertEqual(try Data(contentsOf: legacyFile), legacyBytes)
    }
    func testFoundationStoreRemembersTheShownFirstRunWithoutTouchingConsent() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-foundation-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"])
        let editor = SettingsEditor(store: store)
        await editor.reload()
        let before = await store.snapshot()
        XCTAssertFalse(before.preferences.onboarding.completed)
        try await editor.recordFirstRunShown()
        let reopened = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"])
        let restored = await reopened.snapshot()
        XCTAssertTrue(restored.preferences.onboarding.completed)
        XCTAssertEqual(restored.preferences.readerConsent, before.preferences.readerConsent)
        XCTAssertFalse(restored.preferences.openAtLogin, "no login item is registered here, and showing the page registers none")
    }
    func testHiddenWidgetCanBeRestoredFromMenuAndSettingsAcrossRelaunch() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("widget-recovery-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        func makeApp() throws -> EngineDockMenuApplication {
            EngineRowsEntry.make(configuration: config,
                settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"]),
                createsNativePanels: false, dockEnvironment:normalEntryTestEnvironment, makeClient: { _, store in SettingsJourneyClient(store: store, rows: rows) }, activateSettings: {})
        }
        func select(_ title: String, in menu: NSMenu) throws {
            let item = try XCTUnwrap(menu.items.first { $0.title == title }, "Missing menu item: \(title)")
            XCTAssertTrue(item.isEnabled, "\(title) must be actionable")
            _ = try XCTUnwrap(item.target as? NSObject).perform(try XCTUnwrap(item.action), with: item)
        }
        func waitFor(_ app: EngineDockMenuApplication, shown: Bool) async throws {
            let editor=app.settingsHost.application.editor
            try await waitForSettings(editor) { editor.snapshot?.preferences.showDock == shown && !editor.isSaving }
        }
        func showFromStatusMenu(_ app: EngineDockMenuApplication) async throws {
            try select("Show Quota Bar", in: XCTUnwrap(app.liveStatusMenu))
        }
        let first = try makeApp(); defer { first.composition.dock.close() }
        await first.prepare(); first.allowDockPresentation()
        await first.composition.start()
        try await chooseShowQuotaWidget(first, checked: true)
        XCTAssertFalse(first.composition.dock.interactionEnvironment().active)
        try await chooseShowQuotaWidget(first, checked: false)
        XCTAssertTrue(first.composition.dock.interactionEnvironment().active)

        try await chooseShowQuotaWidget(first, checked: true)
        let editor = first.settingsHost.application.editor
        let snapshot = try XCTUnwrap(editor.snapshot)
        let settingsRows = try SettingsCatalogue.rows(preferences: snapshot.preferences, context: editor.context, paneID: nil)
        XCTAssertEqual(settingsRows.first { $0.key == .showDock }?.availability, .available)
        _ = try await editor.commit(SettingsB21Edit.showDock(true))
        XCTAssertTrue(first.composition.dock.interactionEnvironment().active)

        try await chooseShowQuotaWidget(first, checked: true)
        await first.composition.stop()
        first.composition.dock.close()
        let reopened = try makeApp(); await reopened.prepare(); reopened.allowDockPresentation()
        defer { reopened.composition.dock.close() }
        XCTAssertEqual(reopened.settingsHost.application.editor.snapshot?.preferences.showDock, false)
        try await showFromStatusMenu(reopened)
        try await waitFor(reopened, shown: true)
        XCTAssertTrue(reopened.composition.dock.interactionEnvironment().active)
    }
    func testFreshChineseNormalEntryShowsChineseDockCardAge() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("chinese-card-age-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["state"] = "fresh"
        rows[0]["surfaces"] = ["dock", "menu"]; rows[0]["expiresAt"] = "2099-01-01T00:00:00Z"
        projection["rows"] = rows; root["projection"] = projection
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let observed = try XCTUnwrap(fixture.projection.rows.first?.accounts.first?.observedAt?.rawValue)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let wall = try XCTUnwrap(formatter.date(from: observed)).addingTimeInterval(5 * 60)
        let configuration = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let display = DockDisplayArea(id: "synthetic", frame: .init(x: 0, y: 0, width: 1440, height: 900), visibleFrame: .init(x: 0, y: 80, width: 1440, height: 820))
        var pointer = CGPoint(x: 700, y: 450), elapsed = 0.0
        let app = EngineRowsEntry.make(configuration: configuration,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["zh-CN"]),
            createsNativePanels: false, dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: "synthetic", pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { elapsed },
            makeClient: { _, store in SettingsJourneyClient(store: store, rows: fixture) }, activateSettings: {})
        await app.prepare()
        // Preserve the fresh Chinese language while opening the real interactive surface.
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.autoHide(false))
        // The normal entry also starts the interaction controller; bypassing it
        // leaves the official nozzle unable to dispatch its card action.
        app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        try teAnswerAgain(app.composition, ["native-expired-five"])
        let dock = app.composition.dock
        XCTAssertEqual(app.settingsHost.application.editor.snapshot?.preferences.language, .chinese)
        XCTAssertTrue(dock.interactionEnvironment().active)
        XCTAssertTrue(dock.interactionEnvironment().parentExpanded)
        let interaction = dock.interactionEnvironment()
        // Member identity rule: the verified subscription ref keys the normal-entry card.
        XCTAssertTrue(interaction.catalogue.contains("0123456789abcdef"), "The synthetic member must reach the real controller")
        // Member identity rule: card content uses the same member key.
        XCTAssertNotNil(interaction.contents["0123456789abcdef"], "The real controller must receive card content")
        XCTAssertTrue(dock.interactionControllerRunning)
        XCTAssertNotNil(dock.dockView.nozzleEventDelegate)
        // Member identity rule: interaction targets the member, not its tool row.
        let nozzle = try XCTUnwrap(dock.dockView.nozzleEventDelegate)
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let anchor = try XCTUnwrap(dock.dockView.interactionAnchor("0123456789abcdef"))
        pointer = CGPoint(x: placement.frame.minX + anchor.midX - dock.dockView.bounds.minX,
            y: placement.frame.maxY - anchor.midY + dock.dockView.bounds.minY)
        nozzle.hoverNozzle("0123456789abcdef")
        elapsed += 0.301; dock.interactionControllerForChecks?.refresh()
        XCTAssertFalse(dock.card.isHidden)
        func field(_ name: String) throws -> String {
            let fields = dock.card.subviews.compactMap { $0 as? NSTextField }
            let value = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text." + name })
            XCTAssertFalse(value.isHidden)
            return value.stringValue
        }
        // The tool and plan share a name. The expired quota's observation is on the grey line.
        XCTAssertEqual(try field("name"), "synthetic")
        XCTAssertEqual(try field("te.basis"), "没有返回额度时段 · 5 分钟前读到", "Fresh Chinese entry must render the actual card age in Chinese")
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.english))
        XCTAssertFalse(dock.card.isHidden, "The hovered card must survive the language change")
        XCTAssertEqual(try field("name"), "synthetic")
        XCTAssertEqual(try field("te.basis"), "No usage windows were reported · read 5 min ago", "The same reading age must follow an explicit English choice")
        await app.composition.stop()
    }
}
