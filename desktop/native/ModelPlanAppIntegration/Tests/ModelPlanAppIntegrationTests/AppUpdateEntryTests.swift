// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@_spi(SettingsAcceptance) import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// Records what the app asks of the updater (no Sparkle).
@MainActor private final class RecordingUpdater: AppUpdateServing {
    var onStateChange: ((SettingsUpdateState, AppUpdateOffer?) -> Void)?
    var lastUpdateCheckDate: Date?
    var isManualCheck = false
    var starts: [(Bool, UpdateChannel)] = []
    var applies: [(Bool, UpdateChannel)] = []
    var checks = 0
    var onCheck: (@MainActor () -> Void)?
    private var selected: UpdateChannel?
    func start(automaticChecks: Bool, channel: UpdateChannel) {
        starts.append((automaticChecks, channel))
        selected = channel
    }
    func apply(automaticChecks: Bool, channel: UpdateChannel) {
        applies.append((automaticChecks, channel))
        // SparkleAppUpdateService.apply reports this synchronously before asking the new feed.
        guard let previous = selected, channel != previous else { return }
        selected = channel
        onStateChange?(.notChecked, nil)
    }
    func checkNow() {
        checks += 1
        isManualCheck = true
        defer { isManualCheck = false }
        onCheck?()
    }
}

private actor IdleEngineClient: EngineClient {
    let store: EngineStore
    let context = EngineDeliveryContext(sessionID: "synthetic-update-entry", floor: .init(storeEpoch: "synthetic-update-entry", generation: 1), revision: 1)
    init(store: EngineStore) { self.store = store }
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { context.sessionID == "synthetic-update-entry" }
    func start() async throws -> EngineDeliveryContext { await store.consume(.connection(.ready(context))); return context }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string(request.requestId)) }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-refresh")) }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-plugin")) }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class SilentSettingsSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}

/// macrev2-1393-2 / ghglm-1393-1 at the normal entry: on a cold launch the settings editor has no snapshot until the
/// store loads inside prepare(); the updater must still start exactly once with the saved choices, and "Check for
/// updates" and the found-update lamp must reach it.
@MainActor final class AppUpdateEntryTests: XCTestCase {
    func testColdLaunchStartsTheUpdaterOnceWithTheSavedChoices() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("update-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settingsStore = try SettingsStore(url: profile.appendingPathComponent("settings.json"))
        try await settingsStore.update { $0.automaticUpdates = false; $0.updateChannel = .beta }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settingsStore, createsNativePanels: false, edition: .official,
            makeClient: { _, store in IdleEngineClient(store: store) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        let updater = RecordingUpdater()
        app.updateService = updater
        XCTAssertNil(app.settingsHost.application.editor.snapshot, "cold launch: nothing loaded before prepare()")
        await app.prepare()
        XCTAssertEqual(updater.starts.count, 1)
        XCTAssertEqual(updater.starts.first?.0, false)
        XCTAssertEqual(updater.starts.first?.1, .beta)
        try app.settingsHost.application.editor.request(.checkForUpdates)
        XCTAssertEqual(updater.checks, 1, "Check for updates reaches the updater")
        let offer = AppUpdateOffer(buildVersion: "120", displayVersion: "1.2.0")
        let moment = Date(timeIntervalSince1970: 1_797_768_180)
        updater.onStateChange?(.available, offer)
        XCTAssertEqual(app.settingsHost.application.editor.context.updateState, .available)
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "1.2.0")
        XCTAssertNil(app.teUpdateReminder, "Automatic checks off: a manual offer never creates an unread reminder")
        XCTAssertFalse(app.appUpdateAvailable)
        try await app.settingsHost.application.editor.commit(SettingsB21Edit.automaticUpdates(true))
        let id = try XCTUnwrap(app.teUpdateReminder)
        XCTAssertTrue(app.appUpdateAvailable)
        app.acknowledgeTEUpdate(id)
        XCTAssertFalse(app.appUpdateAvailable)
        XCTAssertNil(app.teUpdateReminder)
        XCTAssertEqual(app.teUpdateAlert, .init(id: id, read: true, version: "1.2.0"), "A read offer stays listed while it is offered")
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "1.2.0")
        var reminderChanges = 0
        app.onTEReminderChange = { reminderChanges += 1 }
        updater.onStateChange?(.available, offer)
        XCTAssertNil(app.teUpdateReminder, "Repeated delivery of the same offer stays read")
        XCTAssertEqual(reminderChanges, 0)
        let newer = AppUpdateOffer(buildVersion: "121", displayVersion: "1.2.0")
        updater.onStateChange?(.available, newer)
        let next = try XCTUnwrap(app.teUpdateReminder)
        XCTAssertNotEqual(next, id)
        XCTAssertEqual(reminderChanges, 1, "Publish the new unread offer even when the About row is unchanged")
        XCTAssertEqual(app.settingsHost.application.editor.context.availableUpdateVersion, "1.2.0")
        app.acknowledgeTEUpdate(id)
        XCTAssertEqual(app.teUpdateReminder, next)
        app.acknowledgeTEUpdate(next)
        XCTAssertNil(app.teUpdateReminder)
        updater.onStateChange?(.failed, nil)
        XCTAssertEqual(app.teUpdateAlert, .init(id: next, read: true, version: "1.2.0"), "A failed check keeps the read row")
        updater.onStateChange?(.current, nil)
        XCTAssertNil(app.teUpdateAlert, "Installed or withdrawn: the row leaves the list")
        updater.onStateChange?(.checking, nil)
        updater.onStateChange?(.failed, nil)
        XCTAssertEqual(app.settingsHost.application.editor.context.updateState, .failed)
        updater.onStateChange?(.available, newer)
        XCTAssertEqual(app.teUpdateAlert?.read, true, "The same build stays read when offered again")
        try app.settingsHost.application.editor.request(.checkForUpdates)
        XCTAssertNil(app.teUpdateReminder)
        XCTAssertEqual(updater.checks, 2)
        app.usesPackagedTEDeck = true
        app.renderMenu()
        XCTAssertNotNil(app.teGlance)
        app.viewGlanceUpdate(UUID())
        XCTAssertEqual(updater.checks, 2)
        app.viewGlanceUpdate(try XCTUnwrap(app.teUpdateAlert?.id))
        XCTAssertEqual(updater.checks, 3, "A read offer still opens from Glance")
        updater.onStateChange?(.skipped, newer)
        XCTAssertNil(app.teUpdateAlert)
        XCTAssertNil(app.settingsHost.application.editor.context.availableUpdateVersion)
        XCTAssertEqual(app.settingsHost.application.editor.context.skippedUpdateVersion, "1.2.0")

        // Restart: a manual check can offer the skipped build again and it stays read.
        let relaunched = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try SettingsStore(url: profile.appendingPathComponent("settings.json")), createsNativePanels: false,
            makeClient: { _, store in IdleEngineClient(store: store) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        let again = RecordingUpdater()
        relaunched.updateService = again
        await relaunched.prepare()
        again.onStateChange?(.available, newer)
        XCTAssertNil(relaunched.teUpdateAlert, "An automatic check cannot offer the skipped build again")
        again.onCheck = { [weak again] in again?.onStateChange?(.available, newer) }
        try relaunched.settingsHost.application.editor.request(.checkForUpdates)
        XCTAssertEqual(relaunched.teUpdateAlert?.read, true)
        XCTAssertFalse(relaunched.appUpdateAvailable)
        XCTAssertNil(relaunched.teUpdateReminder)

        // Restart before the updater answers: the pending offer is listed again.
        again.onStateChange?(.available, .init(buildVersion: "122", displayVersion: "1.3.0"))
        let third = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try SettingsStore(url: profile.appendingPathComponent("settings.json")), createsNativePanels: false,
            makeClient: { _, store in IdleEngineClient(store: store) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        let later = RecordingUpdater()
        third.updateService = later
        await third.prepare()
        XCTAssertNotNil(third.teUpdateReminder)
        XCTAssertEqual(third.settingsHost.application.editor.context.availableUpdateVersion, "1.3.0")
        later.onStateChange?(.notChecked, nil)
        XCTAssertNotNil(third.teUpdateReminder, "The updater starting up is not an answer")
        later.lastUpdateCheckDate = moment
        later.onStateChange?(.current, nil)
        XCTAssertNil(third.teUpdateAlert)
        XCTAssertEqual(third.settingsHost.application.editor.context.lastUpdateCheckDate, moment)
    }

    func testSkippedVersionSurvivesRelaunchAndFailedHourlyChecksInBothLanguages() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("update-skip-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let url = profile.appendingPathComponent("settings.json")
        let store = try SettingsStore(url: url)
        try await store.update { $0.automaticUpdates = true; $0.updateChannel = .beta }
        func launch(_ updater: RecordingUpdater) async throws -> EngineDockMenuApplication {
            let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
                settingsStore: try SettingsStore(url: url), createsNativePanels: false, edition: .official,
                makeClient: { _, target in IdleEngineClient(store: target) },
                makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
            app.updateService = updater
            await app.prepare()
            return app
        }
        let offer = AppUpdateOffer(buildVersion: "9", displayVersion: "1.0.0-beta.9")
        let first = RecordingUpdater()
        let original = try await launch(first)
        first.onStateChange?(.available, offer)
        first.onStateChange?(.skipped, offer)
        XCTAssertNil(original.teUpdateAlert)

        let updater = RecordingUpdater()
        let app = try await launch(updater)
        let editor = app.settingsHost.application.editor
        XCTAssertEqual(editor.context.skippedUpdateVersion, offer.displayVersion)
        updater.onStateChange?(.notChecked, nil)
        func hourly(_ result: SettingsUpdateState) {
            updater.onStateChange?(.checking, nil)
            updater.onStateChange?(result, nil)
        }
        func verifySkipped() async throws {
            XCTAssertEqual(editor.context.updateState, .skipped)
            XCTAssertNil(app.teUpdateAlert)
            XCTAssertFalse(app.appUpdateAvailable)
            for language in [SettingsLanguage.english, .chinese] {
                try await editor.commit(SettingsB21Edit.language(language))
                let section = TEGeneralSection(editor: editor, finish: .silver)
                section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
                section.page.layoutSubtreeIfNeeded()
                let notes = section.page.subviews.compactMap { ($0 as? NSTextField)?.stringValue }
                let english = language == .english
                XCTAssertTrue(notes.contains(english ? "Skipped 1.0 Beta 9" : "已跳过 1.0 测试版 9"))
                XCTAssertFalse(notes.contains(english ? "Up to date" : "已是最新"))
                let key = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first { $0.action == NSSelectorFromString("checkForUpdates") })
                XCTAssertEqual(key.title, english ? "Check for Updates" : "检查更新")
                XCTAssertTrue(key.isEnabled)
            }
        }
        hourly(.current)
        try await verifySkipped()
        updater.onStateChange?(.skipped, offer)
        hourly(.failed)
        XCTAssertEqual(editor.context.updateState, .failed)
        XCTAssertEqual(editor.context.skippedUpdateVersion, offer.displayVersion)
        hourly(.current)
        try await verifySkipped()

        updater.onCheck = { [weak updater] in updater?.onStateChange?(.current, nil) }
        try editor.request(.checkForUpdates)
        XCTAssertEqual(editor.context.updateState, .current)
        XCTAssertNil(editor.context.skippedUpdateVersion)
        updater.onStateChange?(.skipped, offer)
        try await editor.commit(SettingsB21Edit.updateChannel(.stable))
        XCTAssertNil(editor.context.skippedUpdateVersion)
        XCTAssertFalse(FileManager.default.fileExists(atPath: profile.appendingPathComponent("app-update-offer.json").path))
    }

    func testGlanceIsGoneBeforeTheUpdaterOpensForUnreadAndReadOffers() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("update-glance-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try SettingsStore(url: profile.appendingPathComponent("settings.json"))
        try await store.update { $0.automaticUpdates = true }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, edition: .official,
            makeClient: { _, target in IdleEngineClient(store: target) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        let updater = RecordingUpdater()
        app.updateService = updater
        await app.prepare()
        updater.onStateChange?(.available, .init(buildVersion: "121", displayVersion: "1.2.0"))
        let id = try XCTUnwrap(app.teUpdateReminder)

        var environment = TEGlanceWindow.Environment()
        environment.visibleFrame = { _ in CGRect(x: 0, y: 0, width: 1512, height: 958) }
        environment.anchor = { _, _ in CGRect(x: 1200, y: 958, width: 28, height: 24) }
        environment.otherAppInFront = { { XCTFail("The update window takes the keyboard") } }
        environment.holdsKeyboardIdle = { true }
        let glance = TEGlanceWindow(environment: environment)
        app.usesPackagedTEDeck = true
        app.teGlance = glance
        defer { glance.closeAtOnce() }
        XCTAssertTrue(app.teGlance === glance)
        updater.onCheck = {
            XCTAssertEqual(glance.phase, .hidden)
            XCTAssertEqual(glance.panel?.isVisible, false)
        }
        for read in [false, true] {
            XCTAssertEqual(app.teUpdateAlert?.read, read)
            glance.show(origin: .mark, offersDeck: false, display: nil)
            XCTAssertTrue(try XCTUnwrap(glance.panel).isVisible)
            XCTAssertEqual(glance.phase, .opening)
            app.viewGlanceUpdate(UUID())
            XCTAssertTrue(glance.isVisible)
            app.viewGlanceUpdate(id)
            XCTAssertNil(app.teUpdateReminder)
            XCTAssertEqual(updater.checks, read ? 2 : 1)
        }
    }

    func testChangingChannelClearsTheManualResultInBothAboutViews() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("update-channel-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try SettingsStore(url: profile.appendingPathComponent("settings.json"))
        try await store.update { $0.automaticUpdates = false; $0.updateChannel = .stable }
        let app = EngineRowsEntry.make(
            configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic",
                                 allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, makeClient: { _, store in IdleEngineClient(store: store) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        let updater = RecordingUpdater()
        app.updateService = updater
        await app.prepare()
        let editor = app.settingsHost.application.editor
        let window = SettingsWindowController(editor: editor, environmentProvider: { .init() })
        window.usesTESettingsContent = true
        defer { window.close() }
        window.selectPane("general")
        let section = TEGeneralSection(editor: editor, finish: .silver)
        // The standalone page has no host to size it. Its layout creates the note labels after each rebuild.
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        func aboutNotes() -> [String] {
            section.page.layoutSubtreeIfNeeded()
            return section.page.subviews.compactMap { ($0 as? NSTextField)?.stringValue }
        }
        func labels(_ view: NSView) -> [String] {
            ((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.flatMap(labels)
        }
        let content = try XCTUnwrap(window.window?.contentView)
        for language in [SettingsLanguage.english, .chinese] {
            try await editor.commit(SettingsB21Edit.language(language))
            try await editor.commit(SettingsB21Edit.updateChannel(.stable))
            try editor.request(.checkForUpdates)
            updater.lastUpdateCheckDate = Date()
            updater.onStateChange?(.current, nil)
            let current = language == .english ? "Up to date" : "已是最新"
            XCTAssertTrue(labels(content).contains { $0.hasPrefix(current) })
            XCTAssertTrue(aboutNotes().contains { $0.hasPrefix(current) })

            try await editor.commit(SettingsB21Edit.updateChannel(.beta))
            XCTAssertEqual(updater.applies.last?.1, .beta)
            XCTAssertEqual(editor.context.updateState, .notChecked)
            XCTAssertNil(editor.context.availableUpdateVersion)
            XCTAssertFalse(labels(content).contains { $0.hasPrefix(current) })
            let notes = aboutNotes()
            XCTAssertFalse(notes.contains { $0.hasPrefix(current) })
            XCTAssertTrue(labels(content).contains(language == .english ? "Automatic checks off" : "自动检查已关闭"))
            let off = language == .english ? "Automatic checks are off" : "自动检查已关"
            XCTAssertTrue(notes.contains { $0.hasPrefix(off) })
        }
    }

    /// The production writer through to the page text: local time, both languages, no machine strings.
    func testRefreshRepliesReachDiagnosticsAsLocalTimeAndPlainWords() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("refresh-history-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let moment = Date(timeIntervalSince1970: 1_797_768_180) // 2026-12-20T12:03:00Z
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try SettingsStore(url: profile.appendingPathComponent("settings.json")), createsNativePanels: false,
            deadlineNow: { moment },
            makeClient: { _, store in IdleEngineClient(store: store) },
            makeSettingsSurface: { _ in SilentSettingsSurface() }, activateSettings: {})
        await app.prepare()
        let delivery = EngineDeliveryContext(sessionID: "synthetic-update-entry", floor: .init(storeEpoch: "synthetic-update-entry", generation: 1), revision: 1)
        let scheduled = [try WireRefreshScheduled(scope: "a", at: WireTimestamp("2026-12-20T12:03:00Z")),
                         try WireRefreshScheduled(scope: "b", at: WireTimestamp("2026-12-20T12:03:00Z"), disabledReason: .cooldown)]
        let envelope = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch, consentGeneration: 1, data: scheduled)
        await app.composition.store.consume(.response(requestID: .string("synthetic-refresh"), .refresh(.init(envelope: envelope, delivery: delivery))))
        var context = app.settingsHost.application.editor.context
        context.timeZone = try XCTUnwrap(TimeZone(identifier: "Asia/Shanghai"))
        for (language, expected) in [(SettingsLanguage.english, "Dec 20, 20:03 · Refresh started: 1; Skipped (just refreshed): 1"),
                                     (.chinese, "12月20日 20:03 · 开始刷新 1 项；刚刷新过，跳过 1 项")] {
            var preferences = SettingsPreferences(); preferences.language = language
            let rows = try SettingsCatalogue.rows(preferences: preferences, context: context, paneID: "diagnostics")
            XCTAssertEqual(rows.first { $0.key == .refreshHistory }?.value, .text(expected))
        }
    }
}
