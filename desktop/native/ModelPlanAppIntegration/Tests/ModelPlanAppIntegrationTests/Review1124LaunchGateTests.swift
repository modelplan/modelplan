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
    func start() async throws -> EngineDeliveryContext {
        starts += 1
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
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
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
    private func makeEntry(_ name: String, fails: Bool = false, settingsSurface: SettingsWindowSurface? = nil) async throws -> EngineDockMenuApplication {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(name + "-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await completedOnboarding(expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"]))
        let rows = try HostPairedProjectionTests.rows(weekly: 75)
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let surface = settingsSurface ?? ReviewNoWindowSurface()
        var made: CountingEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in let engine = CountingEngine(store: store, rows: rows, fails: fails); made = engine; return engine },
            makeSettingsSurface: { _ in surface }, activateSettings: {})
        engine = try XCTUnwrap(made)
        app.makeFirstRunSurface = { _ in ReviewNoWindowSurface() }
        app.makeFirstRunSurfaceWithConsent = { _, _ in ReviewNoWindowSurface() }
        addTeardownBlock { @MainActor in await app.stopLifecycle(); await app.composition.stop() }
        return app
    }
    /// Workspace edge names used by the app's OS observer.
    private func edge(_ reason: LifecycleCoordinator.PauseReason, resume: Bool = false) throws -> Notification.Name {
        let pair = try XCTUnwrap(SystemEvents.workspacePausePairs.first { $0.reason == reason })
        return resume ? pair.resume : pair.pause
    }
    private func counts() async throws -> (starts: Int, stops: Int) { try await XCTUnwrap(engine).counts() }
    private func settle() async throws { for _ in 0..<5 { await Task.yield() }; try await Task.sleep(for: .milliseconds(50)) }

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
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        try await settle()

        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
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
