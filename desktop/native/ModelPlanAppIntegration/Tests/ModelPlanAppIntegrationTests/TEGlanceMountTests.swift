// SPDX-License-Identifier: MIT
import AppKit
import WebKit
import XCTest
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// F01 (daily audit 2026-12-12, P0): the native Glance opened from the menu-bar mark shows content in its content host,
/// with its controls live. GUI leg (status bar, panels, WebKit).
@MainActor final class TEGlanceMountTests: XCTestCase {
    func testPlaceCueThresholdAndArrival() {
        let target = CGRect(x: 200, y: 100, width: 400, height: 500)
        let landing = CockpitDeckPlacement.Result(frame: target, source: .record, display: nil)
        let glance = CGRect(x: 0, y: 0, width: 368, height: 424)
        func arrival(_ distance: CGFloat, reduced: Bool = false) -> TEDeckArrival {
            TEDeckArrival(landing: landing, point: .zero,
                          glance: glance.offsetBy(dx: target.midX - glance.midX + distance, dy: target.maxY - glance.maxY),
                          reduced: reduced)
        }
        let cue = TEPlaceCue()
        XCTAssertNil(cue.outline)
        cue.press(arrival(160))
        XCTAssertNil(cue.outline)
        XCTAssertEqual(arrival(160).delay, .zero)
        let far = arrival(161)
        XCTAssertEqual(far.delay, .milliseconds(90))
        XCTAssertEqual(far.duration, 0.24)
        XCTAssertEqual(far.offset, CGPoint(x: 24, y: 0))
        XCTAssertFalse(far.keepsOutline)
        cue.press(far)
        XCTAssertEqual(cue.outline?.frame, target)
        XCTAssertTrue(cue.outline?.ignoresMouseEvents == true)
        cue.cancel()
        XCTAssertNil(cue.outline)
        let widget = TEDeckArrival(landing: landing, point: CGPoint(x: 340, y: 270), glance: nil, reduced: false)
        XCTAssertFalse(widget.far)
        XCTAssertEqual(widget.duration, 0.20)
        XCTAssertEqual(widget.offset, CGPoint(x: -6, y: -8))
        let distantWidget = TEDeckArrival(landing: landing, point: CGPoint(x: 280, y: 190), glance: nil, reduced: false)
        XCTAssertTrue(distantWidget.far)
        XCTAssertEqual(hypot(distantWidget.offset.x, distantWidget.offset.y), 24, accuracy: 1e-9)
        XCTAssertEqual(distantWidget.delay, .milliseconds(90))
    }

    func testReducedMotionKeepsThePlaceThroughTheFade() async throws {
        let cue = TEPlaceCue()
        defer { cue.cancel() }
        let target = CGRect(x: 400, y: 200, width: 400, height: 500)
        let landing = CockpitDeckPlacement.Result(frame: target, source: .record, display: nil)
        let arrival = TEDeckArrival(landing: landing, point: .zero, glance: nil, reduced: true)
        XCTAssertEqual(arrival.offset, .zero)
        XCTAssertEqual(arrival.duration, 0.15)
        XCTAssertTrue(arrival.keepsOutline)
        cue.press(arrival)
        var opened: TEDeckArrival?
        let start = ContinuousClock.now
        cue.release { opened = $0 }
        XCTAssertNil(opened)
        XCTAssertEqual(cue.outline?.frame, target)
        for _ in 0..<100 where opened == nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertGreaterThanOrEqual(ContinuousClock.now - start, .milliseconds(90))
        XCTAssertEqual(try XCTUnwrap(opened).target, target)
        XCTAssertNotNil(cue.outline)
        opened?.finished?()
        XCTAssertNil(cue.outline)
        cue.press(arrival)
        cue.release { _ in XCTFail("cancelled arrival opened") }
        cue.cancel()
        try await Task.sleep(for: .milliseconds(110))
        XCTAssertNil(cue.outline)
    }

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
        XCTAssertEqual(app.composition.latestSettings?.effective.skin, .teSystem, "the release does not write a TE skin preference")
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
        let screen = try XCTUnwrap(NSScreen.main)
        let session = CockpitShellSession()
        app.mountNativeGlance(reviewConsent: { _ in }, addSubscription: {}, deckPlace: {
            session.deckPlace(fromGlance: $0, size: .automatic, anchor: nil)
        })
        glance.show(origin: .mark, offersDeck: false, display: screen.frame)
        let view = try XCTUnwrap(glance.content?.view as? TEGlanceFaceView)
        let grown = try XCTUnwrap(view.face?.deckPlace)
        let display = try XCTUnwrap(CockpitScreenSelection.system().first { $0.frame == screen.frame })
        session.remember(screen.visibleFrame.origin, arrangement: CockpitDeckPlacement.key(for: display), on: screen.frame)
        feed.onChange?()
        let remembered = try XCTUnwrap(view.face?.deckPlace)
        XCTAssertLessThan(remembered.x, grown.x)
        XCTAssertGreaterThan(remembered.y, grown.y)
        glance.closeAtOnce()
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
        app.composition.dock.setPresentationAllowed(true)
        app.statusPointerLocation = { CGPoint(x: a.frame.midX, y: a.frame.midY) }
        var overlayRequests = 0
        app.requestHelpMap = { overlayRequests += 1; return true }
        let menu = app.composition.dock.menu()
        let help = try XCTUnwrap(menu.item(withTitle: "Help…"))
        XCTAssertTrue(help.isEnabled)
        menu.performActionForItem(at: menu.index(of: help))
        XCTAssertEqual(openedOn.count, 5)
        XCTAssertEqual(openedOn.last ?? nil, b.frame, "Quota Bar Help opens on the widget's display")
        XCTAssertEqual(overlayRequests, 0)
        console.requestClose()
        app.teEntry.handle(.widgetTopKey)
        XCTAssertEqual(openedOn.last ?? nil, b.frame, "the widget's key stays on the widget's display")
        console.requestClose()
        app.performShortcut(.openCockpit)
        XCTAssertEqual(openedOn.last ?? nil, b.frame, "the shortcut stays on the widget's display")
        // Putting a panel grown from Glance back uses the same placement as the Deck key.
        console.grown = true
        console.setAttached(console.isAwayFromMark)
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
        // #2636: the widget mark schedules the open. Two tiles arrive in the same main-actor turn
        // before its delay can expire. Only the last selection belongs to that one open.
        var selections: [TEDeckScope] = []
        app.selectTEDeckScope = { selections.append($0) }
        let landing = CockpitDeckPlacement.Result(frame: deckOnA, source: .record, display: a.frame)
        let point = CGPoint(x: left + 260, y: 360)
        app.placeCue.press(TEDeckArrival(landing: landing, point: point, glance: nil, reduced: false))
        XCTAssertTrue(press(on: a))
        XCTAssertTrue(app.placeCue.waiting)
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: "first", at: point))
        XCTAssertTrue(app.teWidgetEntry(subscriptionID: "second", at: point))
        XCTAssertTrue(app.placeCue.waiting)
        XCTAssertEqual(console.shows, 0)
        for _ in 0..<100 where !console.isShowing { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(console.shows, 1)
        XCTAssertEqual(openedOn, [a.frame])
        XCTAssertEqual(selections, [.subscription("second")])
        app.selectTEDeckScope = nil
        console.requestClose()
        openedOn.removeAll()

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
}
