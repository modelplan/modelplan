// SPDX-License-Identifier: MIT
import AppKit
import WebKit
import XCTest
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// F01 (daily audit 2026-12-12, P0): the native Glance opened from the menu-bar mark shows the cockpit page's Glance
/// form in its content host, fed by the engine data, with its controls live. GUI leg (status bar, panels, WebKit).
@MainActor final class TEGlanceMountTests: XCTestCase {
    /// The Deck as the entry sees it.
    @MainActor private final class DeckConsole: EngineRowsConsoleSurface {
        var shows = 0
        private(set) var isShowing = false
        var onShowingChanged: (() -> Void)?
        func show() { shows += 1; isShowing = true; onShow?() }
        var onShow: (() -> Void)?
        var isDetached = false
        var grown = false
        var isAwayFromMark: Bool { isDetached || grown }
        private(set) var attachRequests: [Bool] = []
        func setAttached(_ attached: Bool) { attachRequests.append(attached) }
        /// P2-50: what each open or move was told about Glance (nil: not from Glance).
        private(set) var glances: [CockpitDeckPlacement.Entry?] = []
        func growFromGlance(_ glance: CockpitDeckPlacement.Entry?) { glances.append(glance) }
        var deckFrame: CGRect?
        private(set) var goesHome = 0
        func goHome() { goesHome += 1 }
        var isClosing = false
        func render() {}
        func hide() { isShowing = false }
        func requestClose() { isShowing = false }
    }
    /// The page in the content host, answered by the test.
    @MainActor private final class PageContent: TEGlanceContent {
        let page: WKWebView
        var view: NSView? { page }
        var onViewChanged: (() -> Void)?
        var takesEscape: Bool { true }
        var route: ((TEEntry) -> Void)?
        var enabled = false
        var shows = 0, hides = 0
        var settingsApplications = 0
        var ready: (@MainActor () -> Void)?
        init() { page = WKWebView(frame: CGRect(origin: .zero, size: TEGlanceGeometry.size)) }
        func willShow(offersDeck: Bool, ready: @escaping @MainActor () -> Void) { shows += 1; self.ready = ready }
        func didHide() { hides += 1 }
        func applySettings(_ value: SettingsApplication) { settingsApplications += 1 }
    }

    private func click(_ type: NSEvent.EventType, on button: NSButton) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(with: type, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: button.window?.windowNumber ?? 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }
    /// An async test runs on the main queue: a nested run loop cannot drain Glance's main-queue finish, so it yields.
    private func waitFor(_ phase: TEGlanceWindow.Phase, _ glance: TEGlanceWindow, file: StaticString = #filePath, line: UInt = #line) async {
        let deadline = Date().addingTimeInterval(3)
        while glance.phase != phase, Date() < deadline { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(glance.phase, phase, file: file, line: line)
    }

    private func waitForPage(_ web: WKWebView, _ expression: String, file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while ContinuousClock.now < deadline {
            if (try? await web.callAsyncJavaScript("return " + expression, arguments: [:], in: nil, contentWorld: .page)) as? Bool == true { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTFail("Glance did not show \(expression)", file: file, line: line)
    }

    /// ghglm-1704-6 and F01 through the real menu-bar entry: the status button's click (`handleStatusClick`) goes through
    /// the production performers to the real Glance panel, which mounts the page in its content host and grows only
    /// after the page drew; click, click, click-away and the page's own 展开 key all go through the state machine.
    func testD695F01StatusClickOpensGlanceWithThePageInItsContentHost() async throws {
        guard NSScreen.main != nil else { throw XCTSkip("needs a display for the status item and the Glance panel") }
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-glance-mount-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let bundle = try CommunityCockpitEntryTests.betaReleaseShapedApp(at: root.appendingPathComponent("package"),
            helper: helper, official: nil)
        let console = DeckConsole()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: bundle.appendingPathComponent("Contents/Helpers/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store,
            createsNativePanels: false, bundleURL: bundle, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: .official,
            makeConsole: { _ in console }, activateSettings: {})
        await app.prepare()
        defer { app.removeStatusItem(); app.composition.dock.close() }
        XCTAssertEqual(app.composition.latestSettings?.effective.skin, .graphite, "the release does not write a TE skin preference")
        app.installStatusItem(); app.renderMenu()
        app.teEntry.doubleClickMs = { 0 }    // every click below is a press of its own
        let glance = try XCTUnwrap(app.teGlance as? TEGlanceWindow, "the TE skin has a Glance")
        XCTAssertTrue(glance.content is TEGlanceNativeContent, "the factory mounts the native face")
        XCTAssertTrue(glance.contentHost.subviews.first is TEGlanceFaceView)
        XCTAssertTrue(glance.body.isHidden, "the face draws the plate itself")
        let feed = app.composition.teSurfaces, listener = feed.onChange
        var widgetHeard = 0
        feed.onChange = { widgetHeard += 1 }
        app.mountNativeGlance(reviewConsent: { _ in }, addSubscription: {})
        feed.onChange?()
        XCTAssertEqual(widgetHeard, 1, "the Glance does not take the rows' news from the medium widget")
        feed.onChange = listener
        let content = PageContent()
        app.teGlanceContent = content
        XCTAssertTrue(content.enabled)
        XCTAssertTrue(glance.content === content)
        XCTAssertFalse(glance.body.isHidden)
        app.composition.applySettings(try XCTUnwrap(app.composition.latestSettings))
        XCTAssertEqual(content.settingsApplications, 1, "Glance follows committed settings before the Deck is created")
        let button = try XCTUnwrap(app.statusButtonForTesting)

        // Click: the panel is up at opacity 0 with the page mounted; it grows once the page has drawn.
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertEqual(console.shows, 0, "a plain click on the packaged beta mark opens Glance first")
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertTrue(panel.isVisible)
        XCTAssertEqual(panel.frame.size, CGSize(width: 368, height: 424))
        XCTAssertTrue(glance.contentHost.subviews.contains(content.page), "the panel's content host holds the page's web view")
        XCTAssertEqual(content.shows, 1)
        XCTAssertEqual(glance.currentProgress(), 0, accuracy: 0.001, "no empty plate before the page drew")
        content.ready?()
        await waitFor(.open, glance)
        // Click again: it closes through the state machine, and the page forgets what it showed.
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        await waitFor(.hidden, glance)
        XCTAssertEqual(content.hides, 1)
        // Click, then a press elsewhere: the production click-away route closes it.
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        content.ready?()
        await waitFor(.open, glance)
        glance.press(try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)))
        await waitFor(.hidden, glance)
        XCTAssertEqual(content.hides, 2)
        // The page's 展开 key (its glanceToDeck action) becomes the Deck through the state machine.
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        content.ready?()
        await waitFor(.open, glance)
        let glanceFrame = try XCTUnwrap(glance.placement?.frame)
        content.route?(.glanceToDeck)
        XCTAssertEqual(glance.phase, .hidden, "Glance hands off to the Deck")
        XCTAssertEqual(console.shows, 1, "the Deck opens")
        // P2-50 rule 3: the Deck is told Glance's own place, so a never dragged one grows there.
        XCTAssertEqual(console.glances.last ?? nil, .glanceExpand(glanceFrame), "the open from Glance carries Glance's frame")
        XCTAssertEqual(content.hides, 3)
        // #2624: the mark closes the open Deck and does not turn it into the Glance; the next press looks again.
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        XCTAssertFalse(console.isShowing)
        XCTAssertEqual(glance.phase, .hidden)
        XCTAssertEqual(content.shows, 3)
        // The shortcut only ever opens.
        app.performShortcut(.openCockpit); app.performShortcut(.openCockpit)
        XCTAssertTrue(console.isShowing)
        // The Deck's own close (its key, ⌘W, the last Esc) goes through the same decision, once.
        XCTAssertTrue(app.teDeckAsksToClose())
        XCTAssertFalse(console.isShowing)
        XCTAssertFalse(app.teDeckAsksToClose(), "nothing is left to close")
        // #2624: pulled down 100 pt and let go, the Deck is told where Glance was let go (it followed after the first 24).
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseDown, on: button)))
        XCTAssertTrue(app.handleStatusClick(try click(.leftMouseUp, on: button)))
        content.ready?()
        await waitFor(.open, glance)
        let rest = try XCTUnwrap(glance.placement?.frame)
        for (type, y) in [(NSEvent.EventType.leftMouseDown, 380), (.leftMouseDragged, 280), (.leftMouseUp, 280)] as [(NSEvent.EventType, CGFloat)] {
            _ = glance.dragEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type, location: CGPoint(x: 176, y: y), modifierFlags: [], timestamp: 0,
                windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)))
        }
        XCTAssertTrue(console.isShowing)
        XCTAssertEqual(console.glances.last ?? nil, .glanceReleased(rest.offsetBy(dx: 0, dy: -76)))
        XCTAssertNil(glance.releasedFrame, "only while the tear-off is routed")
    }

    /// From #2386 (its design finding B1), for a Deck with no remembered place: a menu opens it on the display the menu was
    /// used on, the shortcut on the widget's. #2624: a press on another display brings the open Deck there. The remembered
    /// place per display: `CockpitTEDeckPlaceTests`.
    func testP250TheMenuOpensOnTheDisplayItWasUsedOnAndAPressBringsTheDeckOver() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-menu-display-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let bundle = try CommunityCockpitEntryTests.betaReleaseShapedApp(at: root.appendingPathComponent("package"),
            helper: helper, official: nil)
        let console = DeckConsole()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: bundle.appendingPathComponent("Contents/Helpers/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store,
            createsNativePanels: false, bundleURL: bundle, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: .official,
            makeConsole: { _ in console }, activateSettings: {})
        await app.prepare()
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.teEntry.doubleClickMs = { 0 }
        // Two synthetic displays right of every real one; the widget is on B.
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let a = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left, y: 0, width: 1920, height: 1055), id: 1)
        let b = StatusItemAnchor.Display(frame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1055), id: 2)
        app.statusDisplays = { [a, b] }
        app.statusWidgetFrame = { CGRect(x: left + 2200, y: 300, width: 120, height: 120) }
        app.statusPointerLocation = { CGPoint(x: left + 2500, y: 500) }
        app.statusMenuBarItems = { [] }; app.statusHostedItems = { [] }
        var openedOn: [CGRect?] = []
        console.onShow = { [weak app] in openedOn.append(app?.cockpitStatusScreen) }
        app.teEntry.handle(.menuOpenDeck, display: a.frame)
        XCTAssertEqual(openedOn, [a.frame], "the menu's display")
        console.requestClose()
        app.performShortcut(.openCockpit)
        XCTAssertEqual(openedOn, [a.frame, b.frame], "the shortcut names no display: the widget's")
        // The Deck stands on B; a widget press on A brings it over, and the same press closes it.
        console.deckFrame = CGRect(x: left + 2600, y: 400, width: 580, height: 528)
        let onA = CGPoint(x: left + 300, y: 300)
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: nil, at: onA))
        XCTAssertEqual(console.goesHome, 1)
        XCTAssertEqual(openedOn.last ?? nil, a.frame, "its place on the display of the press")
        console.deckFrame = CGRect(x: left + 600, y: 400, width: 580, height: 528)
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: nil, at: onA))
        XCTAssertFalse(console.isShowing)
    }

    /// D881: the menu opens the Deck on the display where it was used, whether the Deck was left detached (that display
    /// has a place) or attached (under the mark there); the widget's entries and the shortcut keep the widget's display.
    func testP250TheMenuOpensOnTheDisplayItWasUsedOn() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-menu-display-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let bundle = try CommunityCockpitEntryTests.betaReleaseShapedApp(at: root.appendingPathComponent("package"),
            helper: helper, official: nil)
        let console = DeckConsole()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: bundle.appendingPathComponent("Contents/Helpers/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store,
            createsNativePanels: false, bundleURL: bundle, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: .official,
            makeConsole: { _ in console }, activateSettings: {})
        await app.prepare()
        defer { app.removeStatusItem(); app.composition.dock.close() }
        // Two synthetic displays right of every real one.
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let a = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left, y: 0, width: 1920, height: 1055), id: 1)
        let b = StatusItemAnchor.Display(frame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1055), id: 2)
        app.statusDisplays = { [a, b] }
        let widget = CGRect(x: left + 2200, y: 300, width: 120, height: 120)
        app.statusWidgetFrame = { widget }
        app.statusPointerLocation = { CGPoint(x: left + 2500, y: 500) }
        app.statusMenuBarItems = { [] }; app.statusHostedItems = { [] }
        app.teStatusDisplayOverride = a.frame
        var openedOn: [CGRect?] = []
        console.onShow = { [weak app] in openedOn.append(app?.cockpitStatusScreen) }
        for detached in [false, true] {
            console.isDetached = detached
            app.teEntry.handle(.menuOpenDeck, display: a.frame)
            XCTAssertEqual(openedOn.last ?? nil, a.frame, "menu, detached \(detached)")
            console.requestClose()
            app.showTEHelp()
            XCTAssertEqual(openedOn.last ?? nil, a.frame, "the menu's help entry, detached \(detached)")
            console.requestClose()
        }
        XCTAssertEqual(openedOn.count, 4)
        console.isDetached = false
        app.teEntry.handle(.widgetTopKey)
        XCTAssertEqual(openedOn.last ?? nil, b.frame, "the widget's key stays on the widget's display")
        console.requestClose()
        app.performShortcut(.openCockpit)
        XCTAssertEqual(openedOn.last ?? nil, b.frame, "the shortcut stays on the widget's display")
        // The status menu's attach item puts a panel grown from Glance back.
        console.grown = true
        app.toggleCockpitAttachment()
        XCTAssertEqual(console.attachRequests, [true])
    }

    /// Owner finding of 2026-12-24, with two displays: the Deck closed (or still closing) on A and pressed for on the
    /// widget on B opens on B. Open on A, the same press moves it to B (#2624).
    func testP250AWidgetPressOnTheOtherDisplayOpensOrMovesTheDeckThere() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-other-display-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let bundle = try CommunityCockpitEntryTests.betaReleaseShapedApp(at: root.appendingPathComponent("package"),
            helper: helper, official: nil)
        let console = DeckConsole()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: bundle.appendingPathComponent("Contents/Helpers/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store,
            createsNativePanels: false, bundleURL: bundle, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, edition: .official,
            makeConsole: { _ in console }, activateSettings: {})
        await app.prepare()
        defer { app.removeStatusItem(); app.composition.dock.close() }
        app.teEntry.doubleClickMs = { 0 }
        // Two synthetic displays right of every real one.
        let left = (StatusItemAnchor.Display.system().map(\.frame.maxX).max() ?? 0) + 100
        let a = StatusItemAnchor.Display(frame: CGRect(x: left, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left, y: 0, width: 1920, height: 1055), id: 1)
        let b = StatusItemAnchor.Display(frame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: left + 1920, y: 0, width: 1920, height: 1055), id: 2)
        app.statusDisplays = { [a, b] }
        app.statusMenuBarItems = { [] }; app.statusHostedItems = { [] }
        var widget = CGRect.zero
        app.statusWidgetFrame = { widget }
        app.statusPointerLocation = { CGPoint(x: widget.midX, y: widget.midY) }
        var openedOn: [CGRect?] = []
        console.onShow = { [weak app] in openedOn.append(app?.cockpitStatusScreen) }
        func press(on display: StatusItemAnchor.Display) -> Bool {
            widget = CGRect(x: display.frame.minX + 200, y: 300, width: 120, height: 120)
            return app.teWidgetEntry(subscriptionID: nil, at: CGPoint(x: widget.midX, y: widget.midY))
        }
        let deckOnA = CGRect(x: left + 600, y: 400, width: 580, height: 528)
        for detached in [false, true] {
            for closing in [false, true] {
                let state = "\(closing ? "closing" : "closed") on A, detached \(detached)"
                console.isDetached = detached
                XCTAssertTrue(press(on: a))
                XCTAssertEqual(openedOn.last ?? nil, a.frame, "fixture: opened on A, \(state)")
                console.deckFrame = deckOnA
                if closing { console.isClosing = true } else { console.requestClose() }
                XCTAssertTrue(press(on: b))
                XCTAssertEqual(openedOn.last ?? nil, b.frame, "opens on B, \(state)")
                XCTAssertEqual(console.goesHome, 0, "a closed Deck is opened, not moved, \(state)")
                console.isClosing = false
                console.requestClose()
                console.deckFrame = nil
            }
        }
        for (moves, detached) in [(1, false), (2, true)] {
            console.isDetached = detached
            XCTAssertTrue(press(on: a))
            console.deckFrame = deckOnA
            XCTAssertTrue(press(on: b))
            XCTAssertTrue(console.isShowing)
            XCTAssertEqual(console.goesHome, moves, "open on A: it moves, detached \(detached)")
            XCTAssertEqual(openedOn.last ?? nil, b.frame, "to B, detached \(detached)")
            console.requestClose()
            console.deckFrame = nil
        }
        // #2624: dragged onto A, the Deck's put back and snap are A's, although the widget is on B; A unplugged, they are B's.
        console.isDetached = true
        XCTAssertTrue(press(on: b))
        app.deckTookDisplay(a.frame)
        console.onShowingChanged?()
        XCTAssertEqual(app.cockpitStatusScreen, a.frame, "a detached Deck keeps the display it stands on")
        app.statusDisplays = { [b] }
        XCTAssertEqual(app.cockpitStatusScreen, b.frame, "the removed display is no target")
    }

    /// Six subscriptions, read now: more than four, so each has a row of its own and there is no second page.
    private func sixSubscriptions() throws -> WireCockpitData {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "te-glance-cockpit", withExtension: "json"))
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        let seedRow = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let seedSubscription = try XCTUnwrap((root["subscriptions"] as? [[String: Any]])?.first)
        let format = ISO8601DateFormatter(); format.formatOptions = [.withInternetDateTime]
        let now = format.string(from: Date()), later = format.string(from: Date().addingTimeInterval(3 * 3600))
        func fresh(_ account: [String: Any], ref: String) -> [String: Any] {
            var account = account
            account["subscriptionRef"] = ref; account["accountLocator"] = ref
            account["valueState"] = "current"; account["observedAt"] = now; account["freshUntil"] = later
            var window = (account["windows"] as? [[String: Any]])?.first ?? [:]
            window["id"] = "session:18000:main:main"; window["role"] = "session"; window["durationSeconds"] = 18_000
            window["limitKey"] = "main"; window["poolKey"] = "main"
            window.removeValue(forKey: "modelScope")
            window["label"] = ["en": "5 hours", "zh": "5时"]; window["current"] = true; window["remainingPercent"] = 61
            window["observedAt"] = now; window["validUntil"] = later; window["resetsAt"] = later
            account["windows"] = [window]
            return account
        }
        var rows: [[String: Any]] = [], subscriptions: [[String: Any]] = []
        for (index, (id, name)) in [("codex", "Codex"), ("claude", "Claude Code"), ("cursor", "Cursor"), ("gemini", "Gemini CLI"),
                                    ("kimi", "Kimi"), ("antigravity", "Antigravity")].enumerated() {
            let ref = String(format: "%016x", 0xa0 + index)
            var row = seedRow
            row["id"] = id; row["vendorKey"] = id; row["order"] = index + 1; row["name"] = ["en": name, "zh": name]
            row["state"] = "fresh"; row["expiresAt"] = later
            let account = fresh(((seedRow["accounts"] as? [[String: Any]])?.first) ?? [:], ref: ref)
            row["accounts"] = [account]
            rows.append(row)
            var subscription = seedSubscription
            subscription["subscriptionRef"] = ref
            subscription["accounts"] = [["tool": id, "account": account]]
            subscriptions.append(subscription)
        }
        projection["rows"] = rows
        root["projection"] = projection
        root["subscriptions"] = subscriptions
        return try JSONDecoder().decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: root))
    }

    /// F01, the WebKit check through the entry path: the official page (Glance form) in the real panel, the real
    /// coordinator fed one engine reply, opened by the mark's click through the entry state machine. Every quota row
    /// renders without a pager (#2607); closing empties the page (nothing private stays in a hidden Glance).
    func testD695F01MarkClickRendersAQuotaRowAndThePagerFromTheEngineReply() async throws {
        guard NSScreen.main != nil else { throw XCTSkip("needs a display for the Glance panel") }
        guard CommunityCockpitApplicationFactory.manifestPins["official"] != nil else {
            throw XCTSkip("Generate the build-time pins for the canonical cockpit, as the hosted desktop cockpit tests do")
        }
        let official = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        guard FileManager.default.fileExists(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
            throw XCTSkip("Build the canonical official cockpit before running this package journey")
        }
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-glance-webkit-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let helper = root.appendingPathComponent("test-helper")
        try Data("synthetic helper".utf8).write(to: helper)
        let bundle = try CommunityCockpitEntryTests.ownerTestShapedApp(at: root.appendingPathComponent("package"), helper: helper,
                                                                        ownerTest: true, official: official)
        let executable = bundle.appendingPathComponent("Contents/Helpers/modelplan")
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root.appendingPathComponent("settings"), preferredLanguages: ["en"])
        try await store.update { $0.language = .english; $0.followsSystemLanguage = false }
        let owner = CockpitConsoleOwner(bundle: bundle, settingsStore: store)
        owner.adoptAppearance(await store.snapshot(), applied: nil)
        owner.prepare()
        await owner.awaitPreparedBundle()
        _ = try XCTUnwrap(owner.verifiedBundle, "the owner-test package is admitted")
        let coordinator = EngineCockpitCoordinator { [weak owner] context in
            guard let owner else { throw CockpitBridgeError.unavailable }
            return try owner.makePage(context: context, executable: executable)
        }
        owner.coordinator = coordinator
        coordinator.makeGlancePage = { [weak owner] context in
            guard let owner else { throw CockpitBridgeError.unavailable }
            return try owner.makeGlancePage(context: context)
        }
        let client = GlanceEngine()
        coordinator.bind(client: client)
        addTeardownBlock { await client.stop() }
        let content = TEGlancePageContent(owner: owner, coordinator: coordinator)

        var environment = TEGlanceWindow.Environment()
        environment.finish = { .silver }
        environment.visibleFrame = { _ in NSScreen.main?.visibleFrame }
        var routed: [TEEntry] = []
        let entry = TEEntryCoordinator(glanceAvailable: true, deckFacts: { .closed }, now: { 0 })
        environment.route = { routed.append($0); _ = entry.handle($0) }
        let glance = TEGlanceWindow(environment: environment)
        entry.performers.showGlance = { offers, display in glance.show(origin: .mark, offersDeck: offers, display: display) }
        entry.performers.closeGlance = { glance.close() }
        content.route = { glance.environment.route($0) }
        glance.content = content
        content.enabled = true
        defer { coordinator.glanceEnabled = false; glance.handOffToDeck() }

        let detected = CockpitDetectedTool(id: "zai", name: "ZCode", detected: true, quotaSources: ["runtime"])
        coordinator.detectedTools = [detected]
        entry.handle(.markClick)
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertTrue(panel.isVisible)
        XCTAssertNil(coordinator.glancePage, "the mark opens before the engine is ready")
        let delivery = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
                                             floor: .init(storeEpoch: "te-glance", generation: 1), revision: 1)
        await coordinator.consume(.context(delivery))
        let page = try XCTUnwrap(coordinator.glancePage as? TEGlancePage, "the Glance page is made for the first context")
        let web = try XCTUnwrap(page.view as? WKWebView)
        XCTAssertTrue(glance.contentHost.subviews.contains(web), "the page's web view is in the panel's content host")

        var asked = false
        for _ in 0..<600 where !asked { asked = await client.requests > 0; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(asked, "a single mark click before connection still asks for the first engine reply")
        let data = try sixSubscriptions()
        await coordinator.consume(.response(requestID: .string("te-glance"), .cockpit(.init(envelope: try WireEnvelope(
            sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation,
            data: data), delivery: delivery))))
        let drawn = """
            const root = document.querySelector('[data-role=te-deck][data-form=glance]');
            const rows = [...(root?.querySelectorAll('.te-glance-row') ?? [])];
            const readings = rows.filter(row => row.querySelector('[data-role=quota-value][data-remaining="61"]')).length;
            const pager = root?.querySelector('[data-role=page-index]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '';
            return rows.length + '|' + readings + '|' + pager;
            """
        var seen = ""
        let deadline = ContinuousClock.now + .seconds(20)
        while ContinuousClock.now < deadline {
            seen = (try? await web.callAsyncJavaScript(drawn, arguments: [:], in: nil, contentWorld: .page)) as? String ?? ""
            if seen == "6|6|" { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(seen, "6|6|", "six quota rows showing the engine's 61%, and no pager")
        try await waitForPage(web, "!document.querySelector('[data-act=\"consent-review:zai\"]')")
        await waitFor(.open, glance)
        XCTAssertEqual(glance.currentProgress(), 1, accuracy: 0.01)

        entry.handle(.markClick)
        await waitFor(.hidden, glance)
        var emptied = false
        for _ in 0..<200 where !emptied {
            let rows = (try? await web.callAsyncJavaScript("return document.querySelectorAll('.te-glance-row .te-reading-name').length",
                                                           arguments: [:], in: nil, contentWorld: .page)) as? Int
            emptied = rows == 0
            if !emptied { try await Task.sleep(for: .milliseconds(20)) }
        }
        XCTAssertTrue(emptied, "a closed Glance keeps no readings")
        XCTAssertEqual(routed, [], "nothing but the mark opened and closed it")
        await client.complete()

        // #2976: a waiting row sends this from the page (te-glance-states.spec.mjs). It opens the Deck, which gets that
        // tool's consent, in the official build too; the Glance does not go to Settings or the first-run page itself.
        var settings: [String] = []
        owner.settingsRow = { settings.append($0) }
        content.handle(.glanceConsent("zai"))
        XCTAssertEqual(coordinator.consentReviewRequest, "zai", "the Deck opens on this tool's consent")
        XCTAssertEqual(routed, [.menuOpenDeck])
        XCTAssertEqual(settings, [])

        // F02: a client that has not negotiated managed Subscriptions can still show a detection-only disclosure.
        // The normal coordinator assertion above covers the current managed path. This real page covers the fallback
        // bridge receipts without relying on a JavaScript-generated click (the page accepts only trusted clicks).
        let fallback = try owner.makeGlancePage(context: page.bridge.context)
        let fallbackWeb = try XCTUnwrap(fallback.view as? WKWebView)
        let host = NSPanel(contentRect: panel.frame, styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: false)
        host.contentView = fallbackWeb
        host.orderFrontRegardless()
        defer { fallback.discard(); host.orderOut(nil) }
        let consentRow = "document.querySelector('[data-act=\"consent-review:zai\"]')"
        // P2-44: a waiting Glance row is one line; the reading place is on the Deck's consent row (te-deck.spec.mjs).
        let waitingRow = consentRow + "?.closest('.te-first-row')?.textContent.includes('Sign-in found · waiting for consent')"
        fallback.setDetected([detected], idle: true)
        fallback.present(true, offersDeck: false)
        try await waitForPage(fallbackWeb, waitingRow)
        fallback.present(false, offersDeck: false)
        try await waitForPage(fallbackWeb, "!" + consentRow)
        fallback.present(true, offersDeck: false)
        try await waitForPage(fallbackWeb, waitingRow)
    }
}

/// The engine as the coordinator sees it: each cockpit query waits until the test answers it.
private actor GlanceEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { false }
    var requests = 0
    private var waiters: [CheckedContinuation<EngineRequestCompletion, Error>] = []
    func start() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func retry() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func complete() {
        for waiter in waiters { waiter.resume(returning: .init(requestID: .string("te-glance"))) }
        waiters.removeAll()
    }
    func stop() {
        for waiter in waiters { waiter.resume(throwing: EngineClientError.interrupted(.cancelled)) }
        waiters.removeAll()
    }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion {
        requests += 1
        return try await withCheckedThrowingContinuation { waiters.append($0) }
    }
    func subscribeRows(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) throws -> EngineRequestCompletion {
        throw EngineClientError.unsupportedCapability
    }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) throws -> EngineRequestCompletion {
        throw EngineClientError.unsupportedCapability
    }
    func history(_ query: WireHistoryQueryParams, timeout: Duration?) throws -> EngineRequestCompletion {
        throw EngineClientError.unsupportedCapability
    }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) throws -> EngineRequestCompletion {
        throw EngineClientError.unsupportedCapability
    }
    func publication(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}
