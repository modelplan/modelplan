// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import ImageIO
import UniformTypeIdentifiers
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

/// The real Glance panel: placement, interruptible open and close, and every press that closes or converts it goes to
/// the entry state machine (designer review of #1697: click-away, Esc and the tear-off drag included).
@MainActor final class TEGlanceWindowTests: XCTestCase {
    private var routed: [TEEntry] = []
    private let markWindowNumber = 424_242
    private let visibleArea = CGRect(x: 0, y: 0, width: 1512, height: 958)

    private func glance(reduceMotion: Bool = false) -> TEGlanceWindow {
        var environment = TEGlanceWindow.Environment()
        environment.reduceMotion = { reduceMotion }
        environment.anchor = { _, _ in CGRect(x: 1200, y: 958, width: 28, height: 24) }
        let area = visibleArea
        environment.visibleFrame = { _ in area }
        let mark = markWindowNumber
        environment.isMarkPress = { $0.windowNumber == mark }
        environment.route = { [weak self] in self?.routed.append($0) }
        let glance = TEGlanceWindow(environment: environment)
        tearDownOnMain { glance.closeAtOnce() }
        return glance
    }
    private func wait(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
    private func waitFor(_ phase: TEGlanceWindow.Phase, _ glance: TEGlanceWindow, file: StaticString = #filePath, line: UInt = #line) {
        // How fast it opens is measured elsewhere; a busy test Mac once stood still for more than 3 s here.
        let deadline = Date().addingTimeInterval(15)
        while glance.phase != phase, Date() < deadline { wait(0.02) }
        XCTAssertEqual(glance.phase, phase, file: file, line: line)
    }
    private func mouse(_ type: NSEvent.EventType, _ point: CGPoint, window: Int) -> NSEvent {
        NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                           windowNumber: window, context: nil, eventNumber: 1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)!
    }
    private func key(_ code: UInt16, _ characters: String, _ flags: NSEvent.ModifierFlags, window: Int) -> NSEvent {
        NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                         windowNumber: window, context: nil, characters: characters, charactersIgnoringModifiers: characters,
                         isARepeat: false, keyCode: code)!
    }

    private func parkedGlance() -> (TEGlanceWindow, NSWindow) {
        let glance = glance()
        let mark = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
        mark.isReleasedWhenClosed = false
        tearDownOnMain { mark.close() }
        let screen = StatusItemAnchor.Display(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visibleFrame: visibleArea)
        glance.environment.unplacedMarkWindow = { mark }
        glance.environment.anchor = { _, display in
            EngineDockMenuApplication.glanceMarkAnchor(click: nil, reported: mark.frame, display: display,
                                                       displays: [screen], menuHeight: 24)
        }
        glance.show(origin: .mark, offersDeck: false, display: nil)
        return (glance, mark)
    }

    private func placeMark(_ mark: NSWindow) {
        mark.setFrame(CGRect(x: 1200, y: 958, width: 28, height: 24), display: false)
        NotificationCenter.default.post(name: NSWindow.didMoveNotification, object: mark)
    }

    func testGlanceRechecksZeroHeightMarkAfterLayoutWithoutWindowNotification() async throws {
        let glance = glance()
        defer { glance.closeAtOnce() }
        let mark = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
        mark.isReleasedWhenClosed = false
        tearDownOnMain { mark.close() }
        let screen = StatusItemAnchor.Display(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visibleFrame: visibleArea)
        var frame = CGRect(x: 900, y: 970, width: 28, height: 0)
        glance.environment.unplacedMarkWindow = { frame.isEmpty ? mark : nil }
        glance.environment.anchor = { _, display in
            EngineDockMenuApplication.glanceMarkAnchor(click: nil, reported: frame, display: display,
                                                       displays: [screen], menuHeight: 24)
        }
        glance.show(origin: .mark, offersDeck: false, display: screen.frame)
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertNotEqual(panel.frame.midX, frame.midX)
        frame = CGRect(x: 1200, y: 958, width: 28, height: 24)
        await withCheckedContinuation { next in
            DispatchQueue.main.async { next.resume() }
        }
        XCTAssertEqual(panel.frame.midX, frame.midX)
        XCTAssertEqual(panel.frame.maxY, frame.minY - TEGlanceGeometry.menuBarGap)
    }

    func testGlanceWaitsForTheMarkAcrossSeveralTurns() async throws {
        let (glance, mark) = parkedGlance()
        defer { glance.closeAtOnce() }
        let panel = try XCTUnwrap(glance.panel)
        let fallback = panel.frame
        for _ in 0..<3 {
            await withCheckedContinuation { next in
                DispatchQueue.main.async { next.resume() }
            }
            NotificationCenter.default.post(name: NSWindow.didResizeNotification, object: mark)
            XCTAssertEqual(panel.frame, fallback)
        }
        mark.setFrame(CGRect(x: 0, y: 958, width: 36, height: 24), display: false)
        NotificationCenter.default.post(name: NSWindow.didResizeNotification, object: mark)
        XCTAssertEqual(panel.frame, fallback)
        placeMark(mark)
        XCTAssertEqual(panel.frame, CGRect(x: 1030, y: 528, width: 368, height: 424))
        mark.setFrameOrigin(CGPoint(x: 900, y: 958))
        NotificationCenter.default.post(name: NSWindow.didMoveNotification, object: mark)
        XCTAssertEqual(panel.frame, CGRect(x: 1030, y: 528, width: 368, height: 424))
    }

    /// The entry named no display because the mark had no place yet; the mark then appears on the second one.
    func testGlanceOpensOnTheDisplayWhereTheMarkAppears() {
        let glance = glance(), first = visibleArea
        defer { glance.closeAtOnce() }
        let left = StatusItemAnchor.Display(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visibleFrame: first)
        let right = StatusItemAnchor.Display(frame: CGRect(x: 1512, y: 0, width: 1920, height: 1080),
                                             visibleFrame: CGRect(x: 1512, y: 0, width: 1920, height: 1050))
        let mark = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
        mark.isReleasedWhenClosed = false
        tearDownOnMain { mark.close() }
        var place = CGRect.zero
        glance.environment.unplacedMarkWindow = { place.isEmpty ? mark : nil }
        glance.environment.anchor = { _, display in
            EngineDockMenuApplication.glanceMarkAnchor(click: nil, reported: place, display: display,
                                                       displays: [left, right], menuHeight: 24)
        }
        glance.environment.markDisplay = {
            StatusItemAnchor.menuBarDisplay(of: $0, displays: [left, right], menuHeight: 24)?.frame
        }
        glance.environment.visibleFrame = { $0 == right.frame ? right.visibleFrame : first }
        glance.show(origin: .mark, offersDeck: false, display: nil)
        place = CGRect(x: 2800, y: 1055, width: 28, height: 24)
        NotificationCenter.default.post(name: NSWindow.didMoveNotification, object: mark)
        XCTAssertEqual(glance.placement?.frame, CGRect(x: 2630, y: 620, width: 368, height: 424))
        glance.closeAtOnce()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        XCTAssertEqual(glance.placement?.frame, CGRect(x: 2630, y: 620, width: 368, height: 424), "also when the mark stands there at once")
    }

    func testClosingGlanceStopsWaitingForTheMark() throws {
        let (glance, mark) = parkedGlance()
        let panel = try XCTUnwrap(glance.panel)
        let fallback = panel.frame
        glance.closeAtOnce()
        placeMark(mark)
        XCTAssertEqual(panel.frame, fallback)
        XCTAssertFalse(panel.isVisible)
    }

    func testDraggingGlanceStopsWaitingForTheMark() throws {
        let (glance, mark) = parkedGlance()
        defer { glance.closeAtOnce() }
        waitFor(.open, glance)
        let panel = try XCTUnwrap(glance.panel)
        let fallback = panel.frame
        let point = CGPoint(x: 176, y: 400)
        _ = glance.dragEvent(mouse(.leftMouseDown, point, window: panel.windowNumber))
        _ = glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 340), window: panel.windowNumber))
        placeMark(mark)
        XCTAssertEqual(panel.frame, fallback)
    }

    func testD696GlanceOpensUnderTheMarkAndSettlesOpen() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertEqual(panel.frame, CGRect(x: 1030, y: 528, width: 368, height: 424))
        XCTAssertEqual(glance.phase, .opening)
        // The phase timer can finish before Core Animation's presentation reaches its final opacity.
        let deadline = ProcessInfo.processInfo.systemUptime + 2
        while (glance.phase != .open || abs(glance.currentProgress() - 1) > 0.001),
              ProcessInfo.processInfo.systemUptime < deadline { wait(0.02) }
        XCTAssertEqual(glance.phase, .open)
        XCTAssertEqual(glance.currentProgress(), 1, accuracy: 0.001)
        glance.close()
        waitFor(.hidden, glance)
        XCTAssertFalse(panel.isVisible)
    }
    /// The shadow lies around the body, in the finish of the body, fades and grows with it and leaves with it.
    func testTheShadowMovesWithTheBody() throws {
        let glance = glance()
        glance.slowFactor = 10
        glance.show(origin: .mark, offersDeck: false, display: nil)
        let panel = try XCTUnwrap(glance.panel), shadow = try XCTUnwrap(glance.shadow)
        XCTAssertTrue(shadow.parent === panel)
        XCTAssertFalse(panel.hasShadow, "one shadow: the window server draws none")
        XCTAssertTrue(shadow.ignoresMouseEvents)
        XCTAssertEqual(shadow.frame, panel.frame.insetBy(dx: -47, dy: -47))
        XCTAssertEqual(shadow.casts.map(\.shadowOpacity), [0.16, 0.26])
        let body = try XCTUnwrap(panel.contentView?.layer), under = try XCTUnwrap(shadow.contentView?.layer)
        XCTAssertEqual(body.animationKeys()?.sorted(), under.animationKeys()?.sorted())
        glance.slowFactor = 1
        glance.close()
        waitFor(.hidden, glance)
        XCTAssertFalse(shadow.isVisible)
        XCTAssertEqual(under.opacity, body.opacity)
    }
    func testD696ACloseDuringTheOpenReversesFromWhereItIs() throws {
        // #3376: both reads are by the clock. A Mac held past a movement's end reads its end state; that try says nothing
        // and a fresh Glance is measured. A close from where the open stands at 0.6 s takes at least this long.
        var motion = MotionCheck(motion: TEGlanceMotion.duration(opening: false, from: 0.8, reduceMotion: false, slow: 10))
        while motion.needsATry {
            let glance = glance()
            glance.slowFactor = 10
            var times = [ContinuousClock.now]
            glance.show(origin: .mark, offersDeck: false, display: nil)
            wait(0.6)
            let mid = glance.currentProgress()
            times.append(ContinuousClock.now)
            glance.close()
            XCTAssertEqual(glance.phase, .closing)
            XCTAssertEqual(glance.currentProgress(), mid, accuracy: 0.15)
            // And open again during that close: it turns around, it never jumps closed first.
            wait(0.1)
            let back = glance.currentProgress()
            times.append(ContinuousClock.now)
            let underWay = mid > 0.05 && mid < 0.995 && back > 0
            motion.record(between: underWay, at: times)
            guard underWay else { glance.closeAtOnce(); continue }
            glance.show(origin: .mark, offersDeck: false, display: nil)
            XCTAssertEqual(glance.phase, .opening)
            XCTAssertGreaterThan(glance.currentProgress(), back * 0.5)
            glance.slowFactor = 1
            waitFor(.open, glance)
            glance.handOffToDeck()
        }
        XCTAssertTrue(motion.passed, "read in the middle of the open and of the close: \(motion.report)")
    }
    /// ghglm-1704-5: the model transform is always the end state, so the motion itself is read: the grow animation's
    /// start value and the presentation mid-fade. Without Reduce Motion the same open starts at 90 %.
    func testD696ReduceMotionIsAFadeWithoutScale() throws {
        for reduce in [true, false] {
            // #3376: a read by the clock. The open leaves the band below at the first time its progress reaches 0.98.
            let full = TEGlanceMotion.duration(opening: true, from: 0, reduceMotion: reduce, slow: 10)
            let visible = try XCTUnwrap(stride(from: 0, through: full, by: 0.01).first {
                TEGlanceMotion.progress(opening: true, from: 0, at: $0, reduceMotion: reduce, slow: 10) >= 0.98
            })
            var fade = MotionCheck(motion: visible)
            while fade.needsATry {
                let glance = glance(reduceMotion: reduce)
                glance.slowFactor = 10
                let shown = ContinuousClock.now
                glance.show(origin: .mark, offersDeck: false, display: nil)
                let layer = try XCTUnwrap(glance.panel?.contentView?.layer)
                let grow = try XCTUnwrap(layer.animation(forKey: "te.glance.sublayerTransform") as? CABasicAnimation)
                let start = try XCTUnwrap((grow.fromValue as? NSValue)?.caTransform3DValue)
                XCTAssertNotNil(layer.animation(forKey: "te.glance.opacity"), "both opens fade")
                wait(0.4)
                let mid = layer.presentation() ?? layer
                let underWay = mid.opacity > 0.02 && mid.opacity < 0.98
                fade.record(between: underWay, at: [shown, ContinuousClock.now])
                if reduce {
                    XCTAssertTrue(CATransform3DIsIdentity(start), "Reduce Motion: the grow starts at full size")
                    if underWay { XCTAssertTrue(CATransform3DIsIdentity(mid.sublayerTransform), "Reduce Motion: no scale mid-fade") }
                } else {
                    XCTAssertEqual(start.m11, 0.9, accuracy: 0.001, "the D696 grow starts at 90 %")
                    if underWay { XCTAssertFalse(CATransform3DIsIdentity(mid.sublayerTransform)) }
                }
                glance.slowFactor = 1
                glance.handOffToDeck()
            }
            XCTAssertTrue(fade.passed, "reduce motion \(reduce): read mid-fade: \(fade.report)")
        }
    }
    func testD695ClickAwayClosesThroughTheStateMachineButAClickOnTheMarkDoesNot() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        glance.press(mouse(.leftMouseDown, CGPoint(x: 10, y: 10), window: markWindowNumber))
        XCTAssertEqual(routed, [])
        let inside = try XCTUnwrap(glance.panel)
        glance.press(mouse(.leftMouseDown, CGPoint(x: 10, y: 10), window: inside.windowNumber))
        XCTAssertEqual(routed, [])
        glance.press(mouse(.rightMouseDown, CGPoint(x: 10, y: 10), window: 0))
        XCTAssertEqual(routed, [.glanceDismiss])
        // The panel itself never closes on its own: only the state machine's close does.
        XCTAssertEqual(glance.phase, .open)
        glance.handOffToDeck()
    }
    func testD695GlanceKeysGoThroughTheStateMachine() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        let number = try XCTUnwrap(glance.panel).windowNumber
        XCTAssertTrue(glance.key(key(53, "\u{1b}", [], window: number)))
        XCTAssertTrue(glance.key(key(36, "\r", .command, window: number)))
        XCTAssertTrue(glance.key(key(13, "w", .command, window: number)))
        XCTAssertFalse(glance.key(key(18, "1", [], window: number)), "keys 1-4 belong to the page")
        XCTAssertEqual(routed, [.glanceEscape, .glanceToDeck, .glanceDismiss])
        glance.handOffToDeck()
    }
    func testD695TearOffDragGoesThroughTheStateMachineAndAShortDragSpringsBack() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        let number = try XCTUnwrap(glance.panel).windowNumber
        let top = CGPoint(x: 176, y: 380)
        XCTAssertFalse(glance.dragEvent(mouse(.leftMouseDown, top, window: number)), "the press still reaches the page")
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 340), window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseUp, CGPoint(x: 176, y: 340), window: number)))
        XCTAssertEqual(routed, [], "40 pt is short of the tear-off")
        XCTAssertFalse(glance.dragEvent(mouse(.leftMouseDown, top, window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 290), window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseUp, CGPoint(x: 176, y: 290), window: number)))
        XCTAssertEqual(routed, [.glanceTearOff])
        glance.handOffToDeck()
    }
    /// Sol G2: dragging past the tear-off distance and back returns the body to rest, with no tear-off.
    func testD695ReversedTearOffDragReturnsToRest() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        let panel = try XCTUnwrap(glance.panel), layer = try XCTUnwrap(panel.contentView?.layer)
        let top = CGPoint(x: 176, y: 380)
        XCTAssertFalse(glance.dragEvent(mouse(.leftMouseDown, top, window: panel.windowNumber)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 330), window: panel.windowNumber)))
        XCTAssertFalse(CATransform3DIsIdentity(layer.sublayerTransform), "50 pt down: the body follows")
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 370), window: panel.windowNumber)))
        XCTAssertTrue(CATransform3DIsIdentity(layer.sublayerTransform), "back to 10 pt: the body is at rest again")
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseUp, CGPoint(x: 176, y: 370), window: panel.windowNumber)))
        XCTAssertTrue(CATransform3DIsIdentity(layer.sublayerTransform))
        XCTAssertEqual(routed, [])
        glance.handOffToDeck()
    }
    /// Sol G2: the release position, not the last drag sample, decides the tear-off.
    func testD695ReleasePositionDecidesTheTearOff() throws {
        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        let number = try XCTUnwrap(glance.panel).windowNumber
        let top = CGPoint(x: 176, y: 380)
        // Last sample past 72, released above it: no Deck.
        XCTAssertFalse(glance.dragEvent(mouse(.leftMouseDown, top, window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 290), window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseUp, CGPoint(x: 176, y: 330), window: number)))
        XCTAssertEqual(routed, [])
        // Last sample short of 72, released past it: the Deck.
        XCTAssertFalse(glance.dragEvent(mouse(.leftMouseDown, top, window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseDragged, CGPoint(x: 176, y: 340), window: number)))
        XCTAssertTrue(glance.dragEvent(mouse(.leftMouseUp, CGPoint(x: 176, y: 300), window: number)))
        XCTAssertEqual(routed, [.glanceTearOff])
        glance.handOffToDeck()
    }
    /// ghglm-1704-3: with the app's own menu installed as the main menu (Settings open), ⌘W on the key Glance panel is
    /// Glance's dismissal through the state machine. Choosing Close uses the same route.
    func testD695CommandWWithTheAppMenuInstalledRoutesGlanceDismiss() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("glance-cmdw-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        tearDownOnMain { await app.prepareForTermination() }
        await app.prepare()
        let close = try XCTUnwrap(app.applicationMenu.items.first?.submenu?.items.first { $0.keyEquivalent == "w" })
        XCTAssertEqual(close.action, #selector(NSWindow.performClose(_:)), "the app menu carries Close on ⌘W")
        XCTAssertEqual(close.title, "Close")
        let savedMenu = NSApp.mainMenu
        NSApp.mainMenu = app.applicationMenu
        tearDownOnMain { NSApp.mainMenu = savedMenu }

        let glance = glance()
        glance.show(origin: .mark, offersDeck: false, display: nil)
        // An async test runs on the main queue: a nested run loop cannot drain Glance's main-queue finish, so yield.
        let deadline = Date().addingTimeInterval(2)
        while glance.phase != .open, Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(glance.phase, .open)
        let panel = try XCTUnwrap(glance.panel)
        panel.makeKey()
        let commandW = key(13, "w", .command, window: panel.windowNumber)
        // AppKit asks the key window first: the panel takes ⌘W for the state machine.
        XCTAssertTrue(panel.performKeyEquivalent(with: commandW))
        XCTAssertEqual(routed, [.glanceDismiss])
        // When the panel is the key window the whole AppKit dispatch (key window, then the main menu) ends the same way.
        if NSApp.keyWindow === panel {
            NSApp.sendEvent(commandW)
            XCTAssertEqual(routed, [.glanceDismiss, .glanceDismiss])
        }
        XCTAssertEqual(glance.phase, .open, "only the state machine's close closes Glance")
        XCTAssertTrue(panel.isVisible)
        let menu = try XCTUnwrap(close.menu)
        XCTAssertNil(close.target)
        let count = routed.count
        try chooseClose(close, in: menu, front: panel)
        XCTAssertEqual(Array(routed.dropFirst(count)), [.glanceDismiss])
        glance.close()
        let closeDeadline = Date().addingTimeInterval(2)
        while glance.phase != .hidden, Date() < closeDeadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(glance.phase, .hidden)
        XCTAssertFalse(panel.isVisible)
        glance.handOffToDeck()
    }
    func testD695EndToEndMarkClickTwiceOpensAndClosesTheRealPanel() throws {
        let glance = glance()
        let entry = TEEntryCoordinator(glanceAvailable: true, deckFacts: { .closed }, now: { 0 })
        entry.performers.showGlance = { offers, display in glance.show(origin: .mark, offersDeck: offers, display: display) }
        entry.performers.closeGlance = { glance.close() }
        glance.environment.route = { _ = entry.handle($0) }
        entry.handle(.markClick)
        XCTAssertEqual(glance.phase, .opening)
        entry.handle(.markClick)
        XCTAssertEqual(glance.phase, .closing)
        entry.handle(.markClick)
        XCTAssertEqual(glance.phase, .opening)
        waitFor(.open, glance)
        glance.press(mouse(.leftMouseDown, CGPoint(x: 10, y: 10), window: 0))
        XCTAssertEqual(glance.phase, .closing)
        XCTAssertFalse(entry.glanceOpen)
        waitFor(.hidden, glance)
    }

// MARK: F01 the page in the content host

    @MainActor private final class PageContent: TEGlanceContent {
        var view: NSView?
        init() { view = WKWebView(frame: CGRect(origin: .zero, size: TEGlanceGeometry.size)) }
        var onViewChanged: (() -> Void)?
        var takesEscape = true
        var route: ((TEEntry) -> Void)?
        var enabled = true
        var shows: [Bool] = [], hides = 0
        var ready: (@MainActor () -> Void)?
        func willShow(offersDeck: Bool, ready: @escaping @MainActor () -> Void) { shows.append(offersDeck); self.ready = ready }
        func didHide() { hides += 1 }
    }

    /// F01: the page's view is installed in `contentHost` above the plate; a fresh open waits at opacity 0 for the page's
    /// first draw (no empty plate), then grows; Esc goes to the page first; a close tells the page to forget its data.
    func testD695F01ContentHostHoldsThePageAndTheOpenWaitsForItsFirstDraw() throws {
        let glance = glance()
        let content = PageContent()
        glance.content = content
        let page = try XCTUnwrap(content.view)
        XCTAssertTrue(glance.contentHost.subviews.contains(page), "the page view is mounted in the content host")
        glance.show(origin: .mark, offersDeck: true, display: nil)
        let panel = try XCTUnwrap(glance.panel)
        XCTAssertTrue(panel.isVisible, "on screen at opacity 0, so WebKit paints")
        XCTAssertEqual(content.shows, [true], "the page is told whether the Deck is open elsewhere")
        XCTAssertTrue(panel.contentView?.subviews.contains(glance.contentHost) == true)
        XCTAssertEqual(page.frame, glance.contentHost.bounds)
        XCTAssertEqual(glance.contentHost.frame.size, CGSize(width: 368, height: 424))
        wait(0.1)
        XCTAssertEqual(glance.phase, .opening)
        XCTAssertNotNil(glance.waitingForContent, "the open waits for the page")
        XCTAssertEqual(glance.currentProgress(), 0, accuracy: 0.001, "no empty plate while the page draws")
        content.ready?()
        XCTAssertNil(glance.waitingForContent)
        waitFor(.open, glance)
        XCTAssertTrue((panel.firstResponder as? NSView)?.isDescendant(of: page) == true, "keys 1-4, L and the pager reach the page")
        let number = panel.windowNumber
        XCTAssertFalse(glance.key(key(53, "\u{1b}", [], window: number)), "Esc goes to the page first (it closes Alerts)")
        XCTAssertEqual(routed, [])
        content.takesEscape = false
        XCTAssertTrue(glance.key(key(53, "\u{1b}", [], window: number)), "without a page Esc is Glance's own")
        XCTAssertEqual(routed, [.glanceEscape])
        glance.close()
        waitFor(.hidden, glance)
        XCTAssertEqual(content.hides, 1, "a closed Glance tells the page to forget what it showed")
        // A page that never answers: the open still grows after the cap.
        content.ready = nil
        glance.show(origin: .mark, offersDeck: false, display: nil)
        waitFor(.open, glance)
        // A rebuilt page (a privacy disposal) replaces the view in the content host.
        let next = WKWebView(frame: .zero)
        content.view = next
        content.onViewChanged?()
        XCTAssertEqual(glance.contentHost.subviews, [next])
        XCTAssertTrue((panel.firstResponder as? NSView)?.isDescendant(of: next) == true)
        glance.handOffToDeck()
        XCTAssertEqual(content.hides, 2, "handing off to the Deck empties Glance too")
    }

    /// F01: a close during the wait for the page's draw never grows afterwards.
    func testD696F01ACloseWhileThePageDrawsNeverGrowsLater() throws {
        let glance = glance()
        let content = PageContent()
        glance.content = content
        glance.show(origin: .mark, offersDeck: false, display: nil)
        glance.close()
        waitFor(.hidden, glance)
        content.ready?()
        wait(TEGlanceWindow.contentWaitSeconds + 0.1)
        XCTAssertEqual(glance.phase, .hidden)
        XCTAssertFalse(try XCTUnwrap(glance.panel).isVisible)
    }

    // MARK: D703 review frames

    /// Stills at 0 / 60 / 120 / 180 ms of the open and 0 / 60 / 120 / 160 ms of the close, silver and black, plus
    /// 60 fps GIF recordings at 1x and 3x and the Reduce Motion fade. Drawn from the same motion functions and body
    /// plate the window uses, on a 432 × 456 canvas: the menu bar strip on top, the origin under the mark marked.
    func testD703WritesTheGlanceReviewFrames() throws {
        let root = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.temporaryDirectory
        let out = root.appendingPathComponent("dock-instrument-checks/dock-visual/te-glance", isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        var written = 0
        for finish in [TEGlanceFinish.silver, .black] {
            for (opening, stills) in [(true, [0, 60, 120, 180]), (false, [0, 60, 120, 160])] {
                let move = opening ? "open" : "close"
                for ms in stills {
                    try png(frame(finish: finish, opening: opening, ms: Double(ms), reduce: false, slow: 1),
                            out.appendingPathComponent("\(finish.rawValue)-\(move)-\(ms)ms.png")); written += 1
                }
                for (slow, label) in [(1.0, "1x"), (3.0, "3x")] {
                    try gif(finish: finish, opening: opening, reduce: false, slow: slow,
                            to: out.appendingPathComponent("\(finish.rawValue)-\(move)-\(label).gif")); written += 1
                }
                try gif(finish: finish, opening: opening, reduce: true, slow: 1,
                        to: out.appendingPathComponent("\(finish.rawValue)-\(move)-reduce-motion.gif")); written += 1
            }
        }
        XCTAssertEqual(written, 2 * 2 * (4 + 3))
    }

    private static let canvas = CGSize(width: 432, height: 456)
    private static let menuBar: CGFloat = 24
    private func frame(finish: TEGlanceFinish, opening: Bool, ms: Double, reduce: Bool, slow: Double) throws -> CGImage {
        let size = Self.canvas
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        // Desktop and menu bar (neutral greys), the mark's position as a small dark square.
        context.setFillColor(CGColor(gray: finish == .silver ? 0.62 : 0.18, alpha: 1)); context.fill(CGRect(origin: .zero, size: size))
        context.setFillColor(CGColor(gray: finish == .silver ? 0.93 : 0.12, alpha: 1))
        context.fill(CGRect(x: 0, y: size.height - Self.menuBar, width: size.width, height: Self.menuBar))
        let visible = CGRect(x: 0, y: 0, width: size.width, height: size.height - Self.menuBar)
        let mark = CGRect(x: 280, y: size.height - Self.menuBar + 4, width: 16, height: 16)
        context.setFillColor(CGColor(gray: finish == .silver ? 0.1 : 0.9, alpha: 1)); context.fill(mark)
        let place = try XCTUnwrap(TEGlanceGeometry.place(origin: .mark, anchor: mark, visible: visible.insetBy(dx: -8, dy: 0)))
        let p = TEGlanceMotion.progress(opening: opening, from: opening ? 0 : 1, at: ms / 1000, reduceMotion: reduce, slow: slow)
        let state = TEGlanceMotion.frame(progress: p, reduceMotion: reduce)
        context.saveGState()
        context.setAlpha(state.opacity)
        context.translateBy(x: place.frame.minX + place.grow.x, y: place.frame.minY + place.grow.y)
        context.scaleBy(x: state.scale, y: state.scale)
        context.translateBy(x: -place.grow.x, y: -place.grow.y)
        TEGlancePlate.draw(in: context, size: place.frame.size, finish: finish)
        context.restoreGState()
        return try XCTUnwrap(context.makeImage())
    }
    private func png(_ image: CGImage, _ url: URL) throws {
        let target = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(target, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(target))
    }
    /// A 60 fps recording with 300 ms held at each end.
    private func gif(finish: TEGlanceFinish, opening: Bool, reduce: Bool, slow: Double, to url: URL) throws {
        let length = TEGlanceMotion.duration(opening: opening, from: opening ? 0 : 1, reduceMotion: reduce, slow: slow)
        let steps = Int((length * 60).rounded(.up))
        let times = [-0.3] + (0...steps).map { Double($0) / 60 } + [length + 0.3]
        let target = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.gif.identifier as CFString, times.count, nil))
        CGImageDestinationSetProperties(target, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
        for (index, t) in times.enumerated() {
            let hold = index == 0 || index == times.count - 1
            let image = try frame(finish: finish, opening: opening, ms: max(0, min(t, length)) * 1000, reduce: reduce, slow: slow)
            CGImageDestinationAddImage(target, image, [kCGImagePropertyGIFDictionary:
                [kCGImagePropertyGIFUnclampedDelayTime: hold ? 0.3 : 1.0 / 60]] as CFDictionary)
        }
        XCTAssertTrue(CGImageDestinationFinalize(target))
    }

    /// The real panel's body at 1x in both finishes (the plate the window draws, without its content).
    func testD703WritesTheRealPanelAtOneX() throws {
        let root = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.temporaryDirectory
        let out = root.appendingPathComponent("dock-instrument-checks/dock-visual/te-glance", isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        for finish in [TEGlanceFinish.silver, .black] {
            var environment = TEGlanceWindow.Environment()
            environment.finish = { finish }
            let area = visibleArea
            environment.visibleFrame = { _ in area }
            let glance = TEGlanceWindow(environment: environment)
            defer { glance.closeAtOnce() }
            glance.show(origin: .mark, offersDeck: false, display: nil)
            waitFor(.open, glance)
            let view = try XCTUnwrap(glance.panel?.contentView)
            let rep = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width), pixelsHigh: Int(view.bounds.height),
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
            rep.size = view.bounds.size
            TECompactPlate.withFinishedPictures { view.cacheDisplay(in: view.bounds, to: rep) }
            let data = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try data.write(to: out.appendingPathComponent("\(finish.rawValue)-panel-1x.png"))
            glance.handOffToDeck()
        }
    }
}
