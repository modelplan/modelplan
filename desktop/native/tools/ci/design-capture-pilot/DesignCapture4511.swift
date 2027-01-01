// SPDX-License-Identifier: MIT
// Issue #4511: the Subscriptions section for Claude Code when only the Keychain can supply the current sign-in, with
// the permission unset and refused. The app's normal entry opens its own window; the engine's row and permission are
// synthetic, built from the checked-in wire captures, and the row's words are the engine's (cause-words.json).
// Silver and black, en and zh-CN, 2x.
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

private let claudeCode = SettingsConnectionTool.claude.rawValue

private actor ClaudeKeychainPictureEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot, facts: WireConsentFacts
    private var current: EngineDeliveryContext?
    init(store: EngineStore, rows: WireRowsSnapshot, facts: WireConsentFacts) {
        self.store = store; self.rows = rows; self.facts = facts
    }
    func start() async throws -> EngineDeliveryContext {
        let value = EngineDeliveryContext(sessionID: "keychain-picture", floor: .init(storeEpoch: "keychain-picture", generation: 1), revision: 1)
        current = value
        await store.consume(.connection(.ready(value))); await store.consume(.context(value))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: value.sessionID, storeEpoch: value.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: value), invalidRowCount: 0))
        await store.consume(.consentChanged(.init(envelope: try .init(sessionId: value.sessionID, storeEpoch: value.floor.storeEpoch,
            consentGeneration: 1, data: facts), delivery: value)))
        return value
    }
    func stop() async {
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .stopped, previous: current, nextFloor: nil)))
        current = nil
        await store.consume(.connection(.stopped(.requested)))
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("keychain-picture-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("keychain-picture-consent")) }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor final class DesignCapture4511: XCTestCase {
    func testHostedDesignCapture4511ClaudeKeychain() async throws {
        let kept = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]
        let out = URL(fileURLWithPath: kept ?? NSTemporaryDirectory() + "keychain-pictures-" + UUID().uuidString, isDirectory: true)
        if kept == nil { addTeardownBlock { try? FileManager.default.removeItem(at: out) } }
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let application = NSApplication.shared, appearance = application.appearance
        defer { application.appearance = appearance }
        for finish in TEWindowFrame.Finish.allCases {
            application.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for language in [SettingsLanguage.english, .chinese] {
                for variant in ["unset", "denied"] {
                    let suffix = (language == .english ? "en-" : "zh-") + finish.rawValue
                    try await picture(finish, language, choice: variant == "denied" ? "deny" : "unset",
                                      code: "keychain_" + variant,
                                      file: "subscriptions-claude-\(variant)-\(suffix).png", to: out)
                }
            }
        }
    }

    private func picture(_ finish: TEWindowFrame.Finish, _ language: SettingsLanguage, choice: String, code: String,
                         file: String, to out: URL) async throws {
        let words = try XCTUnwrap(CauseWords.of(claudeCode).first { $0.code == code }, code)
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("keychain-capture-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile,
                                                          preferredLanguages: [language == .english ? "en-US" : "zh-CN"])
        _ = try await store.update {
            $0.onboarding = .finished()
            $0.language = language
            $0.followsSystemLanguage = false
            $0.te.appearance = finish == .black ? .night : .day
        }
        let rows = try pictureRows(words), facts = try pictureFacts(choice)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment,
            makeClient: { _, target in ClaudeKeychainPictureEngine(store: target, rows: rows, facts: facts) }, activateSettings: {})
        tearDownOnMain {
            app.settingsHost.suspend()
            await app.stopLifecycle()
            await app.composition.stop()
            app.composition.dock.close()
        }
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, screenLocked: { false })
        let controller = app.scopeConsentEntry.controller
        try await pictureWait("\(file): the row and the permission arrive") { controller.facts != nil && controller.rowsSummary != nil }
        await app.settingsHost.present(paneID: "subscriptions", origin: .userInitiated)
        try await pictureWait("\(file): the row is drawn") { self.nodes(app, "subscriptions.row.claude").count == 1 }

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

        XCTAssertEqual(nodes(app, "subscriptions.row.claude").count, 1, "\(file): one row for the tool")
        let status = try XCTUnwrap(nodes(app, "subscriptions.status.claude").first as? NSTextField, "\(file): the reason line")
        // The line is the engine's cause, or the quota part's own words when the app lists the account.
        let needed = language == .english ? "needs permission" : "需要授权"
        XCTAssertTrue(status.stringValue == words.cause.reason.value(language) || status.stringValue.hasSuffix(needed),
                      "\(file): \(status.stringValue)")
        let cell = try XCTUnwrap(status.cell)
        let fits = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: status.bounds.width, height: 10_000))
        XCTAssertLessThanOrEqual(fits.height, status.bounds.height + 1, "\(file): cut off: \(status.stringValue)")

        let chrome = try XCTUnwrap(frame.superview, file)
        let bounds = chrome.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
            pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        chrome.cacheDisplay(in: bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent(file))
    }

    /// Claude Code with no account, waiting for the Keychain, as the engine sends it (cli/internal/rows/build.go).
    private func pictureRows(_ words: CauseWords.Entry) throws -> WireRowsSnapshot {
        var root = try source("WireRowsSnapshot.json")
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        row["id"] = claudeCode
        row["vendorKey"] = claudeCode
        row["name"] = ["en": "Claude Code", "zh": "Claude Code"]
        row["surfaces"] = ["menu", "settings"]
        row["state"] = "needs_keychain"
        row["consent"] = "implicit"
        row["reason"] = ["code": words.code, "text": ["en": words.text.en, "zh": words.text.zh]]
        row["nextStep"] = ["action": "open_settings_keychain", "text": ["en": words.nextStep.en, "zh": words.nextStep.zh]]
        row["accounts"] = [[String: Any]]()
        row["expiresAt"] = "2099-01-01T00:00:00Z"
        row.removeValue(forKey: "stateAfterExpiry")
        projection["rows"] = [row]; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func pictureFacts(_ choice: String) throws -> WireConsentFacts {
        var root = try source("WireConsentFacts.json")
        var scope = try XCTUnwrap((root["scopes"] as? [[String: Any]])?.first)
        scope["scope"] = "claude.account_usage.saved_login"; scope["tool"] = claudeCode; scope["route"] = "saved_login_api"
        scope["state"] = "unset"; scope["detected"] = true; scope["retired"] = false
        scope["defaultCheck"] = true; scope["cleanupPending"] = false
        scope["keychain"] = choice; scope.removeValue(forKey: "disabledReason")
        root["scopes"] = [scope]
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func source(_ name: String) throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/" + name).standardizedFileURL
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func nodes(_ app: EngineDockMenuApplication, _ id: String) -> [NSView] {
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        return all(app.scopeConsentEntry.view).filter { $0.accessibilityIdentifier() == id }
    }

    private func pictureWait(_ what: String, _ condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(10))
        while !condition(), clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition(), what)
    }
}
