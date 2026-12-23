// SPDX-License-Identifier: MIT
import CoreGraphics
import XCTest
@testable import ModelPlanAppIntegration

/// D695 entry table, one test per row, plus rapid presses and the "never two visible on one display" invariant.
@MainActor final class TEEntryRouterTests: XCTestCase {
    private let left = CGRect(x: 0, y: 0, width: 1512, height: 982)
    private let right = CGRect(x: 1512, y: 0, width: 2560, height: 1440)

    /// A Deck the performers drive like the real one: open intent at once, visible to the user once it has settled.
    private final class World {
        var deckShowing = false, deckVisible = false, deckDisplay: CGRect?
        var deckInFront = true
        var glanceDisplay: CGRect?
        var clock: UInt64 = 10_000
        var log: [String] = []
        var settles = true
        /// macrevb-1742-1: a close is running (what a widget click's outside press starts before the tile's action).
        var deckClosing = false
    }
    private static func name(_ scope: TEDeckScope?) -> String {
        switch scope {
        case nil: return "keep"
        case .all?: return "all"
        case .subscription(let id)?: return id
        }
    }
    private func coordinator(_ world: World, glance: Bool = true) -> TEEntryCoordinator {
        let name = Self.name
        var performers = TEEntryCoordinator.Performers()
        performers.showGlance = { origin, offers, display in
            world.glanceDisplay = display; world.log.append("glance(\(origin),\(offers))") }
        performers.closeGlance = { world.glanceDisplay = nil; world.log.append("closeGlance") }
        performers.expandGlance = { scope in
            world.deckDisplay = world.glanceDisplay; world.glanceDisplay = nil
            world.deckShowing = true; world.deckVisible = world.settles; world.log.append("expand(\(name(scope)))") }
        performers.openDeck = { origin, scope, _, _ in
            world.deckShowing = true; world.deckVisible = world.settles
            world.log.append("open(\(origin),\(name(scope)))") }
        performers.revealDeck = { scope in world.deckVisible = true; world.log.append("reveal(\(name(scope)))") }
        performers.flashDeck = { scope in world.log.append("flash(\(name(scope)))") }
        performers.shrinkDeck = { display in
            world.deckShowing = false; world.deckVisible = false; world.glanceDisplay = display; world.log.append("shrink") }
        performers.closeDeck = { world.deckShowing = false; world.deckVisible = false; world.log.append("closeDeck") }
        return TEEntryCoordinator(glanceAvailable: glance, performers: performers, deckFacts: {
            .init(showing: world.deckShowing, visibleToUser: world.deckVisible, inFront: world.deckInFront,
                  display: world.deckShowing ? world.deckDisplay : nil, closing: world.deckClosing)
        }, now: { world.clock })
    }
    /// Never a Glance and a visible Deck on the same display.
    private func assertOneVisiblePerDisplay(_ world: World, _ entry: TEEntryCoordinator, file: StaticString = #filePath, line: UInt = #line) {
        guard entry.glance.isOpen, world.deckShowing, world.deckVisible else { return }
        XCTAssertNotEqual(world.glanceDisplay, world.deckDisplay, "Glance and Deck both visible on one display", file: file, line: line)
    }

    // MARK: the pure table

    func testD695MarkClickRow() {
        XCTAssertEqual(TEEntryRouter.route(.markClick, deck: .closed, glance: .closed), [.showGlance(.mark, offersDeck: false)])
        XCTAssertEqual(TEEntryRouter.route(.markClick, deck: .closed, glance: .open(origin: .mark, offersDeck: false)), [.closeGlance])
        XCTAssertEqual(TEEntryRouter.route(.markClick, deck: .visibleHere, glance: .closed), [.flashDeck(scope: nil)])
        XCTAssertEqual(TEEntryRouter.route(.markClick, deck: .elsewhere, glance: .closed), [.showGlance(.mark, offersDeck: true)])
        XCTAssertEqual(TEEntryRouter.route(.markClick, deck: .elsewhere, glance: .open(origin: .mark, offersDeck: true)), [.closeGlance])
    }
    func testD695RightClickMenuRows() {
        XCTAssertEqual(TEEntryRouter.route(.menuOpenDeck, deck: .closed, glance: .closed), [.openDeck(.mark, scope: nil)])
        XCTAssertEqual(TEEntryRouter.route(.menuOpenDeck, deck: .visibleHere, glance: .closed), [.flashDeck(scope: nil)])
        XCTAssertEqual(TEEntryRouter.route(.menuOpenDeck, deck: .elsewhere, glance: .open(origin: .mark, offersDeck: true)),
                       [.closeGlance, .revealDeck(scope: nil)])
        XCTAssertEqual(TEEntryRouter.route(.menuOpenGlance, deck: .closed, glance: .closed), [.showGlance(.mark, offersDeck: false)])
        XCTAssertEqual(TEEntryRouter.route(.menuOpenGlance, deck: .visibleHere, glance: .closed), [.shrinkDeck])
        XCTAssertEqual(TEEntryRouter.route(.menuOpenGlance, deck: .elsewhere, glance: .closed), [.showGlance(.mark, offersDeck: true)])
        XCTAssertEqual(TEEntryRouter.route(.menuOpenGlance, deck: .closed, glance: .open(origin: .mark, offersDeck: false)), [])
        XCTAssertEqual(TEEntryRouter.route(.menuClose, deck: .elsewhere, glance: .open(origin: .mark, offersDeck: true)),
                       [.closeGlance, .closeDeck])
        XCTAssertEqual(TEEntryRouter.route(.menuClose, deck: .closed, glance: .closed), [])
    }
    func testD695WidgetTileRow() {
        let tile = TEEntry.widgetTile("codex#1")
        XCTAssertEqual(TEEntryRouter.route(tile, deck: .closed, glance: .closed), [.openDeck(.widget, scope: .subscription("codex#1"))])
        XCTAssertEqual(TEEntryRouter.route(tile, deck: .visibleHere, glance: .closed), [.flashDeck(scope: .subscription("codex#1"))])
        XCTAssertEqual(TEEntryRouter.route(tile, deck: .elsewhere, glance: .closed), [.revealDeck(scope: .subscription("codex#1"))])
        XCTAssertEqual(TEEntryRouter.route(tile, deck: .closed, glance: .open(origin: .mark, offersDeck: false)),
                       [.closeGlance, .openDeck(.widget, scope: .subscription("codex#1"))])
    }
    func testD695WidgetTopKeyRow() {
        XCTAssertEqual(TEEntryRouter.route(.widgetTopKey, deck: .closed, glance: .closed), [.openDeck(.widget, scope: .all)])
        XCTAssertEqual(TEEntryRouter.route(.widgetTopKey, deck: .visibleHere, glance: .closed), [.flashDeck(scope: .all)])
        XCTAssertEqual(TEEntryRouter.route(.widgetTopKey, deck: .elsewhere, glance: .closed), [.revealDeck(scope: .all)])
    }
    func testD695GlanceAndDeckKeyRows() {
        XCTAssertEqual(TEEntryRouter.route(.glanceToDeck, deck: .closed, glance: .open(origin: .mark, offersDeck: false)),
                       [.expandGlance(scope: .all)])
        XCTAssertEqual(TEEntryRouter.route(.glanceToDeck, deck: .elsewhere, glance: .open(origin: .mark, offersDeck: true)),
                       [.closeGlance, .revealDeck(scope: .all)])
        XCTAssertEqual(TEEntryRouter.route(.deckToGlance, deck: .visibleHere, glance: .closed), [.shrinkDeck])
        XCTAssertEqual(TEEntryRouter.route(.deckToGlance, deck: .closed, glance: .closed), [])
        XCTAssertEqual(TEEntryRouter.route(.deckClose, deck: .visibleHere, glance: .closed), [.closeDeck])
        XCTAssertEqual(TEEntryRouter.route(.glanceDismiss, deck: .closed, glance: .open(origin: .mark, offersDeck: false)), [.closeGlance])
        XCTAssertEqual(TEEntryRouter.route(.glanceDismiss, deck: .closed, glance: .closed), [])
        // Esc and the tear-off drag (designer review of #1697): the same machine as every other entry.
        XCTAssertEqual(TEEntryRouter.route(.glanceEscape, deck: .closed, glance: .open(origin: .mark, offersDeck: false)), [.closeGlance])
        XCTAssertEqual(TEEntryRouter.route(.glanceEscape, deck: .closed, glance: .closed), [])
        XCTAssertEqual(TEEntryRouter.route(.glanceTearOff, deck: .closed, glance: .open(origin: .mark, offersDeck: false)),
                       [.expandGlance(scope: nil)])
        XCTAssertEqual(TEEntryRouter.route(.glanceTearOff, deck: .elsewhere, glance: .open(origin: .mark, offersDeck: true)),
                       [.closeGlance, .revealDeck(scope: nil)])
        XCTAssertEqual(TEEntryRouter.route(.glanceTearOff, deck: .closed, glance: .closed), [])
    }
    /// P2-50: which placement rule each entry reaches. A closed Deck is opened by the widget's tile and top key, the menu and the
    /// shortcut with one effect (the remembered place, else under the mark); only Glance's own keys grow it from Glance
    /// (`expandGlance`); a Deck that is already open is only flashed or brought forward, never opened again (so never moved).
    func testP250EveryEntryReachesOneOfThePlacementRules() {
        let glanceOpen = TEGlanceState.open(origin: .mark, offersDeck: false)
        let opening: [(TEEntry, TEEntryEffect)] = [
            (.widgetTile("codex#1"), .openDeck(.widget, scope: .subscription("codex#1"))),
            (.widgetTopKey, .openDeck(.widget, scope: .all)),
            (.menuOpenDeck, .openDeck(.mark, scope: nil)),
        ]
        for (entry, effect) in opening {
            XCTAssertEqual(TEEntryRouter.route(entry, deck: .closed, glance: .closed), [effect], "\(entry): a closed Deck opens at its place")
        }
        // The widget's entries with Glance open close it and open the Deck at its own place (a widget entry is not a growth).
        for (entry, effect) in opening.prefix(2) {
            XCTAssertEqual(TEEntryRouter.route(entry, deck: .closed, glance: glanceOpen), [.closeGlance, effect], "\(entry)")
        }
        XCTAssertEqual(TEEntryRouter.route(.menuOpenDeck, deck: .closed, glance: glanceOpen), [.expandGlance(scope: nil)], "the menu with Glance open grows it")
        // The mark click only opens Glance; Glance's keys grow the Deck from it.
        XCTAssertEqual(TEEntryRouter.route(.markClick, deck: .closed, glance: .closed), [.showGlance(.mark, offersDeck: false)])
        let growing: [(TEEntry, TEDeckScope?)] = [(.glanceToDeck, .all), (.glanceOpenMember("codex#1"), .subscription("codex#1")), (.glanceTearOff, nil)]
        for (entry, scope) in growing {
            XCTAssertEqual(TEEntryRouter.route(entry, deck: .closed, glance: glanceOpen), [.expandGlance(scope: scope)], "\(entry): grows from Glance")
        }
        // An open Deck: flashed where it is, or brought forward where it is.
        for entry in [TEEntry.widgetTile("codex#1"), .widgetTopKey, .menuOpenDeck] {
            for (sight, name) in [(TEDeckSight.visibleHere, "flash"), (.elsewhere, "reveal")] {
                let effects = TEEntryRouter.route(entry, deck: sight, glance: .closed)
                XCTAssertEqual(effects.count, 1, "\(entry) \(name)")
                switch effects.first {
                case .flashDeck?, .revealDeck?: break
                default: XCTFail("\(entry) on a Deck that is \(sight) must not open or move it: \(effects)")
                }
            }
        }
    }
    func testSignedGlanceMemberHandsOffTheSelectionWithoutMovingAnExistingDeck() {
        let member = TEEntry.glanceOpenMember("0123456789abcdef")
        let scope = TEDeckScope.subscription("0123456789abcdef")
        XCTAssertEqual(TEEntryRouter.route(member, deck: .closed, glance: .closed), [])
        XCTAssertEqual(TEEntryRouter.route(member, deck: .closed, glance: .open(origin: .mark, offersDeck: false)),
                       [.expandGlance(scope: scope)])
        XCTAssertEqual(TEEntryRouter.route(member, deck: .elsewhere, glance: .open(origin: .mark, offersDeck: true)),
                       [.closeGlance, .revealDeck(scope: scope)])
    }
    func testD695SightClassification() {
        XCTAssertEqual(TEDeckSight.classify(showing: false, visibleToUser: true, deckDisplay: left, entryDisplay: left, pendingHere: true), .closed)
        XCTAssertEqual(TEDeckSight.classify(showing: true, visibleToUser: true, deckDisplay: left, entryDisplay: left, pendingHere: false), .visibleHere)
        // Another display.
        XCTAssertEqual(TEDeckSight.classify(showing: true, visibleToUser: true, deckDisplay: right, entryDisplay: left, pendingHere: false), .elsewhere)
        // Same display but another Space, a full-screen app, minimised or fully covered.
        XCTAssertEqual(TEDeckSight.classify(showing: true, visibleToUser: false, deckDisplay: left, entryDisplay: left, pendingHere: false), .elsewhere)
        // Still opening here.
        XCTAssertEqual(TEDeckSight.classify(showing: true, visibleToUser: false, deckDisplay: nil, entryDisplay: left, pendingHere: true), .visibleHere)
        // Keyboard entry: no display, trust the window.
        XCTAssertEqual(TEDeckSight.classify(showing: true, visibleToUser: true, deckDisplay: right, entryDisplay: nil, pendingHere: false), .visibleHere)
    }

    // MARK: the coordinator

    func testD695RapidDoubleAndTripleMarkClicksAlternateWithoutStickingOpen() {
        let world = World(), entry = coordinator(world)
        for count in 1...6 {
            entry.handle(.markClick, display: left)
            XCTAssertEqual(entry.glance.isOpen, count % 2 == 1, "after \(count) clicks")
            assertOneVisiblePerDisplay(world, entry)
        }
        XCTAssertEqual(world.log, ["glance(mark,false)", "closeGlance", "glance(mark,false)", "closeGlance", "glance(mark,false)", "closeGlance"])
    }
    func testD695MarkClickWhileTheDeckIsStillOpeningOnlyFlashes() {
        let world = World(); world.settles = false; world.deckDisplay = left
        let entry = coordinator(world)
        entry.handle(.widgetTopKey, display: left)
        world.clock += 120
        XCTAssertEqual(entry.handle(.markClick, display: left), [.flashDeck(scope: nil)])
        XCTAssertFalse(entry.glance.isOpen)
        // A window that never reports visible stops counting as here after the settle time.
        world.clock += TEEntryCoordinator.settleMs
        XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(.mark, offersDeck: true)])
    }
    /// macrevb-1742-1. Invariant: a widget entry made while the Deck closes (the click's own outside press started that
    /// close before the tile's action ran) leaves the same Deck open on the asked selection. It fails before: the pending
    /// open counted as "visible here", so only the edge flashed and the close finished.
    func testD695WidgetEntryDuringAnOutsideCloseInsidePendingOpenBringsTheSameDeckBack() {
        for (entry, scope) in [(TEEntry.widgetTile("b"), "b"), (.widgetTopKey, "all")] {
            let world = World(); world.settles = false; world.deckDisplay = left
            let router = coordinator(world)
            router.handle(.widgetTile("a"), display: left)
            world.clock += 300
            XCTAssertEqual(router.handle(.widgetTile("a"), display: left), [.flashDeck(scope: .subscription("a"))],
                           "without a close a second press inside the open interval only selects")
            world.deckClosing = true          // the monitor handled the mouse-up first: an outside close is running
            world.clock += 200
            XCTAssertEqual(router.handle(entry, display: left), [.revealDeck(scope: scope == "all" ? .all : .subscription(scope))])
            XCTAssertEqual(world.log.suffix(1), ["reveal(\(scope))"])
            XCTAssertTrue(world.deckShowing, "the Deck stays: it is re-shown, not left to finish closing")
        }
    }
    func testD695RapidWidgetTileClicksOpenOnceThenOnlySelect() {
        let world = World(); world.deckDisplay = left
        let entry = coordinator(world)
        entry.handle(.widgetTile("a"), display: left)
        entry.handle(.widgetTile("a"), display: left)
        entry.handle(.widgetTile("b"), display: left)
        XCTAssertEqual(world.log, ["open(widget,a)", "flash(a)", "flash(b)"])
    }

    func testWidgetClickRaisesOpeningDeckAfterItLosesFocus() {
        let world = World(); world.settles = false; world.deckDisplay = left
        let entry = coordinator(world)
        entry.handle(.widgetTopKey, display: left)
        world.deckInFront = false

        XCTAssertEqual(entry.handle(.widgetTile("a"), display: left), [.revealDeck(scope: .subscription("a"))])
        XCTAssertEqual(world.log, ["open(widget,all)", "reveal(a)"])
    }
    func testD695DeckOnAnotherDisplayGetsGlanceHereWithToDeckKeyAndIsNeverPulledOver() {
        let world = World(); world.deckShowing = true; world.deckVisible = true; world.deckDisplay = right
        let entry = coordinator(world)
        XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(.mark, offersDeck: true)])
        assertOneVisiblePerDisplay(world, entry)
        XCTAssertEqual(entry.handle(.glanceToDeck, display: left), [.closeGlance, .revealDeck(scope: .all)])
        XCTAssertEqual(world.deckDisplay, right)
    }
    /// P2-50 rule 3: while the Deck's close still runs, Glance's keys and the menu grow the Deck from Glance.
    func testP250GlanceGrowsTheDeckWhileItsCloseStillRuns() {
        for entry in [TEEntry.glanceToDeck, .glanceOpenMember("a"), .glanceTearOff, .menuOpenDeck] {
            let world = World(); world.deckShowing = true; world.deckDisplay = left; world.deckClosing = true
            let router = coordinator(world)
            XCTAssertEqual(router.handle(.markClick, display: left), [.showGlance(.mark, offersDeck: true)])
            guard case .expandGlance? = router.handle(entry, display: left).first else {
                XCTFail("\(entry): \(world.log)"); continue
            }
            XCTAssertEqual(world.log.count, 2, "\(entry): only grown, not also brought back where it was")
        }
    }
    func testD695DeckBehindAFullScreenAppOnThisDisplayGetsGlance() {
        let world = World(); world.deckShowing = true; world.deckVisible = false; world.deckDisplay = left
        let entry = coordinator(world)
        XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(.mark, offersDeck: true)])
    }
    func testD695GlanceExpandsAndCommandReturnShrinksBackWithoutTwoVisible() {
        let world = World(), entry = coordinator(world)
        entry.handle(.markClick, display: left)
        XCTAssertEqual(entry.handle(.glanceToDeck, display: left), [.expandGlance(scope: .all)])
        XCTAssertFalse(entry.glance.isOpen)
        assertOneVisiblePerDisplay(world, entry)
        XCTAssertEqual(entry.handle(.deckToGlance, display: left), [.shrinkDeck])
        XCTAssertEqual(entry.glance, .open(origin: .mark, offersDeck: false))
        assertOneVisiblePerDisplay(world, entry)
        XCTAssertEqual(entry.handle(.markClick, display: left), [.closeGlance])
    }
    func testD695MenuCloseClosesEverythingAndIsDisabledWithNothingOpen() {
        let world = World(); world.deckShowing = true; world.deckVisible = true; world.deckDisplay = right
        let entry = coordinator(world)
        entry.handle(.markClick, display: left)
        XCTAssertTrue(entry.canHandle(.menuClose))
        XCTAssertEqual(entry.handle(.menuClose, display: left), [.closeGlance, .closeDeck])
        XCTAssertFalse(entry.canHandle(.menuClose))
    }
    func testD695AnEntryRaisedByAPerformerRunsAfterTheCurrentOne() {
        let world = World(), entry = coordinator(world)
        var order: [String] = []
        // Closing Glance makes its host report the dismissal synchronously (a re-entrant entry).
        entry.performers.closeGlance = { order.append("closeGlance"); entry.handle(.glanceDismiss) ; order.append("closeGlance.end") }
        entry.performers.openDeck = { _, _, _, _ in order.append("openDeck") }
        entry.handle(.markClick, display: left)
        entry.handle(.widgetTopKey, display: left)
        XCTAssertEqual(order, ["closeGlance", "closeGlance.end", "openDeck"])
        XCTAssertFalse(entry.glance.isOpen)
    }
    func testD695WithoutAGlanceSurfaceTheMarkClickIsConsumedAndDeckEntriesStillWork() {
        let world = World(), entry = coordinator(world, glance: false)
        var opened: [CGRect?] = []
        entry.performers.openDeck = { _, _, _, display in opened.append(display) }
        XCTAssertEqual(entry.handle(.markClick, display: left), [])
        XCTAssertFalse(entry.canHandle(.menuOpenGlance))
        XCTAssertEqual(entry.handle(.menuOpenDeck, display: left), [.openDeck(.mark, scope: nil)])
        XCTAssertEqual(opened, [left], "the menu's display reaches the open")
        XCTAssertEqual(entry.handle(.deckToGlance, display: left), [])
    }
    func testD695GlanceClosedByItselfIsForgotten() {
        let world = World(), entry = coordinator(world)
        entry.handle(.markClick, display: left)
        entry.glanceDidClose()
        XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(.mark, offersDeck: false)])
    }
    /// Every entry from every reachable state keeps one TE surface per display.
    func testD695InvariantHoldsForEveryEntryFromEveryState() {
        let entries: [TEEntry] = [.markClick, .menuOpenDeck, .menuOpenGlance, .menuClose, .widgetTile("a"), .widgetTopKey,
                                  .glanceToDeck, .deckToGlance, .deckClose, .glanceDismiss,
                                  .glanceEscape, .glanceTearOff]
        for first in entries { for second in entries { for third in entries {
            let world = World(); world.deckDisplay = left
            let entry = coordinator(world)
            for step in [first, second, third] {
                entry.handle(step, display: left)
                assertOneVisiblePerDisplay(world, entry)
            }
        } } }
    }

    // MARK: Sol review of #1704

    /// G1: a Deck whose open completes late (after the 1 s pending window) closes the Glance shown meanwhile on its display.
    func testD695SlowDeckOpenClosesGlanceOnItsDisplay() {
        let world = World(); world.settles = false; world.deckDisplay = left
        let entry = coordinator(world)
        entry.handle(.menuOpenDeck, display: left)                // engine still connecting: not visible yet
        world.clock += TEEntryCoordinator.settleMs + 1
        XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(.mark, offersDeck: true)])
        // The engine connects: the Deck appears on the same display.
        world.deckVisible = true
        XCTAssertTrue(entry.deckBecameVisible(display: left))
        XCTAssertFalse(entry.glance.isOpen)
        XCTAssertEqual(world.log.last, "closeGlance")
        assertOneVisiblePerDisplay(world, entry)
    }
    func testD695DeckVisibleOnAnotherDisplayLeavesGlanceOpen() {
        let world = World(); world.deckShowing = true; world.deckVisible = false; world.deckDisplay = right
        let entry = coordinator(world)
        entry.handle(.markClick, display: left)
        XCTAssertFalse(entry.deckBecameVisible(display: right))
        XCTAssertTrue(entry.glance.isOpen)
        XCTAssertTrue(entry.deckBecameVisible(display: nil), "an unknown display counts as this one")
        XCTAssertFalse(entry.glance.isOpen)
    }
    /// G3: only the click that opens Glance anchors it; any other entry uses the mark where AppKit reports it now.
    func testD696GlanceAnchorsToTheRelocatedMarkOutsideTheClick() {
        let old = CGRect(x: 1200, y: 958, width: 28, height: 24), moved = CGRect(x: 1100, y: 958, width: 28, height: 24)
        XCTAssertEqual(EngineDockMenuApplication.glanceMarkAnchor(click: nil, reported: moved, display: left), moved)
        XCTAssertEqual(EngineDockMenuApplication.glanceMarkAnchor(click: old, reported: moved, display: left), old,
                       "during the click itself the pressed copy wins")
        XCTAssertNil(EngineDockMenuApplication.glanceMarkAnchor(click: nil, reported: moved, display: right))
    }
}
