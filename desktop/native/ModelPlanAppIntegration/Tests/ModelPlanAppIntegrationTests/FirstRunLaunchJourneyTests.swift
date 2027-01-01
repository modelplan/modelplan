// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Synthetic engine with a start gate, so a test decides when the reader "answers". Nothing on the machine is read.
private actor LaunchEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, facts: WireConsentFacts, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "fr-launch", floor: .init(storeEpoch: "fr-launch", generation: 1), revision: 1)
    private var released = false, stoppedWhileGated = false
    private var gate: CheckedContinuation<Void, Never>?
    private var grants: [WireConsentGrantParams] = []
    private(set) var starts = 0
    private var failStart: Bool
    init(store: EngineStore, facts: WireConsentFacts, rows: WireRowsSnapshot, failStart: Bool = false) {
        self.store = store; self.facts = facts; self.rows = rows; self.failStart = failStart
    }
    /// The reader answers its handshake.
    func release() { released = true; gate?.resume(); gate = nil }
    /// The next start is held until `release`, instead of failing.
    func stopFailing() { failStart = false }
    func recordedGrants() -> [WireConsentGrantParams] { grants }
    func deliverRows(_ snapshot: WireRowsSnapshot? = nil) async throws {
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: snapshot ?? rows), delivery: context), invalidRowCount: 0))
    }
    func start() async throws -> EngineDeliveryContext {
        starts += 1
        if failStart { throw EngineClientError.notReady }
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            if !released { await withCheckedContinuation { gate = $0 } }
            try Task.checkCancellation()
        } onCancel: {
            Task { await self.stop() }
        }
        if stoppedWhileGated { stoppedWhileGated = false; throw CancellationError() }
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.consentChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: facts), delivery: context)))
        try await deliverRows()
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    /// macrevb-881-3: resume a pending start so lifecycle teardown (stopAndWait) can finish.
    func stop() async { if let pending = gate { gate = nil; stoppedWhileGated = true; pending.resume() } }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion {
        .init(requestID: .string("fr-rows"))
    }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("fr-facts")) }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
        grants.append(request); return .init(requestID: .string(request.requestId))
    }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// In place of the first-run window: what the launch shows, hides and focuses.
@MainActor private final class FirstRunProbe: SettingsWindowSurface, FirstRunFrontRaising, FirstRunClosing, FirstRunFocusing {
    var shows = 0, hides = 0, raises = 0, focus: String?
    var shownPanes: [String?] = []
    var onClosed: (@MainActor () -> Void)?
    func prepare() async {}
    func show(paneID: String?) { shows += 1; shownPanes.append(paneID) }
    func hide() { hides += 1 }
    func raiseToFront() { raises += 1 }
}

/// In place of the bundled engine's `consent` command: a store without a decision, and whether it answers.
private actor GateProbe {
    var fails: Bool
    private(set) var calls: [[String]] = []
    init(fails: Bool = false) { self.fails = fails }
    private var held = false, waiting: [CheckedContinuation<Void, Never>] = []
    func answer(_ value: Bool) { fails = !value }
    /// The command does not answer until `letGo`.
    func hold() { held = true }
    func letGo() { held = false; waiting.forEach { $0.resume() }; waiting = [] }
    func run(_ arguments: [String]) async throws -> Data {
        calls.append(arguments)
        if held { await withCheckedContinuation { waiting.append($0) } }
        if fails { throw FirstRunConsentGate.Failure.refused }
        return Data(#"{"ok":true}"#.utf8)
    }
    nonisolated var gate: FirstRunConsentGate { .init { [self] in try await run($0) } }
}

/// #2976: the one-page first run at the real launch order. The permission store waits for each tool first, then the page
/// shows once, then the engine starts; the Quota Bar, the cockpit prewarm and the menu bar follow.
/// Every test goes through the normal entry (`EngineRowsEntry.make`, `beginSetupAtLaunch`).
@MainActor final class FirstRunLaunchJourneyTests: XCTestCase {
    private func captures() -> URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures", isDirectory: true).standardizedFileURL
    }
    private func facts(state: String) throws -> WireConsentFacts {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures().appendingPathComponent("WireConsentFacts.json"))) as? [String: Any])
        let base = try XCTUnwrap((object["scopes"] as? [[String: Any]])?.first)
        object["scopes"] = [("codex.local_history", "codex", "local_log"), ("codex.runtime_usage", "codex", "runtime_rpc")].map { id, tool, route -> [String: Any] in
            var scope = base
            scope["scope"] = id; scope["tool"] = tool; scope["route"] = route; scope["state"] = state; scope["detected"] = true
            scope["retired"] = false; scope["defaultCheck"] = true; scope["cleanupPending"] = false
            scope.removeValue(forKey: "disabledReason"); scope.removeValue(forKey: "keychain")
            return scope
        }
        return try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
    }
    /// The captured Codex row, with its account windows, on the Dock and menu surfaces; `empty` has no row at all.
    private func rows(empty: Bool = false) throws -> WireRowsSnapshot {
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures().appendingPathComponent("WireRowsSnapshot.json"))) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]; rows[0]["expiresAt"] = "2099-01-01T00:00:00Z"
        projection["rows"] = empty ? [[String: Any]]() : rows; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }
    private struct Launch { let app: EngineDockMenuApplication; let engine: LaunchEngine; let page: FirstRunProbe; let settings: FirstRunProbe; let profile: URL }
    private func make(profile: URL? = nil, failStart: Bool = false, emptyRows: Bool = false,
                      state: String = "unset", gate: GateProbe? = nil, locale: String = "en-US", prepares: Bool = true,
                      recoveryNotices: (@MainActor (SettingsRecoveryNotice.Message) -> Void)? = nil) async throws -> Launch {
        let profile = profile ?? FileManager.default.temporaryDirectory.appendingPathComponent("first-run-launch-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [locale])
        let consent = try facts(state: state), snapshot = try rows(empty: emptyRows)
        final class Holder: @unchecked Sendable { var engine: LaunchEngine? }
        let holder = Holder(), page = FirstRunProbe(), settings = FirstRunProbe()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]),
            settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: false, dockEnvironment: normalEntryTestEnvironment,
            makeClient: { _, target in
                let value = LaunchEngine(store: target, facts: consent, rows: snapshot, failStart: failStart)
                holder.engine = value; return value
            }, makeSettingsSurface: { _ in settings }, activateSettings: {})
        app.makeFirstRunSurface = { _ in page }
        app.firstRunConsentGate = gate?.gate
        if let recoveryNotices { app.presentSettingsRecoveryNotice = recoveryNotices }
        tearDownOnMain {
            app.settingsHost.suspend()
            app.settingsHost.closeFirstRun()
            await gate?.letGo()
            await holder.engine?.release()
            await app.stopLifecycle(); await app.composition.stop(); app.composition.dock.close()
        }
        if prepares { await app.prepare() }
        return Launch(app: app, engine: try XCTUnwrap(holder.engine), page: page, settings: settings, profile: profile)
    }
    /// Keep the real status item in setup for the duration of the tooltip capture.
    func withSetupTooltip(_ capture: @MainActor (NSStatusBarButton) async throws -> Void) async throws {
        let gate = GateProbe()
        await gate.hold()
        let app = try await make(gate: gate, locale: "zh-CN").app
        app.installStatusItem()
        defer { app.removeStatusItem() }
        let setup = Task { await app.beginSetupAtLaunch() }
        do {
            try await wait { app.setupActive }
            let button = try XCTUnwrap(app.statusButtonForTesting)
            XCTAssertEqual(button.toolTip, "还没设置完 · 点按回到首次设置")
            try await capture(button)
        } catch {
            await gate.letGo()
            await setup.value
            throw error
        }
        await gate.letGo()
        await setup.value
    }

    private func startLifecycle(_ app: EngineDockMenuApplication, local: NotificationCenter = NotificationCenter(),
                                displayIDs: @escaping @MainActor () -> Set<UInt32> = { [1] }, preparing: Bool = false) {
        app.startLifecycle(workspace: NotificationCenter(), local: local, lockEvents: NotificationCenter(),
                           displayIDs: displayIDs, onConsole: { true }, displaysAsleep: { _ in false }, preparing: preparing)
    }
    private func widgetIsPainted(_ app: EngineDockMenuApplication) -> Bool {
        app.composition.dock.edgePresentation?.paintedFrame != nil
    }
    private func wait(seconds: Double = 5, file: StaticString = #filePath, line: UInt = #line, _ predicate: @escaping @MainActor () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(seconds)
        while !predicate(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(predicate(), "condition not reached", file: file, line: line)
    }
    private func saved(_ app: EngineDockMenuApplication) async -> Bool {
        await app.foundationStore.snapshot().preferences.onboarding.completed
    }
    private func startFailed(_ app: EngineDockMenuApplication) -> Bool {
        if case .unavailable = app.lifecycleState?.presentation { return true }
        return false
    }
    private func menuTitles(_ app: EngineDockMenuApplication) throws -> [String] {
        try XCTUnwrap(app.liveStatusMenu).items.filter { !$0.isSeparatorItem }.map(\.title)
    }

    func testThePageComesOnceBeforeTheEngineAndNeverOnTheSecondLaunch() async throws {
        // The order of applicationDidFinishLaunching: the OS observer first, then preparation, the page and the engine.
        let gate = GateProbe()
        let launch = try await make(gate: gate, prepares: false)
        let app = launch.app
        var released = 0
        app.releaseCockpitPrewarm = { released += 1 }
        startLifecycle(app, preparing: true)
        await app.startEngineAlongsidePreparation()
        await app.prepare()
        XCTAssertEqual(launch.page.shows, 0)
        XCTAssertFalse(widgetIsPainted(app), "restoring the settings does not bring the Quota Bar before the page")
        XCTAssertEqual(released, 0, "the prewarm does not compete with the first page")
        await app.beginSetupAtLaunch()
        XCTAssertEqual(launch.page.shows, 1); XCTAssertEqual(launch.page.raises, 1, "it comes to the front")
        let asked = await gate.calls
        XCTAssertEqual(asked, [["consent", "first-run", "--json"]], "every tool waits for its own consent")
        let startsBefore = await launch.engine.starts
        XCTAssertEqual(startsBefore, 0, "nothing was read when the page came up")
        let isSaved = await saved(app)
        XCTAssertTrue(isSaved, "shown is saved at once: quitting without closing does not bring it back")
        XCTAssertFalse(app.setupActive); XCTAssertEqual(released, 1)
        startLifecycle(app)
        await launch.engine.release()
        try await wait { !app.lifecyclePaused && self.widgetIsPainted(app) }
        XCTAssertEqual(launch.page.shows, 1); XCTAssertEqual(launch.page.hides, 0, "the engine's start does not close the page")
        launch.page.onClosed?()
        await app.restoreFirstRunIfNeeded()
        XCTAssertEqual(launch.page.shows, 1, "a page that the user closed stays closed")
        let grants = await launch.engine.recordedGrants()
        XCTAssertTrue(grants.isEmpty, "showing and closing the page allows nothing")
        await app.stopLifecycle()

        let secondGate = GateProbe()
        let next = try await make(profile: launch.profile, gate: secondGate, prepares: false)
        startLifecycle(next.app, preparing: true)
        await next.app.startEngineAlongsidePreparation()
        await next.app.prepare()
        await next.app.beginSetupAtLaunch()
        startLifecycle(next.app); await next.engine.release()
        try await wait { !next.app.lifecyclePaused && self.widgetIsPainted(next.app) }
        try await Task.sleep(for: .milliseconds(200))
        // The menu is written after the widget paints; a busy Mac does this late (#4477).
        try await wait(seconds: 10) { next.app.liveStatusMenu?.items.contains { $0.title == "Open Deck" } == true }
        XCTAssertEqual(next.page.shows, 0, "a second launch shows no invitation")
        let secondCalls = await secondGate.calls
        XCTAssertTrue(secondCalls.isEmpty, "a profile that has seen it keeps its permission store untouched")
        XCTAssertFalse(next.app.setupActive)
        XCTAssertTrue(try menuTitles(next.app).contains("Open Deck"), "the normal menu")
    }

    /// The gate is part of the shipped entry, not of a test's wiring.
    func testTheRealEntryAsksItsOwnEngineForThePermissionStore() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-gate-wiring-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let engine = root.appendingPathComponent("engine")
        try Data("""
        #!/bin/sh
        echo "$@" >> "$0.calls"
        if [ "$2" = first-run ]; then echo '{"ok":true}'; else exit 1; fi
        """.utf8).write(to: engine)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: engine.path)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: engine, applicationVersion: "synthetic", allowedEnvironment: [:]),
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en-US"]),
            createsNativePanels: false, cockpitEntryEnabled: false, dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        defer { app.composition.dock.close() }
        let passed = await app.passFirstRunConsentGate()
        XCTAssertTrue(passed)
        XCTAssertEqual(try String(contentsOf: root.appendingPathComponent("engine.calls"), encoding: .utf8),
                       "consent first-run --json\n")
    }

    /// No confirmed permission store: no page that promises to wait, no engine, and nothing saved. The menu says that setup
    /// did not finish and is the way to try again; its other words stay for the time in which setup really runs.
    func testWithoutAConfirmedStoreNoEngineStartsAndTheIconTriesAgain() async throws {
        let words: [(String, [String], [String])] = [
            ("en-US", ["ModelPlan is setting up\u{2026}", "Continue Setup\u{2026}", "About ModelPlan", "Quit ModelPlan"],
             ["Setup did not finish \u{00B7} nothing was read", "Try Again\u{2026}", "About ModelPlan", "Quit ModelPlan"]),
            ("zh-CN", ["ModelPlan 还在初次设置\u{2026}", "继续设置\u{2026}"],
             ["设置没有完成 \u{00B7} 什么都没读", "重试\u{2026}"]),
        ]
        for (locale, running, failed) in words {
            let gate = GateProbe(fails: true)
            await gate.hold()
            let launch = try await make(gate: gate, locale: locale)
            let app = launch.app
            func titles() -> [String] { Array(((try? menuTitles(app)) ?? []).prefix(running.count)) }
            let setup = Task { await app.beginSetupAtLaunch() }
            tearDownOnMain { await gate.letGo(); await setup.value }
            try await wait { app.setupActive }
            XCTAssertEqual(titles(), running, "setup runs")
            await gate.letGo()
            await setup.value
            XCTAssertEqual(titles(), failed, "the attempt is over")
            startLifecycle(app); await launch.engine.release()
            try await wait { self.startFailed(app) }
            XCTAssertEqual(launch.page.shows, 0)
            XCTAssertTrue(app.setupActive); XCTAssertFalse(widgetIsPainted(app))
            let starts = await launch.engine.starts
            XCTAssertEqual(starts, 0, "the engine reads by default, so it may not start")
            let isSaved = await saved(app)
            XCTAssertFalse(isSaved, "the next launch asks again")
            XCTAssertEqual(titles(), failed)
            let button = NSButton()
            app.applyStatusContent(to: button, detail: "")
            XCTAssertEqual(button.title, "\u{00B7}\u{00B7}\u{00B7}", "three small dots, never a number")
            await gate.answer(true); await gate.hold()
            let item = try XCTUnwrap(app.liveStatusMenu?.items.first { $0.title == failed[1] })
            _ = (item.target as? NSObject)?.perform(item.action, with: item)
            try await wait { titles() == running }
            await gate.letGo()
            try await wait { launch.page.shows == 1 && !app.lifecyclePaused }
            let startsAfter = await launch.engine.starts
            XCTAssertEqual(startsAfter, 1, "the held start follows")
            let savedAfter = await saved(app)
            XCTAssertTrue(savedAfter)
        }
    }

    /// What the page is told while there is no list: the engine still looks, it failed and nothing was read, or it is
    /// starting again after "Try again". Its words for each are in te-first-run.spec.mjs.
    func testThePageSaysWhetherTheEngineLooksOrFailedAndTryAgainStartsIt() async throws {
        let launch = try await make(failStart: true, emptyRows: true)
        let app = launch.app, host = app.settingsHost
        let page = TEManagedSubscriptions(entry: app.scopeConsentEntry, editor: host.application.editor, focus: nil, firstRun: true)
        func engine() -> String? { host.firstRunSnapshot(page)?["firstRunEngine"] as? String }
        func tools() -> [[String: Any]] { host.firstRunSnapshot(page)?["subscriptionTools"] as? [[String: Any]] ?? [] }
        await app.beginSetupAtLaunch()
        XCTAssertEqual(engine(), "looking", "the page is up before the engine")
        startLifecycle(app)
        try await wait { self.startFailed(app) }
        XCTAssertEqual(engine(), "failed")
        XCTAssertTrue(tools().isEmpty)
        let failedStarts = await launch.engine.starts
        await launch.engine.stopFailing()
        try XCTUnwrap(host.onFirstRunRetry)()
        try await wait { engine() == "looking" }
        var starts = failedStarts
        for _ in 0..<300 where starts == failedStarts { try await Task.sleep(for: .milliseconds(10)); starts = await launch.engine.starts }
        XCTAssertEqual(starts, failedStarts + 1, "the key starts the engine again")
        XCTAssertEqual(engine(), "looking", "the start is held: nothing is claimed yet")
        XCTAssertTrue(tools().isEmpty)
        await launch.engine.release()
        try await wait { engine() == "ready" }
        XCTAssertEqual(tools().compactMap { $0["tool"] as? String }, ["codex"])
        XCTAssertEqual(tools().first?["status"] as? String, "waiting")
    }

    /// A display change closes the OS gate: during preparation it brings nothing early, beside the page it takes the page
    /// away and brings it back.
    func testDisplayChangesNeitherShowTheWidgetEarlyNorLoseThePage() async throws {
        let launch = try await make(prepares: false)
        let app = launch.app
        let local = NotificationCenter()
        var displays: Set<UInt32> = [1, 2]
        func change(to next: Set<UInt32>) async throws {
            displays = next
            local.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
            XCTAssertFalse(app.settingsAvailable, "removing a display closes the OS gate")
            try await wait { app.settingsAvailable }
        }
        startLifecycle(app, local: local, displayIDs: { displays }, preparing: true)
        await app.startEngineAlongsidePreparation()
        try await change(to: [1])
        await app.prepare()
        XCTAssertFalse(widgetIsPainted(app), "a gate reopened during preparation does not show the widget")
        await app.beginSetupAtLaunch()
        XCTAssertEqual(launch.page.shows, 1)
        startLifecycle(app); await launch.engine.release()
        try await wait { !app.lifecyclePaused }
        displays = [1, 3]
        local.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        try await change(to: [1])
        try await wait { launch.page.shows > 1 && !app.lifecyclePaused }
        XCTAssertGreaterThan(launch.page.hides, 0, "it was away while the gate was closed")
    }

    /// SWIFT-03 (invariant: an unreadable settings document never puts an existing installation back into first run).
    /// The launch restores defaults, shows one notice naming the kept original, and neither the guide nor the
    /// setting-up state comes back, so the Quota Gauges and the cockpit are not held.
    func testDamagedSettingsShowOneRecoveryNoticeAndNoFirstRun() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-damaged-" + UUID().uuidString)
        let folder = profile.appendingPathComponent("ModelPlan", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let damaged = Data(#"{"schemaVersion":99,"settings":{},"core":{}}"#.utf8)
        try damaged.write(to: folder.appendingPathComponent("settings.json"))
        final class Notices { var shown: [SettingsRecoveryNotice.Message] = [] }
        let notices = Notices()
        let launch = try await make(profile: profile, recoveryNotices: { notices.shown.append($0) })
        let app = launch.app
        await app.beginSetupAtLaunch()
        XCTAssertFalse(app.setupActive, "an existing profile is not set up again")
        XCTAssertEqual(launch.page.shows, 0, "no first-run page")
        XCTAssertEqual(notices.shown.count, 1, "the reset is shown once")
        let reveal = try XCTUnwrap(notices.shown.first?.reveal)
        XCTAssertEqual(reveal.deletingLastPathComponent().standardizedFileURL.path, folder.standardizedFileURL.path)
        XCTAssertEqual(try Data(contentsOf: reveal), damaged, "the notice points at the kept original")
    }

    func testAnEngineThatNeverStartsKeepsThePage() async throws {
        let launch = try await make(failStart: true)
        let app = launch.app
        await app.beginSetupAtLaunch()
        startLifecycle(app)
        try await wait { self.startFailed(app) }
        XCTAssertEqual(launch.page.shows, 1); XCTAssertEqual(launch.page.hides, 0, "a failed start does not close the page")
        // macrevb-881-2: ordinary Settings open while the engine is down.
        await app.settingsHost.present(paneID: "privacy", origin: .userInitiated)
        XCTAssertEqual(launch.settings.shows, 1)
        XCTAssertFalse(app.applicationShouldHandleReopen(NSApplication.shared, hasVisibleWindows: false))
        try await wait { launch.page.shows == 2 }
    }

    /// Nothing is read yet: the Quota Bar shows its empty station, and is pointed out once when the first tool is read.
    func testTheWidgetIsPointedOutWhenTheFirstToolIsRead() async throws {
        let launch = try await make(emptyRows: true)
        let app = launch.app
        await app.beginSetupAtLaunch()
        startLifecycle(app); await launch.engine.release()
        try await wait { !app.lifecyclePaused && self.widgetIsPainted(app) }
        XCTAssertTrue(app.pendingFirstWidget)
        XCTAssertEqual(app.spotlight.shownCount, 0)
        try await launch.engine.deliverRows(try rows())
        try await wait { app.hasReadings }
        XCTAssertTrue(app.pendingFirstWidget)
        XCTAssertEqual(app.spotlight.shownCount, 0)
        launch.page.onClosed?()
        try await wait { !app.pendingFirstWidget }
    }

    /// A management link after launch opens the same Settings page without granting a path.
    func testEveryEmptySurfaceLeadsToSubscriptions() async throws {
        let launch = try await make(emptyRows: true, state: "denied")
        let app = launch.app, page = launch.page
        await app.beginSetupAtLaunch()
        startLifecycle(app); await launch.engine.release()
        try await wait { !app.lifecyclePaused && app.scopeConsentEntry.controller.facts != nil }
        page.onClosed?()
        let shown = page.shows
        await app.presentSettingsRow("codex")
        XCTAssertEqual(launch.settings.shownPanes, ["subscriptions"], "Deck")
        try XCTUnwrap(app.composition.dock.showConsent)()
        try await wait { launch.settings.shows == 2 }
        XCTAssertEqual(launch.settings.shownPanes.last!, "subscriptions", "Widget")
        app.openEmptyGlanceTarget()
        try await wait { launch.settings.shows == 3 }
        XCTAssertEqual(launch.settings.shownPanes.last!, "subscriptions", "Glance")
        XCTAssertEqual(page.shows, shown)
        let grants = await launch.engine.recordedGrants()
        XCTAssertTrue(grants.isEmpty)
    }

    func testReturningUserSeesNoFirstRunAndNormalMenu() async throws {
        let first = try await make()
        try await first.app.settingsHost.application.editor.recordFirstRunShown()
        let again = try await make(profile: first.profile, prepares: false)
        startLifecycle(again.app, preparing: true)
        await again.app.startEngineAlongsidePreparation()
        await again.app.prepare()
        await again.app.beginSetupAtLaunch()
        startLifecycle(again.app); await again.engine.release()
        try await wait { !again.app.lifecyclePaused && self.widgetIsPainted(again.app) }
        XCTAssertEqual(again.page.shows, 0, "a returning user never sees first run")
        XCTAssertFalse(again.app.setupActive)
        XCTAssertTrue(try menuTitles(again.app).contains("Open Deck"), "the normal menu")
    }

    /// An upgraded profile whose tool is already allowed: the reason for an empty widget is in Settings, not a new question.
    func testAnAllowedToolLeadsToSettingsInsteadOfANewQuestion() async throws {
        let launch = try await make(emptyRows: true, state: "allowed")
        let app = launch.app
        await app.beginSetupAtLaunch()
        startLifecycle(app); await launch.engine.release()
        try await wait { !app.lifecyclePaused && app.scopeConsentEntry.controller.facts != nil }
        launch.page.onClosed?()
        let shown = launch.page.shows
        await app.presentSettingsRow("codex")
        XCTAssertEqual(launch.settings.shows, 1)
        try XCTUnwrap(app.composition.dock.showConsent)()
        try await wait { launch.settings.shows == 2 }
        XCTAssertEqual(launch.page.shows, shown)
    }
}
