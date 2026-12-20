// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
@testable import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

// Only the engine is synthetic. First run and Settings use the production entry.
private actor G1SettingsEngine: EngineClient {
    let store: EngineStore
    let rows: WireRowsSnapshot
    /// The reader's handshake answer. First run v1 (#881, FR-9-10/FR-9-11, owner 11-12 answer 3) keeps Done disabled
    /// until it arrives, so the first-run journeys need it; nil keeps the other journeys as they were.
    let facts: WireConsentFacts?
    let context = EngineDeliveryContext(sessionID: "g1-settings", floor: .init(storeEpoch: "g1-settings", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot, facts: WireConsentFacts? = nil) { self.store = store; self.rows = rows; self.facts = facts }
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        if let facts { await store.consume(.consentChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: facts), delivery: context))) }
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
        return context
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("g1-settings-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// Waits on concrete state: yields first so a state that is already true costs nothing, then polls every 2 ms.
/// On timeout it fails with what was awaited and stops the test; it never falls through to the next step.
private struct G1WaitTimedOut: Error {}
@MainActor private func g1Wait(_ what: String, seconds: Double = 5, file: StaticString = #filePath, line: UInt = #line,
                          _ ready: () async -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(seconds)
    var spins = 0
    while !(await ready()) {
        if ContinuousClock.now >= end { XCTFail("Timed out after \(seconds) s waiting for \(what)", file: file, line: line); throw G1WaitTimedOut() }
        spins += 1
        if spins < 50 { await Task.yield() } else { try await Task.sleep(for: .milliseconds(2)) }
    }
}

/// Window journeys are compiled locally; execution requires an admitted GUI CI runner.
@MainActor final class G1SettingsJourneys: XCTestCase {
    func testHostedDesignCaptureSettingsGeneral() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let path = environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else {
            throw XCTSkip("Design captures require an explicit output directory")
        }
        let headSHA = try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_SHA"])
        let attempt = try XCTUnwrap(environment["GITHUB_RUN_ATTEMPT"].flatMap(Int.init))
        let output = URL(fileURLWithPath: path, isDirectory: true)
        let scenario = "settings-general"
        let locale = "en-US"

        let application = NSApplication.shared
        application.setActivationPolicy(.regular)
        let app = try await entry(locale: locale)
        let window = try await settings(app, pane: "general")
        window.appearance = NSAppearance(named: .aqua)
        window.center()
        window.makeKeyAndOrderFront(nil)
        application.activate(ignoringOtherApps: true)
        try await g1Wait("the Settings window to become visible to WindowServer") {
            window.occlusionState.contains(.visible)
        }
        try await Task.sleep(for: .milliseconds(400))

        let screen = try XCTUnwrap(window.screen)
        let frame = window.frame
        guard screen.frame.contains(frame) else {
            XCTFail("Settings window \(frame) extends beyond the display \(screen.frame)")
            return
        }
        let scale = window.backingScaleFactor
        let image: CGImage
        do {
            image = try await captureSingleWindow(window, scale: scale)
        } catch {
            let failure = error as NSError
            XCTFail("ScreenCaptureKit: \(failure.domain) (\(failure.code)): \(failure.localizedDescription)")
            throw error
        }
        let bitmap = NSBitmapImageRep(cgImage: image)
        var colours: [NSColor] = []
        for row in 1...9 {
            let y = image.height * row / 10
            for column in 1...9 {
                let x = image.width * column / 10
                if let sample = bitmap.colorAt(x: x, y: y),
                   let colour = sample.usingColorSpace(.deviceRGB),
                   colour.alphaComponent > 0.9 {
                    colours.append(colour)
                }
            }
        }
        guard image.width == Int(frame.width * scale),
              image.height == Int(frame.height * scale),
              let first = colours.first,
              colours.contains(where: { $0 != first }) else {
            XCTFail("ScreenCaptureKit returned a blank or incorrectly sized Settings window")
            return
        }

        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let name = "\(scenario).png"
        let manifest: [String: Any] = [
            "scenarioID": scenario,
            "headSHA": headSHA,
            "macOSVersion": ProcessInfo.processInfo.operatingSystemVersionString,
            "displayScale": Double(scale),
            "appearance": window.effectiveAppearance.name.rawValue,
            "locale": locale,
            "windowSizePoints": ["width": Double(frame.width), "height": Double(frame.height)],
            "imageSizePixels": ["width": image.width, "height": image.height],
            "sha256": [name: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()],
            "runAttempt": attempt
        ]
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        let json = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        try json.write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
    }

    private func entry(locale: String, discoveredMembers: Int? = nil, profileURL: URL? = nil,
                       startsComposition: Bool = true, handshake: Bool = false) async throws -> EngineDockMenuApplication {
        let profile = profileURL ?? FileManager.default.temporaryDirectory.appendingPathComponent("g1-settings-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: profile, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        if let discoveredMembers {
            var projection = try XCTUnwrap(root["projection"] as? [String: Any])
            var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
            var row = try XCTUnwrap(rows.first)
            let template = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            row["name"] = ["en": "Synthetic tool", "zh": "合成工具"]
            row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["expiresAt"] = "2099-01-01T00:00:00Z"
            row["accounts"] = (0..<discoveredMembers).map { index -> [String: Any] in
                var account = template
                account["subscriptionRef"] = String(repeating: String(index + 1), count: 16)
                account["valueState"] = "current"; account["freshUntil"] = "2099-01-01T00:00:00Z"
                return account
            }
            rows = discoveredMembers == 0 ? [] : [row]
            projection["rows"] = rows; root["projection"] = projection
        }
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        var facts: WireConsentFacts?
        if handshake {
            // The captured facts with no tool scopes: the reader answered and found nothing to tick, so Done needs no choice.
            let factsCapture = capture.deletingLastPathComponent().appendingPathComponent("WireConsentFacts.json")
            var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: factsCapture)) as? [String: Any])
            object["scopes"] = [[String: Any]]()
            facts = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
        }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [locale])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"), makeClient: { _, target in G1SettingsEngine(store: target, rows: rows, facts: facts) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare()
        if startsComposition { await app.composition.start() }
        return app
    }
    private func flatten(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(flatten) }
    /// First run v1 (#881, owner 11-12 answer 3): Done opens with the reader's handshake. Wait for that state change.
    private func waitUntilEnabled(_ button: NSButton, file: StaticString = #filePath, line: UInt = #line) async throws {
        try await g1Wait("the first-run Done button to enable (reader handshake answered)", file: file, line: line) { button.isEnabled }
        XCTAssertTrue(button.isEnabled, "Done opens once the reader answered the handshake", file: file, line: line)
    }
    private func firstRun(_ app: EngineDockMenuApplication) async throws -> NSWindow {
        let before = Set(NSApplication.shared.windows.map(ObjectIdentifier.init))
        await app.restoreFirstRunIfNeeded()
        let window = try XCTUnwrap(NSApplication.shared.windows.first { !before.contains(ObjectIdentifier($0)) && $0.isVisible })
        addTeardownBlock { @MainActor in window.close() }
        return window
    }
    private func control<T: NSView>(_ id: String, in window: NSWindow, as type: T.Type) throws -> T {
        let root = try XCTUnwrap(window.contentView)
        return try XCTUnwrap(flatten(root).first { $0.accessibilityIdentifier() == id } as? T, "Missing \(id)")
    }
    private func settings(_ app: EngineDockMenuApplication, pane: String) async throws -> NSWindow {
        let before = Set(NSApplication.shared.windows.map(ObjectIdentifier.init))
        await app.settingsHost.present(paneID: pane, origin: .userInitiated)
        let window = try XCTUnwrap(NSApplication.shared.windows.first { !before.contains(ObjectIdentifier($0)) && $0.isVisible })
        addTeardownBlock { @MainActor in window.close() }
        return window
    }
    private func assertControls(_ ids: [String], in window: NSWindow) throws {
        let views = flatten(try XCTUnwrap(window.contentView))
        for id in ids { XCTAssertNotNil(views.first { $0.accessibilityIdentifier() == id }, "Missing \(id)") }
    }
    /// D371 (B5, SET-9-29): a setting this build cannot offer is not drawn at all.
    private func assertNoLabel(_ text: String, in window: NSWindow) throws {
        let fields = flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? NSTextField }
        XCTAssertFalse(fields.contains { !$0.isHiddenOrHasHiddenAncestor && $0.stringValue == text }, "\(text) is unavailable and must not be listed")
    }
    private func assertLabel(_ text: String, in window: NSWindow) throws {
        let fields = flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? NSTextField }
        XCTAssertTrue(fields.contains { !$0.isHiddenOrHasHiddenAncestor && $0.stringValue == text }, "Missing \(text)")
    }
    /// One explicit choice through the real window controller, then wait until that controller has
    /// finished the whole transaction (store commit, observer acknowledgments, UI refresh). A store
    /// receipt alone is not enough: the editor stays busy until every commit observer acknowledges.
    private func choose(_ id: String, value: String, in window: NSWindow) async throws {
        let controller = try XCTUnwrap(window.windowController as? SettingsWindowController)
        let popup = try control(id, in: window, as: NSPopUpButton.self)
        XCTAssertTrue(popup.isEnabled, "\(id) must accept the explicit choice")
        let item = try XCTUnwrap(popup.itemArray.first { ($0.representedObject as? String) == value })
        popup.select(item)
        XCTAssertTrue(popup.sendAction(popup.action, to: popup.target))
        await controller.waitForPendingSave()
        XCTAssertFalse(controller.editor.isSaving, "\(id) must settle before the next edit")
    }
    /// A slow app consumer: the store commit lands before the UI may accept the next edit.
    @MainActor private final class Acknowledgments { var count = 0 }
    private func delayAcknowledgments(_ app: EngineDockMenuApplication) -> @MainActor () -> Int {
        let acknowledged = Acknowledgments()
        let editor = app.settingsHost.application.editor
        let id = editor.observeCommittedEdits { _ in
            try? await Task.sleep(for: .milliseconds(150)); acknowledged.count += 1
        }
        addTeardownBlock { @MainActor in editor.removeCommitObserver(id) }
        return { acknowledged.count }
    }
    func testG1_FR_9_02_FirstRunPrivacyText() async throws {
        for (locale, expected) in [("en-US", "Nothing on this Mac is uploaded; only public data is downloaded"), ("zh-CN", "不上传任何本机数据，只下载公开数据")] {
            let app = try await entry(locale: locale)
            let window = try await firstRun(app)
            let privacy = try control("firstRun.privacy", in: window, as: NSTextField.self)
            XCTAssertEqual(privacy.stringValue, expected)
            XCTAssertFalse(privacy.isHiddenOrHasHiddenAncestor)
            XCTAssertEqual(privacy.accessibilityValue() ?? privacy.accessibilityLabel(), expected)
        }
    }

    func testG1_FR_9_03_PublicRecommendationFollowsPrivacy() async throws {
        for locale in ["en-US", "zh-CN"] {
            let app = try await entry(locale: locale)
            let window = try await firstRun(app)
            let privacy = try control("firstRun.privacy", in: window, as: NSTextField.self)
            let line = try control("firstRun.publicRecommendation", in: window, as: NSTextField.self)
            XCTAssertFalse(line.isHiddenOrHasHiddenAncestor)
            XCTAssertEqual(line.stringValue, locale.hasPrefix("zh") ? "推荐用的是 ModelPlan 公开发布的模型数据，不会上传你的使用记录。" : "Recommendations use ModelPlan's published model data; your usage never leaves this Mac.")
            let privacyFrame = privacy.convert(privacy.bounds, to: nil)
            let recommendationFrame = line.convert(line.bounds, to: nil)
            XCTAssertLessThan(recommendationFrame.midY, privacyFrame.midY)
        }
    }

    func testG1_FR_9_06_LoginChoiceDefaultAndCompletion() async throws {
        for enabled in [true, false] {
            let app = try await entry(locale: "en-US", handshake: true)
            let window = try await firstRun(app)
            let login = try control("firstRun.login", in: window, as: NSButton.self)
            let done = try control("firstRun.done", in: window, as: NSButton.self)
            try await waitUntilEnabled(done)
            XCTAssertEqual(login.state, .on)
            XCTAssertEqual(login.accessibilityHelp(), "You can turn this off in Settings")
            // FR-9-11: the login choice and Done share the footer row, the choice on the left.
            XCTAssertLessThan(login.convert(login.bounds, to: nil).minX, done.convert(done.bounds, to: nil).minX)
            XCTAssertLessThan(abs(login.convert(login.bounds, to: nil).midY - done.convert(done.bounds, to: nil).midY), 40)
            if !enabled { XCTAssertTrue(login.isEnabled); login.performClick(nil) }
            done.performClick(nil)
            try await g1Wait("onboarding to be saved as completed") { await app.foundationStore.snapshot().preferences.onboarding.completed }
            let saved = await app.foundationStore.snapshot()
            XCTAssertTrue(saved.preferences.onboarding.completed)
            XCTAssertEqual(saved.preferences.openAtLogin, enabled)
        }
    }

    // G3-24 (owner ledger): on a fresh profile the first-run sheet appears by itself on the normal launch
    // path, and never again once onboarding is complete. Nothing here calls restoreFirstRunIfNeeded():
    // the lifecycle's ready step does (EngineDockMenuApplication.startLifecycle onReady), exactly as
    // applicationDidFinishLaunching starts it; only the OS signal sources are synthetic.
    private func launch(_ app: EngineDockMenuApplication) {
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
    }
    private func firstRunWindowNow(after before: Set<ObjectIdentifier>) -> NSWindow? {
        NSApplication.shared.windows.first(where: { window in
            !before.contains(ObjectIdentifier(window)) && window.isVisible &&
                (window.contentView.map { flatten($0).contains { $0.accessibilityIdentifier() == "firstRun.done" } } ?? false)
        })
    }
    /// Absence check: the relaunch is already at its ready step, and the sheet must still not appear within 1.5 s.
    private func firstRunWindow(after before: Set<ObjectIdentifier>, seconds: Double) async throws -> NSWindow? {
        let end = ContinuousClock.now + .seconds(seconds)
        repeat {
            if let window = firstRunWindowNow(after: before) { return window }
            try await Task.sleep(for: .milliseconds(20))
        } while ContinuousClock.now < end
        return nil
    }
    func testG1_G3_24_FirstRunAppearsOnlyUntilOnboardingCompletes() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("g1-g3-24-" + UUID().uuidString)
        XCTAssertFalse(FileManager.default.fileExists(atPath: profile.path), "Precondition: a fresh synthetic profile")
        let before = Set(NSApplication.shared.windows.map(ObjectIdentifier.init))
        let app = try await entry(locale: "en-US", profileURL: profile, startsComposition: false, handshake: true)
        XCTAssertEqual(app.settingsHost.application.editor.snapshot?.preferences.onboarding.completed, false)
        launch(app)
        try await g1Wait("the normal launch to present the first-run sheet on a fresh profile") { firstRunWindowNow(after: before) != nil }
        let window = try XCTUnwrap(firstRunWindowNow(after: before), "The normal launch must present the first-run sheet on a fresh profile")
        addTeardownBlock { @MainActor in window.close() }
        XCTAssertFalse(app.lifecyclePaused)
        let done = try control("firstRun.done", in: window, as: NSButton.self)
        try await waitUntilEnabled(done); done.performClick(nil)
        try await g1Wait("onboarding to be saved as completed") { await app.foundationStore.snapshot().preferences.onboarding.completed }
        let saved = await app.foundationStore.snapshot()
        XCTAssertTrue(saved.preferences.onboarding.completed)
        window.close(); await app.stopLifecycle(); await app.composition.stop()

        let relaunchBefore = Set(NSApplication.shared.windows.map(ObjectIdentifier.init))
        let reopened = try await entry(locale: "en-US", profileURL: profile, startsComposition: false, handshake: true)
        launch(reopened)
        try await g1Wait("the relaunch to reach the ready step") { !reopened.lifecyclePaused }
        XCTAssertFalse(reopened.lifecyclePaused, "Precondition: the relaunch reached the ready step that restores first run")
        let again = try await firstRunWindow(after: relaunchBefore, seconds: 1.5)
        XCTAssertNil(again, "A completed profile must not get the first-run sheet again")
        again?.close(); await reopened.stopLifecycle()
    }

    /// SET-9-08 as amended by owner decision D87 item 1 (G3-68, #788): the Quota Gauges pane keeps
    /// Display / Numbers / Position; the shared subscription Order group heads Settings > Subscriptions.
    func testG1_SET_9_08_DockSectionHeadings() async throws {
        for (locale, expected, order) in [
            ("en-US", ["Display", "Numbers", "Position"], "Order"),
            ("zh-CN", ["显示", "数字", "位置"], "顺序")
        ] {
            func isHeading(_ label: String, _ heading: String) -> Bool { label == heading || label.hasSuffix(" · " + heading) }
            let app = try await entry(locale: locale)
            let window = try await settings(app, pane: "dock")
            let labels = flatten(try XCTUnwrap(window.contentView)).compactMap { ($0 as? NSTextField)?.stringValue }
            for heading in expected {
                XCTAssertTrue(labels.contains { isHeading($0, heading) }, "Missing Dock section \(heading)")
            }
            let shown = flatten(try XCTUnwrap(window.contentView)).compactMap { field -> String? in
                guard let field = field as? NSTextField, !field.isHiddenOrHasHiddenAncestor else { return nil }
                return field.stringValue
            }
            XCTAssertFalse(shown.contains { isHeading($0, order) }, "D87: the Order section is no longer in the Quota Gauges pane (\(locale))")
            try XCTUnwrap(window.windowController as? SettingsWindowController).selectPane("subscriptions")
            let subscriptionLabels = flatten(try XCTUnwrap(window.contentView)).compactMap { field -> String? in
                guard let field = field as? NSTextField, !field.isHiddenOrHasHiddenAncestor else { return nil }
                return field.stringValue
            }
            // D87/D89: the Order section is replaced by the order controls on the Subscriptions rows; the legacy heading is gone there too.
            XCTAssertFalse(subscriptionLabels.contains { isHeading($0, order) }, "D87: Subscriptions shows order on its rows, not a separate Order section (\(locale))")
        }
    }

    /// WP-16 / SET-9-51: the Subscriptions pane shows the "My subscriptions" section and, when there are detected tools, its siblings.
    func testG1_WP16_SubscriptionsPaneSectionHeadings() async throws {
        for (locale, mine) in [("en-US", "My subscriptions"), ("zh-CN", "我的订阅")] {
            let app = try await entry(locale: locale)
            let window = try await settings(app, pane: "subscriptions")
            let labels = flatten(try XCTUnwrap(window.contentView)).compactMap { ($0 as? NSTextField)?.stringValue }
            XCTAssertTrue(labels.contains { $0 == mine || $0.hasSuffix(" · " + mine) }, "Missing \(mine) (\(locale))")
            XCTAssertFalse(labels.contains("Detected, not added"), "old heading text is gone (\(locale))")
        }
    }

    func testG1_SET_9_03_GeneralLoginChoiceDefaultsOn() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "general")
        let login = try control("settings.login", in: window, as: NSPopUpButton.self)
        XCTAssertEqual(login.selectedItem?.representedObject as? String, "true")
        let saved = await app.foundationStore.snapshot()
        XCTAssertTrue(saved.preferences.openAtLogin)
    }

    func testG1_SET_9_05_GeneralControlsArePresent() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "general")
        let views = flatten(try XCTUnwrap(window.contentView))
        for id in ["settings.language", "settings.menuDisplay", "settings.openShortcut", "settings.dockShortcut", "settings.resetHints"] {
            let view = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == id }, "Missing \(id)")
            XCTAssertFalse(view.isHiddenOrHasHiddenAncestor)
        }
    }

    // SET-9-07 (automatic update checks) and SET-9-20 (manual check) are removed in v1 by D16.
    // The normal entry must not offer any update control, in either language, on any pane.
    func testG1_SET_9_07_D16_NoUpdateControlsInV1() async throws {
        for locale in ["en-US", "zh-CN"] {
            let app = try await entry(locale: locale)
            let window = try await settings(app, pane: "general")
            for pane in SettingsStructure.task65.panes {
                await app.settingsHost.present(paneID: pane.id, origin: .userInitiated)
                let views = flatten(try XCTUnwrap(window.contentView)).filter { !$0.isHiddenOrHasHiddenAncestor }
                for id in ["settings.automaticUpdates", "settings.updateStatus"] {
                    XCTAssertFalse(views.contains { $0.accessibilityIdentifier() == id }, "\(pane.id) offers \(id)")
                }
                let labels = views.compactMap { ($0 as? NSTextField)?.stringValue ?? ($0 as? NSButton)?.title }
                for title in ["Check for updates automatically", "App updates", "自动检查更新", "应用更新"] {
                    XCTAssertFalse(labels.contains(title), "\(pane.id) shows \(title)")
                }
            }
        }
    }

    func testG1_SET_9_19_PrivacyDefaultsAndRetentionLabels() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "privacy")
        let projectNames = try control("settings.projectNames", in: window, as: NSPopUpButton.self)
        XCTAssertEqual(projectNames.selectedItem?.representedObject as? String, "true")
        let saved = await app.foundationStore.snapshot()
        XCTAssertTrue(saved.preferences.showProjectNames)
        let copy = flatten(try XCTUnwrap(window.contentView)).compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator: " ")
        XCTAssertTrue(copy.contains("35")); XCTAssertTrue(copy.contains("371"))
    }

    // The synthetic bundle has no packaged notices; packaged provenance remains a separate check.
    func testG1_SET_9_22_MissingLicenseBundleIsDisclosed() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "about")
        let views = flatten(try XCTUnwrap(window.contentView))
        let notice = try XCTUnwrap(views.first { $0.accessibilityIdentifier() == "settings.licenses.text" } as? NSScrollView)
        let text = try XCTUnwrap(notice.documentView as? NSTextView)
        XCTAssertTrue(text.string.contains("Bundled licence notices could not be loaded"))
        XCTAssertTrue(text.string.contains("ModelPlan"))
    }

    func testG1_SET_9_25_ExcludedSettingsStayAbsent() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "general")
        for pane in SettingsStructure.task65.panes {
            await app.settingsHost.present(paneID: pane.id, origin: .userInitiated)
            let views = flatten(try XCTUnwrap(window.contentView)).filter { !$0.isHiddenOrHasHiddenAncestor }
            let labels = views.compactMap { view -> String? in
                if let text = view as? NSTextField { return text.stringValue }
                if let button = view as? NSButton { return button.title }
                return nil
            }
            XCTAssertFalse(labels.isEmpty, "The visible pane must contain controls or labels")
            let titles = Set(labels.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() })
            for forbidden in ["sign in", "cookies", "api keys", "money estimates", "floating dock", "mascots", "proxy", "refresh interval", "custom identity colour", "column tint"] {
                XCTAssertFalse(titles.contains(forbidden), "Unexpected setting: \(forbidden)")
            }
        }
    }

    func testG1_SET_9_23_DockDiagramsHaveExpectedRolesAndWidth() async throws {
        let app = try await entry(locale: "en-US", discoveredMembers: 2)
        let window = try await settings(app, pane: "dock")
        let diagrams = flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? SettingsDiagramView }.filter { !$0.isHiddenOrHasHiddenAncestor }
        let roles = diagrams.map { diagram -> String in
            switch diagram.input {
            case .edge: return "edge"
            case .percentages: return "percentages"
            case .autoCollapse: return "autoCollapse"
            case .size: return "size"
            case .quotaWindow: return "quotaWindow"
            }
        }
        XCTAssertEqual(roles.count, 5)
        XCTAssertEqual(Set(roles), Set(["edge", "percentages", "autoCollapse", "size", "quotaWindow"]))
        for diagram in diagrams { XCTAssertEqual(diagram.bounds.width, 96, accuracy: 0.01) }
    }

    func testG1_SET_9_04_NativeLoginItemOperation() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "general")
        try assertControls(["settings.login"], in: window)
        XCTAssertNil(app.loginServiceAdapter, "The synthetic non-app bundle must not register a system login item")
        throw XCTSkip("Native SMAppService operations and denial require a separately admitted system test")
    }

    func testG1_SET_9_06_RealShortcutOperationAndPersistence() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "general")
        try assertControls(["settings.openShortcut", "settings.dockShortcut"], in: window)
        throw XCTSkip("Global shortcut input and resulting host actions require an admitted GUI session")
    }

    func testG1_SET_9_10_DockNumbersAndEventPresentation() async throws {
        let app = try await entry(locale: "en-US", discoveredMembers: 2)
        let window = try await settings(app, pane: "dock")
        try assertControls(["settings.showPercentages", "settings.percentageMode", "settings.redBelow", "settings.sliverAlert"], in: window)
        let acknowledged = delayAcknowledgments(app)
        try await choose("settings.showPercentages", value: "false", in: window)
        var saved = await app.foundationStore.snapshot()
        XCTAssertFalse(saved.preferences.showPercentages)
        XCTAssertEqual(app.composition.dock.currentMenuBarPreferences?.showPercentages, false)
        try await choose("settings.percentageMode", value: "used", in: window)
        saved = await app.foundationStore.snapshot()
        XCTAssertEqual(saved.preferences.percentageMode, .used)
        try await choose("settings.redBelow", value: "15", in: window)
        saved = await app.foundationStore.snapshot()
        XCTAssertEqual(saved.preferences.redBelow, 15)
        XCTAssertEqual(app.composition.dock.currentMenuBarPreferences?.redBelow, 15)
        XCTAssertEqual(acknowledged(), 3, "each chained edit waited for the slow consumer's acknowledgment")
        throw XCTSkip("Actual widget values, event dots, per-member pin and relaunch remain unverified")
    }

    func testG1_SET_9_11_DockPositionAndDisplayBehaviour() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "dock")
        try assertControls(["settings.dockDisplay", "settings.dockEdge", "settings.fullscreen", "settings.activeDisplay"], in: window)
        try assertNoLabel("Hide from capture", in: window)
        try await choose("settings.dockEdge", value: "left", in: window)
        let saved = await app.foundationStore.snapshot()
        XCTAssertEqual(saved.preferences.dockEdge, .left)
        XCTAssertEqual(app.composition.dock.currentMenuBarPreferences?.dockEdge, .left)
        throw XCTSkip("Multi-display placement and actual fullscreen/capture behaviour require an admitted GUI session")
    }

    func testG1_SET_9_12_CaptureVisibilityPersists() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "dock")
        try assertNoLabel("Hide from capture", in: window)
        throw XCTSkip("Actual widget sharing state and relaunch require an admitted GUI session")
    }

    func testG1_SET_9_13_SubscriptionOrderChangesAndReset() async throws {
        let app = try await entry(locale: "en-US", discoveredMembers: 3)
        // D87 item 1 (G3-68, #788) and slice 6: the order and visibility controls live in Settings > Subscriptions. This
        // journey presses the production window's own buttons; nothing here replaces the rows context or its actions.
        let window = try await settings(app, pane: "subscriptions")
        let editor = app.settingsHost.application.editor
        var ids: [String] = []
        try await g1Wait("two verified subscriptions and the first Down button", seconds: 5) {
            ids = editor.context.subscriptions.filter { !$0.isUnstable }.map(\.id)
            return ids.count >= 2 && (window.contentView.map { flatten($0).contains { $0.accessibilityIdentifier() == "subscriptions.down." + ids[0] } } ?? false)
        }
        XCTAssertGreaterThanOrEqual(ids.count, 2, "the app's own rows give at least two verified subscriptions")
        guard ids.count >= 2 else { return }
        let controller = try XCTUnwrap(window.windowController as? SettingsWindowController)
        func press(_ id: String) async throws {
            let button = try control(id, in: window, as: NSButton.self)
            XCTAssertTrue(button.isEnabled, "\(id) is enabled")
            button.performClick(nil)
            await controller.waitForPendingSave()
        }
        func order() async -> [String] {
            let saved = await app.foundationStore.snapshot().preferences
            return (try? saved.presentedSubscriptionIDs(editor.context.subscriptions.filter { !$0.isUnstable }.map(\.id), includingHidden: true)) ?? []
        }
        let initial = await order()
        XCTAssertEqual(Array(initial.prefix(2)), Array(ids.prefix(2)))
        // SET-9-13: down moves the first subscription one place; Reset order restores the default.
        try await press("subscriptions.down." + ids[0])
        let moved = await order()
        XCTAssertEqual(moved.first, ids[1], "the second subscription is now first")
        try await press("subscriptions.resetOrder")
        let reset = await order()
        XCTAssertEqual(reset, initial, "Reset order restores the shared order")
        // SET-9-16: the visibility switch is a display edit saved in the preferences; it never touches reading consent.
        let consentBefore = app.scopeConsentEntry.controller.phase
        try await press("subscriptions.visible." + ids[0])
        let hidden = await app.foundationStore.snapshot().preferences.subscriptions.hiddenIDs
        XCTAssertTrue(hidden.contains(ids[0]), "switching a row off hides it from the widget list")
        let cockpit = CockpitConsoleOwner(bundle: FileManager.default.temporaryDirectory, settingsStore: app.foundationStore)
        cockpit.adoptAppearance(await app.foundationStore.snapshot(), applied: app.composition.latestSettings)
        XCTAssertTrue(cockpit.appearance.hiddenMembers.contains(ids[0]), "the real Settings switch reaches cockpit appearance")
        if case .idle = consentBefore, case .idle = app.scopeConsentEntry.controller.phase {} else { XCTFail("visibility and order never ask for reading consent") }
    }

    func testG1_SET_9_15_AppearanceAndAccessibilityApplyLive() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "appearance")
        try assertControls(["settings.motion", "settings.transparency"], in: window)
        let snapshot = await app.foundationStore.snapshot()
        XCTAssertEqual(snapshot.preferences.motion, .system)
        XCTAssertEqual(snapshot.preferences.transparency, .system)
        let acknowledged = delayAcknowledgments(app)
        try await choose("settings.motion", value: "on", in: window)
        var saved = await app.foundationStore.snapshot()
        XCTAssertEqual(saved.preferences.motion, .on)
        try await choose("settings.transparency", value: "on", in: window)
        saved = await app.foundationStore.snapshot()
        XCTAssertEqual(saved.preferences.transparency, .on)
        XCTAssertEqual(acknowledged(), 2, "each chained edit waited for the slow consumer's acknowledgment")
        throw XCTSkip("Theme and accessibility effects on all open surfaces and relaunch remain unverified")
    }

    func testG1_SET_9_18_NotificationKindsDispatch() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "notifications")
        try assertControls(["settings.notificationConsent", "settings.reset"], in: window)
        throw XCTSkip("Notification authorization and matching/nonmatching delivery require an admitted system test")
    }

    func testG1_SET_9_24_SettingsDiagramMotionAndReduceMotion() async throws {
        let app = try await entry(locale: "en-US", discoveredMembers: 2)
        let window = try await settings(app, pane: "dock")
        let diagrams = flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? SettingsDiagramView }
        XCTAssertFalse(diagrams.isEmpty)
        throw XCTSkip("Actual hover, focus, value-change timing and Reduce Motion require controlled GUI input")
    }

    func testG1_SET_9_27_SettingsPersistAcrossRestart() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("g1-relaunch-" + UUID().uuidString)
        let app = try await entry(locale: "en-US", profileURL: profile)
        let window = try await settings(app, pane: "general")
        try assertControls(["settings.language", "settings.menuDisplay"], in: window)
        try await choose("settings.language", value: "zh-CN", in: window)
        let saved = await app.foundationStore.snapshot()
        XCTAssertEqual(saved.preferences.language, .chinese)
        window.close(); await app.composition.stop()
        let reopened = try await entry(locale: "en-US", profileURL: profile)
        XCTAssertEqual(reopened.settingsHost.application.editor.snapshot?.preferences.language, .chinese)
        throw XCTSkip("One actual edit per pane, relaunch and all downstream consumers remain unverified")
    }

    func testG1_SET_9_28_SignedBuildNoticeApplicability() async throws {
        let app = try await entry(locale: "en-US")
        let window = try await settings(app, pane: "about")
        try assertControls(["settings.licenses.text"], in: window)
        throw XCTSkip("Signed/unsigned packaged build comparison requires separately authorized signed artifacts")
    }
}
