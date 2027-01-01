// SPDX-License-Identifier: MIT
// Issue #3344: pictures of the whole Subscriptions section with a tool that has no account yet and whose reads failed.
// Before the reading permissions are checked: the row before and after a press of Retry. After a press with the reader
// down: the restarted reader, before and after the permissions arrive. The app's normal entry opens its own window and
// its own button is pressed; the engine's rows and permissions are synthetic, built from the checked-in wire captures.
// Silver and black, en and zh-CN, 2x. It always runs, as the check that the tool keeps one row with whole words; the
// design-captures workflow sets the output directory and keeps the pictures.
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// The first reader brings the failed row; the one that replaces it has no reading yet. Permissions arrive on the first
/// start only when `checksAtOnce`, else at `checkPermissions`.
private actor RetryPictureEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot, facts: WireConsentFacts, checksAtOnce: Bool
    private var current: EngineDeliveryContext?
    private var starts = 0
    init(store: EngineStore, rows: WireRowsSnapshot, facts: WireConsentFacts, checksAtOnce: Bool) {
        self.store = store; self.rows = rows; self.facts = facts; self.checksAtOnce = checksAtOnce
    }
    func start() async throws -> EngineDeliveryContext {
        starts += 1
        let value = EngineDeliveryContext(sessionID: "retry-picture-\(starts)", floor: .init(storeEpoch: "retry-picture-\(starts)", generation: 1), revision: UInt64(starts))
        current = value
        await store.consume(.connection(.ready(value))); await store.consume(.context(value))
        if starts == 1 {
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: value.sessionID, storeEpoch: value.floor.storeEpoch,
                consentGeneration: 1, data: rows), delivery: value), invalidRowCount: 0))
            if checksAtOnce { try await checkPermissions() }
        }
        return value
    }
    func checkPermissions() async throws {
        guard let current else { return }
        await store.consume(.consentChanged(.init(envelope: try .init(sessionId: current.sessionID, storeEpoch: current.floor.storeEpoch,
            consentGeneration: 1, data: facts), delivery: current)))
    }
    func stop() async {
        await store.consume(.clearPrivateViews(.init(revision: UInt64(starts + 1), reason: .stopped, previous: current, nextFloor: nil)))
        current = nil
        await store.consume(.connection(.stopped(.requested)))
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("retry-picture-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("retry-picture-consent")) }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor final class DesignCapture3344: XCTestCase {
    func testHostedDesignCapture3344RetryWaiting() async throws {
        let kept = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]
        let out = URL(fileURLWithPath: kept ?? NSTemporaryDirectory() + "retry-pictures-" + UUID().uuidString, isDirectory: true)
        if kept == nil { addTeardownBlock { try? FileManager.default.removeItem(at: out) } }
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let application = NSApplication.shared, appearance = application.appearance
        defer { application.appearance = appearance }
        for finish in TEWindowFrame.Finish.allCases {
            application.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for language in [SettingsLanguage.english, .chinese] {
                let suffix = (language == .english ? "en-" : "zh-") + finish.rawValue
                try await pictureUnchecked(finish, language, suffix, out)
                try await pictureRestarted(finish, language, suffix, out)
            }
        }
    }

    /// The scene's rows and permissions without a window: each state the pane is given draws Codex once.
    func testTheScenesRowsAndPermissionsListCodexOnce() async throws {
        let rows = try pictureRows(), facts = try pictureFacts()
        let store = EngineStore(), provider = EngineDockContentProvider(source: EngineDockMenuProvider(store: store))
        let delivery = EngineDeliveryContext(sessionID: "retry-picture-model",
                                             floor: .init(storeEpoch: "retry-picture-model", generation: 1), revision: 1)
        await store.consume(.connection(.ready(delivery))); await store.consume(.context(delivery))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: delivery.sessionID,
            storeEpoch: delivery.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: delivery), invalidRowCount: 0))
        let listed = provider.makeContent(.init(snapshot: nil, diagnostics: .init(), now: Date())).snapshot.subscriptions
        XCTAssertEqual(listed.map(\.id), ["codex"], "the app lists the tool that has no account")
        XCTAssertEqual(listed.map(\.tool), ["codex"], "under the tool its permissions name")
        let controller = ScopeConsentController(commands: EngineClientScopeConsentCommands(
            client: RetryPictureEngine(store: store, rows: rows, facts: facts, checksAtOnce: true), ready: { true }))
        controller.receiveAcceptedRows(rows)
        func drawn(_ subscriptions: [SettingsSubscription]) -> [String] {
            SubscriptionRowModel.build(subscriptions: subscriptions, orderedIDs: subscriptions.map(\.id), hiddenIDs: [],
                tools: controller.settingsTools, facts: controller.toolRowFacts,
                isReading: { controller.isToolReading($0) }, capabilityFacts: controller.capabilityFacts,
                unchecked: controller.uncheckedFailedTools, name: { SettingsScopeConsentView.toolName($0) }).all.map(\.id)
        }
        // Never ready, the app publishes no line of its own: the failed row alone brings Codex.
        XCTAssertEqual(drawn([]), ["codex"], "permissions not checked")
        controller.receiveAcceptedFacts(facts)
        XCTAssertEqual(drawn([]), ["codex"], "permissions accepted, no line of the app")
        XCTAssertEqual(drawn(listed), ["codex"], "ready: the app's line, and no second one from the permissions")
    }

    /// The permissions are not checked yet: the failed row with its cause and "Retry", then the press held on it.
    private func pictureUnchecked(_ finish: TEWindowFrame.Finish, _ language: SettingsLanguage, _ suffix: String, _ out: URL) async throws {
        let (app, _) = try await pictureLaunch(finish, language, checksAtOnce: false)
        try await pictureWait(app, "the permissions are being checked") { app.lifecycleState?.reason == .awaitingConsent }
        try await pictureShow(app)
        try await pictureWindow(app, note: nil, file: "settings-retry-unchecked-before-\(suffix).png", to: out)
        try picturePress(app)
        try await pictureWindow(app, note: RetryNotice.waiting(.permissionCheck).text.value(language),
                          file: "settings-retry-unchecked-after-\(suffix).png", to: out)
    }

    /// "Retry" with the reader down: the row stays with its note through the restart, before and after the permissions.
    private func pictureRestarted(_ finish: TEWindowFrame.Finish, _ language: SettingsLanguage, _ suffix: String, _ out: URL) async throws {
        let (app, engine) = try await pictureLaunch(finish, language, checksAtOnce: true)
        try await pictureWait(app, "the app is ready") { app.lifecycleState?.reason == .ready }
        try await pictureShow(app)
        await app.composition.store.consume(.connection(.stopped(.crashLimit)))
        try picturePress(app)
        try await pictureWait(app, "the press restarted the reader") {
            app.lifecycleState?.delivery?.sessionID == "retry-picture-2" && app.lifecycleState?.reason == .awaitingRows
        }
        let note = RetryNotice.waiting(.readings).text.value(language)
        try await pictureWindow(app, note: note, file: "settings-retry-restart-before-permissions-\(suffix).png", to: out)
        try await engine.checkPermissions()
        try await pictureWait(app, "the permissions arrive") {
            if case .accepted? = app.lifecycleState?.consentReadiness { return true }
            return false
        }
        try await pictureWindow(app, note: note, file: "settings-retry-restart-after-permissions-\(suffix).png", to: out)
    }

    private func pictureLaunch(_ finish: TEWindowFrame.Finish, _ language: SettingsLanguage,
                        checksAtOnce: Bool) async throws -> (EngineDockMenuApplication, RetryPictureEngine) {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("retry-capture-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile,
                                                          preferredLanguages: [language == .english ? "en-US" : "zh-CN"])
        _ = try await store.update {
            $0.onboarding = .finished()
            $0.language = language
            $0.followsSystemLanguage = false
            $0.te.appearance = finish == .black ? .night : .day
        }
        let rows = try pictureRows(), facts = try pictureFacts()
        var client: RetryPictureEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment,
            makeClient: { _, target in
                let value = RetryPictureEngine(store: target, rows: rows, facts: facts, checksAtOnce: checksAtOnce)
                client = value
                return value
            }, activateSettings: {})
        tearDownOnMain {
            app.settingsHost.suspend()
            await app.stopLifecycle()
            await app.composition.stop()
            app.composition.dock.close()
        }
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, screenLocked: { false })
        return (app, try XCTUnwrap(client))
    }

    /// Codex with no account, its reads failed, and reading it allowed, as the engine sends it
    /// (cli/internal/rows/build.go). Its vendor key is how the app's own line for it is the Codex of the permissions.
    private func pictureRows() throws -> WireRowsSnapshot {
        var root = try pictureSource("WireRowsSnapshot.json")
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        row["name"] = ["en": "Codex", "zh": "Codex"]
        row["vendorKey"] = "openai"
        row["surfaces"] = ["menu", "settings"]
        row["state"] = "failed"
        row["consent"] = "allowed"
        row["reason"] = ["code": "rpc_error", "text": ["en": "rpc_error", "zh": "rpc_error"]]
        row["accounts"] = [[String: Any]]()
        row.removeValue(forKey: "expiresAt"); row.removeValue(forKey: "stateAfterExpiry")
        projection["rows"] = [row]; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func pictureFacts() throws -> WireConsentFacts {
        var root = try pictureSource("WireConsentFacts.json")
        var scope = try XCTUnwrap((root["scopes"] as? [[String: Any]])?.first)
        scope["scope"] = "codex.runtime_usage"; scope["tool"] = "codex"; scope["route"] = "runtime_rpc"
        scope["state"] = "allowed"; scope["detected"] = true; scope["retired"] = false
        scope["defaultCheck"] = true; scope["cleanupPending"] = false
        scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
        root["scopes"] = [scope]
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func pictureSource(_ name: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/" + name).standardizedFileURL
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func pictureShow(_ app: EngineDockMenuApplication) async throws {
        await app.settingsHost.present(paneID: "subscriptions", origin: .userInitiated)
        try await pictureWait(app, "the row is drawn") { self.pictureNodes(app, "subscriptions.row.codex").count == 1 }
    }

    private func picturePress(_ app: EngineDockMenuApplication) throws {
        let button = try XCTUnwrap(pictureNodes(app, "subscriptions.fix.codex").first as? NSButton, "the row's Retry")
        button.performClick(nil)
    }

    /// Every view of the window: the subscription rows have their own card, outside the consent view.
    private func pictureViews(_ app: EngineDockMenuApplication) -> [NSView] {
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        return app.settingsHost.window?.contentView.map(all) ?? []
    }

    private func pictureNodes(_ app: EngineDockMenuApplication, _ id: String) -> [NSView] {
        pictureViews(app).filter { $0.accessibilityIdentifier() == id }
    }

    /// The rows the pane holds now, so that a failed wait says whether a row is missing or drawn twice.
    private func pictureSeen(_ app: EngineDockMenuApplication) -> String {
        let ids = pictureViews(app).map { $0.accessibilityIdentifier() }.filter { $0.hasPrefix("subscriptions.row.") }
        return "\(ids.count) rows drawn: " + ids.joined(separator: ", ")
    }

    private func pictureWait(_ app: EngineDockMenuApplication, _ what: String, _ condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(10))
        while !condition(), clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition(), "\(what); \(pictureSeen(app))")
    }

    /// The whole window at 2x, after checking that the tool has one row and that its words show whole.
    private func pictureWindow(_ app: EngineDockMenuApplication, note: String?, file: String, to out: URL) async throws {
        try await pictureWait(app, "\(file): the note") {
            (self.pictureNodes(app, "subscriptions.notice.codex").first as? NSTextField)?.stringValue == note
        }
        let window = try XCTUnwrap(app.settingsHost.window, file)
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame, "\(file): the new window")
        frame.maximumContentHeight = 4000
        frame.layoutSubtreeIfNeeded()
        if let page = frame.bodyView.subviews.first as? TESettingsPage {
            // A wrapping line's height follows the width the first pass gives it.
            for _ in 0..<2 { page.invalidateRowSizes(); page.layoutSubtreeIfNeeded() }
            frame.setBodyHeight(page.contentHeight, reduceMotion: true)
        }
        try await Task.sleep(for: .milliseconds(100))
        frame.layoutSubtreeIfNeeded(); frame.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        XCTAssertEqual(pictureNodes(app, "subscriptions.row.codex").count, 1, "\(file): one row for the tool")
        if file.hasPrefix("settings-retry-unchecked-") {
            XCTAssertEqual(pictureNodes(app, "subscriptions.fix.codex").count, 1, "\(file): Retry stays on the failed row")
        } else {
            XCTAssertTrue(pictureNodes(app, "subscriptions.status.codex").isEmpty, "\(file): the held press has only its notice")
        }
        for id in ["subscriptions.status.codex", "subscriptions.notice.codex"] {
            for case let field as NSTextField in pictureNodes(app, id) {
                let cell = try XCTUnwrap(field.cell)
                let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: field.bounds.width, height: 10_000))
                XCTAssertLessThanOrEqual(needed.height, field.bounds.height + 1, "\(file): cut off: \(field.stringValue)")
            }
        }
        let chrome = try XCTUnwrap(frame.superview, file)
        let bounds = chrome.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
            pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        chrome.cacheDisplay(in: bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent(file))
    }
}
