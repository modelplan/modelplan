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
    init(store: EngineStore, rows: WireRowsSnapshot, grantError: EngineClientError? = nil,
         checkError: EngineClientError? = .unsupportedCapability) {
        self.store = store; self.rows = rows; self.grantError = grantError
        self.checkError = checkError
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
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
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
    var scopeEntry: ScopeConsentEntry?
    private(set) var scopePresentation: FirstRunConsentPresentation?
    var scopeView: SettingsScopeConsentView? { scopePresentation?.view }
    func prepare() async {
        if let scopeEntry {
            let presentation = FirstRunConsentPresentation(entry: scopeEntry)
            try? presentation.prepare(language: .english); scopePresentation = presentation
        }
    }
    func show(paneID: String?) { shows += 1 }
    func hide() { scopePresentation?.suspend(); scopePresentation = nil }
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

    func testFoundationStoreFinishesFirstRunWithCheckedReaderWithoutSavingConsent() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-foundation-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"])
        let before = await store.snapshot()
        var options = OnboardingOptions(preferences: before.preferences)
        XCTAssertFalse(options.readerConsent[.cursor])
        options.readerConsent[.cursor] = true
        let result = try await store.completeFirstRun(options: options, action: .done, host: .popup,
                                                       capabilities: .init(), expectedRevision: before.revision)
        XCTAssertTrue(result.snapshot.preferences.onboarding.completed)
        XCTAssertEqual(result.snapshot.preferences.readerConsent, before.preferences.readerConsent)
        let reopened = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"])
        let restored = await reopened.snapshot()
        XCTAssertTrue(restored.preferences.onboarding.completed)
        XCTAssertEqual(restored.preferences.readerConsent, before.preferences.readerConsent)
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
        func field(_ view: NSView) -> NSTextField? {
            if let value = view as? NSTextField, value.accessibilityIdentifier() == "dock.card.text.plan" { return value }
            return view.subviews.lazy.compactMap(field).first
        }
        let age = try XCTUnwrap(field(dock.card)?.stringValue)
        // #2088: the capture's freshness has passed, so this is an old reading: its age sits beside the plan name.
        XCTAssertEqual(age, "synthetic · 5 分钟前读到", "Fresh Chinese entry must render the actual card age in Chinese")
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.english))
        XCTAssertFalse(dock.card.isHidden, "The hovered card must survive the language change")
        let englishAge = try XCTUnwrap(field(dock.card)?.stringValue)
        XCTAssertEqual(englishAge, "synthetic · read 5 min ago", "The same reading age must follow an explicit English choice")
        await app.composition.stop()
    }

}
