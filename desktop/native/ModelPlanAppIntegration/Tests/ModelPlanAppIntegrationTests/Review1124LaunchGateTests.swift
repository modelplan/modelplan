// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
import ModelPlanCore
import ModelPlanShell
@testable import ModelPlanAppIntegration

/// Counts starts and stops; a start either publishes rows or fails like a missing or incompatible helper.
private actor CountingEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "review-1124", floor: .init(storeEpoch: "review-1124", generation: 1), revision: 1)
    private var starts = 0, stops = 0
    private let fails: Bool
    init(store: EngineStore, rows: WireRowsSnapshot, fails: Bool) { self.store = store; self.rows = rows; self.fails = fails }
    func counts() -> (starts: Int, stops: Int) { (starts, stops) }
    /// The order in which the app's do-not-read lists, starts and general refreshes arrive (#2672).
    private(set) var log: [String] = []
    private var excludedRevision: UInt64 = 0
    func exclude(_ members: [String], revision: UInt64) async {
        guard revision > excludedRevision else { return }
        excludedRevision = revision
        log.append("exclude " + members.joined(separator: ","))
    }
    func start() async throws -> EngineDeliveryContext {
        starts += 1; log.append("start")
        if fails { throw EngineClientError.protocolViolation }
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async { stops += 1 }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("review-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        log.append(request.member == nil && request.scopes == nil ? "refresh" : "refresh of one")
        if let scheduled {
            let envelope = try WireEnvelope<[WireRefreshScheduled]>(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                                                                    consentGeneration: 1, data: scheduled)
            await store.consume(.response(requestID: .string("review-refresh"), .refresh(.init(envelope: envelope, delivery: context))))
        }
        return .init(requestID: .string("review-refresh"))
    }
    /// What the engine answers to a refresh; nil: no reply reaches the app.
    private var scheduled: [WireRefreshScheduled]?
    func answer(_ value: [WireRefreshScheduled]?) { scheduled = value }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class ReviewNoWindowSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}

/// v1 full review 11-24: #4 (the early engine start ran before the OS pause gate) and #10 (a failed engine start
/// disabled Settings while the OS gate was open).
@MainActor final class Review1124LaunchGateTests: XCTestCase {
    private var engine: CountingEngine?
    private func makeEntry(_ name: String, fails: Bool = false, settingsSurface: SettingsWindowSurface? = nil, hidden: Set<String> = [], readerFailed: Bool = false, needsKeychain: Bool = false, edition: ProductionEdition = .current) async throws -> EngineDockMenuApplication {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(name + "-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await completedOnboarding(expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"]))
        if !hidden.isEmpty { try await settings.update { $0.subscriptions.hiddenIDs = hidden } }
        var rows = try HostPairedProjectionTests.rows(weekly: 75, readerFailed: readerFailed)
        if needsKeychain { rows = try Self.waitingForTheKeychain(rows) }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let surface = settingsSurface ?? ReviewNoWindowSurface()
        var made: CountingEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: edition, deadlineNow: { wall },
            makeClient: { [rows] _, store in let engine = CountingEngine(store: store, rows: rows, fails: fails); made = engine; return engine },
            makeSettingsSurface: { _ in surface }, activateSettings: {})
        engine = try XCTUnwrap(made)
        app.makeFirstRunSurface = { _ in ReviewNoWindowSurface() }
        addTeardownBlock { @MainActor in await app.stopLifecycle(); await app.composition.stop() }
        return app
    }
    /// The same subscription, read before, now without a reading until the user allows the Keychain.
    static func waitingForTheKeychain(_ rows: WireRowsSnapshot) throws -> WireRowsSnapshot {
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(rows)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        let text = ["en": "Keychain access needed", "zh": "需要钥匙串访问权限"]
        row["state"] = "needs_keychain"; row["reason"] = ["code": "keychain_denied", "class": "user_must_act", "text": text]
        row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
        // The engine's place for it (rows `placeholder`): no route, no reading and no earlier verdict. The app keeps the
        // place of a subscription it never saw a reading of only in this shape.
        account["route"] = "unknown"; account.removeValue(forKey: "quotaDisplay")
        account["valueState"] = "none"; account["windows"] = [[String: Any]](); account["freshUntil"] = NSNull()
        account["lastFailure"] = ["code": "keychain_denied", "at": "2026-12-01T01:00:00Z", "class": "user_must_act", "text": text]
        row["accounts"] = [account]; projection["rows"] = [row]; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }
    /// Workspace edge names used by the app's OS observer.
    private func edge(_ reason: LifecycleCoordinator.PauseReason, resume: Bool = false) throws -> Notification.Name {
        let pair = try XCTUnwrap(SystemEvents.workspacePausePairs.first { $0.reason == reason })
        return resume ? pair.resume : pair.pause
    }
    private func counts() async throws -> (starts: Int, stops: Int) { try await XCTUnwrap(engine).counts() }
    private func settle() async throws { for _ in 0..<5 { await Task.yield() }; try await Task.sleep(for: .milliseconds(50)) }

    private func hide(_ ids: Set<String>, in app: EngineDockMenuApplication) async throws {
        try await app.foundationStore.update { $0.subscriptions.hiddenIDs = ids }
        await app.settingsCoordinatorForChecks.reload()
    }
    private func log(until done: ([String]) -> Bool) async throws -> [String] {
        let engine = try XCTUnwrap(engine)
        for _ in 0..<300 {
            let log = await engine.log
            if done(log) { return log }
            try await Task.sleep(for: .milliseconds(10))
        }
        return await engine.log
    }

    /// #2672: the menu's Refresh, a Settings row's Retry and the Dock card's button send a refresh that names nobody.
    /// Pressed right after a hide, each still arrives behind the list that holds the hidden subscription back.
    func testEveryGeneralRefreshArrivesBehindTheCurrentDoNotReadList() async throws {
        let app = try await makeEntry("hidden-general-refresh")
        await app.prepare(); await app.composition.start()
        let retry = try XCTUnwrap(app.scopeConsentEntry.view.rowActions.retry)
        let card = try XCTUnwrap(app.composition.dock.cardActionRequested)
        let paths: [(String, @MainActor () -> Void)] = [
            ("menu", { app.refreshRows() }), ("retry", { retry("codex") }), ("card", { card("unlisted") }),
        ]
        for (index, path) in paths.enumerated() {
            try await hide([path.0], in: app)
            path.1()
            let seen = try await log { $0.filter { $0 == "refresh" }.count == index + 1 }
            XCTAssertEqual(Array(seen.suffix(2)), ["exclude " + path.0, "refresh"], path.0)
        }
    }

    /// #3344: a press of Retry starts a read, or the row says at once why not and when. Both subscription lists use it.
    func testAPressOfRetryIsNeverWithoutAnAnswer() async throws {
        let app = try await makeEntry("retry-answer")
        await app.prepare(); await app.composition.start()
        let controller = app.scopeConsentEntry.controller, engine = try XCTUnwrap(engine)
        controller.clock = { ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z")! }
        let settingsRow = try XCTUnwrap(app.scopeConsentEntry.view.rowActions.retry), managerRow = try XCTUnwrap(controller.onRetryTool)
        for name in ["settings row", "manager row"] {
            func press() { if name == "settings row" { settingsRow("kiro") } else { managerRow("kiro") } }
            await engine.answer([try .init(scope: "kiro.runtime_usage", at: .init("2026-12-02T00:04:00Z"), disabledReason: .cooldown)])
            press()
            for _ in 0..<300 where controller.retryNotice(tool: "kiro") == nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(controller.retryNotice(tool: "kiro")?.text.english.hasPrefix("Asked too recently; it will retry on its own at ") == true, name)

            // The engine has admitted the read but has sent no new rows yet.
            await engine.answer([try .init(scope: "kiro.runtime_usage", at: .init("2026-12-02T00:00:00Z"))])
            press()
            for _ in 0..<300 where controller.retryNotice(tool: "kiro") == nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(controller.retryNotice(tool: "kiro")?.text, .init("Reading…", "正在读取…"), name)

            await engine.answer(nil)
            press()
            for _ in 0..<300 where controller.retryNotice(tool: "kiro") != .unanswered { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertEqual(controller.retryNotice(tool: "kiro"), RetryNotice.unanswered, name)
        }
    }

    /// #3496: the Dock card's button answers for its own subscription, not for another tool whose read started.
    func testReadAgainShowsTheCardsOwnRetryTime() async throws {
        let app = try await makeEntry("card-retry", readerFailed: true)
        try teAnswerCards(app.composition, ["expired"])
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        app.scopeConsentEntry.controller.clock = { ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z")! }
        app.renderMenu()
        let dock = app.composition.dock, engine = try XCTUnwrap(engine)
        let id = try XCTUnwrap(app.composition.accountMembers.members.first?.id)
        let waiting = try WireRefreshScheduled(scope: "codex.runtime_usage", at: .init("2026-12-02T00:04:01Z"), disabledReason: .cooldown)
        let started = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-12-02T00:00:00Z"))
        let expected = try XCTUnwrap(RetryNotice.reply([waiting], tool: "codex")).text.english
        func words(_ view: NSView) -> [String] {
            (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap(words)
        }
        await engine.answer([started, waiting])
        dock.showCard(id)
        XCTAssertEqual(try dock.cardContent(for: id)?.actionLabel, "Read again")
        XCTAssertFalse(words(dock.card).contains(expected))
        try XCTUnwrap(dock.card.onAction)(id)
        for _ in 0..<300 where !words(dock.card).contains(expected) { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(words(dock.card).contains(expected), "\(words(dock.card))")
        let reply = try XCTUnwrap(dock.card.subviews.compactMap { $0 as? NSTextField }.first {
            $0.accessibilityIdentifier() == "dock.card.text.te.retryAnswer"
        })
        XCTAssertEqual(reply.stringValue, expected)
        XCTAssertTrue(reply.cell?.wraps == true)
        XCTAssertTrue(dock.card.bounds.contains(reply.frame))

        // A read that starts takes the answer off the open card.
        await engine.answer([try .init(scope: "codex.runtime_usage", at: .init("2026-12-02T00:00:00Z"))])
        try XCTUnwrap(dock.card.onAction)(id)
        for _ in 0..<300 where words(dock.card).contains(expected) { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(words(dock.card).contains(expected))
    }

    /// #3496: no quota read starts and no tool failed, so the menu's one line names the earliest of the next reads.
    func testMenuRefreshShowsTheNextReadAndClearsItOnStart() async throws {
        let app = try await makeEntry("menu-retry")
        await app.prepare(); await app.composition.start()
        app.scopeConsentEntry.controller.clock = { ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z")! }
        app.renderMenu()
        let engine = try XCTUnwrap(engine)
        let waiting = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-12-02T00:04:01Z"), disabledReason: .cooldown)
        let later = try WireRefreshScheduled(scope: "codex.runtime_usage", at: .init("2026-12-02T00:09:00Z"), disabledReason: .cooldown)
        let expected = try XCTUnwrap(RetryNotice.reply([waiting], tool: "kiro")).text.english
        func shows(_ text: String) -> Bool { app.liveStatusMenu?.items.contains { $0.title == text } == true }
        await engine.answer([later, waiting])
        app.refreshRows()
        for _ in 0..<300 where !shows(expected) { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(shows(expected), "\(app.liveStatusMenu?.items.map(\.title) ?? [])")

        let started = try WireRefreshScheduled(scope: "codex.runtime_usage", at: .init("2026-12-02T00:00:00Z"))
        await engine.answer([started, waiting])
        app.refreshRows()
        for _ in 0..<300 where shows(expected) { try await Task.sleep(for: .milliseconds(10)) }
        try await settle()
        XCTAssertFalse(shows(expected), "a read started, so nothing is left to say")

        await engine.answer(nil)
        app.refreshRows()
        let unanswered = RetryNotice.unanswered.text.english
        for _ in 0..<300 where !shows(unanswered) { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(shows(unanswered))
    }

    /// #3496: one subscription waits for the user and every other one for its next read. The problem line says whose time it
    /// names, in the full menu and as the first line of the TE menu, and never gives the problem a time of its own.
    func testAProblemThatWaitsForTheUserIsNotGivenTheTimeOfTheOthers() async throws {
        for te in [false, true] {
            let app = try await makeEntry("menu-permission", needsKeychain: true, edition: te ? .official : .current)
            await app.prepare(); await app.composition.start()
            app.scopeConsentEntry.controller.clock = { ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z")! }
            app.usesPackagedTEDeck = te
            app.renderMenu()
            func problem() -> String? { app.liveStatusMenu?.items.map(\.title).first { $0.contains("Permission needed") } }
            for _ in 0..<300 where !te && problem() == nil { try await Task.sleep(for: .milliseconds(10)); app.renderMenu() }
            let engine = try XCTUnwrap(engine)
            let waiting = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-12-02T00:04:01Z"), disabledReason: .cooldown)
            let later = try WireRefreshScheduled(scope: "cursor.account_usage", at: .init("2026-12-02T00:09:00Z"), disabledReason: .cooldown)
            let every = try XCTUnwrap(RetryNotice.reply([later, waiting], tool: nil))
            let others = try XCTUnwrap(every.besideProblem(of: ["codex"])).english
            await engine.answer([later, waiting])
            app.refreshRows()
            for _ in 0..<300 where problem()?.contains(others) != true { try await Task.sleep(for: .milliseconds(10)) }
            let titles = app.liveStatusMenu?.items.map(\.title) ?? []
            XCTAssertEqual(problem(), "Synthetic account: Permission needed · Details… · " + others, "\(titles)")
            XCTAssertFalse(titles.contains { $0.contains(every.short.english) }, "\(titles)")
            if te { XCTAssertEqual(titles.first, problem(), "\(titles)") }
        }
    }

    func testHidingAndShowingReachTheRunningEngine() async throws {
        let app = try await makeEntry("hidden-change")
        await app.prepare(); await app.composition.start()
        try await hide(["one"], in: app)
        let hidden = try await log { $0.last == "exclude one" }
        XCTAssertEqual(hidden.last, "exclude one")
        try await hide([], in: app)
        let shown = try await log { $0.last == "exclude " }
        XCTAssertEqual(shown.last, "exclude ")
    }

    /// The engine starts while Settings still loads. It must know the saved choice before its first automatic read.
    func testARestartedAppNamesTheHiddenSubscriptionBeforeTheEngineStarts() async throws {
        let app = try await makeEntry("hidden-restart", hidden: ["one"])
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: true)
        await app.startEngineAlongsidePreparation()
        let seen = try await log { $0.contains("start") }
        XCTAssertEqual(seen, ["exclude one", "start"])
    }

    func testAWithheldReadIsNamedInTheRefreshHistory() throws {
        let result = EngineDockMenuApplication.refreshResult([
            try .init(scope: "codex.runtime_usage", at: .init("2026-12-02T00:00:00Z"), disabledReason: .withheld)])
        XCTAssertEqual(result.english, "Skipped (hidden): 1")
        XCTAssertEqual(result.chinese, "已隐藏，跳过 1 项")
    }

    func testAReadWithUnreadableLimitsIsNotCalledJustRefreshed() throws {
        let result = EngineDockMenuApplication.refreshResult([
            try .init(scope: "codex.runtime_usage", at: .init("2026-12-02T00:00:00Z"), disabledReason: .budgetUnknown)])
        XCTAssertEqual(result.english, "Skipped (read limits unavailable): 1")
        XCTAssertEqual(result.chinese, "查不到读取限额，跳过 1 项")
    }

    func testACompletedProfileLaunchStartsNoEngineWhileTheOSGateIsClosed() async throws {
        let app = try await makeEntry("review-1124-closed-launch")
        let locks = NotificationCenter()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: locks,
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false },
                           screenLocked: { true }, preparing: true)
        await app.startEngineAlongsidePreparation()
        await app.prepare()
        app.startLifecycle()
        try await settle()
        let blocked = try await counts()
        XCTAssertEqual(blocked.starts, 0, "the seeded lock blocks both early execution and normal startup")
        XCTAssertTrue(app.lifecyclePaused)
        locks.post(name: SystemEvents.screenUnlockedNotification, object: nil)
        for _ in 0..<500 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
        let unlocked = try await counts()
        XCTAssertEqual(unlocked.starts, 1)
        XCTAssertFalse(app.lifecyclePaused)
    }

    func testAPauseDuringPreparationStopsTheEarlyEngine() async throws {
        let app = try await makeEntry("review-1124-pause-in-prep")
        let workspace = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: true)
        await app.startEngineAlongsidePreparation(); try await settle()
        let started = try await counts()
        XCTAssertEqual(started.starts, 1, "an open gate starts the engine during preparation")
        XCTAssertTrue(app.lifecyclePaused, "private presentation waits for preparation")
        workspace.post(name: try edge(.screenSleep), object: nil)
        try await settle()
        let stopped = try await counts()
        XCTAssertEqual(stopped.stops, 1)
    }

    func testClockAndTimeZoneChangesRestartThroughTheSameLifecycle() async throws {
        let app = try await makeEntry("review-1124-clock-change")
        await app.prepare()
        let local = NotificationCenter()
        app.startLifecycle(workspace: NotificationCenter(), local: local, lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<500 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused)
        for name in [Notification.Name.NSSystemClockDidChange, .NSSystemTimeZoneDidChange] {
            let before = try await counts()
            local.post(name: name, object: nil)
            XCTAssertTrue(app.settingsAvailable, "the OS gate stays open during a clock refresh")
            for _ in 0..<500 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertFalse(app.lifecyclePaused, "the replacement restores readiness")
            let after = try await counts()
            XCTAssertEqual(after.stops, before.stops + 1)
            XCTAssertEqual(after.starts, before.starts + 1)
        }
    }

    /// #10: with the OS gate open and an engine that cannot start, Settings, About and diagnostics stay reachable; no
    /// private row is shown, and an OS pause still closes Settings.
    func testSettingsOpenWhenTheEngineCannotStartAndTheOSGateIsOpen() async throws {
        let surface = TestSettingsSurface()
        let app = try await makeEntry("review-1124-failed-engine", fails: true, settingsSurface: surface)
        await app.prepare()
        let locks = NotificationCenter()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: locks, displayIDs: { [1] },
                           onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<200 { if try await counts().starts > 0 { break }; try await Task.sleep(for: .milliseconds(10)) }
        try await settle()
        XCTAssertTrue(app.lifecyclePaused, "the engine never became ready")
        XCTAssertTrue(app.settingsAvailable, "Cmd-, and the tray item stay enabled")
        await app.settingsHost.present(origin: .userInitiated)
        XCTAssertEqual(surface.shown.count, 1, "Settings opens on a failed engine start")
        XCTAssertTrue(app.composition.provider.dockContent.dockRows.allSatisfy { $0.accounts.isEmpty }, "no private rows")
        let hidden = surface.hidden
        app.perform(NSSelectorFromString("refreshRows")); try await settle()
        XCTAssertEqual(surface.hidden, hidden, "a retry with the OS gate open does not close Settings")
        locks.post(name: Notification.Name("com.apple.screenIsLocked"), object: nil); try await settle()
        XCTAssertFalse(app.settingsAvailable, "an OS pause gates Settings again")
        XCTAssertGreaterThan(surface.hidden, hidden, "and closes it")
    }

    func testWakeWaitsForUnlock() async throws {
        XCTAssertTrue(SystemEvents.pauseReasons(displayIDs: [1], onConsole: true, screenLocked: nil,
                                               displaysAsleep: { _ in false }).isEmpty)
        let app = try await makeEntry("review-1124-locked-wake")
        let workspace = NotificationCenter(), locks = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: locks,
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: true)
        await app.startEngineAlongsidePreparation(); try await settle()
        let started = try await counts()
        XCTAssertEqual(started.starts, 1, "unknown lock state still permits early execution")
        locks.post(name: SystemEvents.screenLockedNotification, object: nil)
        workspace.post(name: try edge(.systemSleep), object: nil)
        try await settle()

        workspace.post(name: try edge(.systemSleep, resume: true), object: nil)
        try await settle()
        let awake = try await counts()
        XCTAssertEqual(awake.starts, 1, "wake does not clear the independent lock")
        XCTAssertEqual(awake.stops, 1)
        XCTAssertFalse(app.settingsAvailable)

        locks.post(name: SystemEvents.screenUnlockedNotification, object: nil)
        try await settle()
        let unlocked = try await counts()
        XCTAssertEqual(unlocked.starts, 2, "unlock reconciles even while preparation is still running")
        XCTAssertTrue(app.lifecyclePaused, "only execution was enabled during preparation")
        await app.prepare()
        app.startLifecycle()
        for _ in 0..<500 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
        let prepared = try await counts()
        XCTAssertEqual(prepared.starts, 2, "preparation finishes on the same child")
        XCTAssertFalse(app.lifecyclePaused)
    }

    func testLosingTheLastDisplayDuringPreparationStopsTheEarlyEngine() async throws {
        let app = try await makeEntry("review-1124-no-display")
        let local = NotificationCenter()
        var displays: Set<UInt32> = [1]
        app.startLifecycle(workspace: NotificationCenter(), local: local, lockEvents: NotificationCenter(),
                           displayIDs: { displays }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: true)
        await app.startEngineAlongsidePreparation(); try await settle()
        let started = try await counts()
        XCTAssertEqual(started.starts, 1)

        displays = []
        local.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        try await settle()
        let stopped = try await counts()
        XCTAssertEqual(stopped.stops, 1)
        XCTAssertEqual(app.lifecycleState?.pauseReasons, [.noDisplay])
        XCTAssertFalse(app.settingsAvailable)

        displays = [2]
        local.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        try await settle()
        let resumed = try await counts()
        XCTAssertEqual(resumed.starts, 2, "the same coordinator reconciles when a display returns")
        XCTAssertTrue(app.settingsAvailable)
    }

    func testAnEarlyOSPauseGatesSettingsIncludingRequestsInFlight() async throws {
        let surface = TestSettingsSurface()
        let app = try await makeEntry("review-1124-early-settings", settingsSurface: surface)
        let workspace = NotificationCenter(), locks = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: locks,
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: true)
        await app.startEngineAlongsidePreparation(); await app.prepare(); try await settle()
        XCTAssertTrue(app.settingsAvailable)
        surface.preparation = { locks.post(name: SystemEvents.screenLockedNotification, object: nil) }
        await app.settingsHost.present(origin: .userInitiated)
        XCTAssertEqual(surface.shown.count, 0, "the lock retires the request in flight")
        XCTAssertFalse(app.settingsAvailable)
        surface.preparation = nil
        await app.settingsHost.present(origin: .userInitiated)
        XCTAssertEqual(surface.shown.count, 0, "the lock refuses new requests")
        locks.post(name: SystemEvents.screenUnlockedNotification, object: nil)
        XCTAssertTrue(app.settingsAvailable)
        XCTAssertEqual(surface.shown.count, 0, "opening the gate does not open a window")
        await app.settingsHost.present(origin: .userInitiated)
        XCTAssertEqual(surface.shown.count, 1)
        let hidden = surface.hidden
        workspace.post(name: try edge(.screenSleep), object: nil)
        XCTAssertFalse(app.settingsAvailable)
        XCTAssertGreaterThan(surface.hidden, hidden)
    }

    func testASystemSleepDuringPreparationStaysPausedUntilWake() async throws {
        let surface = TestSettingsSurface()
        let app = try await makeEntry("review-1124-sleep-during-preparation", settingsSurface: surface)
        let workspace = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: true)
        await app.startEngineAlongsidePreparation(); try await settle()
        let started = try await counts()
        XCTAssertEqual(started.starts, 1)
        workspace.post(name: try edge(.systemSleep), object: nil)
        await app.prepare()
        app.startLifecycle()
        try await settle()
        let sleeping = try await counts()
        XCTAssertEqual(sleeping.stops, 1)
        XCTAssertEqual(sleeping.starts, 1)
        XCTAssertTrue(app.lifecyclePaused)
        XCTAssertFalse(app.settingsAvailable)
        await app.settingsHost.present(origin: .userInitiated)
        XCTAssertEqual(surface.shown.count, 0)
        workspace.post(name: try edge(.systemSleep, resume: true), object: nil)
        for _ in 0..<500 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
        let woke = try await counts()
        XCTAssertEqual(woke.starts, 2)
        XCTAssertFalse(app.lifecyclePaused)
    }
}
