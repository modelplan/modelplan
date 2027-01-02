// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanCockpitWeb
import ModelPlanShell
@testable import ModelPlanAppIntegration

/// Simulates the accepted consent event the real client emits at bootstrap.
func publishLifecycleConsent(_ store: EngineStore, for delivery: EngineDeliveryContext, scopes: [WireConsentScope] = []) async throws {
    let facts = try WireConsentFacts(consentTextVersion: 1, scopes: scopes)
    let envelope = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                                    consentGeneration: delivery.floor.generation, data: facts)
    await store.consume(.consentChanged(.init(envelope: envelope, delivery: delivery)))
}

private actor LifecycleEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    let rows: WireRowsSnapshot?
    private var current: EngineDeliveryContext?
    private var first: EngineDeliveryContext?
    private var starts = 0, stops = 0
    private var consentError: EngineClientError?
    private var deferRows = false
    private var startupRPCs = 0
    private var retiredSessions: [String] = []
    func failNextConsent(_ error: EngineClientError) { consentError = error }
    /// #3344: the next start delivers no permissions until `releaseConsent`.
    private var deferConsent = false
    func deferNextConsent() { deferConsent = true }
    /// #3344: the next do-not-read list can be held on its way out, ahead of the refresh that follows it.
    private var holdExclude = false
    private var excludeGate: CheckedContinuation<Void, Never>?
    func holdNextExclude() { holdExclude = true }
    func releaseExclude() { holdExclude = false; excludeGate?.resume(); excludeGate = nil }
    func isExcludeHeld() -> Bool { excludeGate != nil }
    private var excluded: [[String]] = []
    func hasExcluded(_ members: [String]) -> Bool { excluded.contains(members) }
    func exclude(_ members: [String], revision: UInt64) async {
        excluded.append(members)
        if holdExclude { holdExclude = false; await withCheckedContinuation { excludeGate = $0 } }
    }
    func deferInitialRows() { deferRows = true }
    func startupRequestCount() -> Int { startupRPCs }
    func retired() -> [String] { retiredSessions }
    func releaseConsent() async throws {
        if let current { try await publishLifecycleConsent(store, for: current) }
    }
    private var holdStop = false
    private var stopGate: CheckedContinuation<Void, Never>?
    func holdNextStop() { holdStop = true }
    func releaseStop() { holdStop = false; stopGate?.resume(); stopGate = nil }
    func isStopHeld() -> Bool { stopGate != nil }
    /// #4131: the Deck's coordinator, fed after the store as `CockpitStoreFanout` does. It takes only UUID sessions.
    private let deck: EngineCockpitCoordinator?
    private var sessionID: String {
        deck == nil ? "synthetic-\(starts)" : String(format: "s-00000000-0000-0000-0000-%012ld", starts)
    }
    private func deliver(_ event: EngineClientEvent) async { await store.consume(event); await deck?.consume(event) }
    init(store: EngineStore, rows: WireRowsSnapshot? = nil, deck: EngineCockpitCoordinator? = nil) {
        self.store = store; self.rows = rows; self.deck = deck
    }
    func counts() -> (Int, Int) { (starts, stops) }
    /// G3-116: after the process client's crash limit, start() refuses until an explicit retry().
    private var needsRetry = false, retries = 0
    func requireRetry() { needsRetry = true }
    func retryCount() -> Int { retries }
    /// Recovery step 6: the next start fails as a child that crashed during its handshake does.
    private var failNext: EngineClientError?
    func failNextStart(_ error: EngineClientError) { failNext = error }
    /// Recovery step 6: the supervisor (step 5) restarts the engine by itself: a stop of its own, the clear, then a
    /// fresh session that becomes ready and publishes its rows, as ProcessEngineClient's own bootstrap does.
    func supervisorRestart(after reason: EngineStopReason = .crashLimit) async throws {
        await store.consume(.connection(.stopped(reason)))
        await store.consume(.clearPrivateViews(.init(revision: UInt64(starts + 100), reason: .connectionLost, previous: current, nextFloor: nil)))
        starts += 1
        let value = EngineDeliveryContext(sessionID: "synthetic-\(starts)", floor: .init(storeEpoch: "synthetic-\(starts)", generation: 1), revision: UInt64(starts + 200))
        current = value
        await store.consume(.connection(.ready(value))); await store.consume(.context(value))
        try await publishLifecycleConsent(store, for: value)
        try await publish(value)
    }
    func start() async throws -> EngineDeliveryContext {
        if let failNext { self.failNext = nil; throw failNext }
        if needsRetry { throw EngineClientError.notReady }
        starts += 1
        let value = EngineDeliveryContext(sessionID: sessionID, floor: .init(storeEpoch: "synthetic-\(starts)", generation: 1), revision: UInt64(starts))
        current = value; if first == nil { first = value }
        await deliver(.connection(.ready(value))); await deliver(.context(value))
        if starts == 1, !deferRows { try await publish(value) }
        if let consentError { await store.consume(.featureFailure(.consent, consentError)) }
        else if deferConsent { deferConsent = false }
        else { try await publishLifecycleConsent(store, for: value) }
        return value
    }
    func stop() async {
        stops += 1
        let retiring = current
        if let retiring { retiredSessions.append(retiring.sessionID) }
        if holdStop { holdStop = false; await withCheckedContinuation { stopGate = $0 } }
        await deliver(.clearPrivateViews(.init(revision: UInt64(starts + 1), reason: .stopped, previous: retiring, nextFloor: nil)))
        current = nil
        await deliver(.connection(.stopped(.requested)))
    }
    func retry() async throws -> EngineDeliveryContext { retries += 1; needsRetry = false; return try await start() }
    func publish(_ value: EngineDeliveryContext) async throws {
        guard let rows else { return }
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: value.sessionID, storeEpoch: value.floor.storeEpoch, consentGeneration: value.floor.generation, data: rows), delivery: value), invalidRowCount: 0))
    }
    func publishOld() async throws { if let first { try await publish(first) } }
    func publishFresh() async throws { if let current { try await publish(current) } }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion {
        startupRPCs += 1
        return .init(requestID: .string("synthetic-subscribe"))
    }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion {
        startupRPCs += 1
        if let consentError { throw consentError }
        return .init(requestID: .string("synthetic-consent"))
    }
    private(set) var grants: [WireConsentGrantParams] = []
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
        grants.append(request)
        return .init(requestID: .string(request.requestId))
    }
    /// #3344: every refresh is counted and starts a read. One can be held in flight; its reader is gone when it returns.
    private var refreshCount = 0, holdRefresh = false
    private var refreshGate: CheckedContinuation<Void, Never>?
    func refreshRequests() -> Int { refreshCount }
    func holdNextRefresh() { holdRefresh = true }
    func releaseRefresh() { holdRefresh = false; refreshGate?.resume(); refreshGate = nil }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        refreshCount += 1
        let id = WireRequestID.string("synthetic-refresh-\(refreshCount)")
        if holdRefresh {
            holdRefresh = false
            await withCheckedContinuation { refreshGate = $0 }
            throw EngineClientError.notReady
        }
        guard let current else { throw EngineClientError.notReady }
        let scheduled = [try WireRefreshScheduled(scope: "codex.runtime_usage", at: .init("2026-12-25T17:55:31Z"))]
        let envelope = try WireEnvelope(sessionId: current.sessionID, storeEpoch: current.floor.storeEpoch,
                                        consentGeneration: current.floor.generation, data: scheduled)
        await store.consume(.response(requestID: id, .refresh(.init(envelope: envelope, delivery: current))))
        return .init(requestID: id)
    }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class LifecycleFirstRunProbe: SettingsWindowSurface {
    var shows = 0, hides = 0
    func prepare() async {}
    func show(paneID: String?) { shows += 1 }
    func hide() { hides += 1 }
}

/// #4131: a Deck page that never loads; the test reads whether it was built, shown and discarded.
@MainActor private final class LifecycleDeckPage: CockpitPageSurface {
    var onReady: (() -> Void)?, onIntent: ((CockpitIntent) -> Void)?, onClosed: (() -> Void)?
    var queryTicket: CockpitQueryTicket? { nil }
    private(set) var prewarmed = false, opens = 0, discarded = false
    func prewarm() { prewarmed = true }
    func open() { opens += 1 }
    func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) {}
    func clearPrivateViews(adopting: CockpitEngineContext?) async {}
    func discard() {
        guard !discarded else { return }
        discarded = true; onClosed?()
    }
}

/// glm-690-1: counts the real entry's `activateSettings` calls, the seam the first-run flow activates through.
@MainActor private final class ActivationCounter { var value = 0 }

@MainActor final class EngineLifecycleNormalEntryTests: XCTestCase {
    func testFirstRunNeedsAnOpenGateAndComesBackAfterSleep() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("first-run-gate-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let activations = ActivationCounter()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false, makeClient: { _, store in LifecycleEngine(store: store, rows: fixture) }, activateSettings: { activations.value += 1 })
        let surface = LifecycleFirstRunProbe(); app.makeFirstRunSurface = { _ in surface }
        tearDownOnMain { await app.prepareForTermination() }
        await app.prepare()
        app.setActivityPaused(true)
        let workspace = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await app.restoreFirstRunIfNeeded()
        XCTAssertEqual(surface.shows, 0, "A blocked gate must not present first run")
        app.setActivityPaused(false)
        // #4080: the app is activated one turn after the page is shown, when it has become a regular app.
        for _ in 0..<1000 { if surface.shows > 0, activations.value > 0 { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(surface.shows, 1, "First run shows once the gate is open")
        XCTAssertEqual(activations.value, 1, "G3-37: the launch's first presentation brings the app to the front through the real entry")
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        XCTAssertTrue(app.lifecyclePaused); XCTAssertGreaterThan(surface.hides, 0, "Pause withdraws an already visible first run")
        await app.restoreFirstRunIfNeeded(); XCTAssertEqual(surface.shows, 1)
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        // #2976: sleep took an open page away, so the wake brings it back; it needs no rows.
        for _ in 0..<1000 { if surface.shows >= 2 { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(surface.shows, 2)
        XCTAssertEqual(activations.value, 1, "A re-show after wake takes no focus")
        try app.settingsHost.application.editor.request(.previewFirstRun)
        for _ in 0..<1000 { if surface.shows >= 3, activations.value >= 2 { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(surface.shows, 3, "Explicit navigation remains available after resumption")
        XCTAssertEqual(activations.value, 2, "An explicit open still activates")
    }

    /// Native-shell spec item 2 (tail): the cockpit page is usually prewarmed before the lifecycle exists. It still
    /// subscribes to the app's one source then (before, it got nil and kept its own observers for its whole life), and
    /// from the start of the lifecycle on it gets one `.wake` per system wake (didWake and screensDidWake together).
    func testAPageSubscribedBeforeTheLifecycleGetsTheAppsSignals() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-signals-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false, makeClient: { _, store in LifecycleEngine(store: store, rows: fixture) }, activateSettings: {})
        tearDownOnMain { await app.prepareForTermination() }
        await app.prepare()
        let source = try XCTUnwrap(app.cockpitSystemSignals, "the app's source exists before the lifecycle starts")
        var received: [CockpitSystemSignal] = []
        let cancel = source { received.append($0) }
        let workspace = NotificationCenter(), local = NotificationCenter(), lockEvents = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: local, lockEvents: lockEvents, displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        workspace.post(name: NSWorkspace.screensDidWakeNotification, object: nil)
        lockEvents.post(name: Notification.Name("com.apple.screenIsUnlocked"), object: nil)
        local.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        XCTAssertEqual(received, [.wake, .unlock, .displaysChanged], "the early page is fed by the lifecycle; one wake per system wake")
        cancel()
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        XCTAssertEqual(received.count, 3, "a closed page gets nothing")
    }

    /// G3-116 (build 14f): the engine crashed past its restart budget, so the client accepts only an explicit retry.
    /// Each later wake or unlock resumed the lifecycle with start(), which failed at once ("Engine restart or consent
    /// failed" at 20:48 and 20:50), and the widget kept "?" until the app was quit. A resume retries instead.
    /// Recovery step 6: waits on the app's own state, yielding to the lifecycle tasks; never a fixed sleep.
    private func until(_ condition: @MainActor () -> Bool, _ message: String) async {
        for _ in 0..<20_000 where !condition() { await Task.yield() }
        XCTAssertTrue(condition(), message)
    }
    private func supervisedApp(_ root: URL, rows: WireRowsSnapshot) async throws -> (EngineDockMenuApplication, LifecycleEngine) {
        var client: LifecycleEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false, makeClient: { _, store in let value = LifecycleEngine(store: store, rows: rows); client = value; return value }, activateSettings: {})
        tearDownOnMain { await app.prepareForTermination() }
        await app.prepare()
        return (app, try XCTUnwrap(client))
    }
    private func rowsFixture() throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        return try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
    }
    /// #3344: a started app whose "Retry" the tests press. `rows` false keeps it recovering, with no readings yet.
    private func retryApp(rows: Bool) async throws -> (EngineDockMenuApplication, LifecycleEngine) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("retry-held-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        tearDownOnMain {
            await engine.releaseStop(); await engine.releaseRefresh(); await engine.releaseExclude()
        }
        if !rows { await engine.deferInitialRows() }
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        let started: AppLifecycleState.Reason = rows ? .ready : .awaitingRows
        await until({ app.lifecycleState?.reason == started }, "the app starts")
        return (app, engine)
    }

    /// The refreshes the engine got once there were `count` of them, after a moment in which one more would show.
    private func refreshRequests(_ engine: LifecycleEngine, reach count: Int) async throws -> Int {
        for _ in 0..<300 { if await engine.refreshRequests() >= count { break }; try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(100))
        return await engine.refreshRequests()
    }

    /// The reader `session` has delivered its permissions and no readings yet.
    private func isWaitingForRows(_ app: EngineDockMenuApplication, session: String) -> Bool {
        guard let state = app.lifecycleState, state.delivery?.sessionID == session, case .accepted = state.consentReadiness else { return false }
        return state.reason == .awaitingRows
    }

    private func untilReading(_ app: EngineDockMenuApplication) async throws {
        let controller = app.scopeConsentEntry.controller
        for _ in 0..<300 where controller.retryNotice(tool: "codex")?.text.english != "Reading…" { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(controller.retryNotice(tool: "codex")?.text, .init("Reading…", "正在读取…"))
    }

    /// #4053: after a gate closure the press waits, says so on its row, and is sent exactly once, `total` requests in all.
    private func assertHeldPressGoesOutOnce(_ app: EngineDockMenuApplication, _ engine: LifecycleEngine, total: Int = 1,
                                            file: StaticString = #filePath, line: UInt = #line) async throws {
        let controller = app.scopeConsentEntry.controller
        // The old reader also counts as "awaiting rows" until the app has stopped it.
        await until({ self.isWaitingForRows(app, session: "synthetic-2") }, "the reader is back without readings")
        for _ in 0..<300 where controller.retryNotice(tool: "codex") != .waiting(.readings) { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(controller.retryNotice(tool: "codex"), .waiting(.readings), "the row says what the press waits for", file: file, line: line)
        let before = await engine.refreshRequests()
        XCTAssertEqual(before, total - 1, "nothing is sent before the readings are back", file: file, line: line)
        try await engine.publishFresh()
        await until({ !app.lifecyclePaused }, "the readings arrive")
        let sent = try await refreshRequests(engine, reach: total)
        XCTAssertEqual(sent, total, file: file, line: line)
        try await untilReading(app)
    }

    func testFirstRunRetryAcrossRestartBeforeFirstReadingDoesNotReplayConsent() async throws {
        let (app, engine) = try await retryApp(rows: false)
        let delivery = try XCTUnwrap(app.lifecycleState?.delivery)
        let entry = app.scopeConsentEntry, editor = app.settingsHost.application.editor
        let page = TEManagedSubscriptions(entry: entry, editor: editor, focus: nil, firstRun: true)
        func runtime(_ state: WireConsentState) throws -> WireConsentScope {
            try WireConsentScope(scope: "codex.runtime_usage", tool: "codex", route: .runtimeRpc,
                                 detected: true, retired: false, state: state, defaultCheck: false, cleanupPending: false)
        }
        try await publishLifecycleConsent(app.composition.store, for: delivery, scopes: [runtime(.unset)])
        let sent = await entry.controller.allowQuota(forTool: "codex")
        XCTAssertEqual(sent, .sent)
        try await publishLifecycleConsent(app.composition.store, for: delivery, scopes: [runtime(.allowed)])

        // A failed subscription is still listed while the reader owes its first rows.
        var context = editor.context
        context.subscriptions = [.init(id: "codex", name: .init("Codex", "Codex"), vendor: "openai",
                                       source: .unavailable, cause: .words("rpc_error"), tool: "codex")]
        editor.update(context: context)
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        defer { window.close() }
        page.perform(tool: "codex", action: "retry", window: window)
        XCTAssertEqual(entry.controller.retryNotice(tool: "codex"), .waiting(.readings))
        let before = await engine.refreshRequests()
        XCTAssertEqual(before, 0)
        try await engine.supervisorRestart()
        let refreshed = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(refreshed, 1)
        let grants = await engine.grants
        XCTAssertEqual(grants.map(\.allow), [["codex.runtime_usage"]])
        XCTAssertFalse(entry.controller.isQuotaAllowed("codex"), "the new reader supplied no grant")
    }

    func testAHeldRetryGoesOutOnceAfterTheReaderIsReplaced() async throws {
        let (app, engine) = try await retryApp(rows: false)
        app.retryReading("codex")
        XCTAssertEqual(app.scopeConsentEntry.controller.retryNotice(tool: "codex"), RetryNotice.waiting(.readings))
        try await engine.supervisorRestart()
        let sent = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(sent, 1)
        try await untilReading(app)
    }

    func testAHeldRetryGoesOutOnceAfterAClosedGateOpens() async throws {
        let (app, engine) = try await retryApp(rows: false)
        app.retryReading("codex")
        app.setActivityPaused(true)
        XCTAssertEqual(app.scopeConsentEntry.controller.retryNotice(tool: "codex"), .waiting(.reader))
        app.setActivityPaused(false)
        try await assertHeldPressGoesOutOnce(app, engine)
    }

    func testAPressWithTheGateClosedSaysSoAndGoesOutOnceWhenItOpens() async throws {
        let (app, engine) = try await retryApp(rows: true)
        app.setActivityPaused(true)
        app.retryReading("codex")
        XCTAssertEqual(app.scopeConsentEntry.controller.retryNotice(tool: "codex"), .waiting(.reader))
        let closed = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(closed, 0, "nothing is asked behind a closed gate")
        app.setActivityPaused(false)
        try await assertHeldPressGoesOutOnce(app, engine)
    }

    func testARetryInFlightWhenTheReaderIsReplacedGoesToTheNewOne() async throws {
        let (app, engine) = try await retryApp(rows: true)
        await engine.holdNextRefresh()
        app.retryReading("codex")
        let first = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(first, 1)
        try await engine.supervisorRestart()
        await until({ !app.lifecyclePaused }, "the replacement is ready")
        await engine.releaseRefresh()
        let sent = try await refreshRequests(engine, reach: 2)
        XCTAssertEqual(sent, 2, "exactly one request follows the one the old reader had")
        try await untilReading(app)
    }

    func testAPressNotSentWhenTheGateClosesGoesOutOnceWhenItOpens() async throws {
        let (app, engine) = try await retryApp(rows: true)
        app.retryReading("codex")
        // Closed and open again before the request leaves the app.
        app.setActivityPaused(true); app.setActivityPaused(false)
        try await assertHeldPressGoesOutOnce(app, engine)
    }

    func testAPressNotAnsweredWhenTheGateClosesGoesToTheNextReaderOnce() async throws {
        let (app, engine) = try await retryApp(rows: true)
        await engine.holdNextRefresh()
        app.retryReading("codex")
        let first = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(first, 1)
        app.setActivityPaused(true); app.setActivityPaused(false)
        await until({ self.isWaitingForRows(app, session: "synthetic-2") }, "the reader is back without readings")
        await engine.releaseRefresh()
        try await assertHeldPressGoesOutOnce(app, engine, total: 2)
    }

    /// A press that waits in the app for the hidden list to go out ahead of it.
    private func pressBehindTheHiddenList(_ app: EngineDockMenuApplication, _ engine: LifecycleEngine) async throws {
        app.composition.updateReadExclusions(["synthetic-hidden"])
        // The list's own send is through before the next one, the press's, is held.
        for _ in 0..<300 { if await engine.hasExcluded(["synthetic-hidden"]) { break }; try await Task.sleep(for: .milliseconds(10)) }
        await engine.holdNextExclude()
        app.retryReading("codex")
        for _ in 0..<300 { if await engine.isExcludeHeld() { break }; try await Task.sleep(for: .milliseconds(10)) }
        let held = await engine.isExcludeHeld()
        XCTAssertTrue(held, "the press waits for the hidden list to go out")
    }

    func testAPressBehindTheHiddenListOutlivesAClosedGate() async throws {
        let (app, engine) = try await retryApp(rows: true)
        try await pressBehindTheHiddenList(app, engine)
        app.setActivityPaused(true); app.setActivityPaused(false)
        await until({ self.isWaitingForRows(app, session: "synthetic-2") }, "the reader is back without readings")
        await engine.releaseExclude()
        try await assertHeldPressGoesOutOnce(app, engine)
    }

    func testAPressNotSentWhenTheReaderIsReplacedGoesToTheNewOneOnce() async throws {
        let (app, engine) = try await retryApp(rows: true)
        try await pressBehindTheHiddenList(app, engine)
        try await engine.supervisorRestart()
        await until({ !app.lifecyclePaused }, "the replacement is ready")
        let before = await engine.refreshRequests()
        XCTAssertEqual(before, 0)
        await engine.releaseExclude()
        let sent = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(sent, 1)
        try await untilReading(app)
    }

    /// What Settings draws for Codex: its row, and the words under it. The window holds the rows in their own card,
    /// outside the consent view; while there is no window they are in the consent view.
    private func drawn(_ app: EngineDockMenuApplication) -> (row: Bool, note: String?) {
        func all(_ node: NSView) -> [NSView] { [node] + node.subviews.flatMap(all) }
        let nodes = [app.settingsHost.window?.contentView, app.scopeConsentEntry.view].compactMap { $0 }.flatMap(all)
        let note = nodes.first { $0.accessibilityIdentifier() == "subscriptions.notice.codex" } as? NSTextField
        return (nodes.contains { $0.accessibilityIdentifier() == "subscriptions.row.codex" }, note?.stringValue)
    }

    private func assertDrawn(_ app: EngineDockMenuApplication, waits: RetryNotice.Wait, _ moment: String,
                             file: StaticString = #filePath, line: UInt = #line) {
        let shown = drawn(app), words = RetryNotice.waiting(waits).text
        XCTAssertTrue(shown.row, "no row " + moment, file: file, line: line)
        XCTAssertTrue(shown.note == words.english || shown.note == words.chinese,
                      "\(moment): \(shown.note ?? "no note")", file: file, line: line)
    }

    func testAPressWithTheReaderDownSaysSoAndGoesOutWhenItIsBack() async throws {
        let (app, engine) = try await retryApp(rows: true)
        // The list as Settings has it with no account for the tool.
        app.scopeConsentEntry.view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [], orderedIDs: [], hiddenIDs: [], canSave: true))
        await app.composition.store.consume(.connection(.stopped(.crashLimit)))
        XCTAssertEqual(app.lifecycleState?.reason, .engineUnavailable)
        await engine.holdNextStop()
        await engine.deferNextConsent()
        app.retryReading("codex")
        XCTAssertEqual(app.scopeConsentEntry.controller.retryNotice(tool: "codex"), RetryNotice.waiting(.reader))
        assertDrawn(app, waits: .reader, "with the reader down")
        let before = await engine.refreshRequests()
        XCTAssertEqual(before, 0, "nothing was asked, so nothing went unanswered")
        for _ in 0..<300 { if await engine.isStopHeld() { break }; try await Task.sleep(for: .milliseconds(10)) }
        await engine.releaseStop()
        await until({
            guard let state = app.lifecycleState, state.delivery?.sessionID == "synthetic-2", case .awaiting = state.consentReadiness else { return false }
            return state.reason == .awaitingRows
        }, "the press restarted the reader")
        assertDrawn(app, waits: .readings, "after the restart, before the permissions")
        try await engine.releaseConsent()
        await until({ self.isWaitingForRows(app, session: "synthetic-2") }, "the permissions arrive")
        assertDrawn(app, waits: .readings, "after the permissions, before the readings")
        XCTAssertEqual(app.scopeConsentEntry.controller.retryNotice(tool: "codex"), RetryNotice.waiting(.readings))
        try await engine.publishFresh()
        let sent = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(sent, 1)
        try await untilReading(app)
    }

    func testARequestThatFailsAsTheReaderGoesDownWaitsForIt() async throws {
        let (app, engine) = try await retryApp(rows: true)
        await engine.holdNextRefresh()
        app.retryReading("codex")
        let first = try await refreshRequests(engine, reach: 1)
        XCTAssertEqual(first, 1)
        await app.composition.store.consume(.connection(.stopped(.crashLimit)))
        await engine.releaseRefresh()
        let controller = app.scopeConsentEntry.controller, waiting = RetryNotice.waiting(.reader)
        for _ in 0..<300 where controller.retryNotice(tool: "codex") != waiting { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(controller.retryNotice(tool: "codex"), waiting)
    }

    func testDoubleSuspendResumeRetiresOnlyOldChild() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        tearDownOnMain { await engine.releaseStop() }
        let workspace = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await until({ !app.lifecyclePaused }, "initial delivery is visible")
        await engine.holdNextStop()
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        XCTAssertTrue(app.lifecyclePaused, "withdrawal is synchronous")
        let deadline = ContinuousClock.now + .seconds(2)
        while !(await engine.isStopHeld()), ContinuousClock.now < deadline { await Task.yield() }
        let stopIsHeld = await engine.isStopHeld()
        XCTAssertTrue(stopIsHeld)

        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        let waiting = await engine.counts()
        XCTAssertEqual(waiting.0, 1, "no replacement can start during retirement")
        await engine.releaseStop()
        await until({ app.lifecycleState?.delivery?.sessionID == "synthetic-2" }, "the app starts one replacement")
        try await engine.publishFresh()
        await until({ !app.lifecyclePaused }, "the replacement publishes")
        let (starts, stops) = await engine.counts()
        let retired = await engine.retired()
        XCTAssertEqual(starts, 2)
        XCTAssertEqual(stops, 1, "both suspend edges share the old child's retirement")
        XCTAssertEqual(retired, ["synthetic-1"])
    }

    func testAcceptedFactsRecoverWithoutRestart() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        await engine.failNextConsent(.rpc(code: WireErrorCode.consentChanged, context: try .init(sessionId: "synthetic-1")))
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await until({ app.lifecycleState?.consentReadiness == .unavailable(.consent) }, "bootstrap reports a consent failure")
        XCTAssertNotNil(app.composition.store.snapshot.rows)
        XCTAssertTrue(app.lifecyclePaused, "accepted rows alone do not open private presentation")
        XCTAssertTrue(app.settingsAvailable)

        try await engine.releaseConsent()
        await until({ !app.lifecyclePaused }, "accepted consent on the original delivery opens presentation")
        XCTAssertEqual(app.composition.store.snapshot.delivery?.sessionID, "synthetic-1")
        let (starts, stops) = await engine.counts()
        let startupRequests = await engine.startupRequestCount()
        XCTAssertEqual(starts, 1)
        XCTAssertEqual(stops, 0)
        XCTAssertEqual(startupRequests, 0, "the lifecycle never dispatches its own startup reads")
    }

    private func assertRecoveryMenu(_ menu: NSMenu, message: String, refresh: String, enabled: Bool,
                                    ordinary: [String], file: StaticString = #filePath, line: UInt = #line) throws {
        let items = menu.items
        XCTAssertEqual(items.map { $0.isSeparatorItem ? "—" : $0.title }, [message, refresh, "—"] + ordinary,
                       file: file, line: line)
        let status = try XCTUnwrap(menu.item(withTitle: message), file: file, line: line)
        XCTAssertFalse(status.isEnabled, file: file, line: line)
        XCTAssertNil(status.action, file: file, line: line)
        let commands = items.filter { $0.title == refresh }
        XCTAssertEqual(commands.count, 1, file: file, line: line)
        XCTAssertEqual(commands.first?.isEnabled, enabled, file: file, line: line)
    }

    private func hiddenQuotaBarMenuApp() async throws -> (EngineDockMenuApplication, LifecycleEngine) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        app.usesPackagedTEDeck = true
        _ = try await completedOnboarding(app.foundationStore)
        try await app.foundationStore.update { $0.showDock = false }
        await app.settingsCoordinatorForChecks.reload()
        return (app, engine)
    }

    func testTEStatusMenuRetriesAfterUnlockWithQuotaBarHidden() async throws {
        let (app, engine) = try await hiddenQuotaBarMenuApp()
        let locks = NotificationCenter()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: locks,
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, screenLocked: { false })
        await until({ !app.lifecyclePaused }, "initial rows available")
        let menu = try XCTUnwrap(app.liveStatusMenu)
        let ordinary = menu.items.map(\.title)
        let ordinaryOrder = menu.items.map { $0.isSeparatorItem ? "—" : $0.title }
        XCTAssertEqual(menu.item(withTitle: "Show Quota Bar")?.state, .off)
        XCTAssertNil(menu.item(withTitle: "Refresh"))

        locks.post(name: SystemEvents.screenLockedNotification, object: nil)
        await until({ app.lifecycleState?.osGateOpen == false }, "locked")
        XCTAssertFalse(try XCTUnwrap(menu.item(withTitle: "Refresh")).isEnabled)
        try assertRecoveryMenu(menu, message: EngineRowsText.paused.value(.english), refresh: "Refresh",
                               enabled: false, ordinary: ordinaryOrder)
        locks.post(name: SystemEvents.screenUnlockedNotification, object: nil)
        await until({ self.isWaitingForRows(app, session: "synthetic-2") }, "unlocked, waiting for new rows")
        XCTAssertNotNil(menu.item(withTitle: EngineRowsText.waitingForFresh.value(.english)))
        try assertRecoveryMenu(menu, message: EngineRowsText.waitingForFresh.value(.english), refresh: "Refresh",
                               enabled: true, ordinary: ordinaryOrder)
        let refresh = try XCTUnwrap(menu.item(withTitle: "Refresh"))
        XCTAssertTrue(refresh.isEnabled)
        menu.performActionForItem(at: menu.index(of: refresh))

        await until({ app.lifecycleState?.delivery?.sessionID == "synthetic-3" }, "Refresh started the next attempt")
        try await engine.publishFresh()
        await until({ !app.lifecyclePaused }, "recovered")
        XCTAssertEqual(menu.items.map(\.title), ordinary)
    }

    func testTEStatusMenuReportsFailedStartupAndRetriesInBothLanguages() async throws {
        let (app, engine) = try await hiddenQuotaBarMenuApp()
        await engine.failNextStart(.interrupted(.connectionLost))
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, screenLocked: { false })
        await until({ app.lifecycleState?.reason == .engineUnavailable }, "the engine failed to start")
        let menu = try XCTUnwrap(app.liveStatusMenu)
        let english = [
            "Open Deck", "Open Glance", "Show Quota Bar", "—",
            "Settings…", "About ModelPlan", "Help…", "Send Feedback…", "—", "Quit ModelPlan",
        ]
        let chinese = [
            "打开完整面板", "打开速览", "显示额度条", "—",
            "设置…", "关于 ModelPlan", "帮助…", "发送反馈…", "—", "退出 ModelPlan",
        ]
        try assertRecoveryMenu(menu, message: EngineRowsText.suspended(.engineUnavailable).value(.english),
                               refresh: "Refresh", enabled: true, ordinary: english)
        XCTAssertTrue(try XCTUnwrap(menu.item(withTitle: "Settings…")).isEnabled)
        XCTAssertTrue(try XCTUnwrap(menu.item(withTitle: "Quit ModelPlan")).isEnabled)

        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        try assertRecoveryMenu(menu, message: EngineRowsText.suspended(.engineUnavailable).value(.chinese),
                               refresh: "刷新", enabled: true, ordinary: chinese)
        await engine.deferInitialRows()
        let refresh = try XCTUnwrap(menu.item(withTitle: "刷新"))
        menu.performActionForItem(at: menu.index(of: refresh))
        await until({ self.isWaitingForRows(app, session: "synthetic-1") }, "the first successful start is waiting for rows")
        try assertRecoveryMenu(menu, message: EngineRowsText.waitingForFresh.value(.chinese),
                               refresh: "刷新", enabled: true, ordinary: chinese)
        try await engine.publishFresh()
        await until({ !app.lifecyclePaused }, "recovered")
        XCTAssertEqual(menu.items.map { $0.isSeparatorItem ? "—" : $0.title }, chinese)
    }

    func testAcceptedConsentStillWaitsForRows() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        await engine.deferInitialRows()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await until({ app.composition.store.snapshot.acceptedConsent != nil }, "consent arrives first")
        XCTAssertTrue(app.lifecyclePaused)
        try await engine.publishFresh()
        await until({ !app.lifecyclePaused }, "accepted rows restore readiness on the original session")
        let (starts, stops) = await engine.counts()
        XCTAssertEqual(starts, 1)
        XCTAssertEqual(stops, 0)
    }

    func testFirstRowsPushPreservesNormalEntryPresentation() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("first-rows-push-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update {
            $0.showDock = true; $0.autoHide = false; $0.dockEdge = .right
            $0.onboarding = .finished()
        }
        try Data().write(to: root.appendingPathComponent("same-content-rows-push"))
        let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../clients/swift/tests/fixtures/lifecycle-bootstrap.py").standardizedFileURL
        let configuration = EngineClientConfiguration(executableURL: script, applicationVersion: "synthetic",
            allowedEnvironment: ["HOME": root.path, "TMPDIR": root.path, "PATH": "/usr/bin:/bin"])
        let display = DockDisplayArea(id: "synthetic", frame: .init(x: 0, y: 0, width: 1440, height: 900),
                                      visibleFrame: .init(x: 0, y: 80, width: 1440, height: 820))
        let app = EngineRowsEntry.make(configuration: configuration, settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: "synthetic", pointer: .zero) },
            activateSettings: {})
        tearDownOnMain {
            app.settingsHost.suspend()
            app.settingsHost.closeFirstRun()
            await app.stopLifecycle()
            app.composition.dock.close()
            try? FileManager.default.removeItem(at: root)
        }
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
            displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, preparing: true)
        await app.startEngineAlongsidePreparation()
        await app.prepare(); await app.beginSetupAtLaunch(); app.startLifecycle()

        let store = app.composition.store
        let expected = Set((1...4).map { String(format: "%016x", $0) })
        let readyDeadline = ContinuousClock.now + .seconds(10)
        while app.lifecyclePaused, ContinuousClock.now < readyDeadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        let initial = try XCTUnwrap(app.lifecycleState)
        let reply = try XCTUnwrap(store.snapshot.rows)
        let delivery = try XCTUnwrap(initial.delivery)
        let tiles = app.composition.dock.dockView.interactionTargets(edge: .right).map(\.id)
        let subscriptions = app.settingsHost.application.editor.context.subscriptions.map(\.id)
        XCTAssertEqual(initial.presentation, .ready, "The initial reply must make presentation ready before the push")
        XCTAssertEqual(initial.consentReadiness, .accepted(delivery))
        XCTAssertEqual(initial.acceptedRows?.sequence, reply.sequence)
        XCTAssertEqual(store.snapshot.invalidRowCount, 0)
        XCTAssertEqual(reply.projection.rows.first { $0.id == "claude" }?.state, .needsKeychain)
        guard Set(tiles) == expected, expected.isSubset(of: Set(subscriptions)) else {
            XCTFail("The initial reply must populate the widget and Settings before the push")
            return
        }

        try Data().write(to: root.appendingPathComponent("release-same-content-push"))
        // The fixture emits the push before the diagnostics reply. The real client delivers both in order.
        _ = try await app.composition.client.diagnostics(timeout: nil)

        let pushed = try XCTUnwrap(store.snapshot.rows)
        XCTAssertEqual(pushed.sequence, reply.sequence + 1, "The store must accept the push, not ignore a duplicate sequence")
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        XCTAssertEqual(try encoder.encode(pushed.projection), try encoder.encode(reply.projection))
        XCTAssertEqual(store.snapshot.invalidRowCount, 0)
        XCTAssertEqual(store.snapshot.acceptedRows?.delivery, delivery)
        XCTAssertEqual(store.snapshot.acceptedConsent?.delivery, delivery)
        let afterPush = try XCTUnwrap(app.lifecycleState)
        XCTAssertEqual(afterPush.presentation, initial.presentation)
        XCTAssertEqual(afterPush.consentReadiness, initial.consentReadiness)
        XCTAssertEqual(afterPush.delivery, delivery)
        XCTAssertEqual(afterPush.connection, initial.connection)
        XCTAssertEqual(afterPush.pauseReasons, initial.pauseReasons)
        XCTAssertEqual(afterPush.intentRevision, initial.intentRevision)
        XCTAssertEqual(afterPush.acceptedRows?.sequence, pushed.sequence)
        XCTAssertEqual(app.composition.dock.dockView.interactionTargets(edge: .right).map(\.id), tiles)
        XCTAssertEqual(app.settingsHost.application.editor.context.subscriptions.map(\.id), subscriptions)
    }

    func testStartupRowsTimeoutThenBusyRecoversAtNormalEntry() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-rows-timeout-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../clients/swift/tests/fixtures/rows-startup-timeout.py").standardizedFileURL
        let configuration = EngineClientConfiguration(executableURL: script, applicationVersion: "synthetic",
            allowedEnvironment: ["HOME": root.path, "TMPDIR": root.path, "PATH": "/usr/bin:/bin"])
        let app = EngineRowsEntry.make(configuration: configuration, settingsStore: settings,
            createsNativePanels: false, activateSettings: {})
        app.firstRunConsentGate = nil // the stand-in engine keeps no permission store that could be prepared
        let release = root.appendingPathComponent("rows-release")
        tearDownOnMain {
            try? Data().write(to: release)
            await app.stopLifecycle()
        }

        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
            displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        let success = root.appendingPathComponent("rows-success-request")
        let deadline = ContinuousClock.now + .seconds(45)
        while !FileManager.default.fileExists(atPath: success.path), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: success.path), "the busy reply must lead to another subscription")
        let session = try String(contentsOf: success, encoding: .utf8)
        let sessions = try String(contentsOf: root.appendingPathComponent("rows-sessions"), encoding: .utf8)
        XCTAssertEqual(sessions.split(separator: "\n").map(String.init), [session])
        XCTAssertEqual(app.composition.store.snapshot.delivery?.sessionID, session)
        XCTAssertNil(app.composition.store.snapshot.rows)
        XCTAssertNotNil(app.composition.store.snapshot.acceptedConsent)
        XCTAssertTrue(app.lifecyclePaused, "consent alone cannot release the startup pause")

        try Data().write(to: release)
        await until({ !app.lifecyclePaused }, "the app resumes when the original child delivers rows")
        XCTAssertEqual(app.composition.store.snapshot.delivery?.sessionID, session)
        XCTAssertNotNil(app.composition.store.snapshot.rows)
    }

    /// #2587 done-when 3: the widget that is on screen while the lifecycle holds it states why, in its menu and on its
    /// empty card. Before, the menu said only "Readings paused" and the card named a reader.
    func testAVisibleSuspendedWidgetStatesWhy() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-stated-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        await engine.deferInitialRows()
        await engine.failNextConsent(.rpc(code: WireErrorCode.consentChanged, context: try .init(sessionId: "synthetic-1")))
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        let dock = app.composition.dock
        func assertStated(_ reason: String, file: StaticString = #filePath, line: UInt = #line) throws {
            XCTAssertTrue(dock.presentationSuspendedForChecks, "on screen and held", file: file, line: line)
            let titles = dock.menu().items.map(\.title)
            XCTAssertFalse(titles.contains(reason), "menu: \(titles)", file: file, line: line)
            XCTAssertFalse(titles.contains("Readings paused"), file: file, line: line)
            let card = try XCTUnwrap(try dock.emptyCardContent(), file: file, line: line)
            XCTAssertEqual(card.rows.map(\.value), [reason], file: file, line: line)
        }

        await until({ app.lifecycleState?.consentReadiness == .unavailable(.consent) }, "bootstrap reports a consent failure")
        try assertStated("Could not check reading permissions")

        try await engine.releaseConsent()
        await until({ app.lifecycleState?.reason == .awaitingRows }, "consent is in and the rows are not")
        try assertStated("Waiting for current readings")

        try await engine.publishFresh()
        await until({ !app.lifecyclePaused }, "the rows open presentation")
        XCTAssertTrue(dock.presentationPermittedForChecks)
        XCTAssertFalse(dock.menu().items.map(\.title).contains("Waiting for current readings"))
    }

    /// #2587 done-when 4: the diagnostics log records each presentation state with its reason, in fixed words only.
    func testTheLogRecordsEachPresentationStateWithItsReason() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-log-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let log = RotatingLogFile(url: root.appendingPathComponent("ModelPlan.log"))
        let previous = (app: DiagnosticsLog.shared.app, engine: DiagnosticsLog.shared.engine)
        DiagnosticsLog.shared.configure(app: log, engine: nil)
        addTeardownBlock { DiagnosticsLog.shared.configure(app: previous.app, engine: previous.engine) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        await engine.failNextConsent(.rpc(code: WireErrorCode.consentChanged, context: try .init(sessionId: "synthetic-1")))
        let workspace = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await until({ app.lifecycleState?.consentReadiness == .unavailable(.consent) }, "bootstrap reports a consent failure")
        try await engine.releaseConsent()
        await until({ !app.lifecyclePaused }, "accepted consent opens presentation")
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)

        log.flush()
        let lines = try String(contentsOf: log.url, encoding: .utf8).split(separator: "\n").compactMap { line -> String? in
            line.range(of: "[lifecycle] ").map { String(line[$0.upperBound...]) }
        }
        let shape = #"^presentation=(withdrawn|recovering|ready|unavailable) reason=[a-z-]+ consent=(awaiting|accepted|unavailable) rows=(none|current|earlier)( pause=[A-Za-z,]+)?$"#
        for line in lines { XCTAssertNotNil(line.range(of: shape, options: .regularExpression), line) }
        for expected in ["presentation=withdrawn reason=preparing consent=awaiting rows=none",
                         "presentation=unavailable reason=consent-unavailable consent=unavailable rows=current",
                         "presentation=ready reason=ready consent=accepted rows=current"] {
            XCTAssertTrue(lines.contains(expected), "\(expected) in \(lines)")
        }
        XCTAssertTrue(lines.contains { $0.hasPrefix("presentation=withdrawn reason=paused ") && $0.hasSuffix(" pause=systemSleep") },
                      "\(lines)")
    }

    /// Recovery step 6: the resume's own start failed (a child that crashed during its handshake), so the readings are
    /// withdrawn. The supervisor then brings a fresh session up by itself: the lifecycle adopts it and the readings come
    /// back without Refresh, without another start, and without showing the failed session's data.
    func testASessionTheSupervisorBringsUpAfterAFailedResumeRestoresTheReadings() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-supervised-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        await engine.failNextStart(.interrupted(.connectionLost))
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await until({ app.lifecyclePaused }, "the failed start withdraws the readings")
        for _ in 0..<200 { await Task.yield() }
        XCTAssertTrue(app.lifecyclePaused, "nothing else brings them back on its own (before the supervisor)")
        try await engine.supervisorRestart()
        await until({ !app.lifecyclePaused }, "the supervisor's fresh session restores the readings")
        let counts = await engine.counts(); XCTAssertEqual(counts.0, 1, "adopted, not started again")
        XCTAssertEqual(app.composition.store.snapshot.delivery?.sessionID, "synthetic-1")
    }
    /// Recovery step 6: a crash while awake (crash limit, cooldown, half-open attempt) ends in the supervisor's new
    /// session; the lifecycle publishes its rows and the engine is no longer reported stopped, with no Refresh.
    func testACrashWhileAwakeEndsInTheSupervisorsNewSession() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-crash-awake-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await until({ !app.lifecyclePaused }, "the first session shows the readings")
        try await engine.supervisorRestart(after: .crashLimit)
        await until({ app.composition.store.snapshot.delivery?.sessionID == "synthetic-2" }, "the new session's rows reach the store")
        await until({ !app.lifecyclePaused }, "and are shown")
        XCTAssertEqual(app.lifecycleEngineStopped, false, "the engine is no longer reported stopped")
        let counts = await engine.counts(); XCTAssertEqual(counts.0, 2, "the first start and the supervisor's own restart; the lifecycle started nothing")
        XCTAssertEqual(counts.1, 0, "and stopped nothing")
        let retries = await engine.retryCount(); XCTAssertEqual(retries, 0)
    }
    /// Recovery step 6: a pause reason (sleep) still wins. A session the supervisor brings up while the app sleeps is
    /// not adopted and shows nothing; the wake's own resume brings the readings back.
    func testASupervisedSessionWhileAsleepIsNotShown() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-supervised-asleep-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (app, engine) = try await supervisedApp(root, rows: try rowsFixture())
        let workspace = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        await until({ !app.lifecyclePaused }, "awake: readings shown")
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        XCTAssertTrue(app.lifecyclePaused)
        try await engine.supervisorRestart()
        XCTAssertTrue(app.lifecyclePaused, "a supervised session is never shown while a pause reason holds")
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        for _ in 0..<20_000 { if await engine.counts().0 >= 3 { break }; await Task.yield() }
        try await engine.publishFresh() // the wake's own session publishes its rows
        await until({ !app.lifecyclePaused }, "the wake's resume shows fresh readings")
    }
    func testResumeRetriesAnEngineThatNeedsAnExplicitRetry() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-retry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        var client: LifecycleEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false, makeClient: { _, store in let value = LifecycleEngine(store: store, rows: fixture); client = value; return value }, activateSettings: {})
        tearDownOnMain { await app.prepareForTermination() }
        await app.prepare(); let engine = try XCTUnwrap(client); await engine.requireRetry()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !app.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        let retries = await engine.retryCount()
        XCTAssertEqual(retries, 1, "The resume retries the stopped engine once")
        XCTAssertFalse(app.lifecyclePaused, "Fresh rows after the retry restore the readings")
    }

    /// #4131: memory pressure that is never reported over, then a lock. The lock hides the Deck and stops the engine, the
    /// unlock starts a new session, and its rows let the app recover. Only then the hidden page comes back, once. A Deck
    /// that was never opened has no console to hide; the stop alone holds the rebuild back.
    func testTheHiddenDeckPageReturnsOnceAfterLockHideUnlockRecover() async throws {
        for opened in [false, true] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-deck-page-" + UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: root) }
            let settings = try await completedOnboarding(try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]))
            let rows = try rowsFixture()
            var pages: [LifecycleDeckPage] = [], now = ContinuousClock.now
            let coordinator = EngineCockpitCoordinator { _ in let page = LifecycleDeckPage(); pages.append(page); return page }
            coordinator.replacementPrewarmDelay = .zero
            coordinator.pressureNow = { now }
            coordinator.prewarmEnabled = true
            let owner = CockpitConsoleOwner(bundle: root, settingsStore: settings)
            owner.coordinator = coordinator
            var client: LifecycleEngine?
            let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:]),
                settingsStore: settings, createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
                makeClient: { _, store in
                    let value = LifecycleEngine(store: store, rows: rows, deck: coordinator)
                    client = value; coordinator.bind(client: value); return value
                }, makeConsole: { SharedEngineCockpitConsole(owner: owner, composition: $0, isForeground: { false }, activate: {}) },
                activateSettings: {})
            app.cockpitRecovery = { [weak coordinator] in coordinator?.recover() }
            tearDownOnMain { await coordinator.shutdown(); await app.prepareForTermination() }
            await app.prepare()
            let engine = try XCTUnwrap(client), locks = NotificationCenter()
            app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: locks,
                               displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
            await until({ !app.lifecyclePaused && pages.count == 1 }, "opened \(opened): the first session has its hidden page")
            coordinator.memoryPressureChanged(.critical)
            XCTAssertTrue(try XCTUnwrap(pages.first).discarded)
            XCTAssertEqual(coordinator.prewarmWait, .seconds(60))
            if opened {
                app.showConsole()
                await until({ pages.count == 2 }, "a click during the wait opens at once")
                XCTAssertEqual(pages.last?.opens, 1)
                XCTAssertNil(coordinator.prewarmTask)
            }
            let built = pages.count

            locks.post(name: SystemEvents.screenLockedNotification, object: nil)
            if opened { XCTAssertTrue(try XCTUnwrap(pages.last).discarded, "the lock takes the shown Deck at once") }
            await until({ coordinator.diagnosticState.contains("delivery=false") }, "the lock stops the engine")
            XCTAssertNil(coordinator.prewarmTask)
            now += .seconds(61)
            await coordinator.consume(.context(.init(sessionID: "s-" + UUID().uuidString.lowercased(),
                floor: .init(storeEpoch: "late", generation: 1), revision: 100)))
            XCTAssertNil(coordinator.prewarmTask, "opened \(opened): a session that arrives behind the lock builds nothing")

            locks.post(name: SystemEvents.screenUnlockedNotification, object: nil)
            await until({ self.isWaitingForRows(app, session: "s-00000000-0000-0000-0000-000000000002") }, "unlocked, waiting for new rows")
            XCTAssertNil(coordinator.prewarmTask, "nothing before the app recovered")
            XCTAssertEqual(pages.count, built)
            try await engine.publishFresh()
            await until({ !app.lifecyclePaused && pages.count == built + 1 }, "opened \(opened): the recovery brings the page back")
            for _ in 0..<1_000 { await Task.yield() }
            XCTAssertEqual(pages.count, built + 1, "and only once")
            XCTAssertEqual(pages.filter { !$0.discarded }.count, 1)
            XCTAssertTrue(try XCTUnwrap(pages.last).prewarmed)
            XCTAssertEqual(pages.last?.opens, 0, "hidden: the unlock opens no Deck")
        }
    }

    func testSleepWakeAndActivityGateNeverReshowOldRows() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("lifecycle-journey-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(object["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]; rows[0]["expiresAt"] = "2027-01-01T00:00:00Z"
        projection["rows"] = rows; object["projection"] = projection
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
        var client: LifecycleEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en-US"]), createsNativePanels: false,
            makeClient: { _, store in let result = LifecycleEngine(store: store, rows: fixture); client = result; return result }, activateSettings: {})
        let workspace = NotificationCenter(), local = NotificationCenter(), lockEvents = NotificationCenter()
        var displayIDs: Set<UInt32> = [1]
        tearDownOnMain { await app.prepareForTermination() }
        await app.prepare()
        app.startLifecycle(workspace: workspace, local: local, lockEvents: lockEvents,
                           displayIDs: { displayIDs }, onConsole: { true }, displaysAsleep: { _ in false })
        let engine = try XCTUnwrap(client)
        for _ in 0..<100 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused)
        XCTAssertEqual(app.composition.provider.dockContent.dockRows.map(\.id), ["codex"])
        // MENU-50 (WP-09): the status menu has no Refresh item; any live row shows the scrub.
        let oldStatus = try XCTUnwrap(app.liveStatusMenu?.items.first { $0.title == "Show Quota Bar" })
        // A second normal presentation can retire the item before sleep gets to scrub the current menu.
        app.renderMenu()
        let currentStatus = try XCTUnwrap(app.liveStatusMenu?.items.first { $0.title == "Show Quota Bar" })
        XCTAssertFalse(currentStatus === oldStatus)
        let oldDock = app.composition.dock.menu()
        let retainedDockItems = oldDock.items
        let unrelated = NSMenu(); unrelated.addItem(withTitle: "Unrelated synthetic menu", action: nil, keyEquivalent: "")
        await engine.holdNextStop()
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        XCTAssertTrue(app.lifecyclePaused, "Sleep must immediately withdraw the presentation")
        XCTAssertEqual(oldStatus.title, "", "A retained old status item must be scrubbed immediately")
        XCTAssertNil(oldStatus.target)
        XCTAssertNil(oldStatus.action)
        XCTAssertFalse(oldStatus.isEnabled)
        XCTAssertEqual(currentStatus.title, "", "Sleep also clears the current status item")
        XCTAssertTrue(retainedDockItems.allSatisfy { $0.title.isEmpty }, "Retained Dock menu items must not expose old readings")
        XCTAssertEqual(unrelated.items.first?.title, "Unrelated synthetic menu")
        for _ in 0..<100 { if await engine.counts().1 > 0 { break }; try await Task.sleep(for: .milliseconds(10)) }
        let afterSleep = await engine.counts()
        XCTAssertGreaterThan(afterSleep.1, 0)
        app.setActivityPaused(true)
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        try await Task.sleep(for: .milliseconds(30))
        let whileActivityPaused = await engine.counts()
        XCTAssertEqual(whileActivityPaused.0, 1, "Wake must not clear another pause reason")
        app.setActivityPaused(false)
        try await Task.sleep(for: .milliseconds(30))
        let beforeStopFinishes = await engine.counts()
        XCTAssertEqual(beforeStopFinishes.0, 1, "Wake must wait until the old process is stopped")
        await engine.releaseStop()
        for _ in 0..<100 { if await engine.counts().0 >= 2 { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(app.lifecyclePaused, "A new process without fresh rows must not reveal stale content")
        try await engine.publishOld()
        XCTAssertTrue(app.lifecyclePaused, "Late rows from the old session cannot reopen the Dock")
        XCTAssertNotNil(app.liveStatusMenu?.item(withTitle: "Waiting for current readings. Refresh to retry."))
        XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title.contains("synthetic") }, "A paused Dock menu must not reconstruct the stale row")
        try await engine.publishFresh()
        for _ in 0..<100 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused)
        lockEvents.post(name: Notification.Name("com.apple.screenIsLocked"), object: nil)
        XCTAssertTrue(app.lifecyclePaused, "Lock must withdraw the presentation")
        for _ in 0..<100 { if await engine.counts().1 >= 2 { break }; try await Task.sleep(for: .milliseconds(10)) }
        displayIDs = []
        local.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        lockEvents.post(name: Notification.Name("com.apple.screenIsUnlocked"), object: nil)
        try await Task.sleep(for: .milliseconds(30))
        // The menu follows the two notifications from its own job; a busy Mac runs it late (#4477).
        try? await g1Wait("the menu paused without a display", seconds: 10) {
            app.liveStatusMenu?.item(withTitle: "Readings paused") != nil && app.liveStatusMenu?.item(withTitle: "Refresh")?.isEnabled == false
        }
        XCTAssertTrue(app.lifecyclePaused, "Unlock must not clear the no-display reason")
        XCTAssertNotNil(app.liveStatusMenu?.item(withTitle: "Readings paused"))
        XCTAssertFalse(try XCTUnwrap(app.liveStatusMenu?.item(withTitle: "Refresh")).isEnabled)
        let whileNoDisplay = await engine.counts()
        XCTAssertEqual(whileNoDisplay.0, 2)
        displayIDs = [1]
        local.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        for _ in 0..<100 { if await engine.counts().0 >= 3 { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(app.lifecyclePaused, "A restored display still waits for current rows")
        let menu = try XCTUnwrap(app.liveStatusMenu)
        let refresh = try XCTUnwrap(menu.item(withTitle: "Refresh"))
        XCTAssertTrue(refresh.isEnabled)
        menu.performActionForItem(at: menu.index(of: refresh))
        for _ in 0..<100 { if await engine.counts().0 >= 4 { break }; try await Task.sleep(for: .milliseconds(10)) }
        let afterRetry = await engine.counts()
        XCTAssertEqual(afterRetry.0, 4)
        try await engine.publishFresh()
        for _ in 0..<100 where app.lifecyclePaused { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused)
    }
}

/// Normal entry with detached native views. The admitted M1 run covers actual windows and displays.
@MainActor final class DockPulsePlacementNormalEntryTests: XCTestCase {
    private final class RowsReplyProbe: EngineStoreEventSink {
        private(set) var count = 0
        func clearPrivateViews(_ invalidation: EngineInvalidation) {}
        func apply(_ snapshot: EngineStoreSnapshot) {}
        func acceptedEvent(_ event: EngineClientEvent) {
            switch event {
            case .rowsChanged, .response(_, .rows): count += 1
            default: break
            }
        }
    }

    private final class Topology {
        var primary = DockDisplayArea(id: "A", frame: CGRect(x: 0, y: 0, width: 1512, height: 982),
            visibleFrame: CGRect(x: 0, y: 70, width: 1512, height: 875), backingScale: 2)
        let neighbour = DockDisplayArea(id: "B", frame: CGRect(x: 1512, y: -300, width: 2560, height: 1440),
            visibleFrame: CGRect(x: 1512, y: -300, width: 2560, height: 1415))
        var joined = false
        var fullscreen = false
        var pointer = CGPoint(x: 750, y: 450)
        func read() -> DockEdgeEnvironment {
            var presence = DockPresence()
            presence.allowedOverFullscreen = !fullscreen
            return .init(displays: joined ? [primary, neighbour] : [primary], layouts: [],
                         primaryDisplayID: primary.id, pointer: pointer, presence: presence)
        }
    }

    private func profile() -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-pulse-" + UUID().uuidString)
        addTeardownBlock { if FileManager.default.fileExists(atPath: root.path) { try FileManager.default.removeItem(at: root) } }
        return root
    }

    /// These journeys exercise an expanded widget. Auto-collapse is off by default since D114, but a new profile still records it off explicitly unless `freshDefaults` asks for
    /// the shipped defaults. A relaunch on an existing profile keeps whatever it saved.
    private func make(_ root: URL, topology: Topology, rows: WireRowsSnapshot? = nil, native: Bool = false, freshDefaults: Bool = false,
                      isolatedResetNotificationLedger: URL? = nil,
                      beforePrepare: ((EngineDockMenuApplication) -> Void)? = nil, edit: ((inout SettingsPreferences) -> Void)? = nil)
        async throws -> EngineDockMenuApplication {
        let newProfile = !FileManager.default.fileExists(atPath: root.path)
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        if newProfile && !freshDefaults { _ = try await store.update { $0.autoHide = false } }
        if let edit { _ = try await store.update { edit(&$0) } }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("synthetic-engine"),
            applicationVersion: "test", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: native, bundleURL: root.appendingPathComponent("Synthetic.app"),
            dockEnvironment: topology.read,
            makeClient: { _, store in LifecycleEngine(store: store, rows: rows) },
            isolatedResetNotificationLedger: isolatedResetNotificationLedger, activateSettings: {})
        beforePrepare?(app)
        await app.prepare()
        tearDownOnMain { await app.prepareForTermination() }
        return app
    }

    private func start(_ app: EngineDockMenuApplication) -> NotificationCenter {
        let workspace = NotificationCenter()
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: NotificationCenter(),
            displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        return workspace
    }

    private func select(_ title: String, in menu: NSMenu) throws {
        let item = try XCTUnwrap(menu.items.first { $0.title == title })
        XCTAssertTrue(item.isEnabled, title)
        _ = try XCTUnwrap(item.target as? NSObject).perform(try XCTUnwrap(item.action), with: item)
    }

    private func expanded(_ app: EngineDockMenuApplication) throws -> DockEdgePlacement {
        let value = try XCTUnwrap(app.composition.dock.edgePresentation)
        XCTAssertEqual(value.state, .expanded)
        return try XCTUnwrap(value.placement)
    }

    private func wait(_ predicate: @escaping @MainActor () -> Bool, seconds: Double = 2) async throws {
        let end = ContinuousClock.now + .seconds(seconds)
        while !predicate() && ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(predicate(), "Expected presentation did not arrive within the bound")
    }

    func testD01FreshProfileShowsEmptyStationBeforeRows() async throws {
        let topology = Topology()
        let app = try await make(profile(), topology: topology)
        let replies = RowsReplyProbe()
        let observation = app.composition.store.attach(replies)
        defer { app.composition.store.detach(observation) }
        let launched = ContinuousClock.now
        _ = start(app)
        // The 2 s product budget is a reported metric; the hard bound is a ceiling for a loaded shared GUI runner.
        try await wait({ app.composition.dock.edgePresentation?.state == .expanded }, seconds: 10)
        reportBudget("D01.freshProfileExpanded", elapsed: ContinuousClock.now - launched, budget: .seconds(2))
        XCTAssertEqual(replies.count, 0)
        let place = try expanded(app)
        XCTAssertEqual(place.displayID, "A")
        XCTAssertEqual(place.edge, .right)
        XCTAssertEqual(place.sliverFrame.midY, topology.primary.visibleFrame.midY, accuracy: 0.5)
        XCTAssertNil(app.composition.store.snapshot.rows)
        let view = app.composition.dock.dockView
        XCTAssertNotNil(view.emptyStationAnchor)
        XCTAssertTrue(view.interactionTargets(edge: place.edge).isEmpty)
    }

    private func showDockRow(_ app: EngineDockMenuApplication) throws -> SettingsRowValue? {
        let editor = app.settingsHost.application.editor
        let snapshot = try XCTUnwrap(editor.snapshot)
        return try SettingsCatalogue.rows(preferences: snapshot.preferences, context: editor.context, paneID: "dock")
            .first { $0.key == .showDock }?.value
    }

    /// G3-17 (a) / D-01: no settings document exists; the first launch creates one with the
    /// Quota Gauges switch on, shows the widget, and offers Show from the status menu.
    func testG317TrulyFreshProfileEnablesAndShowsTheWidget() async throws {
        let topology = Topology(), root = profile()
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.path), "Precondition: no profile at all")
        let app = try await make(root, topology: topology, freshDefaults: true)
        _ = start(app)
        // D114 (supersedes D56): shown and expanded; auto-collapse is off on a fresh profile.
        try await wait { app.composition.dock.edgePresentation?.state == .expanded }
        let editor = app.settingsHost.application.editor
        XCTAssertEqual(editor.snapshot?.preferences.showDock, true)
        XCTAssertEqual(editor.snapshot?.preferences.autoHide, false, "D114: a truly fresh profile does not auto-collapse")
        XCTAssertEqual(try showDockRow(app), .toggle(true), "Settings shows the Quota Gauges switch on")
        let status = await app.foundationStore.foundationStatus()
        let document = try XCTUnwrap(status?.path)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: document)) as? [String: Any])
        // SET-9-43 (D203, #884): the document is sparse, so a switch left at its default (on) is not written. What counts
        // is that the saved document reads back on: it never stores "off", and reading it decodes the switch on.
        var saved = try XCTUnwrap(object["settings"] as? [String: Any])
        XCTAssertNotEqual(saved["showDock"] as? Bool, false, "The created document never saves the switch off")
        saved.removeValue(forKey: "readerConsent")
        let reread = try JSONDecoder().decode(SettingsPreferences.self, from: JSONSerialization.data(withJSONObject: saved))
        XCTAssertEqual(reread.showDock, true, "The created document reads back with the switch on")
        XCTAssertEqual(try XCTUnwrap(app.liveStatusMenu?.items.first { $0.title == "Show Quota Bar" }).isEnabled, true)
        XCTAssertNotNil(app.composition.dock.edgePresentation?.paintedFrame)
    }

    /// G3-17 (c) / D-01: a first run in which no reader was allowed still shows the widget and leaves the switch on.
    func testG317FirstRunWithNoReaderAllowedShowsTheWidget() async throws {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let topology = Topology(), surface = LifecycleFirstRunProbe()
        let app = try await make(profile(), topology: topology, rows: fixture,
                                 beforePrepare: { $0.makeFirstRunSurface = { _ in surface } })
        _ = start(app)
        try await wait({ surface.shows > 0 }, seconds: 5)
        let editor = app.settingsHost.application.editor
        try await waitForSettings(editor) { editor.snapshot?.preferences.onboarding.completed == true && !editor.isSaving }
        try await wait { app.composition.dock.edgePresentation?.state == .expanded }
        XCTAssertEqual(editor.snapshot?.preferences.showDock, true)
        XCTAssertEqual(try showDockRow(app), .toggle(true))
        let saved = await app.foundationStore.snapshot()
        XCTAssertTrue(saved.preferences.showDock)
        XCTAssertEqual(saved.preferences.readerConsent, ReaderConsent())
    }

    /// G3-17/G3-18 (b) / D-14, from a truly empty profile. Once first run is done and the
    /// widget is concealed, the Help host offers "Find it again from the menu" and saves its
    /// hint ledger through the shared store, outside the Settings editor. Show Quota Gauges
    /// chosen before the editor reloads must still show the widget and turn the switch on:
    /// in session (Hide, then menu Show) and after a relaunch with the widget hidden.
    /// At abd90787 the request compared the editor's stale revision with the store, reloaded
    /// and returned .changed, so showDock stayed false ("did nothing", switch off).
    func testG318HideThenMenuShowFromFreshProfileSurvivesHintLedgerWrites() async throws {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let topology = Topology(), root = profile(), surface = LifecycleFirstRunProbe()
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.path), "Precondition: no profile at all")
        let app = try await make(root, topology: topology, rows: fixture,
                                 beforePrepare: { $0.makeFirstRunSurface = { _ in surface } })
        _ = start(app)
        try await wait({ surface.shows > 0 }, seconds: 5)
        let editor = app.settingsHost.application.editor
        let fresh = try XCTUnwrap(editor.snapshot)
        XCTAssertTrue(fresh.preferences.showDock)
        try await waitForSettings(editor) { editor.snapshot?.preferences.onboarding.completed == true && !editor.isSaving }
        try await wait { app.composition.dock.edgePresentation?.state == .expanded }

        func ledgerWrite(_ application: EngineDockMenuApplication, _ hints: FirstUseHintPreferences) async throws {
            let current = await application.foundationStore.snapshot()
            let saved = try await application.foundationStore.saveHints(hints, expectedRevision: current.revision)
            XCTAssertNotEqual(application.settingsHost.application.editor.snapshot?.revision, saved.revision,
                              "Precondition: the editor has not reloaded the ledger write")
        }
        func showFromMenu(_ application: EngineDockMenuApplication, hints: FirstUseHintPreferences) async throws {
            let editor = application.settingsHost.application.editor
            try select("Show Quota Bar", in: XCTUnwrap(application.liveStatusMenu))
            try await waitForSettings(editor) { editor.snapshot?.preferences.showDock == true && !editor.isSaving }
            try await wait { application.composition.dock.edgePresentation?.state == .expanded }
            XCTAssertEqual(try showDockRow(application), .toggle(true), "Show turns the Settings switch on")
            let saved = await application.foundationStore.snapshot()
            XCTAssertTrue(saved.preferences.showDock)
            XCTAssertEqual(saved.preferences.helpHints, hints, "The ledger write is kept")
            XCTAssertFalse(application.liveStatusMenu?.items.contains { $0.title == "Settings changed. Choose Show Quota Bar again." } ?? true)
        }

        // In session: uncheck Show Quota Gauges in the status menu, the hint ledger saves,
        // then check it again (owner decision 11-06: no Hide item in the widget menu).
        try await ledgerWrite(app, .init(seen: [.ringRefresh]))
        XCTAssertTrue(app.composition.dock.menu().items.contains { $0.title == "Hide Quota Bar" && $0.isEnabled })
        try await chooseShowQuotaWidget(app, checked: true)
        XCTAssertEqual(try showDockRow(app), .toggle(false))
        try await ledgerWrite(app, .init(seen: [.ringRefresh, .findWidget]))
        try await showFromMenu(app, hints: .init(seen: [.ringRefresh, .findWidget]))

        // Relaunch hidden: the saved switch is kept, then the same ledger write and menu Show.
        try await chooseShowQuotaWidget(app, checked: true)
        await app.stopLifecycle(); app.composition.dock.close()
        let relaunched = try await make(root, topology: topology, rows: fixture)
        _ = start(relaunched)
        let reopened = relaunched.settingsHost.application.editor
        XCTAssertEqual(reopened.snapshot?.preferences.showDock, false)
        XCTAssertEqual(reopened.snapshot?.preferences.onboarding.completed, true)
        XCTAssertNil(relaunched.composition.dock.edgePresentation?.paintedFrame)
        try await ledgerWrite(relaunched, .init(seen: [.ringRefresh, .findWidget], reveals: 1))
        try await showFromMenu(relaunched, hints: .init(seen: [.ringRefresh, .findWidget], reveals: 1))
    }

    func testD02RightEdgeSurvivesNeighbourDockMoveAndRelaunch() async throws {
        let topology = Topology(); topology.joined = true
        let root = profile()
        let first = try await make(root, topology: topology) { $0.dockDisplayID = "A"; $0.dockEdge = .right }
        first.allowDockPresentation()
        XCTAssertEqual(try expanded(first).edge, .right)
        first.composition.dock.close()
        let app = try await make(root, topology: topology)
        app.allowDockPresentation()
        let original = topology.primary
        let dockLeft = DockDisplayArea(id: "A", frame: original.frame,
            visibleFrame: CGRect(x: 70, y: 0, width: 1442, height: 945))
        for (display, joined) in [(original, true), (dockLeft, true), (original, true), (original, false), (original, true)] {
            topology.primary = display; topology.joined = joined
            NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
            let place = try expanded(app)
            XCTAssertEqual(place.edge, .right)
            XCTAssertEqual(place.displayID, "A")
            XCTAssertEqual(place.frame.maxX, display.visibleFrame.maxX, accuracy: 0.5)
            XCTAssertEqual(app.settingsHost.application.editor.snapshot?.preferences.dockEdge, .right)
        }
    }

    func testD02ThirtyAliasesFitRightWithReservedDockAndResize() async throws {
        try await checkThirtyAliases(native: false)
    }

    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    func testD02NativeThirtyAliasesKeepVisibleRightPanel() async throws {
        _ = NSApplication.shared
        try await checkThirtyAliases(native: true)
    }
    #endif

    private func checkThirtyAliases(native: Bool) async throws {
        let root = profile()
        #if MODELPLAN_DOCK_NATIVE_JOURNEY
        if native {
            EngineRowsEntry.nativeJourneyProfile = root
            tearDownOnMain { EngineRowsEntry.nativeJourneyProfile = nil }
        }
        #endif
        let topology = Topology()
        topology.primary = .init(id: "A", frame: CGRect(x: 0, y: 0, width: 1470, height: 956),
            visibleFrame: CGRect(x: 0, y: 70, width: 1470, height: 860))
        let (rows, ids) = try aliasedRows(memberCount: 30)
        let app = try await make(root, topology: topology, rows: rows, native: native) {
            $0.dockEdge = .right
            $0.size = .medium
            for (index, id) in ids.enumerated() { $0.subscriptionSettings[id] = .init(alias: "Alias \(index)") }
        }
        _ = start(app)
        try await wait { !app.lifecyclePaused }
        for available in [CGRect(x: 0, y: 70, width: 1470, height: 860),
                          CGRect(x: 70, y: 0, width: 1400, height: 930),
                          CGRect(x: 0, y: 70, width: 1280, height: 704)] {
            topology.primary = .init(id: "A", frame: CGRect(x: 0, y: 0, width: available.maxX, height: available.maxY + 26),
                visibleFrame: available)
            NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
            let place = try expanded(app)
            XCTAssertEqual(place.edge, .right)
            XCTAssertTrue(available.contains(place.frame))
            XCTAssertFalse(app.composition.dock.dockView.interactionOverflowIDs.isEmpty)
            if native {
                let panel = try XCTUnwrap(app.composition.dock.nativePanel)
                XCTAssertTrue(panel.isVisible)
                XCTAssertEqual(panel.frame.maxX, available.maxX, accuracy: 1)
                XCTAssertGreaterThanOrEqual(panel.frame.minY, available.minY + 23)
            }
        }
    }

    private func aliasedRows(memberCount: Int) throws -> (WireRowsSnapshot, [String]) {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        let ids = (0..<memberCount).map { String(format: "%016x", $0 + 1) }
        row["surfaces"] = ["dock", "menu"]
        row["expiresAt"] = "2099-01-01T00:00:00Z"
        row["accounts"] = ids.map { id in
            var member = account
            member["subscriptionRef"] = id
            return member
        }
        projection["rows"] = [row]
        json["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
        return (rows, ids)
    }

    func testD18OptionArrowCommitsAndAnnouncesInBothModes() async throws {
        try await checkKeyboardOrder(native: false)
    }

    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    func testD18NativeOptionArrowCommitsAndAnnouncesInBothModes() async throws {
        _ = NSApplication.shared
        try await checkKeyboardOrder(native: true)
    }
    #endif

    private func checkKeyboardOrder(native: Bool) async throws {
        defer { UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": 1]) }
        let (rows, ids) = try aliasedRows(memberCount: 2)
        for mode in [1, 2] {
            UserDefaults.standard.register(defaults: ["ModelPlanDockDragMode": mode])
            let root = profile()
            #if MODELPLAN_DOCK_NATIVE_JOURNEY
            if native { EngineRowsEntry.nativeJourneyProfile = root }
            #endif
            // A set-up profile: a first run saves its own mark when the engine is ready, beside the key's edit.
            let app = try await make(root, topology: Topology(), rows: rows, native: native) {
                $0.motion = .on
                for _ in 0..<16 { $0.onboarding.next() }
            }
            _ = start(app)
            try await wait { !app.lifecyclePaused }
            let view = app.composition.dock.dockView
            let first = try XCTUnwrap(view.interactionTargets(edge: .right).first?.id)
            let editor = app.settingsHost.application.editor
            let before = await editor.store.snapshot()
            view.keyboardTargetID = first
            let key = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .option,
                timestamp: 0, windowNumber: view.window?.windowNumber ?? 0, context: nil,
                characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: 125))
            view.keyDown(with: key)
            try await waitForSettings(editor) { editor.snapshot?.preferences.subscriptions.order.last == first }
            let after = await editor.store.snapshot()
            XCTAssertEqual(Set(after.preferences.subscriptions.order), Set(ids))
            XCTAssertEqual(after.revision, before.revision + 1)
            // The announcement follows the committed order through the Dock refresh; wait for it rather than sample once.
            try await wait({ (view.accessibilityValue() as? String)?.contains("position 2 of 2") == true }, seconds: 10)
            await app.stopLifecycle()
            app.composition.dock.close()
        }
        #if MODELPLAN_DOCK_NATIVE_JOURNEY
        EngineRowsEntry.nativeJourneyProfile = nil
        #endif
    }

    func testD03BottomUsesVisibleFloorAndStableTopologyDoesNotJump() async throws {
        let topology = Topology()
        let app = try await make(profile(), topology: topology) { $0.dockEdge = .bottom }
        app.allowDockPresentation()
        let place = try expanded(app)
        XCTAssertEqual(place.edge, .bottom)
        XCTAssertEqual(place.frame.minY, topology.primary.visibleFrame.minY, accuracy: 0.5)
        let original = topology.primary
        for floor in [4.0, 70.0] {
            topology.primary = DockDisplayArea(id: "A", frame: original.frame,
                visibleFrame: CGRect(x: 0, y: floor, width: 1512, height: 945 - floor))
            NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
            let changed = try expanded(app)
            XCTAssertEqual(changed.edge, .bottom)
            XCTAssertEqual(changed.frame.minY, floor, accuracy: 0.5)
            XCTAssertEqual(changed.alongFraction, place.alongFraction, accuracy: 0.001)
        }
    }

    func testD12FullscreenResizeAndWakeKeepSavedPlace() async throws {
        let topology = Topology()
        let app = try await make(profile(), topology: topology) {
            $0.dockDisplayID = "A"; $0.dockEdge = .bottom; $0.dockAlongFraction = 0.62
        }
        let workspace = start(app)
        app.allowDockPresentation()
        let before = try expanded(app)
        XCTAssertEqual(app.composition.dock.dockView.presentationBackingScale, 2)
        topology.fullscreen = true; app.composition.dock.refreshPresence()
        XCTAssertNil(app.composition.dock.edgePresentation?.paintedFrame)
        topology.fullscreen = false; app.composition.dock.refreshPresence()
        XCTAssertEqual(try expanded(app).frame, before.frame)
        topology.primary = DockDisplayArea(id: "A", frame: CGRect(x: 0, y: 0, width: 1280, height: 800),
            visibleFrame: CGRect(x: 0, y: 70, width: 1280, height: 693))
        NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
        let resized = try expanded(app)
        XCTAssertEqual(app.composition.dock.dockView.presentationBackingScale, 1)
        XCTAssertEqual(resized.edge, .bottom)
        XCTAssertEqual(resized.alongFraction, 0.62, accuracy: 0.001)
        // A resolution change need not cross a logical size band. Backing scale and
        // the resized display's anchor must still be applied to the live placement.
        XCTAssertNotEqual(resized.frame.minX, before.frame.minX)
        XCTAssertEqual(resized.frame.minY, topology.primary.visibleFrame.minY, accuracy: 0.5)
        XCTAssertTrue(topology.primary.visibleFrame.contains(resized.frame))
        workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        XCTAssertNil(app.composition.dock.edgePresentation?.paintedFrame)
        workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        XCTAssertEqual(try expanded(app).frame, resized.frame)
        XCTAssertNil(app.composition.store.snapshot.rows)
    }

    func testD14ShowRestoresHiddenExpandsStripAndHighlightsExpanded() async throws {
        let topology = Topology(), root = profile()
        let initial = try await make(root, topology: topology) { $0.motion = .on }
        initial.allowDockPresentation()
        let saved = try expanded(initial).frame
        try await chooseShowQuotaWidget(initial, checked: true)
        initial.composition.dock.close()
        let app = try await make(root, topology: topology)
        _ = start(app)
        let editor = app.settingsHost.application.editor
        XCTAssertEqual(editor.snapshot?.preferences.showDock, false)
        XCTAssertNil(app.composition.dock.edgePresentation?.paintedFrame)
        // Owner decision 11-06: Show Quota Gauges is a checkable switch. Locating a widget that is
        // already on means turning it off and on again; turning it on expands and highlights it.
        func show(_ application: EngineDockMenuApplication) async throws {
            if application.settingsHost.application.editor.snapshot?.preferences.showDock == true {
                try await chooseShowQuotaWidget(application, checked: true)
            }
            try await chooseShowQuotaWidget(application, checked: false)
        }
        func highlight(_ application: EngineDockMenuApplication) -> CALayer? {
            application.composition.dock.dockView.layer?.sublayers?.first { $0.name == "dock.locate-highlight" }
        }
        try await show(app)
        try await wait { highlight(app) != nil }
        XCTAssertEqual(try expanded(app).frame, saved)
        XCTAssertEqual(app.settingsHost.application.editor.snapshot?.preferences.showDock, true)
        let first = try XCTUnwrap(highlight(app))
        XCTAssertTrue(first.animationKeys()?.isEmpty ?? true)
        try await show(app)
        try await wait { highlight(app) != nil && highlight(app) !== first }
        XCTAssertEqual(try expanded(app).frame, saved)
        for shown in [false, true] {
            _ = try await editor.commit(SettingsB21Edit.showDock(shown))
            let snapshot = await editor.store.snapshot()
            XCTAssertEqual(snapshot.preferences.showDock, shown)
            let rows = try SettingsCatalogue.rows(preferences: snapshot.preferences, context: editor.context, paneID: "dock")
            XCTAssertEqual(rows.first { $0.key == .showDock }?.value, .toggle(shown))
            XCTAssertEqual(app.composition.dock.edgePresentation?.paintedFrame != nil, shown)
            let menu = try XCTUnwrap(app.liveStatusMenu)
            XCTAssertEqual(menu.items.first { $0.title == "Show Quota Bar" }?.isEnabled, true)
        }

        let strip = try await make(profile(), topology: topology) { $0.autoHide = true; $0.motion = .on }
        _ = start(strip)
        XCTAssertEqual(strip.composition.dock.edgePresentation?.state, .sliver)
        try await show(strip)
        try await wait { highlight(strip) != nil }
        XCTAssertEqual(strip.composition.dock.edgePresentation?.state, .expanded)
        XCTAssertTrue(try XCTUnwrap(highlight(strip)).animationKeys()?.isEmpty ?? true)
        try await wait({ strip.composition.dock.edgePresentation?.state == .sliver }, seconds: 4)
        XCTAssertEqual(strip.settingsHost.application.editor.snapshot?.preferences.autoHide, true)
        XCTAssertNil(strip.composition.store.snapshot.rows)
    }

    func testD18ShowHighlightUsesEitherReduceMotionSource() async throws {
        try await checkShowHighlightMotion(native: false)
    }

    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    func testD18NativeShowHighlightUsesEitherReduceMotionSource() async throws {
        _ = NSApplication.shared
        try await checkShowHighlightMotion(native: true)
    }
    #endif

    private func checkShowHighlightMotion(native: Bool) async throws {
        let root = profile()
        #if MODELPLAN_DOCK_NATIVE_JOURNEY
        if native { EngineRowsEntry.nativeJourneyProfile = root }
        defer { if native { EngineRowsEntry.nativeJourneyProfile = nil } }
        #endif
        let app = try await make(root, topology: Topology(), native: native) {
            $0.autoHide = true
            $0.motion = .system
        }
        _ = start(app)
        let dock = app.composition.dock
        let editor = app.settingsHost.application.editor
        var system = editor.environment
        func setSystemMotion(_ value: Bool) {
            system.reduceMotion = value
            app.updateSystemAccessibility(system)
        }
        func highlight() -> CALayer? {
            dock.dockView.layer?.sublayers?.first { $0.name == "dock.locate-highlight" }
        }
        func show(after previous: CALayer? = nil) async throws -> CALayer {
            // The checkable switch: off, then on, which expands the widget and highlights it.
            if editor.snapshot?.preferences.showDock == true { try await chooseShowQuotaWidget(app, checked: true) }
            try await chooseShowQuotaWidget(app, checked: false)
            try await wait { highlight() != nil && highlight() !== previous }
            XCTAssertEqual(dock.edgePresentation?.state, .expanded)
            if native { XCTAssertTrue(dock.nativePanel?.isVisible == true) }
            return try XCTUnwrap(highlight())
        }

        setSystemMotion(false)
        XCTAssertEqual(dock.edgePresentation?.state, .sliver)
        let animated = try await show()
        XCTAssertNotNil(animated.animation(forKey: "locate-pulse"), "With both sources off the real highlight animates")
        let expandedFrame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)

        setSystemMotion(true)
        XCTAssertEqual(editor.snapshot?.preferences.motion, .system)
        XCTAssertTrue(editor.environment.reduceMotion)
        XCTAssertNil(animated.animation(forKey: "locate-pulse"), "System Reduce Motion removes a running pulse")
        XCTAssertTrue(highlight() === animated, "The active highlight remains visible and static")
        XCTAssertEqual(dock.edgePresentation?.paintedFrame, expandedFrame)
        let systemOnly = try await show(after: animated)
        XCTAssertTrue(systemOnly.animationKeys()?.isEmpty ?? true)
        XCTAssertEqual(dock.edgePresentation?.paintedFrame, expandedFrame)

        try await wait({ dock.edgePresentation?.state == .sliver }, seconds: 4)
        _ = try await editor.commit(SettingsB20Edit.motion(.on))
        setSystemMotion(false)
        XCTAssertFalse(editor.environment.reduceMotion)
        XCTAssertEqual(editor.snapshot?.preferences.motion, .on)
        let appOnly = try await show(after: systemOnly)
        XCTAssertTrue(appOnly.animationKeys()?.isEmpty ?? true)
        XCTAssertEqual(dock.edgePresentation?.paintedFrame, expandedFrame)
        XCTAssertTrue(editor.snapshot?.preferences.autoHide == true)
        XCTAssertNil(app.loginServiceAdapter)
        XCTAssertNil(app.notificationAuthorizationService)
    }

    func testD14ShowQueuesWhileSystemBlocks() async throws {
        let topology = Topology()
        let app = try await make(profile(), topology: topology) {
            $0.showDock = false
            $0.autoHide = true
            $0.motion = .on
        }
        let workspace = start(app)
        let editor = app.settingsHost.application.editor
        func exercise(block: () -> Void, unblock: () -> Void) async throws {
            block()
            try select("Show Quota Bar", in: XCTUnwrap(app.liveStatusMenu))
            try await waitForSettings(editor) { editor.snapshot?.preferences.showDock == true && !editor.isSaving }
            let saved = await editor.store.snapshot()
            XCTAssertTrue(saved.preferences.showDock)
            XCTAssertNil(app.composition.dock.edgePresentation?.paintedFrame)
            unblock()
            try await wait {
                app.composition.dock.edgePresentation?.state == .expanded &&
                app.composition.dock.dockView.layer?.sublayers?.contains { $0.name == "dock.locate-highlight" } == true
            }
            XCTAssertNotNil(app.composition.dock.dockView.emptyStationRectForChecks)
            XCTAssertNil(app.composition.store.snapshot.rows)
            _ = try await editor.commit(SettingsB21Edit.showDock(false))
        }
        try await exercise(block: { workspace.post(name: NSWorkspace.willSleepNotification, object: nil) },
                           unblock: { workspace.post(name: NSWorkspace.didWakeNotification, object: nil) })
        try await exercise(block: { workspace.post(name: NSWorkspace.sessionDidResignActiveNotification, object: nil) },
                           unblock: { workspace.post(name: NSWorkspace.sessionDidBecomeActiveNotification, object: nil) })
    }

    /// D49: the widget does not take part in opening the cockpit, so an open that fails leaves it untouched.
    func testD49WidgetStaysThroughAFailedCockpitOpen() async throws {
        let root = profile()
        let app = try await make(root, topology: Topology()) { $0.theme = .night }
        _ = start(app)
        let saved = try expanded(app).frame
        let owner = CockpitConsoleOwner(bundle: root, settingsStore: app.settingsHost.application.editor.store)
        owner.coordinator = EngineCockpitCoordinator { _ in throw CockpitBridgeError.unavailable }
        let console = SharedEngineCockpitConsole(owner: owner, composition: app.composition,
            isForeground: { false }, activate: {})
        defer { console.hide() }
        console.show()
        XCTAssertEqual(app.composition.dock.edgePresentation?.paintedFrame, saved, "Opening leaves the widget painted")
        console.hide()
        XCTAssertEqual(try expanded(app).frame, saved)
        console.show()
        try await wait { console.showTask == nil }
        XCTAssertEqual(try expanded(app).frame, saved)
    }

    /// D49: real widget size against the fixed cockpit frame. Reports the overlap per screen and icon
    /// position for the owner; asserts only that the numbers stay computable from the shipped layouts.
    func testD49GeometryReportOnSmallScreens() async throws {
        let app = try await make(profile(), topology: Topology()) { $0.theme = .night }
        _ = start(app)
        let size = try expanded(app).frame.size
        let screens: [(String, CGFloat, CGFloat, CGFloat)] = [
            ("1280x800", 1280, 800, 24), ("1440x900", 1440, 900, 24), ("1470x956 notch", 1470, 956, 37), ("1680x1050", 1680, 1050, 24)]
        for (name, width, height, bar) in screens { for dock: CGFloat in [0, 70] { for iconFromRight: CGFloat in [60, 200, 340, 480] {
            let usable = CGRect(x: 0, y: dock, width: width, height: height - bar - dock)
            let anchor = CGRect(x: width - iconFromRight, y: height - bar, width: 28, height: bar)
            let widget = CGRect(x: usable.maxX - size.width, y: usable.midY - size.height / 2, width: size.width, height: size.height)
            let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: anchor))
            let overlap = fit.frame.intersection(widget)
            print("D49-GEOMETRY \(name) macDock=\(dock) iconFromRight=\(iconFromRight) widget=\(widget) cockpit=\(fit.frame) overlap=\(overlap.isNull ? "none" : "\(overlap.width)x\(overlap.height)")")
        }}}
    }

    func testD18NormalEntryExposesBilingualControlLabels() async throws {
        XCTAssertEqual(try XCTUnwrap(WireCatalogue.sentence("summary.readersOff", locale: "en")), "Reading is off")
        XCTAssertEqual(try XCTUnwrap(WireCatalogue.sentence("summary.readersOff", locale: "zh-CN")), "读取已关闭")
        // Two accounts of one tool, with each cell and its own proved card from the same query.
        let (rows, finished) = try WidgetTableRow.live("peak_third")
        let ids = finished.widget.rows.map(\.memberId)
        let app = try await make(profile(), topology: Topology(), rows: rows) {
            $0.autoHide = true
            $0.motion = .on
        }
        let dockRows = finished.widget.rows
        app.composition.contentProvider.surfaceRows = { dockRows }
        app.composition.dock.teSurface = { _ in finished.widget }
        app.composition.dock.teStatedRowsForChecks = nil
        _ = start(app)
        try await wait { !app.lifecyclePaused }
        let dock = app.composition.dock
        let member = try XCTUnwrap(ids.first)
        let editor = app.settingsHost.application.editor
        func button(_ id: String, in root: NSView) -> NSButton? {
            if let button = root as? NSButton, button.accessibilityIdentifier() == id { return button }
            return root.subviews.lazy.compactMap { button(id, in: $0) }.first
        }

        for (language, tucked, cockpit, settings, close) in [
            (SettingsLanguage.english, "Widget (tucked away)", "Open Deck", "Settings", "Close"),
            (.chinese, "挂件（已收起）", "打开完整面板", "设置", "关闭"),
        ] {
            _ = try await editor.commit(SettingsB21Edit.language(language))
            try await wait({ dock.edgePresentation?.state == .sliver }, seconds: 4)
            let placement = try XCTUnwrap(dock.edgePresentation?.placement)
            let strip = try dock.prepareSliver(size: placement.sliverFrame.size)
            XCTAssertTrue(strip.accessibilityLabel()?.hasPrefix(tucked) == true, strip.accessibilityLabel() ?? "no label")
            XCTAssertTrue(strip.accessibilityPerformPress(), "VoiceOver can reveal the actual strip")
            try await wait { dock.edgePresentation?.state == .expanded }
            let view = dock.dockView
            let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let subscriptions = nodes.filter { $0.accessibilityIdentifier()?.hasPrefix("dock.subscription.") == true }
            XCTAssertEqual(subscriptions.count, ids.count)
            for subscription in subscriptions {
                XCTAssertFalse(try XCTUnwrap(subscription.accessibilityLabel()).isEmpty)
            }
            let holder = try XCTUnwrap(view.superview)
            let ignition = try XCTUnwrap(holder.subviews.compactMap { $0 as? NSButton }.first)
            XCTAssertEqual(ignition.accessibilityLabel(), cockpit)

            let nozzle = try XCTUnwrap(subscriptions.first { $0.accessibilityIdentifier() == "dock.subscription." + member })
            nozzle.setAccessibilityFocused(true)
            try await wait { dock.detachedCardForChecks != nil }
            let card = try XCTUnwrap(dock.detachedCardForChecks)
            // D37 (11-06): no Settings/Close buttons on the card; Esc closes the card the focused ring holds,
            // and Settings stays reachable from the widget menu.
            XCTAssertNil(button("dock.card.enter", in: card))
            XCTAssertNil(button("dock.card.close", in: card))
            XCTAssertTrue(dock.menu().items.contains { $0.title == settings + "…" })
            XCTAssertFalse(dock.menu().items.contains { $0.title == close })
            let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0,
                context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
            dock.dockView.keyDown(with: escape)
            XCTAssertNil(dock.detachedCardForChecks, "Esc closes the card held by VoiceOver focus")
            nozzle.setAccessibilityFocused(false)
        }
    }

    func testTEHoverCardOpensInwardWithTwoPointGapAndTopSixPointsAboveTile() async throws {
        let topology = Topology()
        let (rows, ids) = try aliasedRows(memberCount: 3)
        let root = profile()
        let app = try await make(root, topology: topology, rows: rows, native: true,
                                 isolatedResetNotificationLedger: root.appendingPathComponent("reset-notifications.json")) {
            $0.dockEdge = .right
            $0.size = .medium
            for _ in 0..<16 { $0.onboarding.next() }
        }
        try teAnswerCards(app.composition)
        _ = start(app)
        app.allowDockPresentation()
        let dock = app.composition.dock, view = dock.dockView
        let id = ids[1]
        try await wait({
            !app.lifecyclePaused && view.window?.isVisible == true && view.bounds.width == 56 && view.interactionAnchor(id) != nil
        }, seconds: 10)
        let window = try XCTUnwrap(view.window)
        XCTAssertTrue(window === dock.nativePanel)
        let local = try XCTUnwrap(view.interactionAnchor(id))
        let tile = window.convertToScreen(view.convert(local, to: nil))
        topology.pointer = CGPoint(x: tile.midX, y: tile.midY)
        try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
        try await wait({
            dock.interactionControllerForChecks?.refresh()
            return dock.cardPlateForChecks != nil
        }, seconds: 5)

        // #3779, approved measures: "Its top is 6 above the top of the tile".
        let context = "tile \(tile), card \(String(describing: dock.cardPlateForChecks))\n\(dock.card.paintedLinesForChecks)"
        let plate = try XCTUnwrap(dock.cardPlateForChecks, context)
        XCTAssertEqual(plate.width, 240, accuracy: 1, context)
        XCTAssertEqual(tile.minX - plate.maxX, 2, accuracy: 1, context)
        XCTAssertEqual(plate.maxY - tile.maxY, 6, accuracy: 1, context)
        XCTAssertTrue(topology.primary.visibleFrame.insetBy(dx: -1, dy: -1).contains(plate), context)
        XCTAssertNil(dock.cardArrowForChecks, context)
    }

    func testD678TEOverflowOpensTheTwoHiddenSubscriptionsFromPointerAndAccessibility() async throws {
        let topology = Topology()
        let (rows, _) = try aliasedRows(memberCount: 9)
        let app = try await make(profile(), topology: topology, rows: rows) {
            $0.dockEdge = .right
            $0.autoHide = false
            $0.size = .medium
        }
        let dock = app.composition.dock
        dock.cockpitEntryEnabled = true
        var opened: [String] = []
        dock.teWidgetEntryRequested = { id, _ in
            guard let id else { return false }
            opened.append(id)
            return true
        }
        app.allowDockPresentation()
        await app.composition.start()

        let view = dock.dockView
        let tray = try XCTUnwrap(dock.detachedOverflowForChecks)
        let env = dock.interactionEnvironment()
        let order = try env.preferences.orderedIDs(in: env.catalogue)
        XCTAssertEqual(order.count, 9)
        let expected = Array(order.suffix(2))
        XCTAssertEqual(env.overflowIDs, Set(expected))

        func entries(_ root: NSView) -> [NSView] {
            if root.accessibilityIdentifier().hasPrefix("dock.overflow.") { return [root] }
            return root.subviews.flatMap(entries)
        }
        let node = try XCTUnwrap((view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            .first { $0.accessibilityIdentifier() == "dock.overflow" })
        XCTAssertEqual(node.accessibilityValue() as? String, "2")
        dock.refreshDockContent()
        let updatedNode = try XCTUnwrap((view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            .first { $0.accessibilityIdentifier() == "dock.overflow" })
        XCTAssertTrue(updatedNode === node, "The same overflow control keeps its accessibility identity across a repaint")
        let lastTile = try XCTUnwrap(TEWidgetLayout(side: 56, count: 9).tiles.last)
        let local = CGPoint(x: lastTile.midX, y: lastTile.midY)
        let regions = try XCTUnwrap(view.registeredDragRegions(excluding: []))
        XCTAssertFalse(regions.contains(local), "The overflow tile must not start a body drag")
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let global = CGPoint(x: placement.frame.minX + local.x, y: placement.frame.maxY - local.y)
        topology.pointer = global
        // The production pointer gate waits out the widget's arrival guard.
        try await wait { view.permitsAction?(.overflow, .pointer) == true }
        XCTAssertTrue(entries(tray).isEmpty)
        XCTAssertTrue(view.performPointerDown(atLocal: local, global: global))
        XCTAssertFalse(dock.hasPanelCarry, "A press on the overflow tile cannot start a widget drag")
        view.performPointerUp(atLocal: local, global: global)
        XCTAssertEqual(entries(tray).map { $0.accessibilityIdentifier() }, expected.map { "dock.overflow." + $0 })
        for row in entries(tray) { XCTAssertTrue(row.accessibilityPerformPress()) }
        XCTAssertEqual(opened, expected)

        XCTAssertTrue(node.accessibilityPerformPress())
        XCTAssertTrue(entries(tray).isEmpty)
        XCTAssertTrue(node.accessibilityPerformPress())
        XCTAssertEqual(entries(tray).map { $0.accessibilityIdentifier() }, expected.map { "dock.overflow." + $0 })
        for row in entries(tray) { XCTAssertTrue(row.accessibilityPerformPress()) }
        XCTAssertEqual(opened, expected + expected)
    }

    func testD18OverflowRowsKeepAccessibleActionsAcrossReopening() async throws {
        let topology = Topology()
        let (rows, ids) = try aliasedRows(memberCount: 30)
        let app = try await make(profile(), topology: topology, rows: rows) {
            $0.dockEdge = .right
            $0.autoHide = false
            $0.motion = .on
            for (index, id) in ids.enumerated() { $0.subscriptionSettings[id] = .init(alias: "Alias \(index)") }
        }
        app.allowDockPresentation()
        await app.composition.start()
        let dock = app.composition.dock, instrument = dock.dockView
        let tray = try XCTUnwrap(dock.detachedOverflowForChecks)
        func toggle() throws {
            let node = try XCTUnwrap((instrument.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
                .first { $0.accessibilityIdentifier() == "dock.overflow" })
            XCTAssertEqual(node.accessibilityLabel(), "More subscriptions")
            XCTAssertTrue(node.accessibilityPerformPress())
        }
        func row(_ id: String, in root: NSView) -> NSView? {
            if root.accessibilityIdentifier() == "dock.overflow." + id { return root }
            return root.subviews.lazy.compactMap { row(id, in: $0) }.first
        }

        let before = dock.interactionEnvironment()
        var order = try before.preferences.orderedIDs(in: before.catalogue)
        let target = try XCTUnwrap(order.last)
        XCTAssertTrue(before.overflowIDs.contains(target))
        try toggle()
        let first = try XCTUnwrap(row(target, in: tray))
        XCTAssertFalse(try XCTUnwrap(first.accessibilityLabel()).isEmpty)
        XCTAssertFalse(try XCTUnwrap(first.accessibilityHelp()).isEmpty)
        XCTAssertTrue(first.acceptsFirstResponder, "Overflow must preserve keyboard focus after the initial closed state")
        XCTAssertTrue(first.accessibilityPerformPress(), "An overflow row must retain its accessibility action")

        let index = try XCTUnwrap(order.firstIndex(of: target))
        XCTAssertGreaterThan(index, 0)
        order.swapAt(index, index - 1)
        let optionUp = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.option],
            timestamp: 0, windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "",
            isARepeat: false, keyCode: 126))
        first.keyDown(with: optionUp)
        let editor = app.settingsHost.application.editor
        let announcement = "position \(index) of \(ids.count)"
        // The widget now renders four edge variants (top added, G3-27); allow the reorder pass more time.
        let deadline = ContinuousClock.now + .seconds(8)
        while (instrument.accessibilityValue() as? String)?.hasSuffix(announcement) != true && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        let saved = await editor.store.snapshot()
        XCTAssertEqual(saved.preferences.subscriptions.order, order)
        XCTAssertTrue((instrument.accessibilityValue() as? String)?.hasSuffix(announcement) == true,
                      "Overflow keyboard reorder must announce its committed position")

        try toggle()
        XCTAssertNil(row(target, in: tray))
        XCTAssertFalse(first.accessibilityPerformPress(), "Retired controls cannot still act")
        try toggle()
        let reopened = try XCTUnwrap(row(target, in: tray))
        XCTAssertTrue(reopened.acceptsFirstResponder)
        XCTAssertTrue(reopened.accessibilityPerformPress())
    }

    func testD17FollowSamplesPreserveSavedPlace() async throws {
        let topology = Topology()
        topology.joined = true
        let app = try await make(profile(), topology: topology) {
            $0.dockDisplayID = "A"
            $0.dockEdge = .right
            $0.dockAlongFraction = 0.62
        }
        _ = start(app)
        let editor = app.settingsHost.application.editor
        let initial = try expanded(app)
        let original = await editor.store.snapshot()
        topology.pointer = CGPoint(x: topology.neighbour.frame.midX, y: topology.neighbour.frame.midY)
        app.composition.dock.refreshPresence()
        XCTAssertEqual(try expanded(app), initial)
        let afterFixedSample = await editor.store.snapshot()
        XCTAssertEqual(afterFixedSample.revision, original.revision)
        _ = try await editor.commit(SettingsB21Edit.activeDisplay(true))
        let following = await editor.store.snapshot()
        let followed = try expanded(app)
        XCTAssertEqual(followed.displayID, "B")
        XCTAssertEqual(followed.edge, initial.edge)
        XCTAssertEqual(followed.alongFraction, initial.alongFraction, accuracy: 0.001)
        topology.pointer = CGPoint(x: topology.primary.frame.midX, y: topology.primary.frame.midY)
        app.composition.dock.refreshPresence()
        XCTAssertEqual(try expanded(app), initial)
        let afterFollow = await editor.store.snapshot()
        XCTAssertEqual(afterFollow.revision, following.revision)
        XCTAssertEqual(afterFollow.preferences.dockDisplayID, original.preferences.dockDisplayID)
        XCTAssertEqual(afterFollow.preferences.dockEdge, original.preferences.dockEdge)
        XCTAssertEqual(afterFollow.preferences.dockAlongFraction, original.preferences.dockAlongFraction)
    }
}
