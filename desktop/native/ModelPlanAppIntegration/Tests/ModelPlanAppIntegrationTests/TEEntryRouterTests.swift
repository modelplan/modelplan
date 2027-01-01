// SPDX-License-Identifier: MIT
import CoreGraphics
import XCTest
@testable import ModelPlanAppIntegration

/// #2624: which surface opens, with what, and where. The approved table is one table test; the coordinator tests follow a
/// press through its effects, on one and two displays.
@MainActor final class TEEntryRouterTests: XCTestCase {
    private let left = CGRect(x: 0, y: 0, width: 1512, height: 982)
    private let right = CGRect(x: 1512, y: 0, width: 2560, height: 1440)

    // MARK: the table

    /// The rows of the approved table, in its order.
    private enum Row: CaseIterable {
        case pointAtCell, cellWithDeckClosed, anotherCell, widgetMarkWithDeckClosed, menuBarMark, keyOrRowInGlance
        case anyMarkWithDeckOpen, coveredDeck, clickElsewhere, pullGlanceDown, markWithDeckOnAnotherDisplay
        case cellRowOrKeyWithDeckOnAnotherDisplay, fullScreenApp
    }
    private struct Case {
        var row: Row, entry: TEEntry, open: TEOpenSurfaces, decision: TESurfaceDecision?, effects: [TEEntryEffect]
        /// The Back column: the entry that undoes the row, and what it does from the state the row left.
        var back: [(TEEntry, [TEEntryEffect])] = []
        var after: TEOpenSurfaces?
    }
    private static let a = TEDeckScope.subscription("a"), b = TEDeckScope.subscription("b")
    private static func state(glance: Bool = false, _ deck: TEOpenSurfaces.Deck = .closed, _ content: TEDeckScope = .all) -> TEOpenSurfaces {
        TEOpenSurfaces(glance: glance, deck: deck, content: content)
    }
    private static func decision(_ surface: TESurfaceDecision.Surface, _ content: TEDeckScope? = nil,
                                 _ place: TESurfaceDecision.Place? = nil, front: Bool = false) -> TESurfaceDecision {
        TESurfaceDecision(surface: surface, content: content, place: place, toFront: front)
    }
    private static let table: [Case] = {
        let here = TEOpenSurfaces.Deck.here(covered: false), covered = TEOpenSurfaces.Deck.here(covered: true)
        let other = TEOpenSurfaces.Deck.onAnotherDisplay
        let glance = decision(.glance, .all, .underTheMark), nothing = decision(.nothing)
        var rows: [Case] = []
        // 1. Any state: the card, next to the cell. No window step: the card is the widget's own.
        for deck in [.closed, here, covered, other] {
            for glanceOpen in [false, true] {
                rows.append(Case(row: .pointAtCell, entry: .pointAtCell("a"), open: state(glance: glanceOpen, deck),
                                 decision: decision(.card, a, .besideTheCell), effects: []))
            }
        }
        // 2. The Deck with that subscription only; back: the same cell, Esc or the collapse key (both `deckClose`).
        rows.append(Case(row: .cellWithDeckClosed, entry: .widgetTile("a"), open: state(), decision: decision(.deck, a, .deckPlace),
                         effects: [.openDeck(scope: a)],
                         back: [(.widgetTile("a"), [.closeDeck]), (.deckClose, [.closeDeck])], after: state(here, a)))
        // 3. The Deck stays, its content changes.
        for content in [TEDeckScope.all, a] {
            rows.append(Case(row: .anotherCell, entry: .widgetTile("b"), open: state(here, content), decision: decision(.deck, b, .unmoved),
                             effects: [.selectInDeck(scope: b)], back: [(.widgetTile("b"), [.closeDeck])], after: state(here, b)))
        }
        // 4. The mark on top of the widget opens the Deck, never the Glance.
        rows.append(Case(row: .widgetMarkWithDeckClosed, entry: .widgetTopKey, open: state(), decision: decision(.deck, .all, .deckPlace),
                         effects: [.openDeck(scope: .all)], back: [(.widgetTopKey, [.closeDeck])], after: state(here)))
        // 5. The Glance under the mark; back: the mark, Esc, a press elsewhere.
        rows.append(Case(row: .menuBarMark, entry: .markClick, open: state(), decision: glance, effects: [.showGlance(offersDeck: false)],
                         back: [(.markClick, [.closeGlance]), (.glanceEscape, [.closeGlance]), (.glanceDismiss, [.closeGlance])],
                         after: state(glance: true)))
        // 6. The Glance goes, the Deck opens with all, or with that one; back: any mark, Esc, the collapse key.
        for (entry, scope) in [(TEEntry.glanceToDeck, TEDeckScope.all), (.glanceOpenMember("a"), a)] {
            rows.append(Case(row: .keyOrRowInGlance, entry: entry, open: state(glance: true), decision: decision(.deck, scope, .deckPlace),
                             effects: [.expandGlance(scope: scope)],
                             back: [(.markClick, [.closeDeck]), (.widgetTopKey, [.closeDeck]), (.deckClose, [.closeDeck])], after: state(here, scope)))
        }
        // 7. Any mark closes the Deck, whatever it shows; the press after that is row 4 or 5 again.
        for content in [TEDeckScope.all, a] {
            rows.append(Case(row: .anyMarkWithDeckOpen, entry: .markClick, open: state(here, content), decision: nothing, effects: [.closeDeck],
                             back: [(.markClick, [.showGlance(offersDeck: false)])], after: state()))
            rows.append(Case(row: .anyMarkWithDeckOpen, entry: .widgetTopKey, open: state(here, content), decision: nothing, effects: [.closeDeck],
                             back: [(.widgetTopKey, [.openDeck(scope: .all)])], after: state()))
        }
        // 8. A covered Deck first comes to the front; the next press closes it.
        for (entry, scope) in [(TEEntry.markClick, nil), (.widgetTopKey, nil), (.widgetTile("a"), a), (.widgetTile("b"), b)] as [(TEEntry, TEDeckScope?)] {
            rows.append(Case(row: .coveredDeck, entry: entry, open: state(covered, a), decision: decision(.deck, scope, .unmoved, front: true),
                             effects: [.raiseDeck(scope: scope)], back: [(entry, [.closeDeck])], after: state(here, scope ?? a)))
        }
        // The same with the Glance open on another display: the Glance goes, the Deck here comes to the front.
        rows.append(Case(row: .coveredDeck, entry: .markClick, open: state(glance: true, covered, a),
                         decision: decision(.deck, nil, .unmoved, front: true), effects: [.closeGlance, .raiseDeck(scope: nil)],
                         back: [(.markClick, [.closeDeck])], after: state(here, a)))
        // 9. The Deck stays open.
        for deck in [here, covered, other] {
            rows.append(Case(row: .clickElsewhere, entry: .glanceDismiss, open: state(deck), decision: nil, effects: []))
        }
        // 10. The pulled Glance becomes the Deck where it was let go.
        rows.append(Case(row: .pullGlanceDown, entry: .glanceTearOff, open: state(glance: true), decision: decision(.deck, nil, .whereReleased),
                         effects: [.expandGlance(scope: nil)], back: [(.markClick, [.closeDeck])], after: state(here)))
        // 11. The menu bar mark of this display: the Glance here, that Deck stays; pressed again only the Glance goes.
        rows.append(Case(row: .markWithDeckOnAnotherDisplay, entry: .markClick, open: state(other, a), decision: glance,
                         effects: [.showGlance(offersDeck: true)], back: [(.markClick, [.closeGlance]), (.glanceEscape, [.closeGlance])],
                         after: state(glance: true, other, a)))
        // 12. The Deck moves to its place on this display. Rule 2 makes the widget's mark one of these keys.
        for (entry, scope) in [(TEEntry.widgetTile("a"), a), (.widgetTile("b"), b), (.widgetTopKey, .all)] {
            rows.append(Case(row: .cellRowOrKeyWithDeckOnAnotherDisplay, entry: entry, open: state(other, a), decision: decision(.deck, scope, .deckPlace),
                             effects: [.moveDeck(scope: scope)], back: [(entry, [.closeDeck])], after: state(here, scope)))
        }
        for (entry, scope) in [(TEEntry.glanceToDeck, TEDeckScope.all), (.glanceOpenMember("b"), b)] {
            rows.append(Case(row: .cellRowOrKeyWithDeckOnAnotherDisplay, entry: entry, open: state(glance: true, other, a),
                             decision: decision(.deck, scope, .deckPlace), effects: [.closeGlance, .moveDeck(scope: scope)],
                             back: [(.markClick, [.closeDeck])], after: state(here, scope)))
        }
        // 13. Another app in full screen: the Glance as in row 5; a Deck left behind that app is a covered one (row 8).
        rows.append(Case(row: .fullScreenApp, entry: .markClick, open: state(), decision: glance, effects: [.showGlance(offersDeck: false)]))
        rows.append(Case(row: .fullScreenApp, entry: .markClick, open: state(covered), decision: decision(.deck, nil, .unmoved, front: true),
                         effects: [.raiseDeck(scope: nil)]))
        return rows
    }()

    func testEveryRowOfTheApprovedTable() {
        for row in Row.allCases { XCTAssertTrue(Self.table.contains { $0.row == row }, "no case for the row \(row)") }
        for (index, item) in Self.table.enumerated() {
            let name = "case \(index), row \(item.row): \(item.entry) with \(item.open)"
            XCTAssertEqual(TESurfaceRule.decide(item.entry, open: item.open), item.decision, name)
            XCTAssertEqual(TESurfaceRule.effects(item.entry, open: item.open), item.effects, name)
            for (entry, effects) in item.back {
                guard let after = item.after else { XCTFail("no state after " + name); continue }
                XCTAssertEqual(TESurfaceRule.effects(entry, open: after), effects, "back with \(entry) from " + name)
            }
        }
    }
    /// The entries the table leaves to its two rules: a menu, the shortcut and opening the app again only open.
    func testTheEntriesThatOnlyOpenNeverCloseTheDeck() {
        let state = Self.state
        XCTAssertEqual(TESurfaceRule.effects(.menuOpenDeck, open: state(false, .closed, .all)), [.openDeck(scope: nil)])
        XCTAssertEqual(TESurfaceRule.effects(.menuOpenDeck, open: state(true, .closed, .all)), [.expandGlance(scope: nil)])
        for covered in [false, true] {
            XCTAssertEqual(TESurfaceRule.effects(.menuOpenDeck, open: state(false, .here(covered: covered), .all)), [.raiseDeck(scope: nil)])
        }
        XCTAssertEqual(TESurfaceRule.effects(.menuOpenDeck, open: state(false, .onAnotherDisplay, .all)), [.moveDeck(scope: nil)])
        XCTAssertEqual(TESurfaceRule.effects(.menuOpenGlance, open: state(false, .closed, .all)), [.showGlance(offersDeck: false)])
        XCTAssertEqual(TESurfaceRule.effects(.deckOpenGlance, open: state(false, .here(covered: false), .all)),
                       [.closeDeck, .showGlance(offersDeck: false)])
        XCTAssertEqual(TESurfaceRule.effects(.deckOpenGlance, open: state(false, .closed, .all)), [])
        XCTAssertEqual(TESurfaceRule.effects(.menuOpenGlance, open: state(false, .onAnotherDisplay, .all)), [.showGlance(offersDeck: true)])
        for covered in [false, true] {
            XCTAssertEqual(TESurfaceRule.effects(.menuOpenGlance, open: state(false, .here(covered: covered), .all)), [], "the Deck never turns into the Glance")
        }
        XCTAssertEqual(TESurfaceRule.effects(.deckClose, open: state(true, .onAnotherDisplay, .all)), [.closeGlance, .closeDeck])
        XCTAssertEqual(TESurfaceRule.effects(.deckClose, open: state(true, .closed, .all)), [])
        XCTAssertEqual(TESurfaceRule.effects(.deckClose, open: state(false, .closed, .all)), [])
    }
    /// From #2386: which rule each entry reaches with the Deck closed, and that the display of the press reaches the open.
    func testP250EveryEntryReachesOneOfThePlacementRules() {
        for glance in [false, true] {
            let open = Self.state(glance: glance)
            let leave: [TEEntryEffect] = glance ? [.closeGlance] : []
            XCTAssertEqual(TESurfaceRule.effects(.widgetTile("a"), open: open), leave + [.openDeck(scope: Self.a)], "a widget entry is no growth")
            XCTAssertEqual(TESurfaceRule.effects(.widgetTopKey, open: open), leave + [.openDeck(scope: .all)])
            for entry in [TEEntry.widgetTile("a"), .widgetTopKey, .menuOpenDeck] {
                XCTAssertEqual(TESurfaceRule.decide(entry, open: open)?.place, .deckPlace, "\(entry)")
            }
        }
        for (entry, scope) in [(TEEntry.glanceToDeck, .all), (.glanceOpenMember("a"), Self.a), (.glanceTearOff, nil), (.menuOpenDeck, nil)] as [(TEEntry, TEDeckScope?)] {
            XCTAssertEqual(TESurfaceRule.effects(entry, open: Self.state(glance: true)), [.expandGlance(scope: scope)], "\(entry)")
        }
        for entry in [TEEntry.widgetTile("a"), .widgetTopKey, .menuOpenDeck] {
            let world = World(), router = coordinator(world)
            router.handle(entry, display: right)
            XCTAssertEqual(world.deckDisplay, right, "\(entry)")
        }
    }
    /// #2645: no card for the subscription an uncovered Deck already shows; a card for every other one, and for that one
    /// while another window covers the Deck.
    func testNoCardForTheSubscriptionTheDeckShows() {
        let here = TEOpenSurfaces.Deck.here(covered: false)
        XCTAssertNil(TESurfaceRule.decide(.pointAtCell("a"), open: Self.state(here, Self.a)))
        XCTAssertEqual(TESurfaceRule.decide(.pointAtCell("b"), open: Self.state(here, Self.a))?.surface, .card)
        XCTAssertEqual(TESurfaceRule.decide(.pointAtCell("a"), open: Self.state(.here(covered: true), Self.a))?.surface, .card)
        let world = World(), router = coordinator(world)
        XCTAssertTrue(router.opensCard("a"))
        router.handle(.widgetTile("a"), display: left)
        XCTAssertFalse(router.opensCard("a"))
        XCTAssertTrue(router.opensCard("b"))
    }
    /// #4054: an edition without the Deck answers a notification's page with Settings at Subscriptions.
    func testANoticeWithoutADeckOpensSubscriptionSettings() {
        for scope in [TEDeckScope.all, Self.a] {
            XCTAssertEqual(TESurfaceRule.effects(.noticeDeck(scope), open: TEOpenSurfaces(hasDeck: false)),
                           [.openSubscriptionSettings], "\(scope)")
        }
        XCTAssertEqual(TESurfaceRule.effects(.noticeDeck(.all), open: TEOpenSurfaces()), [.openDeck(scope: .all)])
        var opened: [String] = []
        var performers = TEEntryCoordinator.Performers()
        performers.openSubscriptionSettings = { opened.append("settings") }
        performers.openDeck = { _, _, _ in opened.append("deck") }
        let router = TEEntryCoordinator(deckAvailable: false, performers: performers, deckFacts: { .closed }, now: { 0 })
        router.handle(.noticeDeck(.all))
        XCTAssertEqual(opened, ["settings"])
    }
    private static let entries: [TEEntry] = [.pointAtCell("a"), .widgetTile("a"), .widgetTile("b"), .widgetTopKey, .markClick, .menuOpenDeck,
        .menuOpenGlance, .deckOpenGlance, .glanceToDeck, .glanceMore(7), .glanceOpenMember("a"), .glanceTearOff, .glanceDismiss, .glanceEscape, .deckClose]
    /// Over every entry in every state: the Glance never comes up where the Deck stands, and a Deck on another display is
    /// closed only by an entry that closes everything.
    func testNoEntryShowsTheGlanceBesideTheDeckOrClosesAFarDeck() {
        for entry in Self.entries { for glance in [false, true] { for content in [TEDeckScope.all, Self.a] {
            for deck in [TEOpenSurfaces.Deck.closed, .here(covered: false), .here(covered: true), .onAnotherDisplay] {
                let open = Self.state(glance: glance, deck, content), effects = TESurfaceRule.effects(entry, open: open)
                let name = "\(entry) with \(open)"
                if case .here = deck, effects.contains(.showGlance(offersDeck: false)) {
                    XCTAssertEqual(entry, .deckOpenGlance, name)
                    XCTAssertEqual(Array(effects.suffix(2)), [.closeDeck, .showGlance(offersDeck: false)], name)
                }
                if case .here = deck { XCTAssertFalse(effects.contains(.showGlance(offersDeck: true)), name) }
                if deck == .onAnotherDisplay, effects.contains(.closeDeck) { XCTAssertEqual(entry, .deckClose, name) }
                if deck == .closed { XCTAssertFalse(effects.contains(.closeDeck), name) }
                XCTAssertEqual(effects.isEmpty, TESurfaceRule.decide(entry, open: open).map { $0.surface == .card } ?? true, name)
            }
        } } }
    }

    // MARK: the coordinator

    /// A Deck the performers drive like the real one: open intent at once, visible to the user once it has settled.
    private final class World {
        var deckShowing = false, deckVisible = false, deckOverlapped = false, deckDisplay: CGRect?, deckContent = TEDeckScope.all
        var glanceDisplay: CGRect?
        var clock: UInt64 = 10_000
        var log: [String] = []
        var settles = true
        /// macrevb-1742-1: a close is running.
        var deckClosing = false
    }
    private static func name(_ scope: TEDeckScope?) -> String {
        switch scope {
        case nil: return "keep"
        case .all?: return "all"
        case .allFromGlance(let offset)?: return "all from \(offset)"
        case .subscription(let id)?: return id
        }
    }
    private func coordinator(_ world: World, glance: Bool = true, doubleClickMs: UInt64 = 0) -> TEEntryCoordinator {
        func opened(_ scope: TEDeckScope?, _ display: CGRect?) {
            world.deckShowing = true; world.deckVisible = world.settles; world.deckClosing = false; world.deckOverlapped = false
            world.deckDisplay = display ?? world.deckDisplay
            if let scope { world.deckContent = scope }
        }
        let name = Self.name
        var performers = TEEntryCoordinator.Performers()
        performers.showGlance = { offers, display in world.glanceDisplay = display; world.log.append("glance(\(offers))") }
        performers.closeGlance = { world.glanceDisplay = nil; world.log.append("closeGlance") }
        performers.expandGlance = { scope, display in world.glanceDisplay = nil; opened(scope, display); world.log.append("expand(\(name(scope)))") }
        performers.openDeck = { scope, _, display in opened(scope, display); world.log.append("open(\(name(scope)))") }
        performers.moveDeck = { scope, display in opened(scope, display); world.log.append("move(\(name(scope)))") }
        performers.raiseDeck = { scope in opened(scope, nil); world.deckVisible = true; world.log.append("raise(\(name(scope)))") }
        performers.selectInDeck = { scope in world.deckContent = scope; world.log.append("select(\(name(scope)))") }
        performers.closeDeck = { world.deckShowing = false; world.deckVisible = false; world.log.append("closeDeck") }
        return TEEntryCoordinator(glanceAvailable: glance, performers: performers, doubleClickMs: { doubleClickMs }, deckFacts: {
            .init(showing: world.deckShowing, visibleToUser: world.deckVisible, overlapped: world.deckOverlapped,
                  display: world.deckShowing ? world.deckDisplay : nil, closing: world.deckClosing, content: world.deckContent)
        }, now: { world.clock })
    }
    /// Never a Glance and a visible Deck on the same display.
    private func assertOneVisiblePerDisplay(_ world: World, _ entry: TEEntryCoordinator, file: StaticString = #filePath, line: UInt = #line) {
        guard entry.glanceOpen, world.deckShowing, world.deckVisible else { return }
        XCTAssertNotEqual(world.glanceDisplay, world.deckDisplay, "Glance and Deck both visible on one display", file: file, line: line)
    }

    func testTheSamePressOpensAndClosesOnOneDisplay() {
        for press in [TEEntry.markClick, .widgetTopKey, .widgetTile("a")] {
            let world = World(), entry = coordinator(world)
            for count in 1...6 {
                entry.handle(press, display: left)
                XCTAssertEqual(entry.glanceOpen || world.deckShowing, count % 2 == 1, "\(press) after \(count) presses")
                assertOneVisiblePerDisplay(world, entry)
            }
        }
    }
    func testACellClosesOnlyWhatItOpenedAndAnotherCellChangesTheContent() {
        let world = World(), entry = coordinator(world)
        entry.handle(.widgetTile("a"), display: left)
        entry.handle(.widgetTile("b"), display: left)
        entry.handle(.widgetTile("a"), display: left)
        entry.handle(.widgetTile("a"), display: left)
        XCTAssertEqual(world.log, ["open(a)", "select(b)", "select(a)", "closeDeck"])
        // The user chose another subscription inside the Deck: the cell brings its own back instead of closing.
        entry.handle(.widgetTile("a"), display: left)
        world.deckContent = .all
        XCTAssertEqual(entry.handle(.widgetTile("a"), display: left), [.selectInDeck(scope: Self.a)])
    }
    func testGlanceToDeckToNothingNeverBackToTheGlance() {
        let world = World(), entry = coordinator(world)
        entry.handle(.markClick, display: left)
        XCTAssertEqual(entry.handle(.glanceToDeck, display: left), [.expandGlance(scope: .all)])
        XCTAssertFalse(entry.glanceOpen)
        XCTAssertEqual(entry.handle(.markClick, display: left), [.closeDeck])
        XCTAssertFalse(entry.glanceOpen)
    }
    /// One window over a part of the Deck, or all of it (another Space, minimised): raised first, closed by the next press.
    func testACoveredDeckComesToTheFrontBeforeAPressClosesIt() {
        for fully in [false, true] { for press in [TEEntry.markClick, .widgetTopKey, .widgetTile("a")] {
            let world = World(); world.deckShowing = true; world.deckVisible = !fully; world.deckOverlapped = !fully
            world.deckDisplay = left; world.deckContent = Self.a
            let entry = coordinator(world)
            entry.handle(press, display: left)
            XCTAssertTrue(world.deckShowing, "\(press), fully \(fully)")
            XCTAssertEqual(entry.handle(press, display: left), [.closeDeck], "\(press), fully \(fully)")
        } }
    }
    func testTwoDisplaysTheMarkLooksHereAndEveryOtherPressBringsTheDeckHere() {
        for (press, scope) in [(TEEntry.widgetTile("b"), Self.b), (.widgetTopKey, .all)] {
            let world = World(); world.deckShowing = true; world.deckVisible = true; world.deckDisplay = right; world.deckContent = Self.a
            let entry = coordinator(world)
            XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(offersDeck: true)])
            assertOneVisiblePerDisplay(world, entry)
            XCTAssertEqual(entry.handle(.markClick, display: left), [.closeGlance])
            XCTAssertEqual(world.deckDisplay, right, "that Deck stays")
            XCTAssertEqual(entry.handle(press, display: left), [.moveDeck(scope: scope)])
            XCTAssertEqual(world.deckDisplay, left)
            XCTAssertEqual(entry.handle(press, display: left), [.closeDeck])
        }
        let world = World(); world.deckShowing = true; world.deckVisible = true; world.deckDisplay = right
        let entry = coordinator(world)
        entry.handle(.markClick, display: left)
        XCTAssertEqual(entry.handle(.glanceOpenMember("a"), display: left), [.closeGlance, .moveDeck(scope: Self.a)])
        assertOneVisiblePerDisplay(world, entry)
    }
    /// The Glance is open on one display and the Deck lies covered on the other: the mark there raises the Deck first.
    func testTheMarkRaisesACoveredDeckWhileTheGlanceIsOpenOnAnotherDisplay() {
        for fully in [false, true] {
            let world = World(); world.deckShowing = true; world.deckVisible = !fully; world.deckOverlapped = !fully
            world.deckDisplay = left
            let entry = coordinator(world)
            XCTAssertEqual(entry.handle(.markClick, display: right), [.showGlance(offersDeck: true)], "fully \(fully)")
            XCTAssertEqual(entry.handle(.markClick, display: left), [.closeGlance, .raiseDeck(scope: nil)], "fully \(fully)")
            XCTAssertTrue(world.deckShowing, "fully \(fully)")
            XCTAssertFalse(entry.glanceOpen)
            XCTAssertEqual(entry.handle(.markClick, display: left), [.closeDeck], "fully \(fully)")
        }
    }
    /// #2890: the display that shows the Glance is disconnected. Its place is on no display any more (nil), or on the Deck's
    /// once the arrangement has moved: the Glance goes, the Deck on the display that is left stays.
    func testLosingTheDisplayOfTheGlanceLeavesTheDeckOpen() {
        for remaining in [nil, left] as [CGRect?] {
            let name = remaining == nil ? "on no display" : "on the Deck's display"
            let world = World(); world.deckShowing = true; world.deckVisible = true; world.deckDisplay = left; world.deckContent = Self.a
            let entry = coordinator(world)
            XCTAssertEqual(entry.handle(.markClick, display: right), [.showGlance(offersDeck: true)], name)
            XCTAssertEqual(entry.handle(.glanceDismiss, display: remaining), [.closeGlance], name)
            XCTAssertFalse(entry.glanceOpen, name)
            XCTAssertTrue(world.deckShowing, name)
            XCTAssertEqual(world.deckDisplay, left, name)
            XCTAssertEqual(world.log, ["glance(true)", "closeGlance"], name)
            XCTAssertEqual(entry.handle(.markClick, display: left), [.closeDeck], "a press on the mark still closes the Deck")
        }
    }
    /// #2890: a dismissal is no press on an entry: it closes the Glance and nothing else, wherever the Deck is.
    func testDismissingTheGlanceClosesOnlyTheGlanceWhereverTheDeckIs() {
        for entry in [TEEntry.glanceDismiss, .glanceEscape] {
            for deck in [TEOpenSurfaces.Deck.closed, .here(covered: false), .here(covered: true), .onAnotherDisplay] {
                XCTAssertEqual(TESurfaceRule.effects(entry, open: Self.state(glance: true, deck, Self.a)), [.closeGlance], "\(entry) with \(deck)")
                XCTAssertEqual(TESurfaceRule.effects(entry, open: Self.state(deck, Self.a)), [], "\(entry) with \(deck) and no Glance")
            }
        }
        // The mark is a press on an entry: with an uncovered Deck on its display it still closes both (#2624).
        XCTAssertEqual(TESurfaceRule.effects(.markClick, open: Self.state(glance: true, .here(covered: false))), [.closeGlance, .closeDeck])
    }
    /// A keyboard entry names no display: the Deck counts as here and is never pulled over.
    func testAnUnknownDisplayCountsAsTheDecks() {
        let world = World(); world.deckShowing = true; world.deckVisible = true; world.deckDisplay = right
        let entry = coordinator(world)
        XCTAssertEqual(entry.handle(.menuOpenDeck), [.raiseDeck(scope: nil)])
        XCTAssertEqual(world.deckDisplay, right)
        XCTAssertEqual(entry.handle(.deckClose), [.closeDeck])
    }
    func testADoubleClickDoesNotOpenAndClose() {
        for press in [TEEntry.markClick, .widgetTopKey, .widgetTile("a")] {
            let world = World(), entry = coordinator(world, doubleClickMs: 300)
            entry.handle(press, display: left)
            world.clock += 299
            XCTAssertEqual(entry.handle(press, display: left), [], "\(press): the second half of a double click")
            XCTAssertTrue(entry.glanceOpen || world.deckShowing)
            world.clock += 1
            XCTAssertFalse(entry.handle(press, display: left).isEmpty, "\(press): a press of its own")
            XCTAssertFalse(entry.glanceOpen || world.deckShowing)
        }
        // Two cells in quick succession are two presses, and a double click on a covered Deck only raises it.
        let world = World(), entry = coordinator(world, doubleClickMs: 300)
        entry.handle(.widgetTile("a"), display: left); entry.handle(.widgetTile("b"), display: left)
        XCTAssertEqual(world.log, ["open(a)", "select(b)"])
        world.clock += 1000; world.deckOverlapped = true
        entry.handle(.widgetTopKey, display: left); entry.handle(.widgetTopKey, display: left)
        XCTAssertEqual(world.log.last, "raise(keep)")
        XCTAssertEqual(entry.handle(.widgetTopKey, display: right), [.moveDeck(scope: .all)])
    }
    /// The Deck of an open that has not reported itself visible yet is here and not covered.
    func testAPressDuringTheDecksOpeningActsOnTheOpenDeck() {
        let world = World(); world.settles = false
        let entry = coordinator(world)
        entry.handle(.widgetTile("a"), display: left)
        world.clock += 120
        XCTAssertEqual(entry.handle(.widgetTile("b"), display: left), [.selectInDeck(scope: Self.b)])
        XCTAssertEqual(entry.handle(.markClick, display: left), [.closeDeck])
        // A window that never reports visible stops counting as opening after the settle time.
        entry.handle(.widgetTile("a"), display: left)
        world.clock += TEEntryCoordinator.settleMs
        XCTAssertEqual(entry.handle(.markClick, display: left), [.raiseDeck(scope: nil)])
    }
    /// macrevb-1742-1: a Deck whose close still runs counts as closed: the next entry opens it on what it asks for.
    func testAPressDuringTheDecksCloseOpensAgain() {
        for (press, effect) in [(TEEntry.widgetTile("a"), TEEntryEffect.openDeck(scope: Self.a)), (.widgetTopKey, .openDeck(scope: .all)),
                                (.markClick, .showGlance(offersDeck: false))] {
            let world = World(); world.deckShowing = true; world.deckClosing = true; world.deckDisplay = left; world.deckContent = Self.a
            XCTAssertEqual(coordinator(world).handle(press, display: left), [effect])
        }
    }
    /// From #2386 (P2-50 rule 3): while the Deck's close still runs, Glance's keys and the menu grow the Deck from Glance.
    func testP250GlanceGrowsTheDeckWhileItsCloseStillRuns() {
        for (press, scope) in [(TEEntry.glanceToDeck, .all), (.glanceOpenMember("a"), Self.a), (.glanceTearOff, nil),
                               (.menuOpenDeck, nil)] as [(TEEntry, TEDeckScope?)] {
            let world = World(); world.deckShowing = true; world.deckDisplay = left; world.deckClosing = true
            let entry = coordinator(world)
            XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(offersDeck: false)], "\(press)")
            XCTAssertEqual(entry.handle(press, display: left), [.expandGlance(scope: scope)], "\(press)")
        }
    }
    func testD695MenuCloseClosesEverythingAndIsDisabledWithNothingOpen() {
        let world = World(); world.deckShowing = true; world.deckVisible = true; world.deckDisplay = right
        let entry = coordinator(world)
        entry.handle(.markClick, display: left)
        XCTAssertTrue(entry.canHandle(.deckClose))
        XCTAssertEqual(entry.handle(.deckClose, display: left), [.closeGlance, .closeDeck])
        XCTAssertFalse(entry.canHandle(.deckClose))
    }
    func testD695AnEntryRaisedByAPerformerRunsAfterTheCurrentOne() {
        let world = World(), entry = coordinator(world)
        var order: [String] = []
        // Closing Glance makes its host report the dismissal synchronously (a re-entrant entry).
        entry.performers.closeGlance = { order.append("closeGlance"); entry.handle(.glanceDismiss); order.append("closeGlance.end") }
        entry.performers.openDeck = { _, _, _ in order.append("openDeck") }
        entry.handle(.markClick, display: left)
        entry.handle(.widgetTopKey, display: left)
        XCTAssertEqual(order, ["closeGlance", "closeGlance.end", "openDeck"])
        XCTAssertFalse(entry.glanceOpen)
    }
    func testD695WithoutAGlanceSurfaceTheMarkClickIsConsumedAndDeckEntriesStillWork() {
        let world = World(), entry = coordinator(world, glance: false)
        var opened: [CGRect?] = []
        entry.performers.openDeck = { _, _, display in opened.append(display) }
        XCTAssertEqual(entry.handle(.markClick, display: left), [])
        XCTAssertFalse(entry.canHandle(.menuOpenGlance))
        XCTAssertEqual(entry.handle(.menuOpenDeck, display: left), [.openDeck(scope: nil)])
        XCTAssertEqual(opened, [left], "the menu's display reaches the open")
    }
    func testD695GlanceClosedByItselfIsForgotten() {
        let world = World(), entry = coordinator(world)
        entry.handle(.markClick, display: left)
        entry.glanceDidClose()
        XCTAssertEqual(entry.handle(.markClick, display: left), [.showGlance(offersDeck: false)])
    }
    /// Every entry from every reachable state keeps one TE surface per display, on two displays.
    func testD695InvariantHoldsForEveryEntryFromEveryState() {
        for first in Self.entries { for second in Self.entries { for third in Self.entries { for middle in [left, right] {
            let world = World(), entry = coordinator(world)
            for (step, display) in [(first, left), (second, middle), (third, left)] {
                entry.handle(step, display: display)
                assertOneVisiblePerDisplay(world, entry)
            }
        } } } }
    }

    // MARK: Sol review of #1704

    /// G1: a Deck that becomes visible without a press (a Space change) closes the Glance on its display.
    func testD695DeckVisibleOnAnotherDisplayLeavesGlanceOpen() {
        let world = World(); world.deckShowing = true; world.deckVisible = false; world.deckDisplay = right
        let entry = coordinator(world)
        entry.handle(.markClick, display: left)
        XCTAssertFalse(entry.deckBecameVisible(display: right))
        XCTAssertTrue(entry.glanceOpen)
        XCTAssertTrue(entry.deckBecameVisible(display: nil), "an unknown display counts as this one")
        XCTAssertFalse(entry.glanceOpen)
        XCTAssertEqual(world.log.last, "closeGlance")
    }
    /// #3188: the router says when the Deck follows, so that a closing Glance leaves the keyboard alone. It says it also
    /// when the Glance no longer counts as open (its movement may still run), and never for a close or for the Glance.
    func testTheRouterSaysThatTheDeckFollows() {
        let world = World(), entry = coordinator(world)
        entry.performers.surfaceFollows = { world.log.append("follows") }
        func log(_ press: TEEntry, _ display: CGRect) -> [String] {
            world.log = []
            entry.handle(press, display: display)
            return world.log
        }
        XCTAssertEqual(log(.markClick, left), ["glance(false)"])
        XCTAssertEqual(log(.markClick, left), ["closeGlance"], "the Glance alone")
        XCTAssertEqual(log(.widgetTile("a"), left), ["follows", "open(a)"], "while the Glance may still be on its way out")
        XCTAssertEqual(log(.widgetTile("b"), left), ["follows", "select(b)"])
        XCTAssertEqual(log(.menuOpenDeck, left), ["follows", "raise(keep)"])
        XCTAssertEqual(log(.widgetTile("b"), left), ["closeDeck"])
        XCTAssertEqual(log(.markClick, left), ["glance(false)"])
        XCTAssertEqual(log(.widgetTopKey, left), ["follows", "closeGlance", "open(all)"])
        XCTAssertEqual(log(.markClick, right), ["glance(true)"], "Deck to Glance")
        XCTAssertEqual(log(.glanceEscape, right), ["closeGlance"])
        XCTAssertEqual(log(.widgetTile("a"), right), ["follows", "move(a)"])
        XCTAssertEqual(log(.markClick, left), ["glance(true)"])
        XCTAssertEqual(log(.markClick, right), ["closeGlance", "closeDeck"], "both close: nothing follows")
        XCTAssertEqual(log(.markClick, left), ["glance(false)"])
        XCTAssertEqual(log(.glanceToDeck, left), ["follows", "expand(all)"])
        XCTAssertEqual(log(.deckClose, left), ["closeDeck"])
        XCTAssertEqual(log(.markClick, left), ["glance(false)"])
        world.log = []
        XCTAssertTrue(entry.deckBecameVisible(display: left), "a Deck that comes up by itself")
        XCTAssertEqual(world.log, ["follows", "closeGlance"])
    }
    func testGlanceRejectsEmptyClickAndReportedFramesInTheMenuBar() {
        let screen = StatusItemAnchor.Display(frame: left, visibleFrame: left)
        let real = CGRect(x: 1200, y: 958, width: 28, height: 24)
        func anchor(_ click: CGRect?, _ reported: CGRect) -> CGRect? {
            EngineDockMenuApplication.glanceMarkAnchor(click: click, reported: reported, display: left,
                                                       displays: [screen], menuHeight: 24)
        }
        for empty in [CGRect.zero, CGRect(x: 900, y: 970, width: 28, height: 0),
                      CGRect(x: 900, y: 958, width: 0, height: 24)] {
            XCTAssertNil(anchor(nil, empty))
            XCTAssertNil(anchor(empty, empty))
            XCTAssertEqual(anchor(empty, real), real)
            XCTAssertEqual(anchor(real, empty), real)
        }
    }

    /// G3: only the click that opens Glance anchors it; any other entry uses the mark where AppKit reports it now.
    func testD696GlanceAnchorsToTheRelocatedMarkOutsideTheClick() {
        let old = CGRect(x: 1200, y: 958, width: 28, height: 24), moved = CGRect(x: 1100, y: 958, width: 28, height: 24)
        let displays = [left, right].map { StatusItemAnchor.Display(frame: $0, visibleFrame: $0) }
        func anchor(_ click: CGRect?, _ reported: CGRect, _ display: CGRect?) -> CGRect? {
            EngineDockMenuApplication.glanceMarkAnchor(click: click, reported: reported, display: display,
                                                       displays: displays, menuHeight: 24)
        }
        XCTAssertEqual(anchor(nil, moved, left), moved)
        XCTAssertEqual(anchor(old, moved, left), old,
                       "during the click itself the pressed copy wins")
        XCTAssertNil(anchor(nil, moved, right))
        let parked = CGRect(x: 0, y: 0, width: 36, height: 0)
        XCTAssertNil(anchor(nil, parked, left))
        XCTAssertEqual(anchor(parked, moved, left), moved)
        XCTAssertNil(anchor(parked, .zero, left))
        XCTAssertNil(anchor(nil, CGRect(x: 0, y: 958, width: 36, height: 24), nil))
        XCTAssertNil(anchor(nil, CGRect(x: 1200, y: -40, width: 36, height: 24), nil))
    }
}
