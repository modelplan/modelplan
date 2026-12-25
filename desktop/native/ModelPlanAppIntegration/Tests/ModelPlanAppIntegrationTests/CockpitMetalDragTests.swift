// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

/// #3302: every empty part of the native Deck's metal moves the window and opens its menu; a key, the knob, the range
/// lever and the screens keep their own press. Real window, real Deck, events through the window's own dispatch; only the
/// window server's part of a system drag is played by the test. Each test ends without a turn of the run loop: the page is
/// synthetic, and one that cannot load is discarded with its window.
@MainActor final class CockpitMetalDragTests: XCTestCase {
    /// Points of the Deck's design (580 x 528, from its top left).
    private static let empty: [(name: String, point: CGPoint)] = [
        ("top", CGPoint(x: 300, y: 8)), ("bottom", CGPoint(x: 300, y: 518)),
        ("left", CGPoint(x: 8, y: 260)), ("right", CGPoint(x: 571, y: 260)),
        ("between two keys", CGPoint(x: 58, y: 144)), ("logo", CGPoint(x: 36, y: 32)),
    ]
    private static let taken: [(name: String, point: CGPoint)] = [
        ("a key", CGPoint(x: 58, y: 120)), ("the knob", CGPoint(x: 500, y: 472)), ("the range lever", CGPoint(x: 310, y: 32)),
        ("the main screen", CGPoint(x: 330, y: 200)), ("the time strip", CGPoint(x: 330, y: 400)), ("the model screen", CGPoint(x: 394, y: 464)),
    ]
    /// A synthetic display right of every real one, so that no real menu bar moves the window.
    private static let left = ((NSScreen.screens.map(\.frame.maxX).max() ?? 0) + 100).rounded(.up)
    private let display = CockpitScreen(frame: CGRect(x: CockpitMetalDragTests.left, y: 0, width: 1512, height: 982),
                                        visibleFrame: CGRect(x: CockpitMetalDragTests.left, y: 0, width: 1512, height: 949), identity: "A")

    @MainActor private struct Deck {
        let page: CockpitWindowController, mount: NativeDeckMount, window: NSWindow, area: CockpitWindowDragArea
        /// A design point in window coordinates.
        func at(_ point: CGPoint) -> CGPoint {
            let scale = mount.bounds.width / mount.surfaceBounds.width
            return mount.convert(CGPoint(x: point.x * scale, y: point.y * scale), to: nil)
        }
        func hit(_ point: CGPoint) throws -> NSView? {
            let content = try XCTUnwrap(window.contentView)
            return content.hitTest(try XCTUnwrap(content.superview).convert(at(point), from: nil))
        }
        func send(_ type: NSEvent.EventType, atScreen point: CGPoint, _ flags: NSEvent.ModifierFlags = []) throws {
            window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type, location: window.convertPoint(fromScreen: point), modifierFlags: flags,
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                clickCount: 1, pressure: 1)))
        }
        func screen(_ point: CGPoint) -> CGPoint { window.convertPoint(toScreen: at(point)) }
        func escape() throws {
            window.sendEvent(try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                windowNumber: window.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}",
                isARepeat: false, keyCode: 53)))
        }
    }

    private func bundle() throws -> VerifiedCockpitBundle {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("metal-drag-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let html = Data("<!doctype html><title>synthetic</title>".utf8)
        try html.write(to: root.appendingPathComponent("index.html"))
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schemaVersion": 1, "edition": "official", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)],
        ])
        try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
        return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
    }

    private func open(_ session: CockpitShellSession) throws -> Deck {
        _ = NSApplication.shared
        let appearance = CockpitAppearance(theme: .day, locale: .en, profile: .full, reduceMotion: true, skin: .teSilver)
        let mount = try NativeDeckMount(appearance: appearance), display = self.display
        let mark = CGRect(x: display.frame.minX + 700, y: 949, width: 28, height: 24)
        let page = CockpitWindowController(bundle: try bundle(), context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1),
            appearance: appearance, shellSession: session, anchor: { mark }, statusScreen: { display.frame }, openPoint: { nil })
        page.screens = { [display] }
        page.makeNativeDeck = { _ in mount }
        addTeardownBlock { @MainActor in page.discard() }
        page.open()
        XCTAssertTrue(page.hasNativeDeck, "fixture: the native Deck")
        mount.apply(HardwareFrame(context: "drag", viewRevision: 1, lamps: [], disabled: [], currentTier: .m, sliderPosition: 0, a11ySummary: ""))
        return Deck(page: page, mount: mount, window: try XCTUnwrap(page.window), area: try XCTUnwrap(page.dragRegion))
    }

    private func detachedSession(at origin: CGPoint) -> CockpitShellSession {
        let session = CockpitShellSession()
        session.remember(origin, arrangement: CockpitDeckPlacement.key(for: display), on: display.frame)
        return session
    }
    private func place(in session: CockpitShellSession) -> CGPoint? {
        session.origin(for: CockpitDeckPlacement.key(for: display), on: display.frame)
    }

    func testADragFromEveryEmptyPlaceTakesTheAttachedDeckOffTheMenuBar() throws {
        let deck = try open(CockpitShellSession())
        var given = 0
        deck.area.systemDrag = { _, _ in given += 1 }
        for (name, point) in Self.empty {
            let home = deck.window.frame
            XCTAssertTrue(deck.page.isAttached, "fixture, \(name)")
            XCTAssertIdentical(try deck.hit(point), deck.area, "\(name): the press reaches the drag area")
            NSCursor.arrow.set()
            let from = deck.screen(point), to = CGPoint(x: from.x - 150, y: from.y - 200)
            try deck.send(.leftMouseDown, atScreen: from)
            try deck.send(.leftMouseDragged, atScreen: to)
            XCTAssertEqual(NSCursor.current, NSCursor.arrow, "\(name): no hand")
            try deck.send(.leftMouseUp, atScreen: to)
            XCTAssertFalse(deck.page.isAttached, "\(name): the drag detaches")
            XCTAssertEqual(deck.window.frame, home.offsetBy(dx: -150, dy: -200), "\(name): the window follows the pointer")
            deck.page.setAttached(true)
            XCTAssertEqual(deck.window.frame, home, "fixture: put back, \(name)")
        }
        XCTAssertEqual(given, 0, "the way off the menu bar is the app's own")
    }

    func testADragFromEveryEmptyPlaceGivesTheDetachedDeckToTheSystemAndIsRemembered() throws {
        let start = CGPoint(x: display.frame.minX + 200, y: 150), session = detachedSession(at: start)
        let deck = try open(session)
        XCTAssertFalse(deck.page.isAttached, "fixture: at its place")
        XCTAssertEqual(deck.window.frame.origin, start, "fixture")
        deck.area.buttonHeld = { true }
        for (index, (name, point)) in Self.empty.enumerated() {
            let before = deck.window.frame, step = CGVector(dx: index % 2 == 0 ? 60 : -40, dy: 10)
            var given = 0
            // The window server's part.
            deck.area.systemDrag = { window, event in
                given += 1
                XCTAssertEqual(event.type, .leftMouseDown, "\(name): the press itself starts it")
                window.setFrameOrigin(CGPoint(x: before.minX + step.dx, y: before.minY + step.dy))
            }
            let from = deck.screen(point), to = CGPoint(x: from.x + step.dx, y: from.y + step.dy)
            try deck.send(.leftMouseDown, atScreen: from)
            XCTAssertEqual(given, 1, "\(name): the system's own window drag")
            try deck.send(.leftMouseDragged, atScreen: CGPoint(x: to.x + 30, y: to.y))
            try deck.send(.leftMouseUp, atScreen: to)
            XCTAssertEqual(deck.window.frame, before.offsetBy(dx: step.dx, dy: step.dy), "\(name): nothing else moves it")
            XCTAssertEqual(place(in: session), deck.window.frame.origin, "\(name): the place of this display")
        }
        let last = deck.window.frame.origin
        deck.page.closeAnimated()
        let next = try open(session)
        XCTAssertFalse(next.page.isAttached, "the next open is detached")
        XCTAssertEqual(next.window.frame.origin, last, "at the place it was dragged to")
    }

    func testADragFromAControlOrAScreenLeavesTheWindowWhereItIs() throws {
        for session in [CockpitShellSession(), detachedSession(at: CGPoint(x: display.frame.minX + 200, y: 150))] {
            let deck = try open(session), start = deck.window.frame, attached = deck.page.isAttached
            var given = 0
            deck.area.systemDrag = { _, _ in given += 1 }
            for (name, point) in Self.taken {
                let hit = try XCTUnwrap(try deck.hit(point), name)
                XCTAssertFalse(hit === deck.area, "\(name) keeps its press")
                let from = deck.screen(point), to = CGPoint(x: from.x - 60, y: from.y - 90)
                try deck.send(.leftMouseDown, atScreen: from)
                try deck.send(.leftMouseDragged, atScreen: to)
                try deck.send(.leftMouseUp, atScreen: to)
                XCTAssertEqual(deck.window.frame, start, name)
                XCTAssertEqual(deck.page.isAttached, attached, name)
            }
            XCTAssertEqual(given, 0)
        }
    }

    /// The system lets a window go anywhere. The drop is held like every other place of the Deck, so the next open finds it.
    func testASystemDragDroppedOffTheDisplayStaysReachable() throws {
        let session = detachedSession(at: CGPoint(x: display.frame.minX + 200, y: 150))
        let deck = try open(session)
        deck.area.buttonHeld = { true }
        let away = CGPoint(x: display.frame.minX - 500, y: -300)
        deck.area.systemDrag = { window, _ in window.setFrameOrigin(away) }
        try deck.send(.leftMouseDown, atScreen: deck.screen(CGPoint(x: 571, y: 260)))
        let pointer = CGPoint(x: display.frame.minX + 40, y: 20)
        try deck.send(.leftMouseUp, atScreen: pointer)
        let handle = try XCTUnwrap(deck.page.layout).scaledTitleDragFrame
        XCTAssertTrue(CockpitScreenSelection.reachable(deck.window.frame, handle: handle, in: [display.visibleFrame]))
        XCTAssertEqual(place(in: session), deck.window.frame.origin)
    }

    func testEscPutsTheDeckBack() throws {
        let attached = try open(CockpitShellSession()), home = attached.window.frame
        let from = attached.screen(CGPoint(x: 300, y: 518))
        try attached.send(.leftMouseDown, atScreen: from)
        try attached.send(.leftMouseDragged, atScreen: CGPoint(x: from.x - 150, y: from.y - 200))
        XCTAssertFalse(attached.page.isAttached, "fixture: off the menu bar")
        try attached.escape()
        XCTAssertTrue(attached.page.isAttached, "back on the menu bar")
        XCTAssertEqual(attached.window.frame, home)
        try attached.send(.leftMouseUp, atScreen: from)
        XCTAssertEqual(attached.window.frame, home, "the release that follows changes nothing")

        let origin = CGPoint(x: display.frame.minX + 200, y: 150), session = detachedSession(at: origin)
        let deck = try open(session), start = deck.window.frame
        deck.area.buttonHeld = { true }
        deck.area.systemDrag = { window, _ in window.setFrameOrigin(CGPoint(x: origin.x + 80, y: origin.y)) }
        let press = deck.screen(CGPoint(x: 8, y: 260))
        try deck.send(.leftMouseDown, atScreen: press)
        try deck.escape()
        XCTAssertEqual(deck.window.frame, start, "back at its place")
        // The window server follows the pointer until the button is up.
        deck.window.setFrameOrigin(CGPoint(x: origin.x + 120, y: origin.y))
        try deck.send(.leftMouseUp, atScreen: press)
        XCTAssertEqual(deck.window.frame, start, "and it stays there")
        XCTAssertEqual(place(in: session), origin)
    }

    /// A press on the metal is not a move of the keyboard focus.
    func testAPressOnTheMetalLeavesTheKeyboardWhereItIs() throws {
        let deck = try open(CockpitShellSession())
        let key = try XCTUnwrap(deck.mount.input.parts["key-all"])
        XCTAssertTrue(deck.window.makeFirstResponder(key))
        let point = deck.screen(CGPoint(x: 300, y: 518))
        try deck.send(.leftMouseDown, atScreen: point)
        try deck.send(.leftMouseUp, atScreen: point)
        XCTAssertIdentical(deck.window.firstResponder, key)
        XCTAssertTrue(deck.page.isAttached, "a click moves nothing")
    }

    /// The right-click goes with the drag; a plugin key is the page's, which is asked at every right-click on a screen.
    func testARightClickOnEveryEmptyPlaceOpensTheMenuAndAPluginKeyKeepsThePages() throws {
        let deck = try open(CockpitShellSession())
        var asked = 0
        deck.area.contextMenu = { _ in asked += 1 }
        for (index, (name, point)) in Self.empty.enumerated() {
            try deck.send(.rightMouseDown, atScreen: deck.screen(point))
            XCTAssertEqual(asked, index * 2 + 1, name)
            try deck.send(.leftMouseDown, atScreen: deck.screen(point), .control)
            try deck.send(.leftMouseUp, atScreen: deck.screen(point), .control)
            XCTAssertEqual(asked, index * 2 + 2, "\(name), Control-click")
        }
        let before = asked
        let web = try XCTUnwrap(deck.page.web as? CockpitWebView)
        web.isHidden = false // a ready page shows its web view
        var page: [CGPoint] = []
        web.pageOwnsContextClick = { point, _ in page.append(point) } // unanswered, so that no menu opens in the test
        let plugin = CGPoint(x: 330, y: 200)
        XCTAssertTrue(try XCTUnwrap(try deck.hit(plugin)).isDescendant(of: web))
        try deck.send(.rightMouseDown, atScreen: deck.screen(plugin))
        XCTAssertEqual(page.count, 1, "the page is asked whether the click is its own")
        for (name, point) in Self.taken { XCTAssertFalse(try deck.hit(point) === deck.area, name) }
        XCTAssertEqual(asked, before, "the metal's menu is not opened there")
    }
}
