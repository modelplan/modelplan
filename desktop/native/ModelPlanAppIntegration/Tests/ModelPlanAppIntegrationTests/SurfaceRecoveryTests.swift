// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
@_spi(DockResourceChecks) import ModelPlanDock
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
    private(set) var surfaceQueries = 0
    private(set) var glanceOpenings = 0
    private let stated: (member: String, number: String)?
    init(store: EngineStore, rows: WireRowsSnapshot, stating stated: (member: String, number: String)?) {
        self.store = store; self.rows = rows; self.stated = stated
    }

    /// The widget draws its tiles from this answer (#3272). The capture's own tile names a subscription that `rows` does not
    /// have, so a test that presses a tile states the one of its account.
    private func answer(_ title: String) throws -> WireSurfaces {
        let page = try TEEngineSurfacesTests.page(title, nextChangeAt: nil)
        guard let stated else { return page }
        func text(_ value: String) throws -> RowsText { try RowsText(en: value, zh: value) }
        let tile = try WireSurfaceRow(kind: .subscription, memberId: stated.member, rowId: "codex", markDimmed: false,
            name: text("Synthetic account"), plan: text(""), label: text("wk"), labelLong: text("Week"), value: text(stated.number),
            unit: text("%"), detail: text(""), mark: .none, emphasis: .value, tile: .normal, peak: false,
            spoken: text("stated by the engine"))
        let widget = try WireSurface(state: .ready, title: page.widget.title, range: page.widget.range,
            sentence: page.widget.sentence, note: page.widget.note, rows: [tile], restRows: [], days: [])
        return try WireSurfaces(glance: page.glance, widget: widget)
    }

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
    func surfaces(_ query: WireSurfacesQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        guard let value = current else { throw EngineClientError.notReady }
        surfaceQueries += 1
        if query.glanceOpened == true { glanceOpenings += 1 }
        let id = WireRequestID.string("restart-surfaces-\(surfaceQueries)")
        let page = try answer("session \(sessions)")
        await store.consume(.response(requestID: id, .surfaces(.init(envelope: try .init(sessionId: value.sessionID,
            storeEpoch: value.floor.storeEpoch, consentGeneration: value.floor.generation, data: page), delivery: value))))
        return .init(requestID: id)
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

    private func start(_ rows: WireRowsSnapshot, showDock: Bool = true,
                       stating: (member: String, number: String)? = nil) async throws -> Running {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("surface-recovery-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { $0.size = .medium; $0.showDock = showDock }
        let clock = RecoveryClock(), workspace = NotificationCenter(), recoveries = RecoveryCount()
        var client: RestartingEngine?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { clock.now },
            makeClient: { _, store in
                let value = RestartingEngine(store: store, rows: rows, stating: stating); client = value; return value
            },
            activateSettings: {})
        tearDownOnMain { await app.stopLifecycle(); app.composition.dock.close() }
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

    /// #4671: with no reading to hold, the pause takes the bar off screen. The menu's Find line brings it back.
    func testFindShowsTheBarAfterAnAdvancedFloorClearedItsReadings() async throws {
        let r = try await start(try twoAccounts()), app = r.app
        let dock = app.composition.dock
        await r.engine.lose()
        await r.engine.relaunch(generation: 2)
        XCTAssertTrue(app.lifecyclePaused)
        XCTAssertFalse(dock.presentationPermittedForChecks)

        let menu = try XCTUnwrap(app.liveStatusMenu)
        func find() -> NSMenuItem? { menu.items.first { $0.accessibilityIdentifier() == "status.findQuotaWidget" } }
        try await until("the paused menu keeps Find enabled") { find()?.isEnabled == true }
        let item = try XCTUnwrap(find())
        menu.performActionForItem(at: menu.index(of: item))
        try await until("Find dims around the paused bar") { app.spotlight.phase == .shown }
        XCTAssertTrue(dock.presentationSuspendedForChecks)
        XCTAssertEqual(members(app), [], "no cleared reading comes back")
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

    /// #2969: the app's own sleep and wake reach the Glance and widget rows. Before, only the resume call existed.
    func testSleepAndWakeReachTheSurfaceRows() async throws {
        // With the widget hidden the status menu still needs its engine lines. Opening Glance
        // asks for its own layout, and sleep must withdraw both answers immediately.
        let r = try await start(try twoAccounts(), showDock: false), feed = r.app.composition.teSurfaces
        func title() -> String { feed.display.surfaces.glance.title.en }
        try await until("the menu receives the first answer") { title() == "session 1" }
        var asked = await r.engine.surfaceQueries
        XCTAssertEqual(asked, 1)
        feed.setGlance(on: CGRect(x: 0, y: 0, width: 1440, height: 875))
        for _ in 0..<500 {
            if await r.engine.surfaceQueries >= 2 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(title(), "session 1")
        let openings = await r.engine.glanceOpenings
        XCTAssertEqual(openings, 1, "the second query is the Glance opening")

        r.workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
        // In the same turn, before the engine stops: only the suspension can have dropped them.
        XCTAssertNotEqual(title(), "session 1", "sleep drops the rows at once")
        XCTAssertNotEqual(feed.widget.title.en, "session 1", "sleep withdraws the widget and menu answer too")
        XCTAssertTrue(feed.dockRows.isEmpty)
        asked = await r.engine.surfaceQueries
        XCTAssertEqual(asked, 2)

        r.workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
        try await until("the woken session answers") { title() == "session 2" && feed.widget.title.en == "session 2" }
    }

    /// #2777: fails before, the held widget kept the ended number until the drag ended.
    func testHeldWindowExpiringDuringADragLeavesTheFaceWithoutEndingTheDrag() async throws {
        for allExpire in [false, true] {
            let id = "aaaaaaaaaaaaaaaa"
            // The weekly window binds, so the engine's tile says its 40.
            let r = try await start(try HostPairedProjectionTests.rows(weekly: 40, fiveHour: 90,
                weeklyDeadline: "2026-12-02T00:05:00Z", accountFreshUntil: "2027-01-01T00:00:00Z"), stating: (id, "40")), app = r.app
            let dock = app.composition.dock, view = dock.dockView
            // The press must meet the engine's own tile, not one the checks state while it has not answered.
            try await until("the engine's tile is on the widget") { view.teTilesForChecks.map(\.spoken) == ["stated by the engine"] }
            XCTAssertEqual(view.teTileWordsForChecks(id)?.contains("40%"), true, "the tile paints the number")
            let frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
            let anchor = try XCTUnwrap(view.interactionAnchor(id))
            let local = CGPoint(x: anchor.midX, y: anchor.midY)
            let down = CGPoint(x: frame.minX + local.x - view.bounds.minX, y: frame.maxY - local.y + view.bounds.minY)
            try await until("a press on the ring is taken") { view.performPointerDown(atLocal: local, global: down) }
            view.performPointerDrag(atLocal: CGPoint(x: local.x, y: local.y + 120), global: CGPoint(x: down.x, y: down.y - 120))
            XCTAssertEqual(dock.edgePresentation?.moving, true)
            let carried = try XCTUnwrap(dock.edgePresentation?.paintedFrame)

            await r.engine.lose()
            XCTAssertTrue(app.composition.holdsReading)
            XCTAssertEqual(view.readoutForChecks(id)?.contains("40"), true, "the shown window before its deadline")
            let passes = dock.fullRebuildPassesForChecks
            r.clock.now = r.clock.now.addingTimeInterval(allExpire ? 40 * 86_400 : 300)
            app.composition.refreshHeldReading()
            XCTAssertEqual(app.composition.holdsReading, !allExpire)
            func assertEnded(_ message: String) {
                let readout = view.readoutForChecks(id)
                XCTAssertNotEqual(readout?.contains("40"), true, message)
                if allExpire { XCTAssertNotEqual(readout?.contains("90"), true, message) }
                // The face paints the engine's words, so the number has to leave the tile too.
                XCTAssertNotEqual(view.teTileWordsForChecks(id)?.contains("40%"), true, "the tile, \(message)")
            }
            assertEnded("during the drag")
            if !allExpire { XCTAssertEqual(view.readoutForChecks(id)?.contains("90"), true, "the live window remains") }
            XCTAssertEqual(dock.fullRebuildPassesForChecks, passes, "nothing is rebuilt while the widget is held")
            if allExpire {
                // Nothing is left to show: the whole widget is withdrawn, as without a drag.
                XCTAssertFalse(dock.presentationPermittedForChecks)
            } else {
                XCTAssertEqual(dock.edgePresentation?.paintedFrame, carried)
                XCTAssertEqual(dock.edgePresentation?.moving, true, "the drag goes on")
                view.performPointerDrag(atLocal: CGPoint(x: local.x, y: local.y + 160), global: CGPoint(x: down.x, y: down.y - 160))
                XCTAssertNotEqual(dock.edgePresentation?.paintedFrame, carried)
            }
            view.performPointerUp(atLocal: CGPoint(x: local.x, y: local.y + 160), global: CGPoint(x: down.x, y: down.y - 160))
            assertEnded("after release")
        }
    }

    func testHeldTooltipFollowsCountingChangesUntilTheOriginalDeadline() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            try await checkHeldTooltipUntilDeadline(language)
        }
    }

    private func checkHeldTooltipUntilDeadline(_ language: SettingsLanguage) async throws {
        let r = try await start(try HostPairedProjectionTests.rows(weekly: 43,
            weeklyDeadline: "2026-12-02T00:05:00Z", includeSession: false))
        let composition = r.app.composition
        teAnswerMenus(composition, ["aaaaaaaaaaaaaaaa": try heldCard(left: 43)])
        let editor = r.app.settingsHost.application.editor
        let usedLine = language == .english ? "Used 57%" : "已用 57%"
        let remainingLine = language == .english ? "Remaining 43%" : "剩余 43%"
        _ = try await editor.commit(SettingsB21Edit.language(language))
        _ = try await editor.commit(SettingsB21Edit.menuDisplay(.tightest))
        _ = try await editor.commit(SettingsB20Edit.percentageMode(.used))
        await r.engine.lose()
        XCTAssertTrue(composition.holdsReading)
        XCTAssertEqual(composition.menuPresentation.title, "57%")
        XCTAssertTrue(composition.menuPresentation.detail.contains(usedLine))

        let start = r.clock.now
        r.clock.now = start.addingTimeInterval(240)
        _ = try await editor.commit(SettingsB20Edit.percentageMode(.remaining))
        let remaining = composition.menuPresentation
        XCTAssertEqual(remaining.title, "43%")
        XCTAssertTrue(remaining.detail.contains(remainingLine), remaining.detail)
        XCTAssertFalse(remaining.detail.contains(usedLine))
        XCTAssertEqual(states(r.app), [.stale])
        XCTAssertEqual(shown(r.app), [43])

        r.clock.now = start.addingTimeInterval(300)
        composition.refreshHeldReading()
        XCTAssertFalse(composition.holdsReading)
        XCTAssertTrue(shown(r.app).isEmpty)
        XCTAssertFalse(composition.menuPresentation.detail.contains("43%"))
    }

    func testHeldTooltipRecountsBothAccountsOnEachSettingsChange() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            try await checkHeldTooltipForBothAccounts(language)
        }
    }

    private func checkHeldTooltipForBothAccounts(_ language: SettingsLanguage) async throws {
        let r = try await start(try HostPairedProjectionTests.rows(weekly: 43, fiveHour: 90, secondWeekly: 72))
        let composition = r.app.composition
        teAnswerMenus(composition, ["aaaaaaaaaaaaaaaa": try heldCard(left: 43), "bbbbbbbbbbbbbbbb": try heldCard(left: 72)])
        let editor = r.app.settingsHost.application.editor
        let usedLabel = language == .english ? "Used" : "已用"
        let remainingLabel = language == .english ? "Remaining" : "剩余"
        _ = try await editor.commit(SettingsB21Edit.language(language))
        _ = try await editor.commit(SettingsB21Edit.menuDisplay(.tightest))
        _ = try await editor.commit(SettingsB20Edit.percentageMode(.used))
        await r.engine.lose()
        XCTAssertTrue(composition.holdsReading)
        XCTAssertEqual(composition.menuPresentation.title, "57%")

        _ = try await editor.commit(SettingsB20Edit.percentageMode(.remaining))
        let remaining = composition.menuPresentation
        XCTAssertEqual(remaining.title, "43%")
        XCTAssertTrue(remaining.detail.contains(remainingLabel + " 43%"), remaining.detail)
        XCTAssertTrue(remaining.detail.contains(remainingLabel + " 72%"), remaining.detail)
        XCTAssertFalse(remaining.detail.contains(usedLabel))

        _ = try await editor.commit(SettingsB20Edit.percentageMode(.used))
        let used = composition.menuPresentation
        XCTAssertEqual(used.title, "57%")
        XCTAssertTrue(used.detail.contains(usedLabel + " 57%"), used.detail)
        XCTAssertTrue(used.detail.contains(usedLabel + " 28%"), used.detail)
        XCTAssertFalse(used.detail.contains(remainingLabel))
        XCTAssertTrue(composition.holdsReading)
        XCTAssertEqual(states(r.app), [.stale, .stale])
    }

    private func heldCard(left: Int) throws -> WireSurfaceCard {
        try teMenuCard(window: "weekly:604800:main:main", left: left,
            line: ("Synthetic account · \(left)% · Reading available", "合成账户 · \(left)% · 已读到用量"),
            held: ("Synthetic account · Last reading · \(left)%", "合成账户 · 上次读数 · \(left)%"))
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
