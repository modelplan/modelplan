// SPDX-License-Identifier: MIT
import AppKit
import ScreenCaptureKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Invented engine: the rows of one engine scene and synthetic consent facts. Nothing on this Mac is read.
private actor SettingsSceneEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, facts: WireConsentFacts, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "settings-scene", floor: .init(storeEpoch: "settings-scene", generation: 1), revision: 1)
    init(store: EngineStore, facts: WireConsentFacts, rows: WireRowsSnapshot) {
        self.store = store; self.facts = facts; self.rows = rows
    }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.consentChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: facts), delivery: context)))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("scene-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("scene-facts")) }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        .init(requestID: .string("scene-plugin"))
    }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// Only the provider in this scene can have a saved key. Nothing is read or sent.
@MainActor private final class SceneKeys: ReaderKeyBackend {
    private let provider: ReaderKeyProvider
    private var saved: Bool
    init(provider: ReaderKeyProvider = .deepseek, saved: Bool = false) {
        self.provider = provider
        self.saved = saved
    }
    private var now: ReaderKeyStatus { .init(present: saved, region: nil) }
    private var refusal: ReaderKeyReply { .init(outcome: .failed, status: now) }
    func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus {
        provider == self.provider ? now : .init(present: false, region: nil)
    }
    func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal }
    func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal }
    func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply {
        guard provider == self.provider, saved else { return refusal }
        saved = false
        return .init(outcome: .removed, status: now)
    }
    func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal }
    func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { false }
    func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { false }
    func allowReading(_ provider: ReaderKeyProvider) async -> Bool { false }
}

#if MODELPLAN_SAVED_KEY_PICTURES
/// The key form of one saved-key scene: what the engine says of each provider's saved key. Nothing is read or sent.
@MainActor private final class SavedKeySceneKeys: ReaderKeyBackend {
    private let keys: [String: ReaderKeyStatus]
    init(_ keys: [String: ReaderKeyStatus]) { self.keys = keys }
    private func now(_ provider: ReaderKeyProvider) -> ReaderKeyStatus { keys[provider.rawValue] ?? .init(present: false, region: nil) }
    private func refusal(_ provider: ReaderKeyProvider) -> ReaderKeyReply { .init(outcome: .failed, status: now(provider)) }
    func status(_ provider: ReaderKeyProvider) async -> ReaderKeyStatus { now(provider) }
    func set(_ provider: ReaderKeyProvider, key: String, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal(provider) }
    func test(_ provider: ReaderKeyProvider, key: String?, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal(provider) }
    func remove(_ provider: ReaderKeyProvider) async -> ReaderKeyReply { refusal(provider) }
    func useFound(_ provider: ReaderKeyProvider, region: ReaderKeyRegion?) async -> ReaderKeyReply { refusal(provider) }
    func offersFoundKey(_ provider: ReaderKeyProvider) -> Bool { false }
    func leavesKeyToSignedApp(_ provider: ReaderKeyProvider) -> Bool { false }
    func savedKeyRefused(_ provider: ReaderKeyProvider) -> Bool { now(provider).refused }
    func savedKeyUnusable(_ provider: ReaderKeyProvider) -> Bool { now(provider).unusable }
    func allowReading(_ provider: ReaderKeyProvider) async -> Bool { false }
}
#endif

/// #3151: pictures of the new Settings window, opened as the app opens it: every section, the notifications section in
/// each state of the engine's scenes, silver and black, English and Chinese, Subscriptions once with nine
/// subscriptions, and with the DeepSeek row: its open key field (#3135), its never-detected reading path and its row
/// after Remove (#3404), and the GLM row after its last key is removed (#3975). The window has one width and
/// stays at 640 × 580, so each picture shows the page at its current scroll position.
/// Both editions use the system window. Every account, name and path is invented. Opt-in: the design capture
/// 3151-te-settings-window (design-capture-pilot/DesignCapture3151.swift) sets TESETTINGS_WINDOW_OUTPUT.
@MainActor final class SettingsWindowCaptureTests: XCTestCase {
    private struct NoticeScene { let name, permission: String; let on: Bool }
    private struct Scenes { let now: Date; let rows: WireRowsSnapshot; let tools: [String]; let notices: [NoticeScene] }

    private func press(_ title: String, in frame: NSView) throws {
        let page = try XCTUnwrap((frame as? TEWindowFrame)?.bodyView.subviews.first as? TESettingsPage)
        let button = try XCTUnwrap(page.controls.compactMap { $0 as? NSButton }.first { $0.title == title }, title)
        XCTAssertTrue(button.isEnabled, title)
        button.performClick(nil)
    }

    private func importState(running: Bool) throws -> WireHistoryImportStatus {
        try WireHistoryImportStatus(schemaVersion: 1, phase: running ? .running : .done, days: 30,
            filesDone: running ? 3 : 10, filesTotal: 10, firstRunDone: false,
            importedRows: running ? 0 : 30, coverage: [], sources: [])
    }

    private func captureImportFailures(_ app: EngineDockMenuApplication, scenes: Scenes, suffix: String,
                                       folder: URL) async throws -> [[String: Any]] {
        let model = try XCTUnwrap(app.scopeConsentEntry.historyImport)
        var images: [[String: Any]] = []
        for running in [true, false] {
            model.receive(try importState(running: running))
            let action = running ? "cancel" : "remove"
            let file = "settings-privacy-\(action)-failed-\(suffix)"
            images.append(try await picture(app, pane: "privacy", key: "section-privacy", scenes: scenes, prepare: { frame in
                let button = try XCTUnwrap(self.control("settings.historyImport." + action, in: frame) as? NSButton)
                XCTAssertTrue(button.isEnabled)
                button.performClick(nil)
                try await self.wait("the import action failed") { model.actionFailed }
                if running { model.receive(try self.importState(running: true)) }
                let language = try XCTUnwrap(app.settingsHost.application.editor.snapshot?.preferences.language)
                let expected = HistoryImportText.line(model).value(language)
                frame.layoutSubtreeIfNeeded()
                XCTAssertTrue(self.says(expected, in: frame), expected)
            }, file: file, into: folder))
        }
        model.stop()
        return images
    }

    /// The sections other than notifications, by pane and by the key the window selects.
    private static let sections = [("general", "section-general"), ("appearance", "section-appearance"),
                                   ("dock", "section-widget"), ("subscriptions", "section-subs"),
                                   ("privacy", "section-privacy"), ("diagnostics", "section-diag"), ("about", "section-about")]

    private func schema(_ path: String) throws -> [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("schema/app-cli/" + path))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any], path)
    }

    /// The current or wallet scene's rows in the captured snapshot's envelope, and the notification scenes.
    private func engineScenes(wallet: Bool = false, kept: Bool = false, named: String? = nil) throws -> Scenes {
        let all = try XCTUnwrap(JSONSerialization.jsonObject(with: SurfaceScenes.data()) as? [String: Any])
        let list = try XCTUnwrap(all["scenes"] as? [[String: Any]])
        let name = try named ?? WidgetTableRow.scene(wallet ? "tile-prepaid" : "tile-current-s-m")
        let scene = try XCTUnwrap(list.first { $0["name"] as? String == name }, name)
        var projected = try XCTUnwrap(scene["projection"] as? [String: Any])
        if kept {
            let rows = try XCTUnwrap(projected["rows"] as? [[String: Any]])
            projected["rows"] = try keptWallet(rows, like: list)
        }
        var snapshot = try schema("captures/WireRowsSnapshot.json")
        var projection = try XCTUnwrap(snapshot["projection"] as? [String: Any])
        for key in ["rowsVersion", "rows", "rowsSummary"] { projection[key] = try XCTUnwrap(projected[key], key) }
        snapshot["projection"] = projection
        let tools = try XCTUnwrap(projected["rows"] as? [[String: Any]]).compactMap { $0["id"] as? String }
        let notices = try XCTUnwrap(all["noticeScenes"] as? [[String: Any]]).map {
            try NoticeScene(name: XCTUnwrap($0["name"] as? String), permission: XCTUnwrap($0["permission"] as? String),
                            on: XCTUnwrap($0["on"] as? Bool))
        }
        let stamp = try XCTUnwrap(all["now"] as? String)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: stamp))
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))
        return Scenes(now: now, rows: rows, tools: tools, notices: notices)
    }

    /// Keep the prepaid scene's wallet and use the failed card's retained reading and network failure.
    private func keptWallet(_ rows: [[String: Any]], like scenes: [[String: Any]]) throws -> [[String: Any]] {
        let name = try WidgetTableRow.scene("card-failed-no-action-kept")
        let scene = try XCTUnwrap(scenes.first { $0["name"] as? String == name }, name)
        let projection = try XCTUnwrap(scene["projection"] as? [String: Any])
        let model = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first { $0["state"] as? String == "stale" })
        let reading = try XCTUnwrap((model["accounts"] as? [[String: Any]])?.first)
        var rows = rows
        let index = try XCTUnwrap(rows.firstIndex { $0["id"] as? String == "deepseek" })
        var row = rows[index]
        for key in ["state", "reason", "nextStep", "expiresAt", "stateAfterExpiry"] { row[key] = try XCTUnwrap(model[key], key) }
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        for key in ["valueState", "observedAt", "freshUntil", "lastFailure"] { account[key] = try XCTUnwrap(reading[key], key) }
        var credits = try XCTUnwrap(account["credits"] as? [String: Any])
        credits["observedAt"] = try XCTUnwrap(reading["observedAt"])
        account["credits"] = credits
        account.removeValue(forKey: "quotaDisplay")
        account.removeValue(forKey: "nextChangeAt")
        row["accounts"] = [account]
        rows[index] = row
        return rows
    }

    /// #3313: the longest sentences of the engine's cause list, each on a row of its own with a kept reading, so that the
    /// picture shows whether each is whole and every button stays on its row.
    private func causeScenes() throws -> Scenes {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let list = try Data(contentsOf: root.appendingPathComponent("desktop/tests/shared/cause-words.json"))
        let causes = try XCTUnwrap((JSONSerialization.jsonObject(with: list) as? [String: Any])?["causes"] as? [[String: Any]])
        var snapshot = try schema("captures/WireRowsSnapshot.json")
        var projection = try XCTUnwrap(snapshot["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let kept = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let cases = [("codex", "codex_custom_provider", "needs_action"), ("kiro", "unsupported_client", "needs_action"),
                     ("gemini", "unsupported_client", "needs_action"), ("claude", "keychain_temporarily_unavailable", "failed"),
                     ("cursor", "keychain_denied", "needs_keychain")]
        projection["rows"] = try cases.enumerated().map { index, item -> [String: Any] in
            let (tool, code, state) = item
            let words = try XCTUnwrap(causes.first {
                $0["code"] as? String == code && ($0["tools"] as? [String])?.contains(tool) == true
            }, "\(tool) \(code)")
            let kind = try XCTUnwrap(words["class"]), said = try XCTUnwrap(words["text"]), step = try XCTUnwrap(words["nextStep"])
            var row = template, account = kept
            let ref = String(format: "%016x", index + 1)
            account["subscriptionRef"] = ref; account["accountLocator"] = ref; account["valueState"] = "retained"
            account["observedAt"] = "2026-11-15T23:00:00Z"; account["freshUntil"] = "2026-11-15T23:30:00Z"
            account["lastFailure"] = ["code": code, "at": "2026-11-16T00:00:00Z", "class": kind, "text": said, "nextStep": step]
            for key in ["resetCards", "quotaDisplay"] { account.removeValue(forKey: key) }
            let name = SettingsScopeConsentView.toolName(tool)
            row["id"] = tool; row["vendorKey"] = tool; row["order"] = index + 1; row["state"] = state
            row["name"] = ["en": name.english, "zh": name.chinese]
            row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["reason"] = ["code": code, "class": kind, "text": said]
            for key in ["expiresAt", "stateAfterExpiry", "quotaDisplay", "nextStep"] { row.removeValue(forKey: key) }
            row["accounts"] = [account]
            return row
        }
        projection["resetEvents"] = [[String: Any]](); projection["forecasts"] = [[String: Any]]()
        snapshot["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))
        XCTAssertEqual(rows.projection.invalidRowCount, 0)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-16T01:00:00Z"))
        return Scenes(now: now, rows: rows, tools: cases.map(\.0), notices: [])
    }

    /// The key provider has an allowed scope while listed and an undetected, undecided one after removal.
    private func facts(tools: [String], keyProvider: ReaderKeyProvider? = nil, keyRead: Bool = false,
                       signIn: Bool = false) throws -> WireConsentFacts {
        var object = try schema("captures/WireConsentFacts.json")
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        var scopes = tools.map { tool -> [String: Any] in
            var scope = base
            scope["scope"] = tool + ".local_history"; scope["tool"] = tool; scope["route"] = "local_log"
            if keyRead || tool == keyProvider?.rawValue || tool == ReaderKeyProvider.deepseek.rawValue {
                scope["scope"] = tool + ".account_usage.api_key"; scope["route"] = "api_key_api"
            }
            if signIn { scope["scope"] = tool + ".account_usage.saved_login"; scope["route"] = "saved_login_api" }
            scope["state"] = "allowed"; scope["detected"] = true; scope["retired"] = false
            scope["defaultCheck"] = true; scope["cleanupPending"] = false
            scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            return scope
        }
        if let keyProvider, !tools.contains(keyProvider.rawValue) {
            var scope = base
            scope["scope"] = keyProvider.rawValue + ".account_usage.api_key"
            scope["tool"] = keyProvider.rawValue; scope["route"] = "api_key_api"
            scope["retired"] = false; scope["cleanupPending"] = false
            scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            scope["state"] = "unset"; scope["detected"] = false; scope["defaultCheck"] = false
            scopes.append(scope)
        }
        object["scopes"] = scopes
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func wait(_ what: String, _ condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(5))
        while !condition(), clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition(), what)
    }

    /// The app on an invented profile, as its own launch builds it.
    private func launch(_ scenes: Scenes, finish: TEWindowFrame.Finish, english: Bool,
                        keyProvider: ReaderKeyProvider? = nil, keyRead: Bool = false,
                        signIn: Bool = false, engineFacts: WireConsentFacts? = nil) async throws -> EngineDockMenuApplication {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("settings-capture-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile,
                                                          preferredLanguages: [english ? "en-US" : "zh-CN"])
        _ = try await store.update {
            $0.onboarding = .finished()
            $0.language = english ? .english : .chinese
            $0.followsSystemLanguage = false
            $0.te.appearance = finish == .black ? .night : .day
            $0.motion = .on
            $0.notifications.optedIn = true
        }
        let consent = try engineFacts ?? facts(tools: scenes.tools, keyProvider: keyProvider, keyRead: keyRead, signIn: signIn)
        let rows = scenes.rows, now = scenes.now
        let app = EngineRowsEntry.make(configuration: .init(
                executableURL: URL(fileURLWithPath: "/Applications/ModelPlan.app/Contents/Helpers/modelplan"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            // The accent host is an app bundle. Keep the synthetic engine on the test bundle so prepare()
            // does not install the packaged app's login, notification, shortcut or update services.
            settingsStore: store, createsNativePanels: false, bundleURL: Bundle(for: Self.self).bundleURL,
            dockEnvironment: normalEntryTestEnvironment,
            deadlineNow: { now }, makeClient: { _, target in SettingsSceneEngine(store: target, facts: consent, rows: rows) },
            activateSettings: {})
        app.settingsHost.aboutReader = { [] }
        tearDownOnMain {
            app.settingsHost.suspend()
            await app.composition.stop()
            app.composition.dock.close()
        }
        await app.prepare(); await app.composition.start()
        try await wait("the invented consent facts arrive") { app.scopeConsentEntry.controller.facts != nil }
        return app
    }

    /// Nine invented subscriptions for the long list, two of them for the same tool.
    private func nine(_ scenes: Scenes) -> [SettingsSubscription] {
        let tools = scenes.tools
        return (0..<9).map { index in
            let tool = tools[index % tools.count]
            let english = "Invented plan \(index + 1)", chinese = "示例订阅 \(index + 1)"
            return SettingsSubscription(id: tool + "#invented\(index + 1)", name: .init(english, chinese),
                                        source: .fresh, tool: tool, observedAt: scenes.now)
        }
    }

    /// The facts a test build lacks (version, helper path) and, when the app has published none, the scene's tools.
    private func invent(_ app: EngineDockMenuApplication, _ scenes: Scenes, permission: String? = nil,
                        nineSubscriptions: Bool = false, namesTools: Bool = true) async throws {
        let editor = app.settingsHost.application.editor
        var context = editor.context
        context.about = SettingsAbout(appVersion: "1.0.0-beta.6", cliVersion: "0.5.31", cliState: .ready)
        context.about.buildNumber = "214"
        context.about.cliExecutablePath = "/Applications/ModelPlan.app/Contents/Helpers/modelplan"
        if nineSubscriptions {
            context.subscriptions = nine(scenes)
        } else if namesTools, context.subscriptions.isEmpty {
            context.subscriptions = scenes.tools.map {
                let name = SettingsScopeConsentView.toolName($0)
                return SettingsSubscription(id: $0, name: name, source: .fresh, tool: $0, observedAt: scenes.now)
            }
        }
        if let permission {
            context.notificationAuthorization = try XCTUnwrap(NotificationAuthorization(rawValue: permission), permission)
            context.notificationServiceObserved = true
            context.unavailableControls.removeValue(forKey: .notificationConsent)
            context.observeNotificationDelivery(true)
        }
        editor.update(context: context)
        await editor.reload()
    }

    private func control(_ id: String, in view: NSView) -> NSView? {
        if view.accessibilityIdentifier() == id { return view }
        for child in view.subviews { if let found = control(id, in: child) { return found } }
        return nil
    }

    // AppKit supplies both colours at draw time. Resolve them in the actual window's appearance,
    // composite translucent ink over the window, then linearize the sRGB channels for WCAG contrast.
    private func contrast(_ label: NSTextField, file: String) throws -> Double {
        let window = try XCTUnwrap(label.window)
        var colors: (NSColor, NSColor)?
        label.effectiveAppearance.performAsCurrentDrawingAppearance {
            if let ink = label.textColor?.usingColorSpace(.sRGB),
               let paper = window.backgroundColor.usingColorSpace(.sRGB) {
                colors = (ink, paper)
            }
        }
        let (ink, paper) = try XCTUnwrap(colors, file)
        func channel(_ value: CGFloat) -> Double {
            let c = Double(value)
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        func luminance(_ color: NSColor, alpha: CGFloat) -> Double {
            func blend(_ value: CGFloat, _ background: CGFloat) -> Double {
                channel(alpha * value + (1 - alpha) * background)
            }
            return 0.2126 * blend(color.redComponent, paper.redComponent)
                + 0.7152 * blend(color.greenComponent, paper.greenComponent)
                + 0.0722 * blend(color.blueComponent, paper.blueComponent)
        }
        let foreground = luminance(ink, alpha: ink.alphaComponent)
        let background = luminance(paper, alpha: 1)
        let ratio = (max(foreground, background) + 0.05) / (min(foreground, background) + 0.05)
        print("\(file): \(ratio):1")
        XCTAssertGreaterThanOrEqual(ratio, 4.5, file)
        return ratio
    }

    private func credits(in view: NSView) -> NSTextField? {
        if view is TEWindowFooter { return view.subviews.first as? NSTextField }
        for child in view.subviews { if let field = credits(in: child) { return field } }
        return nil
    }

    private func captureRefusedSaves(_ scenes: Scenes, finish: TEWindowFrame.Finish, english: Bool,
                                     suffix: String, folder: URL) async throws -> [[String: Any]] {
        var images: [[String: Any]] = []
        for subscriptions in [true, false] {
            // Each launch owns a disposable profile. Move its settings file aside only once the page is open.
            let app = try await launch(scenes, finish: finish, english: english)
            defer { app.settingsHost.suspend() }
            let editor = app.settingsHost.application.editor
            let key = subscriptions ? "section-subs" : "section-notify"
            let file = "settings-\(subscriptions ? "subs" : "notify")-save-failed-\(suffix)"
            images.append(try await picture(app, pane: subscriptions ? "subscriptions" : "notifications",
                key: key, scenes: scenes, permission: subscriptions ? nil : "authorized",
                nineSubscriptions: subscriptions, prepare: { view in
                    let frame = try XCTUnwrap(view as? TEWindowFrame)
                    let status = await editor.store.foundationStatus()
                    let path = try XCTUnwrap(status?.path)
                    try FileManager.default.moveItem(at: path, to: path.appendingPathExtension("saved"))
                    if subscriptions {
                        let id = try XCTUnwrap(self.nine(scenes).last?.id)
                        let toggleID = "subscriptions.visible." + id
                        let toggle = try XCTUnwrap(self.control(toggleID, in: frame) as? NSSwitch)
                        toggle.scrollToVisible(toggle.bounds)
                        XCTAssertTrue(toggle.sendAction(toggle.action, to: toggle.target))
                        try await self.wait("the last row's saved visibility") {
                            frame.statusText != nil && (self.control(toggleID, in: frame) as? NSSwitch)?.state == .on
                        }
                    } else {
                        let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
                        let switcher = try XCTUnwrap(page.controls.compactMap { $0 as? NSSwitch }.first)
                        XCTAssertEqual(switcher.state, .on)
                        switcher.state = .off
                        XCTAssertTrue(switcher.sendAction(switcher.action, to: switcher.target))
                        try await self.wait("the saved notification opt-in") {
                            frame.statusText != nil && switcher.state == .on
                        }
                    }
                    let expected = english ? "Could not save this change. The saved settings are retained."
                        : "无法保存此次更改，已保留原设置。"
                    XCTAssertEqual(frame.statusText, expected)
                }, file: file, into: folder))
        }
        return images
    }

    /// Presses Add, which opens the supported tools, and then opens the DeepSeek key field.
    private func openDeepSeekKey(_ frame: NSView) async throws {
        for id in ["subscriptions.connect", "subscriptions.fix.deepseek"] {
            try await wait(id) { control(id, in: frame) != nil }
            try XCTUnwrap(control(id, in: frame) as? NSButton, id).performClick(nil)
            frame.layoutSubtreeIfNeeded()
        }
        try await wait("the DeepSeek key field is open") { control("readerkey.deepseek.field", in: frame) != nil }
        // The entry asks for the saved key's state after it is drawn.
        try await Task.sleep(for: .milliseconds(200))
    }

    /// Drive the secure field through Test and Save, then wait for the refused replacement on the same row.
    private func refuseReplacement(_ frame: NSView, english: Bool) async throws {
        try await wait("the saved key is shown") {
            (control("readerkey.deepseek.remove", in: frame) as? NSButton)?.isEnabled == true
        }
        let field = try XCTUnwrap(control("readerkey.deepseek.field", in: frame) as? NSSecureTextField)
        field.stringValue = "synthetic"
        field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
        let save = try XCTUnwrap(control("readerkey.deepseek.save", in: frame) as? NSButton)
        XCTAssertTrue(save.isEnabled)
        save.performClick(nil)
        let message = english ? "The new key was not saved. The earlier key is unchanged." : "新密钥未保存，原密钥未改动。"
        try await wait("the refused paste leaves the saved key in place") {
            let result = control("readerkey.deepseek.result", in: frame) as? NSTextField
            let remove = control("readerkey.deepseek.remove", in: frame) as? NSButton
            return result?.stringValue == message && remove?.isEnabled == true && field.isEnabled
        }
        XCTAssertEqual(field.stringValue, "synthetic")
        XCTAssertEqual(field.placeholderString, english ? "Paste a new key to replace it" : "粘贴新密钥可替换")
        XCTAssertTrue((control("readerkey.deepseek.usefound", in: frame) as? NSButton)?.isHidden == true)
    }

    /// Measure the same layout that was drawn. The verifier decides after all four PNGs
    /// exist, so a geometry failure still produces a partial artifact for inspection.
    private func entryGeometry(_ frame: NSView, tool: String, label: String) -> [String] {
        // An added subscription's row is named by its own id, not by its tool, so look for the row around the entry.
        var around = control("readerkey." + tool, in: frame)
        while let view = around, !view.accessibilityIdentifier().hasPrefix("subscriptions.row.") { around = view.superview }
        guard let row = around, let entry = control("readerkey." + tool, in: row),
              let result = control("readerkey.\(tool).\(label)", in: entry) as? NSTextField, !result.isHidden,
              let cell = result.cell else {
            return ["Missing row, entry or \(label) in frame \(frame.bounds)"]
        }
        let entryBox = entry.convert(entry.bounds, to: row)
        let box = result.convert(result.bounds, to: row)
        let visible = result.convert(result.visibleRect, to: row)
        let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: box.width, height: 10_000))
        let measured = "row \(row.bounds), entry \(entryBox), \(label) \(box), visible \(visible), needed \(needed), "
            + "preferred width \(result.preferredMaxLayoutWidth), insets \(result.alignmentRectInsets)"
        var errors: [String] = []
        if box.width <= 0 || abs(result.preferredMaxLayoutWidth - box.width) > 0.5 {
            errors.append("Wrapping width: \(measured)")
        }
        if !row.bounds.insetBy(dx: -1, dy: -1).contains(box) {
            errors.append("Outside row: \(measured)")
        }
        if !visible.insetBy(dx: -1, dy: -1).contains(box) {
            errors.append("Clipped by ancestor: \(measured)")
        }
        if box.height + 0.5 < needed.height {
            errors.append("Text height: \(measured)")
        }
        return errors
    }

    /// Presses Add, which opens the supported tools, and then removes the saved DeepSeek key.
    private func removeDeepSeekKey(_ frame: NSView) async throws {
        for id in ["subscriptions.connect", "readerkey.deepseek.remove"] {
            try await wait(id) { (control(id, in: frame) as? NSButton)?.isEnabled == true }
            try XCTUnwrap(control(id, in: frame) as? NSButton, id).performClick(nil)
            frame.layoutSubtreeIfNeeded()
        }
        try await wait("Remove says what it did") {
            let said = (control("readerkey.deepseek.result", in: frame) as? NSTextField)?.stringValue
            return said == "Key removed." || said == "密钥已移除。"
        }
    }

    /// The normal scene includes GLM. After Remove, deliver the synthetic facts and subscriptions without its last key.
    private func removeGLMKey(_ frame: NSView, app: EngineDockMenuApplication, scenes: Scenes) async throws {
        let provider = ReaderKeyProvider.zai
        let tool = provider.rawValue
        let entryID = "readerkey." + tool
        let editor = app.settingsHost.application.editor
        let removeID = entryID + ".remove"
        // A saved key on an added subscription is inside its row details.
        if control(removeID, in: frame) == nil {
            let subscription = try XCTUnwrap(editor.context.subscriptions.first { $0.tool == tool })
            let detailsID = "subscriptions.details." + subscription.id
            try XCTUnwrap(control(detailsID, in: frame) as? NSButton, detailsID).performClick(nil)
            frame.layoutSubtreeIfNeeded()
        }
        try await wait(removeID) { (control(removeID, in: frame) as? NSButton)?.isEnabled == true }
        try XCTUnwrap(control(removeID, in: frame) as? NSButton).performClick(nil)
        let expected = ReaderKeyOutcome.removed.message.value(app.settingsHost.application.editor.snapshot?.preferences.language ?? .fallback)
        try await wait("GLM reports removal") {
            (control(entryID + ".result", in: frame) as? NSTextField)?.stringValue == expected
        }

        let facts = try facts(tools: scenes.tools.filter { $0 != tool }, keyProvider: provider)
        app.scopeConsentEntry.controller.receiveAcceptedFacts(facts)
        var context = editor.context
        context.subscriptions.removeAll { $0.tool == tool }
        editor.update(context: context)
        try await wait("the supported list opens on GLM with the note and no field") {
            guard let row = control("subscriptions.row." + tool, in: frame),
                  let note = control(entryID + ".result", in: row) as? NSTextField else { return false }
            return control("subscriptions.notInstalled.toggle", in: frame) != nil
                && control(entryID + ".field", in: row) == nil && note.stringValue == expected
        }
    }

    /// Where the page lies when it does not fill its window from the lower left corner; nil when it is in place.
    private static func displacement(of frame: TEWindowFrame, in window: NSWindow) -> String? {
        let room = window.contentRect(forFrameRect: window.frame).size
        guard abs(frame.frame.minX) > 0.5 || abs(frame.frame.minY) > 0.5 || abs(frame.frame.height - room.height) > 0.5 else { return nil }
        return "the page lies at \(frame.frame) in a window with room for \(room)"
    }

    /// A page that finds its height inside a layout pass grows the window there, and AppKit then adds that growth to the
    /// page once more. `TEWindowFrame` puts this right in the next turn of the main queue. So each layout here is followed
    /// by such a turn, until three rounds in a row leave the page in place and change nothing. Nothing is moved here: a
    /// page that the app leaves out of place stays there, and the caller's check stops on it.
    private static func settle(_ frame: TEWindowFrame, in window: NSWindow) async throws {
        var steady = 0
        for _ in 0..<100 where steady < 3 {
            let before = (frame.frame, window.frame)
            frame.layoutSubtreeIfNeeded()
            window.displayIfNeeded()
            try await Task.sleep(for: .milliseconds(10))
            let unchanged = before == (frame.frame, window.frame)
            steady = unchanged && displacement(of: frame, in: window) == nil ? steady + 1 : 0
        }
    }

    /// Opens a section through the app's own entry and writes the whole window, title bar included, at 2x.
    private func picture(_ app: EngineDockMenuApplication, pane: String, key: String, scenes: Scenes,
                         permission: String? = nil, nineSubscriptions: Bool = false, namesTools: Bool = true,
                         prepare: (@MainActor (NSView) async throws -> Void)? = nil, file: String, into folder: URL) async throws -> [String: Any] {
        if pane == "about" {
            let version = file.hasPrefix("settings-about-older-cli-") ? "0.5.30" : "0.5.31"
            let source = file.hasPrefix("settings-about-older-cli-folder-") ? "/Library/Application Support/ModelPlan/bin" : nil
            app.settingsHost.aboutReader = { [.init(output: "modelplan " + version, folder: source)] }
        }
        await app.settingsHost.present(paneID: pane, origin: .userInitiated)
        try await invent(app, scenes, permission: permission, nineSubscriptions: nineSubscriptions, namesTools: namesTools)
        return try await Self.captureWindow(app, key: key, prepare: prepare, file: file, into: folder)
    }

    /// Draw the open window using its current editor state, including the system title bar.
    static func captureWindow(_ app: EngineDockMenuApplication, key: String,
                              prepare: (@MainActor (NSView) async throws -> Void)? = nil,
                              notice: NSTextField? = nil,
                              file: String, into folder: URL) async throws -> [String: Any] {
        let window = try XCTUnwrap(app.settingsHost.window, file)
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame, "\(file): the new window")
        XCTAssertEqual(frame.selectedSection, key, file)
        XCTAssertNil(window.appearance, file)
        XCTAssertEqual(window.frame.size, NSSize(width: 640, height: 580), file)
        XCTAssertFalse(window.styleMask.contains(.fullSizeContentView), file)
        // A page that measures itself in the background (the privacy cache) resizes the window once it has the number.
        try await Task.sleep(for: .milliseconds(500))
        try await prepare?(frame)
        // The whole page in one picture, whatever the size of the display that draws it.
        frame.layoutSubtreeIfNeeded()
        if let page = frame.bodyView.subviews.first as? TESettingsPage {
            // The hosted stack has now laid out the wrapping label at the column width.
            if notice != nil {
                page.invalidateRowSizes()
                page.layoutSubtreeIfNeeded()
            }
            frame.setBodyHeight(page.contentHeight, reduceMotion: true)
        }
        try await Task.sleep(for: .milliseconds(100))
        try await settle(frame, in: window)
        // A picture of a displaced page is not blank when its lower rows are still in sight, so its place is checked too.
        XCTAssertNil(displacement(of: frame, in: window), file)
        let sidebar = try XCTUnwrap(frame.navigationTable?.superview, file)
        let detail = try XCTUnwrap(frame.bodyView.enclosingScrollView?.superview, file)
        XCTAssertEqual(sidebar.frame.minX, 0, file)
        XCTAssertEqual(sidebar.frame.width, 163, file)
        XCTAssertEqual(detail.frame.minX, 164, file)
        XCTAssertEqual(detail.frame.width, 476, file)
        let chrome = try XCTUnwrap(frame.superview, file)
        let bounds = chrome.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
            pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        chrome.cacheDisplay(in: bounds, to: bitmap)
        XCTAssertNil(displacement(of: frame, in: window), "\(file): moved while it was drawn")
        // A tall page is mostly background: all of 81 points missed a fully drawn one. Look every 8 pixels instead,
        // over the same middle part, which leaves the title bar out.
        let columns = stride(from: bitmap.pixelsWide / 10, through: bitmap.pixelsWide * 9 / 10, by: 8)
        let samples: [NSColor] = stride(from: bitmap.pixelsHigh / 10, through: bitmap.pixelsHigh * 9 / 10, by: 8)
            .flatMap { y in columns.compactMap { x in bitmap.colorAt(x: x, y: y) } }
        XCTAssertTrue(samples.contains { $0 != samples.first }, "\(file) is blank")
        if let notice {
            try checkNotice(notice, in: chrome, bitmap: bitmap, file: file)
        }
        if file.hasPrefix("settings-about-older-cli-") {
            let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage, file)
            let command = try XCTUnwrap(page.subviews.compactMap { $0 as? TEWindowValueText }.last, file)
            let field = try XCTUnwrap(command.subviews.first as? NSTextField, file)
            XCTAssertTrue(field.isSelectable, file)
            XCTAssertFalse(field.isEditable, file)
            XCTAssertEqual(field.stringValue, command.text, file)
            XCTAssertEqual(field.lineBreakMode, .byCharWrapping, file)
            try checkNotice(field, in: chrome, bitmap: bitmap, file: file)
        }
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: folder.appendingPathComponent(file))
        return ["file": file, "section": key, "windowSizePoints": ["width": Double(bounds.width), "height": Double(bounds.height)]]
    }

    private static func checkNotice(_ field: NSTextField, in chrome: NSView, bitmap: NSBitmapImageRep,
                                    file: String) throws {
        XCTAssertFalse(field.isHiddenOrHasHiddenAncestor, file)
        XCTAssertFalse(field.stringValue.isEmpty, file)
        let visible = field.visibleRect
        XCTAssertFalse(visible.isEmpty, file)
        let cell = try XCTUnwrap(field.cell, file)
        let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: field.bounds.width, height: 10_000))
        XCTAssertGreaterThanOrEqual(visible.height + 1, needed.height, "\(file): clipped notice")
        XCTAssertGreaterThanOrEqual(visible.width + 1, field.bounds.width, "\(file): clipped notice")

        // Bitmap rows start at the top. Stay inside the field so a rule at its edge cannot count as text.
        let box = chrome.convert(visible, from: field).intersection(chrome.bounds).insetBy(dx: 0.5, dy: 0.5)
        guard box.width >= 1, box.height >= 1 else {
            XCTFail("\(file): notice outside the bitmap")
            return
        }
        let top = chrome.isFlipped ? box.minY - chrome.bounds.minY : chrome.bounds.maxY - box.maxY
        let left = box.minX - chrome.bounds.minX
        let x = Int(ceil(left * 2))..<Int(floor((left + box.width) * 2))
        let y = Int(ceil(top * 2))..<Int(floor((top + box.height) * 2))
        var darkest: CGFloat = 1
        var lightest: CGFloat = 0
        for row in y {
            for column in x {
                guard let pixel = bitmap.colorAt(x: column, y: row) else { continue }
                let brightness = (pixel.redComponent + pixel.greenComponent + pixel.blueComponent) / 3
                darkest = min(darkest, brightness)
                lightest = max(lightest, brightness)
            }
        }
        XCTAssertGreaterThan(lightest - darkest, 0.2, "\(file): no ink inside the visible notice")
    }

    func drawRefusedReplacement(into folder: URL, makeBackend: @escaping @MainActor () async -> any ReaderKeyBackend) async throws {
        let application = NSApplication.shared
        let appearance = application.appearance
        defer { application.appearance = appearance }
        let scenes = try engineScenes()
        var images = [[String: Any]]()
        for finish in TEWindowFrame.Finish.allCases {
            application.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for english in [true, false] {
                let app = try await launch(scenes, finish: finish, english: english, keyProvider: .deepseek)
                defer { app.settingsHost.suspend() }
                // Open the editor with the saved key before driving the refused paste.
                app.scopeConsentEntry.readerKeys = SceneKeys()
                let file = "settings-reader-key-refused-\(finish.rawValue)-\(english ? "en-US" : "zh-CN").png"
                var image = try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes,
                    prepare: { frame in
                        try await self.openDeepSeekKey(frame)
                        app.scopeConsentEntry.readerKeys = await makeBackend()
                        try await self.refuseReplacement(frame, english: english)
                    }, file: file, into: folder)
                let frame = try XCTUnwrap(app.settingsHost.window?.contentView, file)
                image["geometryErrors"] = entryGeometry(frame, tool: "deepseek", label: "result")
                images.append(image)
            }
        }
        let manifest = try JSONSerialization.data(withJSONObject: ["captures": images], options: [.prettyPrinted, .sortedKeys])
        try manifest.write(to: folder.appendingPathComponent("manifest.json"))
    }

    /// The app over GLM's own row, with its key scope allowed and the given backend.
    func launchWithGLMKeys(_ rows: WireRowsSnapshot, dark: Bool, english: Bool, readerKeys: any ReaderKeyBackend) async throws -> EngineDockMenuApplication {
        let scenes = Scenes(now: Date(), rows: rows, tools: [ReaderKeyProvider.zai.rawValue], notices: [])
        let app = try await launch(scenes, finish: dark ? .black : .silver, english: english, keyProvider: .zai)
        app.scopeConsentEntry.readerKeys = readerKeys
        return app
    }
    /// #4269: press Save on the first paste and wait for the standing line and both actions.
    func drawLostFirstSave(_ rows: WireRowsSnapshot, into folder: URL, dark: Bool, locale: String,
                           backend: any ReaderKeyBackend) async throws -> [String: Any] {
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let finish: TEWindowFrame.Finish = dark ? .black : .silver
        let scenes = Scenes(now: Date(), rows: rows, tools: ["zai"], notices: [])
        let app = try await launchWithGLMKeys(rows, dark: dark, english: language == .english, readerKeys: backend)
        defer { app.settingsHost.suspend() }
        let file = "entry-found-after-save-\(finish.rawValue)-\(locale).png"
        let image = try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, prepare: { frame in
            let add = "subscriptions.fix.zai"
            try await self.wait(add) { (self.control(add, in: frame) as? NSButton)?.isEnabled == true }
            try XCTUnwrap(self.control(add, in: frame) as? NSButton).performClick(nil)
            frame.layoutSubtreeIfNeeded()
            let id = "readerkey.zai."
            try await self.wait("the GLM key field") { self.control(id + "field", in: frame) != nil }
            let field = try XCTUnwrap(self.control(id + "field", in: frame) as? NSSecureTextField)
            field.stringValue = "synthetic"
            field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
            let save = try XCTUnwrap(self.control(id + "save", in: frame) as? NSButton)
            XCTAssertTrue(save.isEnabled)
            save.performClick(nil)
            try await self.wait("the key left by the first Save") {
                let line = self.control(id + "keychain", in: frame) as? NSTextField
                let use = self.control(id + "usefound", in: frame) as? NSButton
                let remove = self.control(id + "remove", in: frame) as? NSButton
                return line?.stringValue == ReaderKeyStatus.foundLine.value(language)
                    && use?.isHidden == false && use?.isEnabled == true && remove?.isEnabled == true
            }
            XCTAssertEqual((self.control(id + "field", in: frame) as? NSSecureTextField)?.stringValue, "synthetic")
            XCTAssertTrue(self.control(id + "result", in: frame)?.isHidden ?? true)
        }, file: file, into: folder)
        let frame = try XCTUnwrap(app.settingsHost.window?.contentView, file)
        var errors = entryGeometry(frame, tool: "zai", label: "keychain")
        let line = try XCTUnwrap(control("readerkey.zai.keychain", in: frame) as? NSTextField)
        let picker = try XCTUnwrap(control("readerkey.zai.region", in: frame) as? NSPopUpButton)
        let text = line.attributedStringValue.boundingRect(with: NSSize(width: line.bounds.width, height: 10_000),
                                                          options: [.usesLineFragmentOrigin, .usesFontLeading])
        if text.height > line.bounds.height + 0.5 { errors.append("Found key text \(text) exceeds \(line.bounds)") }
        if line.convert(line.bounds, to: frame).intersects(picker.convert(picker.bounds, to: frame)) {
            errors.append("Found key text overlaps the site picker")
        }
        XCTAssertEqual(errors, [], file)
        return image
    }

    /// Capture the actual Remove and Test buttons, reopening Settings with a new vault in between.
    func drawRemovalStopped(_ rows: WireRowsSnapshot, into folder: URL, dark: Bool, locale: String,
                            before: any ReaderKeyBackend, reopened: any ReaderKeyBackend, unsigned: any ReaderKeyBackend,
                            lost: WireRowsSnapshot, kept: WireRowsSnapshot, signed: WireRowsSnapshot) async throws -> [[String: Any]] {
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let suffix = "\(dark ? "black" : "silver")-\(locale).png"
        var images = [[String: Any]]()
        let states: [(String, any ReaderKeyBackend, WireRowsSnapshot)] = [
            ("entry-removal-stopped", before, rows), ("entry-reopened", reopened, lost),
            ("settings-removal-stopped", reopened, lost), ("settings-removal-stopped-kept", reopened, kept),
            ("entry-kept-by-signed-app", unsigned, signed)
        ]
        for (name, backend, rows) in states {
            let scenes = Scenes(now: Date(), rows: rows, tools: [ReaderKeyProvider.zai.rawValue], notices: [])
            let app = try await launchWithGLMKeys(rows, dark: dark, english: language == .english, readerKeys: backend)
            defer { app.settingsHost.suspend() }
            let first = backend === before
            let image = try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, prepare: { frame in
                let subscription = try XCTUnwrap(app.settingsHost.application.editor.context.subscriptions.first { $0.tool == ReaderKeyProvider.zai.rawValue })
                let details = "subscriptions.details." + subscription.id
                if self.control("readerkey.zai.field", in: frame) == nil {
                    try await self.wait(details) { (self.control(details, in: frame) as? NSButton)?.isEnabled == true }
                    try XCTUnwrap(self.control(details, in: frame) as? NSButton).performClick(nil)
                }
                @MainActor func line() -> String? { (self.control("readerkey.zai.keychain", in: frame) as? NSTextField)?.stringValue }
                if first {
                    try await self.wait("the unconfirmed pair") { line() == ReaderKeyStatus.unconfirmedLine.value(language) }
                    try XCTUnwrap(self.control("readerkey.zai.remove", in: frame) as? NSButton).performClick(nil)
                }
                if backend === unsigned {
                    try await self.wait("the signed app keeps the key") { line() == ReaderKeyStatus.keptBySignedAppLine.value(language) }
                    return
                }
                try await self.wait("the stopped removal") {
                    let row = self.control("subscriptions.status." + subscription.id, in: frame) as? NSTextField
                    // GLM keeps the step on its fix button. Where the field replaces that
                    // button, the status itself carries the step.
                    let fix = self.control("subscriptions.fix." + subscription.id, in: frame) as? NSButton
                    let step = ReaderKeyStatus.removalStep.value(language)
                    let showsStep = row?.stringValue.contains(step) == true
                        || (fix?.title == step && fix?.isHiddenOrHasHiddenAncestor == false)
                    return line() == ReaderKeyStatus.removalStoppedLine.value(language)
                        && row?.stringValue.contains(ReaderKeyStatus.removalCause.reason.value(language)) == true
                        && showsStep
                }
                XCTAssertFalse(self.says(ReaderKeyStatus.unconfirmedReason.value(language), in: frame))
                XCTAssertFalse(self.says(language == .english ? "Keychain access needed" : "需要钥匙串访问权限", in: frame))
                if first {
                    let result = self.control("readerkey.zai.result", in: frame) as? NSTextField
                    XCTAssertEqual(result?.stringValue, ReaderKeyOutcome.oneKeyRemoved.message.value(language))
                }
            }, file: "\(name)-\(suffix)", into: folder)
            images.append(image)
            let frame = try XCTUnwrap(app.settingsHost.window?.contentView)
            XCTAssertEqual(entryGeometry(frame, tool: ReaderKeyProvider.zai.rawValue, label: "keychain"), [])
            if name != "entry-reopened" { continue }
            let tested = try await Self.captureWindow(app, key: "section-subs", prepare: { frame in
                let button = try XCTUnwrap(self.control("readerkey.zai.test", in: frame) as? NSButton)
                XCTAssertTrue(button.isEnabled)
                button.performClick(nil)
                try await self.wait("Test explains the stopped removal") {
                    (self.control("readerkey.zai.result", in: frame) as? NSTextField)?.stringValue == ReaderKeyStatus.removalStoppedLine.value(language)
                }
            }, file: "entry-test-removal-stopped-\(suffix)", into: folder)
            images.append(tested)
            let refused = try await Self.captureWindow(app, key: "section-subs", prepare: { frame in
                let button = try XCTUnwrap(self.control("readerkey.zai.remove", in: frame) as? NSButton)
                XCTAssertTrue(button.isEnabled)
                button.performClick(nil)
                try await self.wait("the refused removal result") {
                    let result = self.control("readerkey.zai.result", in: frame) as? NSTextField
                    return result?.isHidden == false && result?.stringValue == ReaderKeyOutcome.removeRefused.message.value(language)
                }
                XCTAssertEqual((self.control("readerkey.zai.keychain", in: frame) as? NSTextField)?.stringValue,
                               ReaderKeyStatus.removalStoppedLine.value(language))
            }, file: "entry-remove-refused-\(suffix)", into: folder)
            images.append(refused)
        }
        return images
    }

    /// #4292: the GLM row while a save is unconfirmed, then its open key entry, the entry after a press of Test with an
    /// empty field and with a typed key, and after a refused paste. The caller supplies the rows and the keys.
    /// With `losesReply` the backend holds one saved key, and the Save pressed here is the one that is never answered.
    func drawUnconfirmedSave(_ rows: WireRowsSnapshot, into folder: URL, dark: Bool, locale: String, losesReply: Bool = false,
                             makeBackend: @MainActor () async -> any ReaderKeyBackend) async throws -> [[String: Any]] {
        let english = locale == "en-US", tool = ReaderKeyProvider.zai.rawValue, id = "readerkey." + tool
        let finish: TEWindowFrame.Finish = dark ? .black : .silver
        let language: SettingsLanguage = english ? .english : .chinese
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let scenes = Scenes(now: Date(), rows: rows, tools: [tool], notices: [])
        let app = try await launchWithGLMKeys(rows, dark: dark, english: english, readerKeys: await makeBackend())
        defer { app.settingsHost.suspend() }

        func text(_ label: String, _ frame: NSView) -> NSTextField? { control("\(id).\(label)", in: frame) as? NSTextField }
        func openRow(_ frame: NSView) async throws {
            if control(id + ".field", in: frame) == nil {
                let subscription = try XCTUnwrap(app.settingsHost.application.editor.context.subscriptions.first { $0.tool == tool })
                let details = "subscriptions.details." + subscription.id
                try await wait(details) { (control(details, in: frame) as? NSButton)?.isEnabled == true }
                try XCTUnwrap(control(details, in: frame) as? NSButton, details).performClick(nil)
                frame.layoutSubtreeIfNeeded()
            }
        }
        func openEntry(_ frame: NSView) async throws {
            try await openRow(frame)
            try await wait("the entry says that the save is not confirmed") {
                text("keychain", frame)?.stringValue == ReaderKeyStatus.unconfirmedLine.value(language)
            }
        }
        func rowNamesIt(_ frame: NSView) async throws {
            let subscription = try XCTUnwrap(app.settingsHost.application.editor.context.subscriptions.first { $0.tool == tool })
            try await wait("the row names the unconfirmed save") {
                let status = control("subscriptions.status." + subscription.id, in: frame) as? NSTextField
                return status?.stringValue.contains(ReaderKeyStatus.unconfirmedReason.value(language)) == true
            }
        }
        func pressTest(_ frame: NSView) async throws {
            try await openEntry(frame)
            let test = try XCTUnwrap(control(id + ".test", in: frame) as? NSButton)
            XCTAssertFalse(test.isEnabled, "neither key can be tested")
            test.performClick(nil)
            try await Task.sleep(for: .milliseconds(200))
            XCTAssertEqual(text("result", frame)?.isHidden, true, "nothing speaks of the Keychain")
        }
        func typeKey(_ frame: NSView) throws {
            let field = try XCTUnwrap(control(id + ".field", in: frame) as? NSSecureTextField)
            field.stringValue = "synthetic"
            field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
        }
        /// The heading, the standing line and the placeholder, which no press may change while the pair waits.
        func namesUnconfirmed(_ frame: NSView) throws {
            func labels(_ view: NSView) -> [String] {
                var found: [String] = []
                for child in view.subviews where !child.isHidden {
                    if let label = child as? NSTextField { found.append(label.stringValue) }
                    found += labels(child)
                }
                return found
            }
            let entry = try XCTUnwrap(control(id, in: frame)), field = try XCTUnwrap(control(id + ".field", in: frame) as? NSSecureTextField)
            XCTAssertTrue(labels(entry).contains(ReaderKeyStatus.unconfirmedReason.value(language)), "the heading")
            XCTAssertEqual(text("keychain", frame)?.stringValue, ReaderKeyStatus.unconfirmedLine.value(language))
            XCTAssertEqual(field.placeholderString, english ? "Paste your API key" : "粘贴你的密钥")
        }
        func pressTestWithATypedKey(_ frame: NSView) async throws {
            try await openEntry(frame)
            try typeKey(frame)
            let test = try XCTUnwrap(control(id + ".test", in: frame) as? NSButton)
            XCTAssertFalse(test.isEnabled, "a typed key is not tested beside the pair")
            test.performClick(nil)
            try await Task.sleep(for: .milliseconds(200))
            XCTAssertEqual((control(id + ".field", in: frame) as? NSTextField)?.stringValue, "synthetic")
            XCTAssertEqual(text("result", frame)?.isHidden ?? true, true, "nothing says that a key works")
            try namesUnconfirmed(frame)
        }
        func loseTheReply(_ frame: NSView) async throws {
            try await openRow(frame)
            try await wait("the entry says that a key is saved") {
                (control(id + ".field", in: frame) as? NSTextField)?.placeholderString == (english ? "Paste a new key to replace it" : "粘贴新密钥可替换")
            }
            try typeKey(frame)
            try XCTUnwrap(control(id + ".save", in: frame) as? NSButton).performClick(nil)
            let said = english ? "Couldn't confirm whether the key was saved." : "无法确认密钥是否已保存。"
            try await wait("the entry says that the save is not confirmed") {
                text("result", frame)?.stringValue == said && text("keychain", frame)?.isHidden == false
            }
            try namesUnconfirmed(frame)
        }
        func pasteAnotherKey(_ frame: NSView) async throws {
            try await openEntry(frame)
            try typeKey(frame)
            let save = try XCTUnwrap(control(id + ".save", in: frame) as? NSButton)
            XCTAssertTrue(save.isEnabled)
            save.performClick(nil)
            let said = english ? "This key was not saved. An earlier save is still unconfirmed; remove the saved keys first."
                : "这次的密钥没有保存。之前的一次保存仍未确认，请先移除已存的密钥。"
            try await wait("the entry says that this key was not saved") {
                text("result", frame)?.stringValue == said && (control(id + ".remove", in: frame) as? NSButton)?.isEnabled == true
            }
        }
        var pictures: [(name: String, labels: [String], prepare: @MainActor (NSView) async throws -> Void)] = [
            ("subs-row-unconfirmed", [], { try await rowNamesIt($0) }),
            ("entry-unconfirmed", ["keychain"], { try await openEntry($0) }),
            ("entry-test-unconfirmed", ["keychain"], { try await pressTest($0) }),
            ("entry-test-typed-unconfirmed", ["keychain"], { try await pressTestWithATypedKey($0) }),
            ("entry-paste-refused", ["keychain", "result"], { try await pasteAnotherKey($0) }),
        ]
        if losesReply { pictures = [("entry-reply-lost", ["keychain", "result"], { try await loseTheReply($0) })] }
        var images = [[String: Any]]()
        for step in pictures {
            let file = "\(step.name)-\(finish.rawValue)-\(locale).png"
            var image = try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes,
                                          prepare: step.prepare, file: file, into: folder)
            let frame = try XCTUnwrap(app.settingsHost.window?.contentView, file)
            image["geometryErrors"] = step.labels.flatMap { entryGeometry(frame, tool: tool, label: $0) }
            images.append(image)
        }
        return images
    }

    func drawReadersOffSettings(_ rows: WireRowsSnapshot, pane: String, key: String, finish: TEWindowFrame.Finish,
                                locale: String, file: String, into folder: URL) async throws {
        // The engine's readers_off scene has no rows. Supply the disabled subscription to the Settings editor.
        let scenes = Scenes(now: Date(), rows: rows, tools: [], notices: [])
        let app = try await launch(scenes, finish: finish, english: locale == "en-US")
        defer { app.settingsHost.suspend() }
        _ = try await picture(app, pane: pane, key: key, scenes: scenes, prepare: { frame in
            let editor = app.settingsHost.application.editor
            var context = editor.context
            context.subscriptions = [SettingsSubscription(id: "codex", name: SettingsScopeConsentView.toolName("codex"),
                                                          vendor: "openai", source: .readerDisabled, tool: "codex")]
            editor.update(context: context)
            if pane == "diagnostics" {
                let text = WireCatalogue.sentence("summary.readersOff", locale: locale)!
                try await self.wait(file) { self.says(text, in: frame) }
            } else {
                try await self.wait(file) { self.control("subscriptions.status.codex", in: frame) != nil }
            }
        }, file: file, into: folder)
    }

    func readersOffMenu(_ rows: WireRowsSnapshot, finish: TEWindowFrame.Finish, locale: String) async throws -> NSMenu {
        let scenes = Scenes(now: Date(), rows: rows, tools: [], notices: [])
        let app = try await launch(scenes, finish: finish, english: locale == "en-US")
        try await wait("readers off") { app.composition.store.snapshot.rows?.projection.rowsSummary.state == .readersOff }
        app.renderMenu()
        return try XCTUnwrap(app.liveStatusMenu)
    }

    /// #4290: rows whose keys were refused, and what "Check the key" shows: the key field where the key is pasted in the app,
    /// and where the key is set for one that is not. The rows are a DeepSeek, a MiniMax and a paused Kimi Code key.
    func drawRejectedKeySettings(_ rows: WireRowsSnapshot, into folder: URL, dark: Bool, locale: String) async throws {
        let finish: TEWindowFrame.Finish = dark ? .black : .silver
        let english = locale == "en-US"
        let suffix = "\(finish.rawValue)-\(locale).png"
        let scenes = Scenes(now: Date(), rows: rows, tools: rows.projection.rows.map(\.id), notices: [])
        let pasted = ReaderKeyProvider.deepseek.rawValue
        for press in [nil, pasted, "minimax"] {
            let app = try await launch(scenes, finish: finish, english: english, keyRead: true)
            defer { app.settingsHost.suspend() }
            app.scopeConsentEntry.readerKeys = SceneKeys()
            let file = press.map { "settings-subs-check-key-press-\($0)-\(suffix)" } ?? "settings-subs-key-rejected-\(suffix)"
            _ = try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, prepare: { frame in
                let details = "subscriptions.details.kimi"
                try await self.wait("the paused row offers its own step") {
                    self.control("subscriptions.causeFix.kimi", in: frame) != nil
                }
                XCTAssertNil(self.control("subscriptions.fix.kimi", in: frame))
                try XCTUnwrap(self.control(details, in: frame) as? NSButton, details).performClick(nil)
                try await self.wait("the refused rows and the paused one are drawn") {
                    self.control("subscriptions.fix.minimax", in: frame) != nil && self.control("subscriptions.causeFix.kimi", in: frame) != nil &&
                        self.control("subscriptions.fix.kimi", in: frame) != nil && self.control("subscriptions.fix." + pasted, in: frame) != nil
                }
                try XCTUnwrap(self.control(details, in: frame) as? NSButton, details).performClick(nil)
                try await self.wait("the paused row shows one repair again") {
                    self.control("subscriptions.fix.kimi", in: frame) == nil
                }
                guard let press else { return }
                let id = "subscriptions.fix." + press
                try XCTUnwrap(self.control(id, in: frame) as? NSButton, id).performClick(nil)
                frame.layoutSubtreeIfNeeded()
                if press == pasted {
                    try await self.wait("the DeepSeek key field is open") { self.control("readerkey.deepseek.field", in: frame) != nil }
                    try await Task.sleep(for: .milliseconds(200))
                } else {
                    try await self.wait("the row says where the MiniMax key is set") { self.says("MINIMAX_CODING_API_KEY", in: frame) }
                }
            }, file: file, into: folder)
        }
    }

    private func says(_ text: String, in view: NSView) -> Bool {
        (view as? NSTextField)?.stringValue.contains(text) == true || view.subviews.contains { says(text, in: $0) }
    }

    /// The caller supplies the rows, so that a scenario can stage this file without another capture harness.
    func drawKiroSettings(_ states: [(String, WireRowsSnapshot)], tool: String, into folder: URL, dark: Bool,
                          locale: String) async throws {
        let finish: TEWindowFrame.Finish = dark ? .black : .silver
        for (state, rows) in states {
            let scenes = Scenes(now: Date(), rows: rows, tools: [tool], notices: [])
            let app = try await launch(scenes, finish: finish, english: locale == "en-US")
            defer { app.settingsHost.suspend() }
            let editor = app.settingsHost.application.editor
            var context = editor.context
            context.capabilities.updateServiceAvailable = true
            editor.update(context: context)
            _ = try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes,
                file: "settings-subs-kiro-format-\(state)-\(finish.rawValue)-\(locale).png", into: folder)
        }
    }

    // Only its own scenario builds this: the others also stage this file beside an app without these words.
    #if MODELPLAN_SAVED_KEY_PICTURES
    /// What the engine sends for a profile with an older key file (`saved-key-scenes.json`, written by its own test).
    private func savedKeyScene(_ name: String) throws -> (scenes: Scenes, facts: WireConsentFacts, keys: SavedKeySceneKeys) {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("desktop/tests/shared/saved-key-scenes.json"))
        let all = try XCTUnwrap((JSONSerialization.jsonObject(with: data) as? [String: Any])?["scenes"] as? [String: Any])
        let scene = try XCTUnwrap(all[name] as? [String: Any], name)
        var snapshot = try schema("captures/WireRowsSnapshot.json")
        var projection = try XCTUnwrap(snapshot["projection"] as? [String: Any])
        projection["rows"] = try XCTUnwrap(scene["rows"])
        projection["resetEvents"] = [[String: Any]](); projection["forecasts"] = [[String: Any]]()
        snapshot["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot))
        XCTAssertEqual(rows.projection.invalidRowCount, 0, name)
        let facts = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(scene["consent"])))
        let keys = try XCTUnwrap(scene["keys"] as? [String: [String: Bool]], name).mapValues {
            ReaderKeyStatus(present: $0["present"] == true, region: nil, refused: $0["refused"] == true, unusable: $0["unusable"] == true)
        }
        XCTAssertEqual(rows.projection.rows.count, ReaderKeyProvider.allCases.count, name)
        return (Scenes(now: Date(), rows: rows, tools: rows.projection.rows.map(\.id), notices: []), facts, SavedKeySceneKeys(keys))
    }

    /// The same scene for a page that takes its permissions from an entry of its own.
    func savedKeyEntry(_ name: String) throws -> ScopeConsentEntry {
        let (scenes, facts, keys) = try savedKeyScene(name)
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: scenes.rows), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs, forget: intent.forgetIDs)
        })
        entry.readerKeys = keys
        entry.acceptedFacts(facts)
        entry.acceptedRows(scenes.rows)
        return entry
    }

    private func words(in view: NSView) -> [String] {
        ((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.flatMap { words(in: $0) }
    }

    /// A control that a reader sees: hidden parts of the page repeat some identifiers.
    private func seen(_ id: String, in view: NSView) -> [NSView] {
        view.isHidden ? [] : (view.accessibilityIdentifier() == id ? [view] : []) + view.subviews.flatMap { seen(id, in: $0) }
    }

    /// The texts and button titles that a reader sees.
    private func seenWords(in view: NSView) -> [String] {
        guard !view.isHidden else { return [] }
        return [(view as? NSTextField)?.stringValue, (view as? NSButton)?.title].compactMap { $0 } + view.subviews.flatMap { seenWords(in: $0) }
    }

    /// #4291: a possible older saved key of all three providers, with and without their environment variables, the
    /// reading paths beside it, the question after the row's button is pressed, an entry that holds no usable key,
    /// closed and opened, and the closed DeepSeek row of a key that the provider refused. The waits hold the words and
    /// controls that each picture has to show, so a missing one stops the capture.
    func drawSavedKeyWaits(into folder: URL, dark: Bool, locale: String) async throws -> [[String: Any]] {
        let finish: TEWindowFrame.Finish = dark ? .black : .silver
        let english = locale == "en-US"
        let suffix = "\(finish.rawValue)-\(locale).png"
        let tools = ReaderKeyProvider.allCases.map(\.rawValue)
        var images: [[String: Any]] = []
        for name in ["no-variable", "variable-set"] {
            let (scenes, facts, keys) = try savedKeyScene("waits-" + name)
            let app = try await launch(scenes, finish: finish, english: english, engineFacts: facts)
            defer { app.settingsHost.suspend() }
            app.scopeConsentEntry.readerKeys = keys
            let step = try XCTUnwrap(scenes.rows.projection.rows.first?.nextStep).text
            let sentence = english ? step.en : step.zh
            images.append(try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, namesTools: false,
                prepare: { frame in
                    for tool in tools {
                        try await self.wait("\(tool) says that a saved key waits") {
                            (self.control("subscriptions.status." + tool, in: frame) as? NSTextField)?.stringValue == sentence
                                && (self.control("subscriptions.fix." + tool, in: frame) as? NSButton)?.isEnabled == true
                        }
                        let cell = try XCTUnwrap(self.control("subscriptions.cap.quota." + tool, in: frame), tool)
                        XCTAssertTrue(self.seenWords(in: cell).contains(english ? "Needs OK" : "需要授权"), tool)
                    }
                }, file: "subscriptions-\(name)-\(suffix)", into: folder))
            images.append(try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, namesTools: false,
                prepare: { frame in
                    try XCTUnwrap(self.control("scope.details.toggle", in: frame) as? NSButton).performClick(nil)
                    frame.layoutSubtreeIfNeeded()
                    let path = SettingsScopeConsentView.savedKeyPathLine
                    try await self.wait("each key path says why it is not read") {
                        self.words(in: frame).filter { $0 == (english ? path.english : path.chinese) }.count == tools.count
                    }
                    for tool in tools {
                        let box = self.control("scope.allow." + tool + ".account_usage.api_key", in: frame) as? NSButton
                        XCTAssertEqual(box?.isEnabled, true, tool)
                        XCTAssertEqual(box?.state, .off, tool)
                    }
                }, file: "reading-paths-\(name)-\(suffix)", into: folder))
        }
        do {
            let (scenes, facts, keys) = try savedKeyScene("waits-no-variable")
            let app = try await launch(scenes, finish: finish, english: english, engineFacts: facts)
            defer { app.settingsHost.suspend() }
            app.scopeConsentEntry.readerKeys = keys
            let tool = ReaderKeyProvider.opencodego.rawValue
            images.append(try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, namesTools: false,
                prepare: { frame in
                    try await self.wait("\(tool) offers the permission") {
                        (self.seen("subscriptions.fix." + tool, in: frame).first as? NSButton)?.isEnabled == true
                    }
                    try XCTUnwrap(self.seen("subscriptions.fix." + tool, in: frame).first as? NSButton).performClick(nil)
                    try await self.wait("the row asks to confirm") { !self.seen("subscriptions.confirm." + tool, in: frame).isEmpty }
                    frame.layoutSubtreeIfNeeded()
                    for id in ["confirm.", "cancel."] {
                        XCTAssertEqual(self.seen("subscriptions." + id + tool, in: frame).count, 1, id)
                    }
                    for id in ["fix.", "key-consent."] {
                        XCTAssertTrue(self.seen("subscriptions." + id + tool, in: frame).isEmpty, id)
                    }
                    let shown = self.seenWords(in: frame)
                    for word in english ? ["Read the quota with your API key", "Confirm this change to reading permissions?", "Confirm", "Cancel"]
                        : ["用你的 API 密钥读取额度", "确认这次读取权限变更？", "确认", "取消"] {
                        XCTAssertEqual(shown.filter { $0 == word }.count, 1, word)
                    }
                    let routes = (facts.readerRoutes ?? []).filter { $0.scope.hasPrefix(tool + ".") }
                    XCTAssertFalse(routes.isEmpty)
                    for line in routes.map(SettingsScopeConsentView.routeDiagnosticLine) {
                        XCTAssertTrue(shown.contains(english ? line.english : line.chinese), line.english)
                    }
                }, file: "consent-question-\(suffix)", into: folder))
        }
        let (scenes, facts, keys) = try savedKeyScene("unusable-entry")
        let app = try await launch(scenes, finish: finish, english: english, engineFacts: facts)
        defer { app.settingsHost.suspend() }
        app.scopeConsentEntry.readerKeys = keys
        images.append(try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, namesTools: false,
            prepare: { frame in
                for tool in tools {
                    try await self.wait("the closed row of \(tool) offers to replace the entry") {
                        (self.seen("subscriptions.fix." + tool, in: frame).first as? NSButton)?.title == (english ? "Replace key" : "更换密钥")
                    }
                }
            }, file: "unusable-entry-rows-\(suffix)", into: folder))
        images.append(try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, namesTools: false,
            prepare: { frame in
                let line = ReaderKeyStatus.unusableLine
                for tool in tools {
                    try XCTUnwrap(self.seen("subscriptions.details." + tool, in: frame).first as? NSButton, tool).performClick(nil)
                    frame.layoutSubtreeIfNeeded()
                }
                for tool in tools {
                    try await self.wait("the opened row of \(tool) offers to replace or remove the entry") {
                        (self.seen("readerkey.\(tool).remove", in: frame).first as? NSButton)?.isEnabled == true
                            && (self.seen("readerkey.\(tool).save", in: frame).first as? NSButton)?.title == (english ? "Replace" : "更换")
                            && (self.seen("readerkey.\(tool).refused", in: frame).first as? NSTextField)?.stringValue
                                == (english ? line.english : line.chinese)
                    }
                }
                // Both key paths must show their own unverified verdict.
                let shown = self.seenWords(in: frame)
                for title in english ? ["Pasted API key", "OpenCode Go API key"] : ["手动输入的 API 密钥", "OpenCode Go API 密钥"] {
                    let expected = title + (english ? " · Unknown · Permission granted · Not admitted · Not verified" : " · 未知 · 权限已授予 · 未准入 · 尚未核实")
                    XCTAssertTrue(shown.contains(expected), "\(shown)")
                }
            }, file: "unusable-entry-opened-\(suffix)", into: folder))
        do {
            // The engine's row of a refused DeepSeek key is the row of the unusable entry; only the key's state differs.
            let (scenes, facts, _) = try savedKeyScene("unusable-entry")
            let tool = ReaderKeyProvider.deepseek.rawValue
            let row = try XCTUnwrap(scenes.rows.projection.rows.first { $0.id == tool })
            XCTAssertEqual(row.reason.code.rawValue, "saved_key_refused")
            let keys = SavedKeySceneKeys([
                ReaderKeyProvider.zai.rawValue: .init(present: true, region: nil, unusable: true),
                ReaderKeyProvider.opencodego.rawValue: .init(present: true, region: nil, unusable: true),
                tool: .init(present: true, region: nil, refused: true),
            ])
            let app = try await launch(scenes, finish: finish, english: english, engineFacts: facts)
            defer { app.settingsHost.suspend() }
            app.scopeConsentEntry.readerKeys = keys
            images.append(try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, namesTools: false,
                prepare: { frame in
                    let said = english ? "Key no longer works" : "密钥已失效"
                    try await self.wait("the closed row of the refused DeepSeek key shows its key button") {
                        let button = self.seen("subscriptions.fix." + tool, in: frame).first as? NSButton
                        return button?.isEnabled == true && button?.title == (english ? "Replace key" : "更换密钥")
                            && (self.seen("subscriptions.status." + tool, in: frame).first as? NSTextField)?
                                .stringValue.contains(said) == true
                    }
                    XCTAssertTrue(self.seen("readerkey.\(tool).save", in: frame).isEmpty, "the row is closed")
                }, file: "deepseek-refused-row-\(suffix)", into: folder))
        }
        return images
    }
    #endif

    /// #3293: invented 30-day counts of sessions without an account for two tools.
    private static let unconfirmedSessions: [String: [String: Int]] = [
        "Claude Code": ["signed_out_at_read": 12, "before_cutoff": 4, "two_accounts": 1, "other": 2],
        "Codex": ["signed_out_at_read": 128, "before_cutoff": 36, "two_accounts": 7, "other": 3],
    ]

    /// Diagnostics with those counts, and a check that the page lists every one of them.
    private func unconfirmedPicture(_ app: EngineDockMenuApplication, scenes: Scenes, file: String,
                                    into folder: URL) async throws -> [String: Any] {
        let invented = Self.unconfirmedSessions
        return try await picture(app, pane: "diagnostics", key: "section-diag", scenes: scenes, prepare: { frame in
            let editor = app.settingsHost.application.editor
            var context = editor.context
            context.unconfirmedSessions = invented
            editor.update(context: context)
            try await Task.sleep(for: .milliseconds(100))
            frame.layoutSubtreeIfNeeded()
            var views: [NSView] = [frame], labels: [String] = []
            while let view = views.popLast() {
                if let label = view.accessibilityLabel() { labels.append(label) }
                views.append(contentsOf: view.subviews)
            }
            // A row of the table reads "tool, reason, count"; the counts of one tool differ from one another.
            for (tool, counts) in invented {
                XCTAssertFalse(labels.contains { $0.hasPrefix(tool + ", ") && $0.hasSuffix(", 0") }, file)
                for number in counts.values {
                    XCTAssertTrue(labels.contains { $0.hasPrefix(tool + ", ") && $0.hasSuffix(", \(number)") },
                                  "\(file): \(tool) \(number)")
                }
            }
        }, file: file, into: folder)
    }

    /// #4042: a Cursor row open on its whole location line, and below it the list that the line names, open on the
    /// Cursor sign-in.
    private func savedSignInPicture(finish: TEWindowFrame.Finish, english: Bool, suffix: String,
                                    into folder: URL) async throws -> [String: Any] {
        let scenes = try engineScenes(named: "months")
        let app = try await launch(scenes, finish: finish, english: english, signIn: true)
        defer { app.settingsHost.suspend() }
        let line = english
            ? "The sign-in on this Mac, to ask for the quota. Its permission is under Reading paths and saved permissions in Settings › Subscriptions."
            : "本机的登录信息，用来查额度；权限见设置 › 订阅中的「读取路径与已保存权限」。"
        let path = "scope.allow.cursor.account_usage.saved_login"
        let file = "settings-subs-sign-in-\(suffix)"
        let image = try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes, prepare: { frame in
            let row = try XCTUnwrap(app.settingsHost.application.editor.context.subscriptions.first { $0.tool == "cursor" })
            let details = "subscriptions.details." + row.id
            try await self.wait(details) { (self.control(details, in: frame) as? NSButton)?.isEnabled == true }
            try XCTUnwrap(self.control(details, in: frame) as? NSButton, details).performClick(nil)
            frame.layoutSubtreeIfNeeded()
            try XCTUnwrap(self.control("scope.details.toggle", in: frame) as? NSButton).performClick(nil)
            try await self.wait("the list is open on the Cursor sign-in") { self.control(path, in: frame) != nil }
            // The wrapping lines take their column width before the page is measured.
            try await Task.sleep(for: .milliseconds(200))
            if let page = (frame as? TEWindowFrame)?.bodyView.subviews.first as? TESettingsPage {
                page.invalidateRowSizes()
                page.layoutSubtreeIfNeeded()
            }
        }, file: file, into: folder)
        let frame = try XCTUnwrap(app.settingsHost.window?.contentView, file)
        var views = [frame], lines: [NSTextField] = []
        while let view = views.popLast() {
            if let field = view as? NSTextField, field.stringValue == line { lines.append(field) }
            views += view.subviews
        }
        XCTAssertEqual(lines.count, 1, "the location line is on the page once: " + file)
        let field = try XCTUnwrap(lines.first, file)
        let needed = try XCTUnwrap(field.cell, file).cellSize(forBounds: NSRect(x: 0, y: 0, width: field.bounds.width, height: 10_000))
        XCTAssertGreaterThanOrEqual(field.visibleRect.height + 1, needed.height, "the location line is cut: " + file)
        let list = try XCTUnwrap(control(path, in: frame), file)
        XCTAssertLessThan(field.convert(field.bounds, to: frame).maxY, list.convert(list.bounds, to: frame).minY,
                          "the list is below the line: " + file)
        return image
    }

    private func showInstalledCodex(_ app: EngineDockMenuApplication, frame: NSView, english: Bool) async throws {
        let entry = app.scopeConsentEntry
        try await wait("the plugin controls are ready") { entry.controller.canRequestPlugin }
        entry.controller.requestPluginInstall(.codex)
        guard case .confirmation(let id, .codex) = entry.controller.pluginPhase else {
            return XCTFail("The synthetic plugin confirmation was unavailable")
        }
        await entry.controller.confirmPluginInstall(id)
        let result = try WirePluginInstallResult(schemaVersion: 1, tool: .codex, status: .installed,
            commands: [["one"], ["two"]], completed: 2, docs: "https://example.invalid")
        entry.acceptedPluginResult(requestID: .string("scene-plugin"), result: result)
        let row = try XCTUnwrap(control("scope.row.plugin.codex", in: frame))
        XCTAssertTrue(says(english ? "Installed. Open Codex and allow the ModelPlan hook to get quota hints."
            : "已安装。打开 Codex，允许 ModelPlan 的钩子，就会有额度提醒。", in: row))
    }

    private func captureAdditionalStates(_ scenes: Scenes, finish: TEWindowFrame.Finish, english: Bool,
                                         suffix: String, folder: URL) async throws -> [[String: Any]] {
        let app = try await launch(scenes, finish: finish, english: english)
        defer { app.settingsHost.suspend() }
        let editor = app.settingsHost.application.editor
        // The capture runs in a process of its own, which has to be a regular app before it can be the active one.
        let policy = NSApplication.shared.activationPolicy()
        NSApp.setActivationPolicy(.regular)
        NSApp.finishLaunching()
        defer { NSApp.setActivationPolicy(policy) }
        var images = [[String: Any]]()
        images.append(try await picture(app, pane: "appearance", key: "section-appearance", scenes: scenes, prepare: { view in
            let frame = try XCTUnwrap(view as? TEWindowFrame)
            frame.scrollBodyToTop()
            frame.layoutSubtreeIfNeeded()
            let clip = try XCTUnwrap(frame.bodyView.enclosingScrollView?.contentView)
            XCTAssertEqual(NSScroller.preferredScrollerStyle, .overlay)
            XCTAssertEqual(clip.bounds.minY, 0)
            // The product hides the hint when the body fits its clip, with the same half point of slack.
            let overflows = frame.bodyView.bounds.height > clip.bounds.height + 0.5
            // The English page is the one that proves the visible hint; the Chinese page fits its clip.
            if english { XCTAssertTrue(overflows) }
            let hint = try XCTUnwrap(self.control("settings.continuation", in: frame))
            XCTAssertEqual(!hint.isHiddenOrHasHiddenAncestor, overflows)
        }, file: "settings-appearance-\(english ? "scroll-hint" : "no-scroll-hint")-\(suffix)", into: folder))

        images.append(try await picture(app, pane: "diagnostics", key: "section-diag", scenes: scenes, prepare: { view in
            var context = editor.context
            context.capabilities.diagnosticsExportAvailable = true
            context.unavailableControls.removeValue(forKey: .exportDiagnostics)
            context.diagnosticsExportFile = URL(fileURLWithPath: "/synthetic/Exports/ModelPlan-diagnostics.zip")
            editor.update(context: context)
            let frame = try XCTUnwrap(view as? TEWindowFrame)
            let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
            page.revealGroup("feedback")
            XCTAssertTrue(self.says("ModelPlan-diagnostics.zip", in: page))
            let finder = try XCTUnwrap(page.controls.compactMap { $0 as? NSButton }.first {
                $0.action == NSSelectorFromString("showExport")
            })
            XCTAssertTrue(finder.isEnabled)
            let clip = try XCTUnwrap(page.enclosingScrollView?.contentView)
            XCTAssertTrue(clip.bounds.contains(finder.convert(finder.bounds, to: clip)))
        }, file: "settings-diag-exported-\(suffix)", into: folder))

        images.append(try await picture(app, pane: "dock", key: "section-widget", scenes: scenes, prepare: { view in
            let window = try XCTUnwrap(view.window)
            XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "NSAccentColorName") as? String, "AccentColor")
            XCTAssertNotNil(NSColor(named: "AccentColor", bundle: .main))
            try await self.activate(window, "the Quota Bar page is active and key")
        }, file: "settings-widget-active-\(suffix)", into: folder))

        try await editor.commit(SettingsB21Edit.autoHide(true))
        images.append(try await picture(app, pane: "dock", key: "section-widget", scenes: scenes, prepare: { view in
            let frame = try XCTUnwrap(view as? TEWindowFrame)
            let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
            let reveal = try XCTUnwrap(page.controls.compactMap { $0 as? NSSegmentedControl }.first)
            XCTAssertTrue(reveal.isEnabled)
            XCTAssertTrue(self.says(english ? "After a pause: the bar opens" : "停一下：指针停稳片刻才展开", in: page))
            page.revealGroup("collapse")
        }, file: "settings-widget-collapse-on-\(suffix)", into: folder))
        // Last: the sidebar keeps the keyboard focus it gets here.
        images += try await sidebarKeyboardFocusPicture(app, scenes: scenes, file: "settings-sidebar-keyboard-focus-\(suffix)",
                                                        into: folder)
        return images
    }

    /// This process runs no AppKit event loop, so activation and key focus arrive only when their events are taken, and
    /// late: ask again while they are missing, as ModelsLaunchWindowTests does.
    private func activate(_ window: NSWindow, _ what: String) async throws {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        var asked = ContinuousClock.now
        try await wait(what) {
            for _ in 0..<32 {
                guard let event = NSApp.nextEvent(matching: .any, until: .distantPast, inMode: .default,
                                                  dequeue: true) else { break }
                NSApp.sendEvent(event)
            }
            if NSApp.isActive && window.isKeyWindow { return true }
            if ContinuousClock.now - asked >= .milliseconds(500) {
                asked = .now
                print("Settings capture not active yet: active=\(NSApp.isActive) key=\(window.isKeyWindow)")
                NSApp.activate(ignoringOtherApps: true)
                window.makeKeyAndOrderFront(nil)
            }
            return false
        }
    }

    /// #4058: the sidebar moved with the arrow keys to another row. The picture is the window as the window server holds
    /// it: nothing redraws the list for it, so a row the app did not draw again by itself keeps its old highlight.
    private func sidebarKeyboardFocusPicture(_ app: EngineDockMenuApplication, scenes: Scenes, file: String,
                                             into folder: URL) async throws -> [[String: Any]] {
        await app.settingsHost.present(paneID: "general", origin: .userInitiated)
        try await invent(app, scenes, permission: nil, nineSubscriptions: false, namesTools: true)
        let window = try XCTUnwrap(app.settingsHost.window, file)
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame, "\(file): the new window")
        let table = try XCTUnwrap(frame.navigationTable, file)
        try await activate(window, "the window is active and key before the arrow keys")
        XCTAssertTrue(window.makeFirstResponder(table), file)
        try await Self.settle(frame, in: window)
        XCTAssertEqual(table.selectedRow, 0, file)
        let down = String(UnicodeScalar(NSDownArrowFunctionKey)!)
        for _ in 0..<2 {
            window.sendEvent(try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
                modifierFlags: [.numericPad, .function], timestamp: 0, windowNumber: window.windowNumber, context: nil,
                characters: down, charactersIgnoringModifiers: down, isARepeat: false, keyCode: 125), file))
            try await Self.settle(frame, in: window)
        }
        XCTAssertEqual(table.selectedRow, 2, file)
        XCTAssertEqual(frame.selectedSection, "section-widget", file)
        XCTAssertTrue(window.firstResponder === table, file)
        try await Task.sleep(for: .milliseconds(500))
        // Its own call of the window server, so that every scene staging this file compiles without further helpers.
        let image: CGImage
        do {
            let shared = try await SCShareableContent.current
            let subject = try XCTUnwrap(shared.windows.first { $0.windowID == window.windowNumber }, file)
            let configuration = SCStreamConfiguration()
            configuration.width = Int(window.frame.width * window.backingScaleFactor)
            configuration.height = Int(window.frame.height * window.backingScaleFactor)
            configuration.showsCursor = false
            configuration.ignoreShadowsSingleWindow = true
            if #available(macOS 14.2, *) { configuration.includeChildWindows = false }
            image = try await SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(desktopIndependentWindow: subject), configuration: configuration)
        } catch {
            XCTFail("\(file): ScreenCaptureKit: \(error)")
            return []
        }
        let picture = NSBitmapImageRep(cgImage: image)
        let png = try XCTUnwrap(picture.representation(using: .png, properties: [:]), file)
        try png.write(to: folder.appendingPathComponent(file))
        try checkSelectedIcon(of: table, in: window, picture: picture, file: file)
        return [["file": file, "section": "section-widget",
                 "windowSizePoints": ["width": Double(window.frame.width), "height": Double(window.frame.height)]]]
    }

    /// The approved design draws the selected row's icon white in light and in dark. Its white pixels are counted in the
    /// picture itself, inside the icon's own box, where only the highlight and the icon are drawn.
    private func checkSelectedIcon(of table: NSTableView, in window: NSWindow, picture: NSBitmapImageRep,
                                   file: String) throws {
        let cell = try XCTUnwrap(table.view(atColumn: 0, row: table.selectedRow, makeIfNecessary: false) as? NSTableCellView, file)
        let icon = try XCTUnwrap(cell.imageView, file)
        // The window's own coordinates start at its lower left corner, the picture's rows at the top.
        let box = icon.convert(icon.bounds, to: nil)
        let scale = CGFloat(picture.pixelsWide) / window.frame.width
        var white = 0
        for y in Int((window.frame.height - box.maxY) * scale)..<Int((window.frame.height - box.minY) * scale) {
            for x in Int(box.minX * scale)..<Int(box.maxX * scale) {
                guard let pixel = picture.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                if min(pixel.redComponent, pixel.greenComponent, pixel.blueComponent) > 0.8 { white += 1 }
            }
        }
        XCTAssertGreaterThanOrEqual(white, 8, "\(file): the selected sidebar icon is not white")
    }

    /// #4058: scroll Subscriptions to its end, where the read access card closes.
    private func scrollToReadAccessEnd(_ view: NSView) throws {
        let frame = try XCTUnwrap(view as? TEWindowFrame)
        frame.layoutSubtreeIfNeeded()
        let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage)
        frame.setBodyHeight(page.contentHeight, reduceMotion: true)
        frame.layoutSubtreeIfNeeded()
        let scroll = try XCTUnwrap(frame.bodyView.enclosingScrollView)
        scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, frame.bodyView.frame.height - scroll.contentView.bounds.height)))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    /// The page is at its end and the whole bottom border of the read access card is in sight. The card ends where its
    /// pane does.
    private func checkReadAccessEnd(_ view: NSView, _ file: String) throws {
        let frame = try XCTUnwrap(view as? TEWindowFrame, file)
        let page = try XCTUnwrap(frame.bodyView.subviews.first as? TESettingsPage, file)
        let card = try XCTUnwrap(page.subviews.compactMap { $0 as? SettingsSubscriptionsPane }.first, file)
        XCTAssertNotNil(card.permissionsHeading, file)
        let clip = try XCTUnwrap(frame.bodyView.enclosingScrollView?.contentView, file)
        XCTAssertGreaterThanOrEqual(clip.bounds.maxY, frame.bodyView.bounds.height - 0.5, "\(file): not at the end")
        let box = clip.convert(card.bounds, from: card)
        XCTAssertGreaterThan(box.maxY, clip.bounds.minY, file)
        XCTAssertLessThanOrEqual(box.maxY, clip.bounds.maxY + 0.5, "\(file): the card's bottom border is cut off")
    }

    func testCaptureSettingsWindowWhenRequested() async throws {
        guard let destination = ProcessInfo.processInfo.environment["TESETTINGS_WINDOW_OUTPUT"] else {
            throw XCTSkip("Set TESETTINGS_WINDOW_OUTPUT to capture the Settings window")
        }
        let folder = URL(fileURLWithPath: destination, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let defaults = UserDefaults.standard
        let arguments = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        func setArguments(_ domain: [String: Any]) {
            defaults.removeVolatileDomain(forName: UserDefaults.argumentDomain)
            defaults.setVolatileDomain(domain, forName: UserDefaults.argumentDomain)
        }
        var captureArguments = arguments
        captureArguments["AppleShowScrollBars"] = "WhenScrolling"
        setArguments(captureArguments)
        defer { setArguments(arguments) }
        let application = NSApplication.shared
        let appearance = application.appearance
        defer { application.appearance = appearance }
        let scenes = try engineScenes()
        let wallet = try engineScenes(wallet: true)
        let keptBalance = try engineScenes(wallet: true, kept: true)
        let causes = try causeScenes()
        var images = [[String: Any]]()
        for finish in TEWindowFrame.Finish.allCases {
            application.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for english in [true, false] {
                let suffix = "\(finish.rawValue)-\(english ? "en-US" : "zh-CN").png"
                let app = try await launch(scenes, finish: finish, english: english)
                let editor = app.settingsHost.application.editor
                let original = editor.context
                var unavailable = original
                unavailable.capabilities.firstRunPreviewAvailable = false
                editor.update(context: unavailable)
                images.append(try await picture(app, pane: "general", key: "section-general", scenes: scenes, prepare: { frame in
                    let reason = english ? "First run is unavailable in this build" : "此版本无法打开首次设置"
                    XCTAssertTrue(self.says(reason, in: frame))
                }, file: "settings-general-firstrun-unavailable-\(suffix)", into: folder))
                var outside = original
                outside.capabilities.login = .unavailable
                outside.capabilities.loginFailureReason = nil
                outside.capabilities.loginNotInApplications = true
                editor.update(context: outside)
                images.append(try await picture(app, pane: "general", key: "section-general", scenes: scenes, prepare: { frame in
                    try self.press(english ? "Show how" : "显示操作步骤", in: frame)
                    frame.layoutSubtreeIfNeeded()
                    let steps = SettingsLoginGuidance.howTo.value(english ? .english : .chinese)
                    XCTAssertTrue(self.says(steps, in: frame))
                }, file: "settings-general-login-steps-\(suffix)", into: folder))
                editor.update(context: original)
                for (pane, key) in Self.sections {
                    if pane == "subscriptions" {
                        for (scene, kept) in [(wallet, false), (keptBalance, true)] {
                            let balance = try await launch(scene, finish: finish, english: english)
                            let file = (kept ? "settings-subs-wallet-kept-" : "settings-subs-wallet-") + suffix
                            images.append(try await picture(balance, pane: pane, key: key, scenes: scene, prepare: { _ in
                                try await self.wait("DeepSeek shows the wallet's original reading") {
                                    balance.settingsHost.application.editor.context.subscriptions.contains { row in
                                        guard row.tool == "deepseek", let observed = row.observedAt else { return false }
                                        let age = scene.now.timeIntervalSince(observed)
                                        return kept ? row.source == .stale && row.causeCode == "network" && age == 4_200
                                            : row.source == .fresh && age == 60
                                    }
                                }
                            }, file: file, into: folder))
                            balance.settingsHost.suspend()
                        }
                    }
                    if pane == "privacy", finish == .black {
                        app.scopeConsentEntry.acceptedHistoryImport(try importState(running: true))
                    }
                    if pane == "privacy", finish == .silver {
                        let source = try WireHistoryImportSource(source: "codex", status: .incomplete, reason: "listing", turns: 0)
                        let status = try WireHistoryImportStatus(schemaVersion: 1, phase: .done, days: 30, filesDone: 0,
                            filesTotal: 0, firstRunDone: false, importedRows: 0, coverage: [], sources: [source])
                        app.scopeConsentEntry.acceptedHistoryImport(status)
                    }
                    let file = "settings-\(key.dropFirst("section-".count))-\(suffix)"
                    var image = try await picture(app, pane: pane, key: key, scenes: scenes, file: file, into: folder)
                    if pane == "subscriptions" || pane == "about" {
                        let frame = try XCTUnwrap(app.settingsHost.window?.contentView)
                        let field = pane == "about" ? credits(in: frame)
                            : control("subscriptions.keyboardHint", in: frame) as? NSTextField
                        let label = try XCTUnwrap(field, file)
                        if pane == "about" {
                            XCTAssertEqual(label.textColor, NSColor.labelColor, file)
                        }
                        image["contrastRatio"] = try contrast(label, file: file)
                    }
                    images.append(image)
                    if pane == "subscriptions" {
                        let end = "settings-subs-read-access-end-" + suffix
                        images.append(try await picture(app, pane: pane, key: key, scenes: scenes,
                            prepare: { try self.scrollToReadAccessEnd($0) }, file: end, into: folder))
                        try checkReadAccessEnd(try XCTUnwrap(app.settingsHost.window?.contentView), end)
                    }
                    if pane == "about" {
                        // Reopen the page with its own fixed reader, independent of the host's PATH.
                        await app.settingsHost.present(paneID: "general", origin: .userInitiated)
                        images.append(try await picture(app, pane: pane, key: key, scenes: scenes, prepare: { frame in
                            let notice = english ? "Terminal 0.5.30 is older than the app's 0.5.31 ·"
                                : "终端里的 0.5.30 比应用自带的 0.5.31 旧 ·"
                            try await self.wait("the older CLI command is visible") {
                                let page = (frame as? TEWindowFrame)?.bodyView.subviews.first as? TESettingsPage
                                return self.says(notice, in: frame) && page?.subviews.compactMap { $0 as? TEWindowValueText }
                                    .contains { $0.text == "modelplan update" } == true
                            }
                        }, file: "settings-about-older-cli-" + suffix, into: folder))
                        await app.settingsHost.present(paneID: "general", origin: .userInitiated)
                        images.append(try await picture(app, pane: pane, key: key, scenes: scenes, prepare: { frame in
                            try await self.wait("the named folder and its command are visible") {
                                self.says("/Library/Application Support/ModelPlan/bin 0.5.30", in: frame)
                                    && self.says("/Library/Application\\ Support/ModelPlan/bin/modelplan update", in: frame)
                            }
                        }, file: "settings-about-older-cli-folder-" + suffix, into: folder))
                    }
                    if pane == "privacy" {
                        images += try await captureImportFailures(app, scenes: scenes, suffix: suffix, folder: folder)
                    }
                }
                for notice in scenes.notices {
                    _ = try await app.settingsHost.application.editor.store.update { $0.notifications.optedIn = notice.on }
                    images.append(try await picture(app, pane: "notifications", key: "section-notify", scenes: scenes,
                        permission: notice.permission, file: "settings-notify-\(notice.name)-\(suffix)", into: folder))
                }
                if finish == .silver, english {
                    images.append(try await picture(app, pane: "subscriptions", key: "section-subs", scenes: scenes,
                        nineSubscriptions: true, file: "settings-subs-nine-\(suffix)", into: folder))
                }
                try await editor.store.update { $0.notifications.optedIn = true }
                images.append(try await picture(app, pane: "notifications", key: "section-notify", scenes: scenes,
                    permission: "notDetermined", prepare: { frame in
                        // Simulate a lost host before the user presses the permission key.
                        let host = editor.onHostRequest
                        defer { editor.onHostRequest = host }
                        editor.onHostRequest = nil
                        try self.press(english ? "Ask for permission" : "请求权限", in: frame)
                        let expected = english ? "Could not ask for notification permission." : "无法请求通知权限。"
                        XCTAssertEqual((frame as? TEWindowFrame)?.statusText, expected)
                    }, file: "settings-notify-ask-failed-\(suffix)", into: folder))
                app.settingsHost.suspend()
                let installed = try await launch(scenes, finish: finish, english: english)
                images.append(try await picture(installed, pane: "subscriptions", key: "section-subs", scenes: scenes,
                    prepare: { frame in try await self.showInstalledCodex(installed, frame: frame, english: english) },
                    file: "settings-subs-codex-installed-" + suffix, into: folder))
                installed.settingsHost.suspend()
                let hidden = try await launch(scenes, finish: finish, english: english)
                images.append(try await picture(hidden, pane: "subscriptions", key: "section-subs", scenes: scenes,
                    prepare: { frame in
                        let editor = hidden.settingsHost.application.editor
                        let id = try XCTUnwrap(editor.context.subscriptions.first { $0.source == .fresh && !$0.isUnstable }?.id)
                        try await editor.commit(SettingsB21Edit.visible(id, false))
                        try await self.wait("the hidden subscription shows its status and Restore") {
                            let label = self.control("subscriptions.status." + id, in: frame) as? NSTextField
                            return label?.stringValue == (english ? "Hidden · quota reading paused" : "已隐藏 · 已停止读取额度")
                                && self.control("subscriptions.restore." + id, in: frame) != nil
                        }
                    }, file: "settings-subs-hidden-" + suffix, into: folder))
                images.append(try await picture(hidden, pane: "diagnostics", key: "section-diag", scenes: scenes,
                    prepare: { frame in
                        let editor = hidden.settingsHost.application.editor
                        let ids = try XCTUnwrap(editor.snapshot?.preferences.subscriptions.hiddenIDs)
                        let sub = try XCTUnwrap(editor.context.subscriptions.first { ids.contains($0.id) })
                        let status = TEDiagnosticsSection.state(sub, hidden: true, language: english ? .english : .chinese)
                        try await self.wait("Diagnostics shows the hidden reader") {
                            var views = [frame]
                            while let view = views.popLast() {
                                if (view as? NSTextField)?.stringValue == status { return true }
                                views.append(contentsOf: view.subviews)
                            }
                            return false
                        }
                    }, file: "settings-diag-hidden-" + suffix, into: folder))
                hidden.settingsHost.suspend()
                images += try await captureRefusedSaves(scenes, finish: finish, english: english, suffix: suffix, folder: folder)
                let broken = try await launch(causes, finish: finish, english: english)
                images.append(try await picture(broken, pane: "subscriptions", key: "section-subs", scenes: causes,
                    file: "settings-subs-causes-\(suffix)", into: folder))
                let frame = try XCTUnwrap(broken.settingsHost.window?.contentView)
                let row = try XCTUnwrap(broken.settingsHost.application.editor.context.subscriptions.first)
                let id = "subscriptions.notice." + row.id
                broken.scopeConsentEntry.controller.setRetryNotice(.waiting(.readings), tool: row.tool)
                try await wait("the notice appears under the row") {
                    self.control(id, in: frame) != nil
                }
                let notice = try XCTUnwrap(control(id, in: frame) as? NSTextField)
                let file = "settings-subs-row-notice-\(suffix)"
                images.append(try await Self.captureWindow(broken, key: "section-subs", notice: notice, file: file, into: folder))
                _ = try contrast(notice, file: file)
                broken.settingsHost.suspend()
                // Its own launch, so the other Diagnostics picture keeps the page without the table.
                let unmatched = try await launch(scenes, finish: finish, english: english)
                images.append(try await unconfirmedPicture(unmatched, scenes: scenes,
                    file: "settings-diag-unconfirmed-\(suffix)", into: folder))
                unmatched.settingsHost.suspend()
                // Its own launches, so no other picture gains a DeepSeek row.
                let keyed = try await launch(scenes, finish: finish, english: english, keyProvider: .deepseek)
                keyed.scopeConsentEntry.readerKeys = SceneKeys()
                images.append(try await picture(keyed, pane: "subscriptions", key: "section-subs", scenes: scenes,
                    prepare: openDeepSeekKey, file: "settings-subs-deepseek-key-\(suffix)", into: folder))
                images.append(try await picture(keyed, pane: "subscriptions", key: "section-subs", scenes: scenes,
                    prepare: { frame in
                        try XCTUnwrap(self.control("scope.details.toggle", in: frame) as? NSButton).performClick(nil)
                    }, file: "settings-subs-deepseek-paths-\(suffix)", into: folder))
                keyed.settingsHost.suspend()
                let saved = try await launch(scenes, finish: finish, english: english, keyProvider: .deepseek)
                saved.scopeConsentEntry.readerKeys = SceneKeys(saved: true)
                images.append(try await picture(saved, pane: "subscriptions", key: "section-subs", scenes: scenes,
                    prepare: removeDeepSeekKey, file: "settings-subs-deepseek-removed-\(suffix)", into: folder))
                saved.settingsHost.suspend()
                let glm = try await launch(scenes, finish: finish, english: english, keyProvider: .zai)
                glm.scopeConsentEntry.readerKeys = SceneKeys(provider: .zai, saved: true)
                images.append(try await picture(glm, pane: "subscriptions", key: "section-subs", scenes: scenes,
                    prepare: { frame in try await self.removeGLMKey(frame, app: glm, scenes: scenes) },
                    file: "settings-subs-zai-removed-\(suffix)", into: folder))
                glm.settingsHost.suspend()
                images.append(try await savedSignInPicture(finish: finish, english: english, suffix: suffix, into: folder))
            }
        }
        for finish in TEWindowFrame.Finish.allCases {
            application.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for english in [true, false] {
                let suffix = "\(finish.rawValue)-\(english ? "en-US" : "zh-CN").png"
                images += try await captureAdditionalStates(scenes, finish: finish, english: english, suffix: suffix, folder: folder)
            }
        }
        let manifest = try JSONSerialization.data(withJSONObject: ["captures": images], options: [.prettyPrinted, .sortedKeys])
        try manifest.write(to: folder.appendingPathComponent("manifest.json"))
    }
}
