// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// An engine that is ready after every start, so the app comes back after a sleep as it does on a Mac.
private actor WakingEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore, rows: WireRowsSnapshot
    private var starts = 0
    private var current: EngineDeliveryContext?
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        starts += 1
        let value = EngineDeliveryContext(sessionID: "waking-\(starts)", floor: .init(storeEpoch: "waking-\(starts)", generation: 1),
                                          revision: UInt64(starts))
        current = value
        await store.consume(.connection(.ready(value))); await store.consume(.context(value))
        try await publishLifecycleConsent(store, for: value)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: value.sessionID, storeEpoch: value.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: value), invalidRowCount: 0))
        return value
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {
        await store.consume(.clearPrivateViews(.init(revision: UInt64(starts + 1), reason: .stopped, previous: current, nextFloor: nil)))
        current = nil
        await store.consume(.connection(.stopped(.requested)))
    }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("waking-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class NoWindowSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}

/// #3054: how the Glance leaves (sleep, lock, Escape, a press elsewhere, the mark, a row), on the app's own status item,
/// lifecycle and Glance panel. Sleep and lock are the notifications macOS posts, on the test's own centers.
@MainActor final class TEGlanceCloseFocusTests: XCTestCase {
    @MainActor private final class Deck: EngineRowsConsoleSurface {
        var shows = 0, goesHome = 0
        private(set) var isShowing = false
        var onShowingChanged: (() -> Void)?
        var deckFrame: CGRect?
        func show() { shows += 1; isShowing = true }
        func goHome() { goesHome += 1 }
        func render() {}
        func hide() { isShowing = false }
        func requestClose() { isShowing = false }
    }
    private let workspace = NotificationCenter(), lockEvents = NotificationCenter()
    private var decks: [Deck] = []

    /// The packaged TE app with its lifecycle running and an engine that is ready.
    private func runningApp() async throws -> (EngineDockMenuApplication, TEGlanceWindow) {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-glance-close-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let bundle = try CommunityCockpitEntryTests.betaReleaseShapedApp(at: root.appendingPathComponent("package"),
            helper: helper, official: nil)
        let rows = try HostPairedProjectionTests.rows(weekly: 75)
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: bundle.appendingPathComponent("Contents/Helpers/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store,
            createsNativePanels: false, bundleURL: bundle, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
            edition: .official, deadlineNow: { wall }, makeClient: { _, store in WakingEngine(store: store, rows: rows) },
            makeSettingsSurface: { _ in NoWindowSurface() },
            makeConsole: { [unowned self] _ in let deck = Deck(); self.decks.append(deck); return deck }, activateSettings: {})
        await app.prepare()
        app.installStatusItem(); app.renderMenu()
        addTeardownBlock { @MainActor in
            await app.stopLifecycle()
            app.removeStatusItem(); app.composition.dock.close()
            await app.composition.stop()
        }
        app.startLifecycle(workspace: workspace, local: NotificationCenter(), lockEvents: lockEvents, displayIDs: { [1] },
                           onConsole: { true }, displaysAsleep: { _ in false })
        await ready(app)
        app.teEntry.doubleClickMs = { 0 }    // every click below is a press of its own
        let glance = try XCTUnwrap(app.teGlance as? TEGlanceWindow, "the TE skin has a Glance")
        glance.content = nil                 // the plate alone: it grows at once
        return (app, glance)
    }
    private func ready(_ app: EngineDockMenuApplication, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<500 where app.lifecyclePaused { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused, "the engine is ready", file: file, line: line)
    }
    /// An async test runs on the main queue: a nested run loop cannot drain the Glance's main-queue finish, so it yields.
    private func settle(_ glance: TEGlanceWindow, _ phase: TEGlanceWindow.Phase, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<150 where glance.phase != phase { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(glance.phase, phase, file: file, line: line)
    }
    /// The real click on the menu bar mark; false when the app does not take it.
    @discardableResult private func click(_ app: EngineDockMenuApplication) throws -> Bool {
        let button = try XCTUnwrap(app.statusButtonForTesting)
        func event(_ type: NSEvent.EventType) throws -> NSEvent {
            try XCTUnwrap(NSEvent.mouseEvent(with: type, location: .zero, modifierFlags: [], timestamp: 0,
                windowNumber: button.window?.windowNumber ?? 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
        }
        guard app.handleStatusClick(try event(.leftMouseDown)) else { return false }
        return app.handleStatusClick(try event(.leftMouseUp))
    }
    private func post(_ name: Notification.Name, to center: NotificationCenter) { center.post(name: name, object: nil) }

    // MARK: sleep and lock

    func testSleepAndLockCloseTheGlanceAndTheFirstClickAfterwardsOpensIt() async throws {
        let (app, glance) = try await runningApp()
        for (name, center, away, back) in [
            ("sleep", workspace, NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification),
            ("display sleep", workspace, NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification),
            ("lock", lockEvents, Notification.Name("com.apple.screenIsLocked"), Notification.Name("com.apple.screenIsUnlocked")),
        ] {
            XCTAssertTrue(try click(app), name)
            await settle(glance, .open)
            let panel = try XCTUnwrap(glance.panel)
            post(away, to: center)
            // At once: a Mac that goes to sleep would show the rest of a closing movement after it wakes.
            XCTAssertEqual(glance.phase, .hidden, "\(name): the Glance closes")
            XCTAssertFalse(panel.isVisible, name)
            XCTAssertFalse(panel.isKeyWindow, "\(name): it does not keep the keyboard")
            XCTAssertFalse(app.teEntry.glanceOpen, "\(name): the entry rule knows it is closed")
            XCTAssertFalse(try click(app), "\(name): nothing opens meanwhile")
            post(back, to: center)
            await ready(app)
            XCTAssertEqual(glance.phase, .hidden, "\(name): it does not come back by itself")
            XCTAssertFalse(panel.isVisible, name)
            XCTAssertTrue(try click(app), "\(name): the first click afterwards")
            XCTAssertEqual(glance.phase, .opening, "\(name): opens it")
            await settle(glance, .open)
            XCTAssertTrue(try click(app), name)
            await settle(glance, .hidden)
        }
    }

    func testSleepDuringAMovementLeavesNoGlanceBehind() async throws {
        let (app, glance) = try await runningApp()
        for closing in [false, true] {
            XCTAssertTrue(try click(app))
            if closing { await settle(glance, .open) }
            glance.slowFactor = 5
            if closing { XCTAssertTrue(try click(app)) }
            XCTAssertEqual(glance.phase, closing ? .closing : .opening)
            post(NSWorkspace.willSleepNotification, to: workspace)
            XCTAssertEqual(glance.phase, .hidden)
            XCTAssertFalse(try XCTUnwrap(glance.panel).isVisible)
            glance.slowFactor = 1
            post(NSWorkspace.didWakeNotification, to: workspace)
            await ready(app)
            try await Task.sleep(for: .milliseconds(1100))   // past the end the movement would have had
            XCTAssertEqual(glance.phase, .hidden, "a movement from before the sleep does not go on")
            XCTAssertFalse(app.teEntry.glanceOpen)
        }
    }
}
