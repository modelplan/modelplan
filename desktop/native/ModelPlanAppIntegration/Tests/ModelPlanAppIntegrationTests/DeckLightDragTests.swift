// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanShellInterface
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb
@testable import ModelPlanTEShell

/// #2083: the lamp over the real native Deck in its real window, on synthetic displays. Off, at home and under Reduce Motion
/// it asks for no draw and has no timer; a drag moves it by the display the drag began on; release and cancel end it. The
/// mapping and the draw rule: `TEDeckLightTests`; the pixels: `TEDeckLightRenderTests`. No test turns the run loop: the
/// page is synthetic, and one that cannot load is discarded with its window.
@MainActor final class DeckLightDragTests: XCTestCase {
    /// Right of every real display, so that no real menu bar moves the window.
    private static let left = ((NSScreen.screens.map(\.frame.maxX).max() ?? 0) + 100).rounded(.up)
    private var a: CockpitScreen {
        .init(frame: CGRect(x: Self.left, y: 0, width: 1512, height: 982), visibleFrame: CGRect(x: Self.left, y: 0, width: 1512, height: 949), identity: "A")
    }
    private var b: CockpitScreen {
        .init(frame: CGRect(x: Self.left + 1512, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: Self.left + 1512, y: 0, width: 2560, height: 1415), identity: "B")
    }
    private var mark: CGRect { CGRect(x: Self.left + 700, y: 949, width: 28, height: 24) }

    @MainActor private struct Deck {
        let page: CockpitWindowController, metal: TEShellView, window: NSWindow, area: CockpitWindowDragArea
        func send(_ type: NSEvent.EventType) throws {
            // The top edge of the metal, where no key or screen lies.
            let point = CGPoint(x: window.frame.width / 2, y: window.frame.height - 8)
            window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                clickCount: 1, pressure: 1)))
        }
        /// The window server moves the window, then the watch for the release comes round. More than one frame passes first.
        func moveBySystem(to origin: CGPoint) {
            Thread.sleep(forTimeInterval: 0.04)
            window.setFrameOrigin(origin)
            area.systemMoved?()
        }
        func escape() throws {
            window.sendEvent(try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                windowNumber: window.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}",
                isARepeat: false, keyCode: 53)))
        }
    }

    private func bundle() throws -> VerifiedCockpitBundle {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("deck-light-" + UUID().uuidString)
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

    /// A Deck at `origin` on display A, or at its opening place under the mark.
    private func open(at origin: CGPoint? = nil, follows: Bool = true, reduceMotion: Bool = false) throws -> Deck {
        _ = NSApplication.shared
        let session = CockpitShellSession()
        if let origin { session.remember(origin, arrangement: CockpitDeckPlacement.key(for: a), on: a.frame) }
        let appearance = CockpitAppearance(theme: .day, locale: .en, profile: .full, reduceMotion: reduceMotion, skin: .teSilver)
        let mount = try NativeDeckMount(appearance: appearance), mark = self.mark, screens = [a, b]
        var target = a.frame
        let page = CockpitWindowController(bundle: try bundle(), context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1),
            appearance: appearance, shellSession: session, anchor: { mark }, statusScreen: { target }, openPoint: { nil })
        page.screens = { screens }
        page.onDisplayTaken = { target = $0 }
        page.makeNativeDeck = { _ in mount }
        page.deckLightFollows = { follows }
        page.open()
        XCTAssertTrue(page.hasNativeDeck, "fixture: the native Deck")
        let window = try XCTUnwrap(page.window)
        discardOnTearDown(page, window)
        let deck = Deck(page: page, metal: mount.metal, window: window, area: try XCTUnwrap(page.dragRegion))
        deck.area.buttonHeld = { true }
        deck.area.systemDrag = { _, _ in }
        return deck
    }

    /// Discards the Deck at teardown, then waits until the window server has dropped its panel and shadow. AppKit can finish
    /// closing before the server does, and the window observer looks straight after the last teardown block.
    private func discardOnTearDown(_ page: CockpitWindowController, _ window: NSWindow) {
        // Read now: a page that fails to load discards itself and lets go of its window.
        let numbers = Set(([window] + (window.childWindows ?? [])).map(\.windowNumber))
        tearDownOnMain {
            page.discard()
            let deadline = ContinuousClock.now + .seconds(2)
            while !numbers.isDisjoint(with: Self.windowsOnScreen()) {
                if ContinuousClock.now >= deadline {
                    return XCTFail("Deck windows still on screen after closing: \(numbers.intersection(Self.windowsOnScreen()))")
                }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
    }

    /// This process's windows on screen, read as the window observer reads them.
    private static func windowsOnScreen() -> Set<Int> {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let own = rows.filter { ($0[kCGWindowOwnerPID as String] as? Int) == Int(getpid()) }
        return Set(own.compactMap { $0[kCGWindowNumber as String] as? Int })
    }

    private func lamp(_ window: CGRect, on screen: CockpitScreen) throws -> TEDeckLight.Lamp {
        let anchor = screen == a ? mark : CockpitShellLayout.menuBarEdgeAnchor(screen: screen)
        let home = try XCTUnwrap(CockpitShellLayout.fit(usable: screen.visibleFrame, anchor: anchor,
                                                        basis: CockpitSizeBasis(screens: [a, b]))).frame
        return TEDeckLight.lamp(window: window, on: .init(frame: screen.frame, usable: screen.visibleFrame, opening: home), black: false)
    }

    private func assertStill(_ deck: Deck, _ name: String) {
        XCTAssertEqual(deck.metal.lightDrawRequests, 0, "\(name): no draw for the lamp")
        XCTAssertFalse(deck.metal.isLightTickingForTests, "\(name): no timer")
        XCTAssertEqual(deck.metal.light.drawn, .rest, name)
    }

    func testOffAndUnderReduceMotionADragMovesNoLamp() throws {
        for (name, follows, reduced) in [("off", false, false), ("Reduce Motion", true, true), ("both", false, true)] {
            let start = CGPoint(x: a.frame.minX + 100, y: 100), deck = try open(at: start, follows: follows, reduceMotion: reduced)
            assertStill(deck, "\(name), open")
            try deck.send(.leftMouseDown)
            for step in 1...4 { deck.moveBySystem(to: CGPoint(x: start.x + CGFloat(step) * 100, y: start.y + 50)) }
            assertStill(deck, "\(name), dragged")
            try deck.send(.leftMouseUp)
            assertStill(deck, "\(name), let go")
        }
    }

    func testAtHomeTheLampRests() throws {
        let deck = try open()
        XCTAssertTrue(deck.page.isAttached, "fixture")
        assertStill(deck, "at home")
        try deck.send(.leftMouseDown)
        try deck.send(.leftMouseUp)
        assertStill(deck, "clicked")
    }

    func testADragMovesTheLampByTheDisplayItBeganOnUntilTheRelease() throws {
        let start = CGPoint(x: a.frame.minX + 100, y: 100), deck = try open(at: start)
        XCTAssertEqual(deck.metal.light.drawn, try lamp(deck.window.frame, on: a), "it opens with the light of its place")
        XCTAssertFalse(deck.metal.isLightTickingForTests)
        let opened = deck.metal.lightDrawRequests
        try deck.send(.leftMouseDown)
        XCTAssertEqual(deck.metal.lightDrawRequests, opened, "a press draws nothing")
        deck.moveBySystem(to: CGPoint(x: start.x + 500, y: start.y + 100))
        XCTAssertEqual(deck.metal.light.drawn, try lamp(deck.window.frame, on: a))
        XCTAssertEqual(deck.metal.lightDrawRequests, opened + 1)
        deck.moveBySystem(to: deck.window.frame.origin)
        XCTAssertEqual(deck.metal.lightDrawRequests, opened + 1, "no move, no draw")
        deck.moveBySystem(to: CGPoint(x: b.frame.minX + 700, y: 500))
        let held = try lamp(deck.window.frame, on: a), after = try lamp(deck.window.frame, on: b)
        XCTAssertGreaterThan(held.distance(to: after), 20, "fixture: the displays differ")
        XCTAssertEqual(deck.metal.light.drawn, held, "over the other display the first one still counts")
        XCTAssertFalse(deck.metal.isLightTickingForTests, "a drag has no timer")
        try deck.send(.leftMouseUp)
        XCTAssertTrue(deck.metal.isLightTickingForTests, "300 ms to the light of the new display")
        XCTAssertEqual(deck.metal.light.target, after)
    }

    func testEscTakesTheLampBackToTheStartOfTheDrag() throws {
        let start = CGPoint(x: a.frame.minX + 100, y: 100), deck = try open(at: start)
        let before = deck.metal.light.drawn
        try deck.send(.leftMouseDown)
        deck.moveBySystem(to: CGPoint(x: start.x + 700, y: start.y + 200))
        XCTAssertNotEqual(deck.metal.light.drawn, before, "fixture")
        try deck.escape()
        XCTAssertEqual(deck.metal.light.target, before)
        XCTAssertTrue(deck.metal.isLightTickingForTests)
        // The window server goes on until the button is up; the Deck and its lamp stay taken back.
        deck.window.setFrameOrigin(CGPoint(x: start.x + 900, y: start.y))
        XCTAssertEqual(deck.metal.light.target, before)
        try deck.send(.leftMouseUp)
        XCTAssertEqual(deck.window.frame.origin, start)
        XCTAssertEqual(deck.metal.light.target, before)
    }

    /// The app moves the window itself (a flight, a landing). The last step can be shorter than the two units a draw needs,
    /// and no move of the window follows it, so the end of the motion settles the lamp: one draw, at the exact place.
    func testTheEndOfAWindowAnimationSettlesTheLampOnce() throws {
        for cut in [false, true] {
            let start = CGPoint(x: a.frame.minX + 300, y: 100), deck = try open(at: start)
            let window = deck.window, last = CGPoint(x: start.x + 3, y: start.y)
            let opened = deck.metal.lightDrawRequests
            deck.page.runMotion(0.02, step: { if cut || $0 >= 1 { window.setFrameOrigin(last) } }, done: {})
            if cut {
                deck.page.finishMotion()
            } else {
                Thread.sleep(forTimeInterval: 0.04)
                deck.page.motionTick()
            }
            XCTAssertFalse(deck.page.animation.isMoving, "fixture: the motion is over")
            let place = try lamp(window.frame, on: a)
            XCTAssertEqual(window.frame.origin, last, "fixture")
            XCTAssertNotEqual(deck.metal.light.drawn, place, "fixture: the last step was too short for a draw")
            XCTAssertEqual(deck.metal.lightDrawRequests, opened, "fixture")
            XCTAssertTrue(deck.metal.isLightTickingForTests, "the end of the motion settles the lamp")
            Thread.sleep(forTimeInterval: 0.04)
            deck.metal.tickLight()
            XCTAssertEqual(deck.metal.light.drawn, place, "the exact place")
            XCTAssertEqual(deck.metal.lightDrawRequests, opened + 1, "one draw")
            deck.page.motionTick()
            XCTAssertFalse(deck.metal.isLightTickingForTests, "and nothing after it")
            XCTAssertEqual(deck.metal.lightDrawRequests, opened + 1)
        }
    }

    /// The app's own "Reduce motion" choice, from the saved preference to the lamp: on rests it whatever macOS says, off
    /// lets it follow whatever macOS says, and the system choice goes with macOS.
    func testTheAppsOwnMotionChoiceReachesTheLamp() async throws {
        let support = FileManager.default.temporaryDirectory.appendingPathComponent("deck-light-motion-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: support) }
        let store = try SettingsStore(url: support.appendingPathComponent("preferences.json"))
        let owner = CockpitConsoleOwner(bundle: support, settingsStore: store)
        // The saved choices first: a wait turns the run loop, and an open synthetic page would be discarded.
        var cases: [(name: String, reduced: Bool, rests: Bool)] = []
        let choices: [(AccessibilityPreference, Bool, Bool)] = [(.on, false, true), (.off, true, false), (.system, true, true), (.system, false, false)]
        for (choice, system, rests) in choices {
            _ = try await store.update { $0.motion = choice }
            var environment = SettingsEnvironment()
            environment.reduceMotion = system
            let settings = SettingsApplicationCoordinator(store: store, environment: environment) { _ in }
            await settings.reload()
            let applied = try XCTUnwrap(settings.latest)
            cases.append(("\(choice), macOS \(system)", owner.cockpitAppearance(applied).reduceMotion, rests))
        }
        for (name, reduced, rests) in cases {
            let deck = try open(at: CGPoint(x: a.frame.minX + 100, y: 100), reduceMotion: reduced)
            XCTAssertEqual(deck.metal.light.target == .rest, rests, name)
        }
    }

    /// The setting is asked at every change of the appearance, so its switch takes effect on an open Deck.
    func testSwitchingTheSettingMovesTheLampOnAnOpenDeck() throws {
        let deck = try open(at: CGPoint(x: a.frame.minX + 100, y: 100)), place = deck.metal.light.drawn
        XCTAssertNotEqual(place, .rest, "fixture")
        deck.page.deckLightFollows = { false }
        deck.page.updateAppearance(deck.page.appearance)
        XCTAssertEqual(deck.metal.light.target, .rest)
        XCTAssertTrue(deck.metal.isLightTickingForTests)
        deck.page.deckLightFollows = { true }
        deck.page.updateAppearance(deck.page.appearance)
        XCTAssertEqual(deck.metal.light.target, place)
    }

    func testTheStoredSwitchIsOffUntilItIsSet() {
        XCTAssertNil(UserDefaults.standard.object(forKey: CockpitConsoleOwner.deckLightFollowsKey), "nothing registers it as on")
        XCTAssertFalse(UserDefaults.standard.bool(forKey: CockpitConsoleOwner.deckLightFollowsKey))
    }
}
