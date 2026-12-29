// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore
import XCTest
import ModelPlanCockpitWeb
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
        /// #3188: the window is up. The test says when, so that it is later than the Glance's close.
        var onScreen = false
        func show() { shows += 1; isShowing = true }
        func goHome() { goesHome += 1 }
        func render() {}
        func hide() { isShowing = false; onScreen = false }
        func requestClose() { isShowing = false; onScreen = false }
    }
    private let workspace = NotificationCenter(), local = NotificationCenter(), lockEvents = NotificationCenter()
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
        app.usesPackagedTEDeck = true    // with a client of the test's own, the factory does not read it from the package
        app.installStatusItem(); app.renderMenu()
        addTeardownBlock { @MainActor in
            await app.stopLifecycle()
            app.removeStatusItem(); app.composition.dock.close()
            await app.composition.stop()
        }
        app.startLifecycle(workspace: workspace, local: local, lockEvents: lockEvents, displayIDs: { [1] },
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

    #if MODELPLAN_TEST_ONLY_SPI
    func testStatusDiagnosticsDistinguishRejectedEventsFromFailedGlanceAdmission() async throws {
        let (app, glance) = try await runningApp()
        let button = try XCTUnwrap(app.statusButtonForTesting)
        let window = try XCTUnwrap(button.window)
        var lines: [String] = []
        let saved = CockpitFailureLog.verificationLine
        CockpitFailureLog.verificationLine = { lines.append($0) }
        defer { CockpitFailureLog.verificationLine = saved }
        @MainActor func send(_ type: NSEvent.EventType, away: Bool = false, flags: NSEvent.ModifierFlags = []) throws -> Bool {
            let event = try XCTUnwrap(NSEvent.mouseEvent(with: type, location: .zero, modifierFlags: flags, timestamp: 0,
                windowNumber: away ? 0 : window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
            return app.handleStatusClick(event)
        }
        XCTAssertFalse(try send(.leftMouseDown, away: true))
        XCTAssertFalse(try send(.leftMouseDown, flags: .command))
        XCTAssertFalse(try send(.leftMouseUp))
        XCTAssertTrue(try send(.leftMouseDown))
        XCTAssertTrue(try send(.leftMouseUp, away: true), "the pending release is consumed even off the item")
        XCTAssertEqual(lines, [
            "entry=status-item direction=down guard=window-number",
            "entry=status-item direction=down guard=modifier",
            "entry=status-item direction=up guard=no-press",
            "entry=status-item direction=up guard=window-number"
        ])
        lines.removeAll()
        XCTAssertTrue(try click(app))
        await settle(glance, .open)
        XCTAssertTrue(try click(app))
        XCTAssertTrue(lines.isEmpty, "the valid pairs open and close without a rejection")
        await settle(glance, .hidden)
        glance.environment.visibleFrame = { _ in nil }
        XCTAssertTrue(try click(app))
        XCTAssertEqual(lines, ["entry=markClick deck=closed glance=false effects=showGlance"])
        XCTAssertEqual(glance.phase, .hidden)
        post(NSWorkspace.willSleepNotification, to: workspace)
        XCTAssertFalse(try send(.leftMouseDown))
        XCTAssertEqual(lines.last, "entry=status-item direction=down guard=lifecycle-paused")
    }
    #endif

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

    /// The engine restarts without a sleep: the Glance on screen stays.
    func testAnEngineRestartLeavesTheGlanceOpen() async throws {
        let (app, glance) = try await runningApp()
        XCTAssertTrue(try click(app))
        await settle(glance, .open)
        local.post(name: .NSSystemClockDidChange, object: nil)
        XCTAssertTrue(app.lifecyclePaused, "the restart withdraws the readings")
        XCTAssertEqual(glance.phase, .open)
        await ready(app)
        XCTAssertEqual(glance.phase, .open)
    }

    // MARK: a row

    func testARowOpensTheOneDeckAtItsSubscription() async throws {
        let (app, glance) = try await runningApp()
        var selected: [TEDeckScope] = []
        app.selectTEDeckScope = { selected.append($0) }
        app.teDeckScope = { selected.last ?? .all }
        let main = try XCTUnwrap(NSScreen.main).frame
        app.teEntry.handle(.markClick, display: main)
        await settle(glance, .open)
        glance.environment.route(.glanceOpenMember("a"))
        XCTAssertEqual(glance.phase, .hidden, "the Glance goes")
        XCTAssertEqual(selected, [.subscription("a")])
        XCTAssertEqual(decks.map(\.shows), [1], "the Deck opens")
        XCTAssertEqual(decks.first?.goesHome, 0)

        // The Deck stands on another display: the same Deck comes over, no second one appears.
        let far = CGRect(x: (NSScreen.screens.map(\.frame.maxX).max() ?? 0) + 100, y: 0, width: 1920, height: 1080)
        app.statusDisplays = { StatusItemAnchor.Display.system() + [StatusItemAnchor.Display(frame: far, visibleFrame: far)] }
        decks.first?.deckFrame = CGRect(x: far.minX + 100, y: 100, width: 580, height: 528)
        app.teEntry.handle(.markClick, display: main)
        await settle(glance, .open)
        XCTAssertTrue(glance.offersDeck, "the Deck is open elsewhere")
        glance.environment.route(.glanceOpenMember("b"))
        await settle(glance, .hidden)
        XCTAssertEqual(selected, [.subscription("a"), .subscription("b")])
        XCTAssertEqual(decks.count, 1, "no second Deck")
        XCTAssertEqual(decks.first?.goesHome, 1)
        XCTAssertEqual(decks.first?.isShowing, true)
    }

    // MARK: the keyboard

    private struct Window {
        let glance: TEGlanceWindow, entry: TEEntryCoordinator
    }
    /// The Glance panel under the entry rule, with the app in front and ModelPlan's own state given by the test.
    private func window(reduceMotion: Bool = false, front: @escaping @MainActor () -> (@MainActor () -> Void)? = { nil },
                        idle: @escaping @MainActor () -> Bool = { false }) -> Window {
        var environment = TEGlanceWindow.Environment()
        environment.reduceMotion = { reduceMotion }
        environment.anchor = { _, _ in CGRect(x: 1200, y: 958, width: 28, height: 24) }
        environment.visibleFrame = { _ in CGRect(x: 0, y: 0, width: 1512, height: 958) }
        environment.otherAppInFront = front
        environment.holdsKeyboardIdle = idle
        let glance = TEGlanceWindow(environment: environment)
        let entry = TEEntryCoordinator(glanceAvailable: true, deckFacts: { .closed }, now: { 0 })
        entry.performers.showGlance = { offers, display in glance.show(origin: .mark, offersDeck: offers, display: display) }
        entry.performers.closeGlance = { glance.close() }
        entry.performers.expandGlance = { _, _ in glance.handOffToDeck() }
        glance.environment.route = { [weak entry] in _ = entry?.handle($0) }
        glance.onClosed = { [weak entry] in entry?.glanceDidClose() }
        return Window(glance: glance, entry: entry)
    }
    private func escape(_ glance: TEGlanceWindow) throws {
        let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: glance.panel?.windowNumber ?? 0, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}",
            isARepeat: false, keyCode: 53))
        XCTAssertTrue(glance.key(event))
    }
    private func pressElsewhere(_ glance: TEGlanceWindow) throws {
        glance.press(try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)))
    }

    func testEveryCloseGivesTheKeyboardBackToTheAppThatHadIt() async throws {
        var inFront: String? = "editor", activated: [String] = [], idle = true
        let made = window(front: {
            guard let name = inFront else { return nil }
            return { activated.append(name) }
        }, idle: { idle })
        let glance = made.glance, entry = made.entry
        let closes: [(String, @MainActor () throws -> Void)] = [
            ("Escape", { try self.escape(glance) }),
            ("a press elsewhere", { try self.pressElsewhere(glance) }),
            ("the mark", { entry.handle(.markClick) }),
            ("sleep or lock", { glance.closeAtOnce() }),
        ]
        for (name, close) in closes {
            activated = []; inFront = "editor"; idle = true
            entry.handle(.markClick)
            await settle(glance, .open)
            inFront = nil    // ModelPlan came to the front while the Glance was open
            try close()
            await settle(glance, .hidden)
            XCTAssertEqual(activated, ["editor"], "\(name): the app from before has the keyboard again")
            XCTAssertFalse(try XCTUnwrap(glance.panel).isKeyWindow, name)
            XCTAssertFalse(entry.glanceOpen, name)

            // The usual case: macOS has already given the keys to the app in front, so nothing is activated.
            activated = []; inFront = "editor"; idle = false
            entry.handle(.markClick)
            await settle(glance, .open)
            try close()
            await settle(glance, .hidden)
            XCTAssertEqual(activated, [], "\(name): no app is pulled over the one the user is in")
        }
        // ModelPlan itself was in front: the app of an earlier Glance is not brought up.
        idle = true; inFront = nil
        entry.handle(.markClick)
        await settle(glance, .open)
        try escape(glance)
        await settle(glance, .hidden)
        XCTAssertEqual(activated, [])
        // The Deck takes the Glance's place and the keyboard with it.
        inFront = "editor"
        entry.handle(.markClick)
        await settle(glance, .open)
        entry.handle(.glanceToDeck)
        XCTAssertEqual(glance.phase, .hidden)
        XCTAssertEqual(activated, [])
    }

    // MARK: what follows the Glance (#3188)

    /// Every way from the Glance to the Deck, by the app's own router: ModelPlan is in front and the Deck's window comes
    /// 300 ms after the Glance is gone. Nothing is brought forward meanwhile, so the Deck has the keyboard when it appears.
    func testADeckThatAppearsLateHasTheKeyboard() async throws {
        let (app, glance) = try await runningApp()
        let main = try XCTUnwrap(NSScreen.main).frame, point = CGPoint(x: main.midX, y: main.midY)
        var activated: [String] = []
        glance.environment.otherAppInFront = { { activated.append("editor") } }
        glance.environment.holdsKeyboardIdle = { [unowned self] in self.decks.first?.onScreen != true }
        let ways: [(String, @MainActor () -> Void)] = [
            ("a widget tile", { app.teWidgetEntry(subscriptionID: "a", at: point) }),
            ("the widget's top key", { app.teWidgetEntry(subscriptionID: nil, at: point) }),
            ("a widget tile while the Glance closes", {
                app.teEntry.handle(.markClick, display: main)
                XCTAssertEqual(glance.phase, .closing)
                app.teWidgetEntry(subscriptionID: "a", at: point)
            }),
            ("a row of the Glance", { glance.environment.route(.glanceOpenMember("a")) }),
            ("the Glance's full panel key", { glance.environment.route(.glanceToDeck) }),
        ]
        for (name, press) in ways {
            app.teEntry.handle(.markClick, display: main)
            await settle(glance, .open)
            press()
            await settle(glance, .hidden)
            try await Task.sleep(for: .milliseconds(300))
            let deck = try XCTUnwrap(decks.first, name)
            XCTAssertTrue(deck.isShowing, name)
            deck.onScreen = true
            XCTAssertEqual(activated, [], "\(name): no other app comes over the Deck")
            deck.requestClose()
        }
        // Closed alone, the Glance gives the keyboard back as before: what followed an earlier one does not stick.
        app.teEntry.handle(.markClick, display: main)
        await settle(glance, .open)
        app.teEntry.handle(.markClick, display: main)
        await settle(glance, .hidden)
        XCTAssertEqual(activated, ["editor"])
    }

    /// Deck to Glance: the Deck stands on another display and has the keyboard, the mark opens the Glance here. Closing it
    /// brings no other app over the Deck.
    func testAGlanceOpenedFromTheDeckBringsNoOtherAppForward() async throws {
        let (app, glance) = try await runningApp()
        let main = try XCTUnwrap(NSScreen.main).frame
        let far = CGRect(x: (NSScreen.screens.map(\.frame.maxX).max() ?? 0) + 100, y: 0, width: 1920, height: 1080)
        app.statusDisplays = { StatusItemAnchor.Display.system() + [StatusItemAnchor.Display(frame: far, visibleFrame: far)] }
        var activated: [String] = [], inFront = true
        // Typed here: inside the ternary the compiler cannot tell which `append` the closure means.
        let bringEditorBack: @MainActor () -> Void = { activated.append("editor") }
        glance.environment.otherAppInFront = { inFront ? bringEditorBack : nil }
        glance.environment.holdsKeyboardIdle = { true }
        // An earlier Glance found another app in front; the Deck opened after it.
        app.teEntry.handle(.markClick, display: main)
        await settle(glance, .open)
        glance.environment.route(.glanceToDeck)
        let deck = try XCTUnwrap(decks.first)
        deck.deckFrame = CGRect(x: far.minX + 100, y: 100, width: 580, height: 528)
        inFront = false
        app.teEntry.handle(.markClick, display: main)
        await settle(glance, .open)
        XCTAssertTrue(glance.offersDeck, "the Deck is open elsewhere")
        app.teEntry.handle(.markClick, display: main)
        await settle(glance, .hidden)
        XCTAssertEqual(activated, [])
        XCTAssertTrue(deck.isShowing)
    }

    /// Settings is a ModelPlan surface too: the Glance's "add a subscription" closes it first, and Settings comes later.
    func testSettingsThatAppearsLateFromTheGlanceHasTheKeyboard() async throws {
        let (app, glance) = try await runningApp()
        var activated: [String] = [], asked = 0
        app.mountNativeGlance(reviewConsent: { _ in }, addSubscription: { asked += 1 })
        let content = try XCTUnwrap(app.teGlanceContent as? TEGlanceNativeContent)
        glance.environment.otherAppInFront = { { activated.append("editor") } }
        glance.environment.holdsKeyboardIdle = { true }    // the Settings window is not up yet
        app.teEntry.handle(.markClick, display: try XCTUnwrap(NSScreen.main).frame)
        await settle(glance, .open)
        content.perform(.addSubscription)
        await settle(glance, .hidden)
        XCTAssertEqual(asked, 1)
        XCTAssertEqual(activated, [])
    }

    // MARK: movement

    /// The movements the panel really gets: it grows and fades in, shrinks and fades out; with Reduce Motion it only fades,
    /// for the time in the state table. The two other times are in `MovementStateTableTests`, with their repair.
    func testThePanelGrowsAndShrinksAndWithReduceMotionOnlyFades() async throws {
        for reduce in [false, true] {
            let glance = window(reduceMotion: reduce).glance
            func movement(_ id: String, opening: Bool) throws {
                let layer = try XCTUnwrap(glance.panel?.contentView?.layer)
                let fade = try XCTUnwrap(layer.animation(forKey: "te.glance.opacity") as? CABasicAnimation, id)
                let size = try XCTUnwrap(layer.animation(forKey: "te.glance.sublayerTransform") as? CABasicAnimation, id)
                XCTAssertEqual(layer.opacity, opening ? 1 : 0, id)
                let closed = try XCTUnwrap(((opening ? size.fromValue : size.toValue) as? NSValue)?.caTransform3DValue, id)
                let open = try XCTUnwrap(((opening ? size.toValue : size.fromValue) as? NSValue)?.caTransform3DValue, id)
                XCTAssertEqual(open.m11, 1, accuracy: 0.002, id)
                guard reduce else { return XCTAssertEqual(closed.m11, TEGlanceMotion.closedScale, accuracy: 0.002, id) }
                XCTAssertTrue(CATransform3DIsIdentity(closed) && CATransform3DIsIdentity(open), "\(id): Reduce Motion does not move or scale")
                XCTAssertEqual(fade.duration, try MovementRow.named(id).reducedSeconds, accuracy: 0.002, id)
            }
            glance.show(origin: .mark, offersDeck: false, display: nil)
            try movement("glance-open", opening: true)
            await settle(glance, .open)
            for _ in 0..<50 where glance.currentProgress() < 1 { try await Task.sleep(for: .milliseconds(10)) }
            glance.close()
            try movement("glance-close", opening: false)
            await settle(glance, .hidden)
        }
    }

    /// A pull that is too short goes back: with a movement, or with Reduce Motion at once.
    func testWithReduceMotionAShortPullGoesBackWithoutMovement() async throws {
        for reduce in [false, true] {
            let glance = window(reduceMotion: reduce).glance
            glance.show(origin: .mark, offersDeck: false, display: nil)
            await settle(glance, .open)
            let panel = try XCTUnwrap(glance.panel), layer = try XCTUnwrap(panel.contentView?.layer)
            func drag(_ type: NSEvent.EventType, _ y: CGFloat) throws -> Bool {
                glance.dragEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type, location: CGPoint(x: 176, y: y), modifierFlags: [],
                    timestamp: 0, windowNumber: panel.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)))
            }
            XCTAssertFalse(try drag(.leftMouseDown, 380))
            XCTAssertTrue(try drag(.leftMouseDragged, 330))
            XCTAssertTrue(try drag(.leftMouseUp, 330))
            XCTAssertEqual(layer.animation(forKey: "te.glance.spring") == nil, reduce)
            XCTAssertTrue(CATransform3DIsIdentity(layer.sublayerTransform), "at rest again")
            glance.handOffToDeck()
        }
    }
}
