// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// The process client's delivery sequence across a child restart, with the consent floor under the test's control.
private actor RestartingEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    private var rows: WireRowsSnapshot
    private var current: EngineDeliveryContext?
    private var generation: UInt64 = 1
    private var sessions = 0
    private var publishesAtStart = true
    private(set) var starts = 0
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }

    /// The child dies: the client clears under the floor it still holds, then waits to restart.
    func lose() async {
        guard let retiring = current else { return }
        current = nil
        await store.consume(.clearPrivateViews(.init(revision: UInt64(sessions * 2), reason: .connectionLost,
            previous: retiring, nextFloor: retiring.floor)))
        await store.consume(.connection(.restarting(attempt: 1, delay: .seconds(1))))
    }
    /// The replacement child's first floor: a `generationAdvanced` clear whether or not the floor moved.
    func relaunch(generation: UInt64) async {
        self.generation = generation
        sessions += 1
        let value = EngineDeliveryContext(sessionID: "restart-\(sessions)",
            floor: .init(storeEpoch: "restart", generation: generation), revision: UInt64(sessions * 2 + 1))
        current = value
        await store.consume(.clearPrivateViews(.init(revision: value.revision, reason: .generationAdvanced,
            previous: value, nextFloor: value.floor)))
    }
    func publish() async throws {
        guard let value = current else { return }
        await store.consume(.connection(.ready(value))); await store.consume(.context(value))
        try await publishLifecycleConsent(store, for: value)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: value.sessionID, storeEpoch: value.floor.storeEpoch,
            consentGeneration: value.floor.generation, data: rows), delivery: value), invalidRowCount: 0))
    }
    /// A consent change made outside the app (the CLI) while the app sleeps.
    func revokeOffline(remaining: WireRowsSnapshot) { generation += 1; rows = remaining; publishesAtStart = false }
    func start() async throws -> EngineDeliveryContext {
        await relaunch(generation: generation)
        if publishesAtStart { try await publish() }
        starts += 1
        return current!
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {
        let retiring = current
        current = nil
        await store.consume(.clearPrivateViews(.init(revision: UInt64(sessions * 2 + 2), reason: .stopped,
            previous: retiring, nextFloor: nil)))
        await store.consume(.connection(.stopped(.requested)))
    }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("restart-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class RecoveryClock { var now = ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z")! }
@MainActor private final class RecoveryCount { var value = 0 }

/// #2157 L4: surfaces reinstall after an engine restart or wake; a reading kept meanwhile is stale and bounded.
@MainActor final class SurfaceRecoveryTests: XCTestCase {
    private let both: Set<String> = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"]

    private struct Running {
        let app: EngineDockMenuApplication, engine: RestartingEngine
        let clock: RecoveryClock, workspace: NotificationCenter, recoveries: RecoveryCount
    }

    private func start(_ rows: WireRowsSnapshot) async throws -> Running {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("surface-recovery-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let clock = RecoveryClock(), workspace = NotificationCenter(), recoveries = RecoveryCount()
        var client: RestartingEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { clock.now },
            makeClient: { _, store in let value = RestartingEngine(store: store, rows: rows); client = value; return value },
            activateSettings: {})
        addTeardownBlock { @MainActor in await app.stopLifecycle(); app.composition.dock.close() }
        app.cockpitRecovery = { recoveries.value += 1 }
        await app.prepare()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(),
            displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        try await until("the first session is shown") { !app.lifecyclePaused }
        return .init(app: app, engine: try XCTUnwrap(client), clock: clock, workspace: workspace, recoveries: recoveries)
    }

    private func until(_ message: String, _ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while !condition(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition(), message)
    }

    private func members(_ app: EngineDockMenuApplication) -> Set<String> {
        Set(app.composition.presentedContent.snapshot.inputs.map(\.id))
    }
    private func states(_ app: EngineDockMenuApplication) -> [DockDataState] {
        app.composition.presentedContent.snapshot.inputs.map(\.dataState)
    }
    private func shown(_ app: EngineDockMenuApplication) -> [Double] {
        app.composition.presentedContent.snapshot.inputs.flatMap(\.windows).compactMap(\.remainingPercent).sorted()
    }

    private func twoAccounts() throws -> WireRowsSnapshot {
        try HostPairedProjectionTests.rows(weekly: 75, secondWeekly: 12)
    }

    func testUnchangedRowsReinstallEverySurface() async throws {
        let r = try await start(try twoAccounts()), app = r.app
        let dock = app.composition.dock
        let values = shown(app), menu = app.composition.menuPresentation.detail
        let subscriptions = app.settingsHost.application.editor.context.subscriptions.map(\.id)
        XCTAssertEqual(members(app), both)
        XCTAssertFalse(subscriptions.isEmpty)
        XCTAssertEqual(r.recoveries.value, 1)

        await r.engine.lose()
        XCTAssertTrue(app.lifecyclePaused)
        XCTAssertTrue(dock.presentationPermittedForChecks, "the widget keeps its place while the engine restarts")
        XCTAssertEqual(members(app), both)
        XCTAssertEqual(states(app), [.stale, .stale], "a kept reading is visibly stale")
        XCTAssertEqual(shown(app), values)

        await r.engine.relaunch(generation: 1)
        XCTAssertEqual(members(app), both, "the replacement child's unchanged floor keeps the reading")
        XCTAssertTrue(dock.presentationPermittedForChecks)

        try await r.engine.publish()
        try await until("the unchanged rows are admitted") { !app.lifecyclePaused }
        XCTAssertFalse(app.composition.holdsReading)
        XCTAssertTrue(dock.presentationPermittedForChecks)
        XCTAssertEqual(members(app), both)
        XCTAssertFalse(states(app).contains(.stale), "reinstalled from the new delivery")
        XCTAssertEqual(shown(app), values)
        XCTAssertEqual(app.composition.menuPresentation.detail, menu)
        XCTAssertEqual(app.settingsHost.application.editor.context.subscriptions.map(\.id), subscriptions)
        XCTAssertEqual(r.recoveries.value, 2, "the cockpit is asked again although no row changed")
    }

    func testLateRenderCannotRestoreClearedData() async throws {
        let r = try await start(try twoAccounts()), app = r.app
        await r.engine.lose()
        XCTAssertTrue(app.composition.holdsReading)
        await r.engine.relaunch(generation: 2)
        XCTAssertFalse(app.composition.holdsReading, "an advanced floor clears at once")
        XCTAssertFalse(app.composition.dock.presentationPermittedForChecks)
        XCTAssertEqual(members(app), [])
        // Every late path: an expiry wake, a locale pass, a deadline resume and a repaint.
        app.composition.refreshHeldReading()
        app.composition.setLanguage("zh")
        app.composition.resumeDeadlines()
        app.composition.dock.refreshDockContent()
        XCTAssertEqual(members(app), [])
        XCTAssertEqual(shown(app), [])
    }

    func testRevokeWhileAsleep() async throws {
        let r = try await start(try twoAccounts()), app = r.app
        // The child dies as the Mac dozes: the reading is kept, stale, only while the OS gate is open.
        await r.engine.lose()
        XCTAssertEqual(members(app), both)
        XCTAssertEqual(states(app), [.stale, .stale])
        r.workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        XCTAssertFalse(app.composition.holdsReading, "sleep withdraws the kept reading at once")
        XCTAssertEqual(members(app), [])
        XCTAssertFalse(app.composition.dock.presentationPermittedForChecks)

        let remaining = try HostPairedProjectionTests.rows(weekly: 75)
        await r.engine.revokeOffline(remaining: remaining)
        let before = await r.engine.starts
        r.workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        let deadline = ContinuousClock.now + .seconds(10)
        while await r.engine.starts == before, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(members(app), [], "nothing is shown before the woken engine admits rows")
        try await r.engine.publish()
        try await until("the woken session is shown") { !app.lifecyclePaused }
        XCTAssertEqual(members(app), ["aaaaaaaaaaaaaaaa"], "the revoked account never returns")
    }

    func testExpiredHeldWindowIsWithdrawn() async throws {
        let r = try await start(try HostPairedProjectionTests.rows(weekly: 75, fiveHour: 40,
            weeklyDeadline: "2026-12-02T00:05:00Z", accountFreshUntil: "2027-01-01T00:00:00Z")), app = r.app
        XCTAssertEqual(shown(app), [40, 75])
        await r.engine.lose()
        XCTAssertEqual(shown(app), [40, 75])
        let start = r.clock.now
        r.clock.now = start.addingTimeInterval(300)
        app.composition.refreshHeldReading()
        XCTAssertEqual(shown(app), [40], "a window ends at the deadline it was admitted with")
        r.clock.now = start.addingTimeInterval(60)
        XCTAssertEqual(shown(app), [40], "an earlier clock brings nothing back")
        r.clock.now = start.addingTimeInterval(40 * 86_400)
        app.composition.refreshHeldReading()
        XCTAssertFalse(app.composition.holdsReading)
        XCTAssertEqual(members(app), [])
        XCTAssertFalse(app.composition.dock.presentationPermittedForChecks)
    }
}
