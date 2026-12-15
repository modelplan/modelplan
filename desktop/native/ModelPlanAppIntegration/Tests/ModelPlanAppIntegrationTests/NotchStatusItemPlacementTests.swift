// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// Build 6 (owner 11-27, fourth report after #1038, #1196 and #1251). Invariant: the cockpit opens on the display the
/// user acted on; a status-item copy behind the notch is never visible and never anchors it. b8-owner-20 (11-30): the
/// display acted on is kept even when it hides the item; the cockpit never jumps to a display that shows it (D627, 12-08:
/// the acted display is the clicked icon's, else the widget's). Pure geometry with a
/// synthetic notch display (the housing between the auxiliary top areas) and an external display, one test per open
/// entry. Before build 6 the click-free anchor was `resolve(window:click: nil)`, which returns the notch-covered copy, so each
/// red-button / shortcut / restore case below opened just left of the notch on the built-in display.
final class NotchStatusItemPlacementTests: XCTestCase {
    typealias Display = StatusItemAnchor.Display
    /// A 1512 x 982 MacBook (37 pt menu bar) with the housing at x 656...856, and a 2560 x 1440 display on its right.
    private let laptop = Display(frame: CGRect(x: 0, y: 0, width: 1512, height: 982),
                                 visibleFrame: CGRect(x: 0, y: 70, width: 1512, height: 875), notchRightEdge: 856)
    private let external = Display(frame: CGRect(x: 1512, y: 0, width: 2560, height: 1440),
                                   visibleFrame: CGRect(x: 1512, y: 0, width: 2560, height: 1415))
    private var displays: [Display] { [laptop, external] }
    private let menuHeight: CGFloat = 24, width: CGFloat = 32
    /// The copy AppKit hands back on a full built-in menu bar: behind the notch (the owner's G3-22 numbers, scaled).
    private var hiddenCopy: CGRect { CGRect(x: 769, y: 945, width: width, height: 37) }
    private var laptopCopy: CGRect { CGRect(x: 1300, y: 945, width: width, height: 37) }
    private var externalCopy: CGRect { CGRect(x: 3860, y: 1415, width: width, height: 25) }
    /// The external copy projected from the notch-covered slot: same distance from the right edge.
    private var projectedExternal: CGRect { CGRect(x: 4072 - (1512 - hiddenCopy.maxX) - width, y: 1415, width: width, height: 25) }
    private let onLaptop = CGPoint(x: 400, y: 500), onExternal = CGPoint(x: 2500, y: 700)

    private func click(_ rect: CGRect) throws -> StatusItemAnchor {
        try XCTUnwrap(StatusItemAnchor.click(pointer: CGPoint(x: rect.midX, y: rect.midY), local: CGPoint(x: width / 2, y: 12),
                                             buttonBounds: CGRect(x: 0, y: 0, width: width, height: 24), flipped: false, displays: displays))
    }
    /// `drawn` is the button window's; `undrawn` lists other copies AppKit reports as not drawn (occluded).
    private func place(window: CGRect?, drawn: Bool = true, copies: [CGRect] = [], undrawn: [CGRect] = [],
                       click: StatusItemAnchor? = nil, at point: CGPoint? = nil, items: [CGRect] = [],
                       itemWidth: CGFloat? = nil, on arrangement: [Display]? = nil) -> StatusItemAnchor.Placement {
        let reported: [StatusItemAnchor.Known] = copies.map { StatusItemAnchor.Known($0) } + undrawn.map { StatusItemAnchor.Known($0, drawn: false) }
        return StatusItemAnchor.placement(window: window.map { StatusItemAnchor.Known($0, drawn: drawn) }, copies: reported,
                                   click: click, actedAt: point,
                                   itemWidth: itemWidth ?? width, displays: arrangement ?? displays, menuHeight: menuHeight,
                                   menuBarItems: { items })
    }

    func testACopyInTheNotchHousingOrLeftOfItIsNotVisible() {
        XCTAssertTrue(StatusItemAnchor.underNotch(hiddenCopy, on: laptop))
        XCTAssertTrue(StatusItemAnchor.underNotch(CGRect(x: 500, y: 945, width: width, height: 37), on: laptop), "squeezed left of the housing")
        XCTAssertFalse(StatusItemAnchor.underNotch(laptopCopy, on: laptop))
        XCTAssertFalse(StatusItemAnchor.underNotch(CGRect(x: 857, y: 945, width: width, height: 37), on: laptop), "right of the housing")
        XCTAssertFalse(StatusItemAnchor.underNotch(hiddenCopy, on: Display(frame: laptop.frame, visibleFrame: laptop.visibleFrame)), "no notch")
        // The click-free resolver alone (main's cockpitAnchor) accepts it: that was the bug.
        XCTAssertEqual(StatusItemAnchor.resolve(window: hiddenCopy, click: nil, itemWidth: width, displays: displays, menuHeight: menuHeight), hiddenCopy)
    }

    /// b8-owner-20, ENTRY red button (the owner's usual entry): the widget on the MacBook, the item hidden behind the
    /// notch there and shown on the external display. The cockpit opens on the MacBook, with no anchor (D378, right of
    /// the notch), never on the external display. On main (build 6's rule) it jumped to the external display.
    func testRedButtonOnTheNotchDisplayStaysThereWhenTheItemIsHidden() {
        XCTAssertEqual(place(window: hiddenCopy, at: onLaptop), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: hiddenCopy, copies: [externalCopy], at: onLaptop), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: externalCopy, copies: [hiddenCopy], at: onLaptop), .init(display: laptop, anchor: nil))
    }

    /// ENTRY red button where the widget's display shows the item: that display, under its own reported copy. A display
    /// AppKit lists no window for gets no anchor: a projected copy is never hung from.
    func testRedButtonOpensOnTheWidgetsDisplayUnderItsOwnCopyOnly() {
        XCTAssertEqual(place(window: laptopCopy, copies: [externalCopy], at: onLaptop), .init(display: laptop, anchor: laptopCopy))
        XCTAssertEqual(place(window: laptopCopy, copies: [externalCopy], at: onExternal), .init(display: external, anchor: externalCopy))
        XCTAssertEqual(place(window: laptopCopy, at: onExternal), .init(display: external, anchor: nil))
        XCTAssertEqual(place(window: externalCopy, at: onLaptop), .init(display: laptop, anchor: nil))
    }

    /// ENTRY shortcut, status menu item, reopen and auto-show: the caller passes the pointer at the open as `actedAt`.
    /// Without any point on a display: the first display, never the button window's (D627: that window follows the last
    /// active menu bar); never a guess elsewhere. (D627: the app passes the widget's centre, see StatusItemLaunchTests.)
    func testOpensWithoutAClickUseThePointersDisplay() {
        XCTAssertEqual(place(window: laptopCopy, copies: [externalCopy], at: onLaptop), .init(display: laptop, anchor: laptopCopy))
        XCTAssertEqual(place(window: hiddenCopy, copies: [externalCopy], at: onLaptop), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: laptopCopy, copies: [externalCopy], at: onExternal), .init(display: external, anchor: externalCopy))
        XCTAssertEqual(place(window: externalCopy, at: CGPoint(x: -5000, y: 0)), .init(display: laptop, anchor: nil), "point on no display: not the window's")
        XCTAssertEqual(place(window: nil, at: nil), .init(display: laptop, anchor: nil), "nothing known: the first display")
    }

    /// ENTRY status-item click: the display that holds the press, even when AppKit's window is the notch-covered copy.
    func testStatusClickOpensOnTheClickedDisplay() throws {
        let press = try click(externalCopy)
        XCTAssertEqual(place(window: hiddenCopy, click: press, at: nil), .init(display: external, anchor: press.rect))
        let onLaptop = try click(laptopCopy)
        XCTAssertEqual(place(window: externalCopy, click: onLaptop), .init(display: laptop, anchor: onLaptop.rect))
    }

    /// ENTRY restore / any entry with one notch display only: no visible copy, so no anchor (D378: right of the notch)
    /// on that display, never the hidden copy's rect.
    func testSingleNotchDisplayWithTheItemHiddenHasNoAnchor() {
        XCTAssertEqual(place(window: hiddenCopy, at: onLaptop, on: [laptop]), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: hiddenCopy, on: [laptop]), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: laptopCopy, at: onLaptop, on: [laptop]), .init(display: laptop, anchor: laptopCopy))
        XCTAssertEqual(place(window: CGRect(x: 0, y: -22, width: width, height: 44), on: [laptop]), .init(display: laptop, anchor: nil), "parked: no anchor")
    }

    /// statusItemHidden: a drawn window behind the notch is not visible; another display without a window of its own
    /// shows the item through its projected copy.
    @MainActor func testCopyVisibilitiesTreatTheNotchAsHidden() {
        func states(_ windows: [(CGRect, Bool)], _ arrangement: [Display]) -> [Bool] {
            StatusItemAnchor.copyVisibilities(windows: windows.map { (frame: $0.0, drawn: $0.1) }, itemWidth: width,
                                              displays: arrangement, menuHeight: menuHeight)
        }
        XCTAssertEqual(states([(hiddenCopy, true)], [laptop]), [false], "drawn, but behind the notch")
        XCTAssertEqual(states([(hiddenCopy, false)], [laptop]), [false])
        XCTAssertEqual(states([(laptopCopy, true)], [laptop]), [true])
        XCTAssertEqual(states([(hiddenCopy, true)], displays), [false, true], "the external display shows it")
        XCTAssertEqual(states([(hiddenCopy, false)], displays), [false, true], "occluded by the notch only")
        XCTAssertEqual(states([(hiddenCopy, true), (externalCopy, true)], displays), [false, true])
        XCTAssertEqual(states([(externalCopy, false)], displays), [false], "an occluded copy elsewhere says nothing about the others")
        XCTAssertNil(EngineDockMenuApplication.anyWindowVisible([]))
        XCTAssertEqual(EngineDockMenuApplication.anyWindowVisible(states([(hiddenCopy, true)], [laptop])), false)
    }

    /// macrevc-1283-1: AppKit reports both copies undrawn (the built-in one behind the notch, the external one occluded).
    /// No copy is visible, so there is no anchor and D378 runs on the display acted on; the external display's own
    /// window is never replaced by a projection.
    func testEveryCopyUndrawnFallsBackToD378OnTheActedOnDisplay() throws {
        for drawn in [false, true] {
            XCTAssertEqual(place(window: hiddenCopy, drawn: drawn, undrawn: [externalCopy], at: onLaptop), .init(display: laptop, anchor: nil), "drawn \(drawn)")
            XCTAssertEqual(place(window: hiddenCopy, drawn: drawn, undrawn: [externalCopy], at: onExternal), .init(display: external, anchor: nil))
            XCTAssertEqual(place(window: hiddenCopy, drawn: drawn, undrawn: [externalCopy]).anchor, nil, "shortcut")
        }
        // The button window itself occluded on the external display, nothing else known: no anchor.
        XCTAssertEqual(place(window: externalCopy, drawn: false, at: onExternal), .init(display: external, anchor: nil))
        XCTAssertEqual(place(window: externalCopy, drawn: false, at: onLaptop), .init(display: laptop, anchor: nil))
        // statusItemHidden sees the same: no visible copy.
        let states = StatusItemAnchor.copyVisibilities(windows: [(frame: hiddenCopy, drawn: true), (frame: externalCopy, drawn: false)],
                                                       itemWidth: width, displays: displays, menuHeight: menuHeight)
        XCTAssertFalse(states.contains(true))
    }

    /// macrevc-1283-2: the press was on the visible laptop copy, then a width change moved that copy behind the notch
    /// before the cockpit was placed, while the external display still shows the item. The clicked display is kept,
    /// with no anchor (D378), never the moved rect.
    func testAClickedCopyThatMovedBehindTheNotchIsNotAnAnchor() throws {
        let press = try click(laptopCopy)
        let wider = CGRect(x: hiddenCopy.minX - 40, y: 945, width: width + 40, height: 37)
        XCTAssertEqual(place(window: wider, copies: [externalCopy], click: press, itemWidth: width + 40), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: externalCopy, copies: [wider], click: press, itemWidth: width + 40), .init(display: laptop, anchor: nil),
                       "the moved copy is one of the other windows")
        XCTAssertEqual(place(window: hiddenCopy, copies: [externalCopy], click: press), .init(display: laptop, anchor: nil), "same width, moved")
        // The clicked copy's window occluded at the press position.
        XCTAssertEqual(place(window: laptopCopy, drawn: false, copies: [externalCopy], click: press), .init(display: laptop, anchor: nil))
        // Still visible after the width change: anchored as before.
        let grown = CGRect(x: laptopCopy.maxX - width - 40, y: 945, width: width + 40, height: 37)
        XCTAssertEqual(place(window: grown, copies: [externalCopy], click: press, itemWidth: width + 40), .init(display: laptop, anchor: grown))
        XCTAssertEqual(place(window: laptopCopy, copies: [externalCopy], click: press), .init(display: laptop, anchor: laptopCopy))
    }

    /// The press point comes from the window server (the event's own record, else the cursor at the click), never
    /// from a conversion through the event's window.
    func testPressPointComesFromTheWindowServer() {
        XCTAssertEqual(StatusItemAnchor.windowServerPoint(event: CGPoint(x: 3000, y: 1430), cursor: CGPoint(x: 10, y: 10)), CGPoint(x: 3000, y: 1430))
        XCTAssertEqual(StatusItemAnchor.windowServerPoint(event: nil, cursor: CGPoint(x: 10, y: 10)), CGPoint(x: 10, y: 10))
        XCTAssertEqual(StatusItemAnchor.windowServerPoint(event: CGPoint(x: CGFloat.nan, y: 0), cursor: CGPoint(x: 10, y: 10)), CGPoint(x: 10, y: 10))
        XCTAssertNil(StatusItemAnchor.windowServerPoint(event: nil, cursor: CGPoint(x: CGFloat.infinity, y: 0)))
    }

    // MARK: b8-owner-20 (owner 11-30): three displays with separate Spaces; the item fits on one menu bar only.

    /// The MacBook (notch), a large external display where every icon fits, and a second external display whose menu bar
    /// overflows (the system drops our item there; AppKit lists no window for it).
    private let big = Display(frame: CGRect(x: 1512, y: 0, width: 2560, height: 1440),
                              visibleFrame: CGRect(x: 1512, y: 0, width: 2560, height: 1415))
    private let crowded = Display(frame: CGRect(x: -1920, y: 0, width: 1920, height: 1080),
                                  visibleFrame: CGRect(x: -1920, y: 0, width: 1920, height: 1055))
    private var three: [Display] { [laptop, big, crowded] }
    private var bigCopy: CGRect { CGRect(x: 2600, y: 1415, width: width, height: 25) }
    private let onCrowded = CGPoint(x: -1000, y: 500), onBig = CGPoint(x: 2500, y: 700)

    /// The owner's screenshot: the red button on the overflowing display. Main projected the big display's copy (same
    /// distance from the right edge) onto it and hung the cockpit there, over the app menus. Now: that display, no
    /// anchor. This assertion fails on main.
    func testOwner20ThreeDisplaysIconHiddenOnTwoNeverHangsFromAProjection() {
        XCTAssertEqual(place(window: bigCopy, copies: [hiddenCopy], at: onCrowded, on: three), .init(display: crowded, anchor: nil))
        XCTAssertEqual(place(window: bigCopy, copies: [hiddenCopy], at: onLaptop, on: three), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: bigCopy, copies: [hiddenCopy], at: onBig, on: three), .init(display: big, anchor: bigCopy))
    }

    /// The shortcut with the pointer on the MacBook (its copy behind the notch): the MacBook, never the big display that
    /// shows the item (main's "display without a notch" preference picked it).
    func testOwner20HotkeyWithThePointerOnTheMacBook() {
        XCTAssertEqual(place(window: bigCopy, copies: [hiddenCopy], at: onLaptop, on: three), .init(display: laptop, anchor: nil))
        XCTAssertEqual(place(window: bigCopy, copies: [laptopCopy], at: onLaptop, on: three), .init(display: laptop, anchor: laptopCopy),
                       "the MacBook shows it: hang from its own copy")
    }

    /// A click on the crowded display's menu bar while the item was shown there; AppKit's window is the big display's
    /// copy. The cockpit hangs from the pressed copy on the clicked display.
    func testOwner20MenuBarClickedOnTheSecondaryDisplay() throws {
        let shown = CGRect(x: -400, y: 1055, width: width, height: 25)
        let press = try XCTUnwrap(StatusItemAnchor.click(pointer: CGPoint(x: shown.midX, y: shown.midY), local: CGPoint(x: width / 2, y: 12),
            buttonBounds: CGRect(x: 0, y: 0, width: width, height: 24), flipped: false, displays: three))
        XCTAssertEqual(place(window: bigCopy, click: press, at: press.point, on: three), .init(display: crowded, anchor: press.rect))
    }

    /// Displays rearranged while the cockpit is open: the click is stale, so the relayout follows the point the open
    /// acted at (the caller keeps it while it is on a display) and never another display's copy.
    func testOwner20DisplayRearrangedWhileOpen() throws {
        let press = try click(laptopCopy)
        let moved = Display(frame: CGRect(x: -2560, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: -2560, y: 0, width: 2560, height: 1415))
        let movedCopy = CGRect(x: -500, y: 1415, width: width, height: 25)
        XCTAssertEqual(place(window: movedCopy, click: press, at: press.point, on: [laptop, moved]), .init(display: laptop, anchor: nil),
                       "the laptop's copy is not reported yet after the change")
        XCTAssertEqual(place(window: movedCopy, copies: [laptopCopy], click: press, at: press.point, on: [laptop, moved]),
                       .init(display: laptop, anchor: laptopCopy))
    }

    /// The status item's frame arrives late (parked at x 0 or below the screen at the first layout, then placed): the
    /// display never changes, only the anchor appears on it.
    func testOwner20LateStatusItemFrameKeepsTheDisplay() {
        let parked = CGRect(x: 1512, y: -22, width: width, height: 44)
        XCTAssertEqual(place(window: parked, at: onExternal), .init(display: external, anchor: nil))
        XCTAssertEqual(place(window: CGRect(x: 1512, y: 1415, width: width, height: 25), at: onExternal), .init(display: external, anchor: nil),
                       "parked at the left edge of the menu bar")
        XCTAssertEqual(place(window: externalCopy, at: onExternal), .init(display: external, anchor: externalCopy))
    }

    /// A frame saved on a display that is gone is not replayed (detached), and the attached cockpit never reads a saved
    /// frame: it follows the placement's display.
    func testOwner20FrameSavedOnAnotherDisplayIsNotRestoredAttached() {
        let screens = [laptop, external].map { CockpitScreen(frame: $0.frame, visibleFrame: $0.visibleFrame, notchRightEdge: $0.notchRightEdge) }
        XCTAssertNil(CockpitScreenSelection.replayFrame(origin: CGPoint(x: -1500, y: 200), size: CGSize(width: 600, height: 800), screens: screens),
                     "saved on the crowded display, now unplugged")
        let placed = place(window: externalCopy, copies: [hiddenCopy], at: onLaptop)
        XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: placed.display?.frame, anchor: placed.anchor, screens: screens)?.frame, laptop.frame)
    }

    // MARK: owner 11-30 correction: D378 per display. Visible icon > notch edge > left of the leftmost status item.

    /// Other apps' status items on the crowded display's full menu bar (ours, the newest, was squeezed out at the left).
    private var crowdedItems: [CGRect] { [CGRect(x: -1100, y: 1055, width: 40, height: 25), CGRect(x: -1060, y: 1055, width: 30, height: 25),
                                          CGRect(x: -200, y: 1055, width: 60, height: 25)] }

    /// A display without a notch whose menu bar squeezed the item out: the cockpit drops just left of the leftmost
    /// visible status item there, on that display. Main hung it from a projection over the app menus.
    func testOwner20SqueezedOnADisplayWithoutANotchDropsLeftOfTheLeftmostItem() {
        let slot = CGRect(x: -1100 - width, y: 1055, width: width, height: 25)
        XCTAssertEqual(place(window: bigCopy, copies: [hiddenCopy], at: onCrowded, items: crowdedItems, on: three), .init(display: crowded, anchor: slot))
        XCTAssertEqual(place(window: bigCopy, copies: [hiddenCopy], at: onCrowded, items: crowdedItems + [bigCopy.offsetBy(dx: -300, dy: 0)], on: three),
                       .init(display: crowded, anchor: slot), "items on other displays do not count")
        XCTAssertEqual(place(window: bigCopy, at: onCrowded, items: [], on: three), .init(display: crowded, anchor: nil), "no item known: D378 nominal spot")
    }

    /// A display with a notch hiding the item: no anchor (D378 drops from the notch's right edge), whatever other items
    /// sit right of the notch; never the squeezed slot and never another display.
    func testOwner20NotchDisplayDropsFromTheNotchEvenWithItemsKnown() {
        let laptopItems = [CGRect(x: 900, y: 945, width: 30, height: 37), CGRect(x: 1400, y: 945, width: 30, height: 37)]
        XCTAssertEqual(place(window: bigCopy, copies: [hiddenCopy], at: onLaptop, items: laptopItems, on: three), .init(display: laptop, anchor: nil))
    }

    /// D378 geometry on the built-in display: the edge anchor starts at the notch's right edge and spans the taller
    /// menu bar (982 - 945 = 37 pt), directly under which the cockpit hangs; on that display, not another.
    func testOwner20NotchAnchorGeometry() {
        let screen = CockpitScreen(frame: laptop.frame, visibleFrame: laptop.visibleFrame, notchRightEdge: laptop.notchRightEdge)
        let edge = CockpitShellLayout.menuBarEdgeAnchor(screen: screen)
        XCTAssertEqual(edge.minX, 856); XCTAssertEqual(edge.minY, 945); XCTAssertEqual(edge.height, 37)
        XCTAssertTrue(laptop.frame.contains(CGPoint(x: edge.midX, y: edge.midY)))
        let other = CockpitScreen(frame: external.frame, visibleFrame: external.visibleFrame)
        XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: laptop.frame, anchor: nil, screens: [other, screen]), screen)
    }

    // MARK: review round 1 (macrev2-1362-1/-3)

    /// macrev2-1362-1: two connected displays swap places. The acted-on display is followed by its identity: its recorded
    /// point now lies on the other display, so the acted point becomes the same display's centre; a stale click whose
    /// rect now lies on the other display is not honoured. A display that is gone gives the pointer's display.
    func testOwner20SwappedDisplaysKeepTheActedDisplayByIdentity() throws {
        let a = Display(frame: CGRect(x: 0, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: 0, y: 0, width: 1920, height: 1055), id: 1)
        let b = Display(frame: CGRect(x: 1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: 1920, y: 0, width: 1920, height: 1055), id: 2)
        let acted = StatusItemAnchor.Acted.at(CGPoint(x: 1700, y: 1067), displays: [a, b])
        XCTAssertEqual(acted.display, 1)
        let a2 = Display(frame: b.frame, visibleFrame: b.visibleFrame, id: 1), b2 = Display(frame: a.frame, visibleFrame: a.visibleFrame, id: 2)
        let point = StatusItemAnchor.actedPoint(acted, displays: [b2, a2], pointer: CGPoint(x: 100, y: 100))
        XCTAssertEqual(point, CGPoint(x: a2.frame.midX, y: a2.frame.midY))
        let aCopy = CGRect(x: 1700, y: 1055, width: width, height: 25)
        let press = try XCTUnwrap(StatusItemAnchor.click(pointer: CGPoint(x: aCopy.midX, y: aCopy.midY), local: CGPoint(x: width / 2, y: 12),
            buttonBounds: CGRect(x: 0, y: 0, width: width, height: 24), flipped: false, displays: [b2, a2]))
        XCTAssertEqual(place(window: aCopy, click: press, at: point, on: [b2, a2]), .init(display: a2, anchor: nil), "the old rect is on B now: not honoured")
        XCTAssertEqual(StatusItemAnchor.actedPoint(acted, displays: [b2], pointer: CGPoint(x: 100, y: 100)), CGPoint(x: 100, y: 100), "A unplugged")
        XCTAssertEqual(StatusItemAnchor.actedPoint(nil, displays: [a, b], pointer: CGPoint(x: 5, y: 5)), CGPoint(x: 5, y: 5))
    }

    /// macrev2-1362-3: a click opened the cockpit from a visible copy on a display without a notch; the menu bar then
    /// overflowed and the copy went undrawn. The cockpit drops just left of the leftmost visible status item there
    /// (D513), not the nominal spot; on a notch display it stays the notch edge (nil anchor), and with no item known nil.
    func testOwner20ClickedCopyGoneUndrawnUsesTheLeftmostItemSlot() throws {
        let shown = CGRect(x: -400, y: 1055, width: width, height: 25)
        let press = try XCTUnwrap(StatusItemAnchor.click(pointer: CGPoint(x: shown.midX, y: shown.midY), local: CGPoint(x: width / 2, y: 12),
            buttonBounds: CGRect(x: 0, y: 0, width: width, height: 24), flipped: false, displays: three))
        let slot = CGRect(x: -1100 - width, y: 1055, width: width, height: 25)
        XCTAssertEqual(place(window: shown, drawn: false, click: press, at: press.point, items: crowdedItems, on: three), .init(display: crowded, anchor: slot))
        XCTAssertEqual(place(window: shown, drawn: false, click: press, at: press.point, on: three), .init(display: crowded, anchor: nil))
        let laptopPress = try click(laptopCopy)
        XCTAssertEqual(place(window: hiddenCopy, copies: [externalCopy], click: laptopPress, at: laptopPress.point,
                             items: [CGRect(x: 1400, y: 945, width: 30, height: 37)]), .init(display: laptop, anchor: nil), "notch: D378")
    }

    /// macrev2-1362-1 round 2: the main display changes so that the recorded point (inside A before) lies exactly on
    /// the edge A now shares with B, which is listed first. The identity still decides: A's centre, so A.
    func testOwner20SharedEdgeAfterAMainDisplayChangeKeepsTheRecordedDisplay() {
        let a = Display(frame: CGRect(x: 0, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: 0, y: 0, width: 2560, height: 1415), id: 1)
        let b = Display(frame: CGRect(x: -1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: -1920, y: 0, width: 1920, height: 1055), id: 2)
        let acted = StatusItemAnchor.Acted.at(CGPoint(x: 1920, y: 700), displays: [a, b])
        XCTAssertEqual(acted.display, 1)
        let b2 = Display(frame: CGRect(x: 0, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: 0, y: 0, width: 1920, height: 1055), id: 2)
        let a2 = Display(frame: CGRect(x: 1920, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: 1920, y: 0, width: 2560, height: 1415), id: 1)
        let point = StatusItemAnchor.actedPoint(acted, displays: [b2, a2], pointer: CGPoint(x: 10, y: 10))
        XCTAssertEqual(point, CGPoint(x: a2.frame.midX, y: a2.frame.midY))
        XCTAssertEqual(place(window: nil, at: point, on: [b2, a2]).display, a2)
        // Still inside A and nowhere else: the recorded point itself.
        XCTAssertEqual(StatusItemAnchor.actedPoint(StatusItemAnchor.Acted(display: 1, point: CGPoint(x: 3000, y: 700)), displays: [b2, a2], pointer: .zero),
                       CGPoint(x: 3000, y: 700))
    }

    // MARK: D518 (owner 11-30, b8-owner-24) sightings: the icon remembered on a display (D627: only on the trigger's display).

    private func seen(_ copies: [StatusItemAnchor.Known], on arrangement: [Display]? = nil) -> StatusItemAnchor.Sightings {
        var sightings = StatusItemAnchor.Sightings()
        for copy in copies { sightings.observe(copy, displays: arrangement ?? three, menuHeight: menuHeight) }
        return sightings
    }
    /// Scenarios 6 and 7: a full-screen app (no menu bar there) or an auto-hidden menu bar reports the copy undrawn:
    /// that display does not show it, and an earlier sighting there is removed. Drawn again -> shown again.
    func testD518UndrawnReportRemovesTheSighting() {
        var sightings = seen([.init(bigCopy)])
        XCTAssertEqual(sightings.rect(on: big, menuHeight: menuHeight), bigCopy)
        sightings.observe(.init(bigCopy, drawn: false), displays: three, menuHeight: menuHeight)
        XCTAssertNil(sightings.rect(on: big, menuHeight: menuHeight))
        sightings.observe(.init(bigCopy), displays: three, menuHeight: menuHeight)
        XCTAssertEqual(sightings.rect(on: big, menuHeight: menuHeight), bigCopy)
    }

    /// Scenario 8 (owner probe, macOS 26.6): separate Spaces off, yet every display has a menu bar while its
    /// visibleFrame does not subtract it. A drawn copy at the top of such a display is still a sighting there.
    func testD518MenuBarNotSubtractedFromVisibleFrameStillCounts() {
        let portrait = Display(frame: CGRect(x: 1470, y: 158, width: 1440, height: 2560), visibleFrame: CGRect(x: 1470, y: 158, width: 1440, height: 2560), id: 2)
        let builtIn = Display(frame: CGRect(x: 0, y: 0, width: 1470, height: 956), visibleFrame: CGRect(x: 0, y: 56, width: 1470, height: 867),
                              notchRightEdge: 835, id: 1)
        let copy = CGRect(x: 2600, y: 2694, width: 22, height: 24)
        var sightings = StatusItemAnchor.Sightings()
        sightings.observe(.init(copy), displays: [builtIn, portrait], menuHeight: 24)
        XCTAssertEqual(sightings.rect(on: portrait, menuHeight: 24), copy)
    }

    /// Sightings expire on a display change; a sighting from another arrangement (the display's frame moved) never counts.
    func testD518SightingsExpireWithTheArrangement() {
        var sightings = seen([.init(bigCopy)])
        sightings.expire()
        XCTAssertTrue(sightings.rects.isEmpty)
        let a = Display(frame: CGRect(x: 0, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: 0, y: 0, width: 1920, height: 1055), id: 7)
        sightings.observe(.init(CGRect(x: 1500, y: 1055, width: width, height: 25)), displays: [a], menuHeight: menuHeight)
        let moved = Display(frame: CGRect(x: 0, y: 200, width: 1920, height: 1080), visibleFrame: CGRect(x: 0, y: 200, width: 1920, height: 1055), id: 7)
        XCTAssertNil(sightings.rect(on: moved, menuHeight: menuHeight))
    }

    /// Scenario 9 (pure part): while open the target is fixed; a copy that goes undrawn there changes the anchor only.
    /// Scenario 11: mirrored displays count once. Scenario 12: the chosen display is the one the layout fits to.
    func testD518OpenTargetMirroringAndLayoutDisplay() {
        let sightings = seen([.init(bigCopy)])
        let atBig = CGPoint(x: big.frame.midX, y: big.frame.midY)
        XCTAssertEqual(StatusItemAnchor.placement(window: .init(bigCopy, drawn: false), click: nil, actedAt: atBig, itemWidth: width,
            displays: three, menuHeight: menuHeight, sightings: StatusItemAnchor.Sightings()).display, big, "stays on big, anchor falls back")
        XCTAssertEqual(StatusItemAnchor.placement(window: .init(bigCopy), click: nil, actedAt: atBig, itemWidth: width,
            displays: three, menuHeight: menuHeight, sightings: sightings), .init(display: big, anchor: bigCopy))
        let mirror = Display(frame: big.frame, visibleFrame: big.visibleFrame, id: 9)
        XCTAssertEqual(Display.unique([laptop, big, mirror, crowded]), [laptop, big, crowded])
        let screens = three.map { CockpitScreen(frame: $0.frame, visibleFrame: $0.visibleFrame, notchRightEdge: $0.notchRightEdge) }
        XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: big.frame, anchor: bigCopy, screens: screens)?.visibleFrame, big.visibleFrame,
                       "the fit (D500 size) is computed for the display flown to")
    }

    /// Owner probe v2 (macOS 26.6, separate Spaces off, three displays; window-server bounds converted to AppKit's
    /// bottom-left space with the built-in's top at 956): Control Center hosts our item once per menu bar. Our copy is
    /// found on each display by its distance from that menu bar's right edge; the built-in's copy is listed off screen
    /// (behind the notch). The two externals become live sightings, the built-in does not; D627: the red button on the
    /// built-in stays on the built-in (from the notch edge), never flies to an external that shows the icon.
    func testD518HostedCopiesFromProbeV2() {
        let builtIn = Display(frame: CGRect(x: 0, y: 0, width: 1470, height: 956), visibleFrame: CGRect(x: 0, y: 56, width: 1470, height: 867),
                              notchRightEdge: 840, id: 1)
        let portrait = Display(frame: CGRect(x: 1470, y: 158, width: 1440, height: 2560), visibleFrame: CGRect(x: 1470, y: 158, width: 1440, height: 2560), id: 2)
        let mate = Display(frame: CGRect(x: -1090, y: 956, width: 2560, height: 1707), visibleFrame: CGRect(x: -1090, y: 956, width: 2560, height: 1707), id: 3)
        let arrangement = [builtIn, portrait, mate]
        let own = CGRect(x: 472, y: 2633, width: 34, height: 30)
        let items: [StatusItemAnchor.HostedItem] = [
            .init(rect: own, onscreen: true),
            .init(rect: CGRect(x: 474, y: 923, width: 34, height: 33), onscreen: false),
            .init(rect: CGRect(x: 1912, y: 2688, width: 34, height: 30), onscreen: true),
            .init(rect: CGRect(x: 506, y: 2633, width: 64, height: 30), onscreen: true),
            .init(rect: CGRect(x: 1079, y: 2633, width: 34, height: 30), onscreen: true),
            .init(rect: CGRect(x: 1946, y: 2688, width: 64, height: 30), onscreen: true),
            .init(rect: CGRect(x: 1115, y: 923, width: 44, height: 33), onscreen: true),
        ]
        let copies = StatusItemAnchor.hostedCopies(of: own, items: items, displays: arrangement, menuHeight: 24)
        XCTAssertEqual(copies, [.init(CGRect(x: 474, y: 923, width: 34, height: 33), drawn: false),
                                .init(CGRect(x: 1912, y: 2688, width: 34, height: 30)), .init(own)])
        var sightings = StatusItemAnchor.Sightings()
        for copy in copies { sightings.observe(copy, displays: arrangement, menuHeight: 24) }
        XCTAssertNil(sightings.rect(on: builtIn, menuHeight: 24))
        XCTAssertEqual(sightings.rect(on: portrait, menuHeight: 24), CGRect(x: 1912, y: 2688, width: 34, height: 30))
        XCTAssertEqual(StatusItemAnchor.placement(window: .init(own), copies: copies, click: nil, actedAt: CGPoint(x: 400, y: 500), itemWidth: 34,
                                                  displays: arrangement, menuHeight: 24, sightings: sightings), .init(display: builtIn, anchor: nil))
        XCTAssertEqual(StatusItemAnchor.placement(window: .init(own), copies: copies, click: nil, actedAt: CGPoint(x: 2000, y: 1000), itemWidth: 34,
                                                  displays: arrangement, menuHeight: 24, sightings: sightings),
                       .init(display: portrait, anchor: CGRect(x: 1912, y: 2688, width: 34, height: 30)))
        XCTAssertTrue(StatusItemAnchor.hostedCopies(of: CGRect(x: 0, y: -50, width: 34, height: 30), items: items, displays: arrangement, menuHeight: 24).isEmpty,
                      "an own rect outside every menu bar identifies nothing")
    }

    /// macrev2-1362-5: only status-host windows (Control Center, or ModelPlan itself) can be our copy. A foreign
    /// status-layer panel at the same inset and width on another display creates no copy, so no sighting and no choice.
    func testD518ForeignStatusLayerWindowIsNeverOurCopy() {
        let builtIn = Display(frame: CGRect(x: 0, y: 0, width: 1470, height: 956), visibleFrame: CGRect(x: 0, y: 56, width: 1470, height: 867),
                              notchRightEdge: 840, id: 1)
        let portrait = Display(frame: CGRect(x: 1470, y: 158, width: 1440, height: 2560), visibleFrame: CGRect(x: 1470, y: 158, width: 1440, height: 2560), id: 2)
        let mate = Display(frame: CGRect(x: -1090, y: 956, width: 2560, height: 1707), visibleFrame: CGRect(x: -1090, y: 956, width: 2560, height: 1707), id: 3)
        let arrangement = [builtIn, portrait, mate]
        let own = CGRect(x: 474, y: 923, width: 34, height: 33)
        let items: [StatusItemAnchor.HostedItem] = [
            .init(rect: own, onscreen: false),
            .init(rect: CGRect(x: 1912, y: 2688, width: 34, height: 30), onscreen: true, host: false),
        ]
        let copies = StatusItemAnchor.hostedCopies(of: own, items: items, displays: arrangement, menuHeight: 24)
        XCTAssertEqual(copies, [.init(own, drawn: false)], "the foreign panel on the portrait display is not ours")
        var sightings = StatusItemAnchor.Sightings()
        for copy in copies { sightings.observe(copy, displays: arrangement, menuHeight: 24) }
        XCTAssertTrue(sightings.rects.isEmpty)
        XCTAssertEqual(StatusItemAnchor.placement(window: .init(own, drawn: false), click: nil, actedAt: CGPoint(x: 400, y: 500), itemWidth: 34,
                                                  displays: arrangement, menuHeight: 24, sightings: sightings).display, builtIn, "D513 on the acted display")
    }

    /// macrev2-1362-4 (pure part): an undrawn but placed AppKit reference still identifies the hosted copies, and a
    /// drawn report beats an undrawn one for the same display in placement.
    func testD518UndrawnReferenceStillFindsHostedCopies() {
        let builtIn = Display(frame: CGRect(x: 0, y: 0, width: 1470, height: 956), visibleFrame: CGRect(x: 0, y: 56, width: 1470, height: 867),
                              notchRightEdge: 840, id: 1)
        let mate = Display(frame: CGRect(x: -1090, y: 956, width: 2560, height: 1707), visibleFrame: CGRect(x: -1090, y: 956, width: 2560, height: 1707), id: 3)
        let own = CGRect(x: 474, y: 923, width: 34, height: 33)
        let mateCopy = CGRect(x: 472, y: 2633, width: 34, height: 30)
        let copies = StatusItemAnchor.hostedCopies(of: own, items: [.init(rect: own, onscreen: false), .init(rect: mateCopy, onscreen: true)],
                                                   displays: [builtIn, mate], menuHeight: 24)
        XCTAssertEqual(copies, [.init(own, drawn: false), .init(mateCopy)])
        XCTAssertEqual(StatusItemAnchor.placement(window: .init(mateCopy, drawn: false), copies: [.init(mateCopy)], click: nil,
            actedAt: CGPoint(x: 0, y: 1500), itemWidth: 34, displays: [builtIn, mate], menuHeight: 24), .init(display: mate, anchor: mateCopy))
    }

    // MARK: D627 (owner 12-08, supersedes G3-128 and D518's choice): the display depends only on the trigger.

    /// D627 matrix (pure part): two displays x the MacBook's icon visible / behind the notch x the last active display
    /// (AppKit's one button window on the MacBook or the external, and a sighting it left there) x the trigger: the
    /// widget's red button or any other open (shortcut, auto open, reopen, put back: the app passes the widget's display
    /// as `actedAt`) with the widget on either display, and a click on the icon on either display. The display is always
    /// the trigger's; the anchor is that display's own copy, else the notch edge (nil). The last active display never
    /// changes the result.
    func testD627PlacementDependsOnlyOnTheTrigger() throws {
        for iconOnLaptop in [true, false] {
            let laptopReport = iconOnLaptop ? laptopCopy : hiddenCopy
            for lastActiveExternal in [false, true] {
                let window = lastActiveExternal ? externalCopy : laptopReport
                let others = [lastActiveExternal ? laptopReport : externalCopy]
                var sightings = StatusItemAnchor.Sightings()
                sightings.observe(.init(window), displays: displays, menuHeight: menuHeight)
                let context = "MacBook icon \(iconOnLaptop ? "visible" : "behind the notch"), last active \(lastActiveExternal ? "external" : "MacBook")"
                func placed(click: StatusItemAnchor?, at point: CGPoint) -> StatusItemAnchor.Placement {
                    StatusItemAnchor.placement(window: .init(window), copies: others.map { StatusItemAnchor.Known($0) }, click: click, actedAt: point,
                                               itemWidth: width, displays: displays, menuHeight: menuHeight, sightings: sightings)
                }
                XCTAssertEqual(placed(click: nil, at: onLaptop), .init(display: laptop, anchor: iconOnLaptop ? laptopCopy : nil),
                               "widget on the MacBook: \(context)")
                XCTAssertEqual(placed(click: nil, at: onExternal), .init(display: external, anchor: externalCopy), "widget on the external: \(context)")
                let externalClick = try click(externalCopy)
                let fromExternal = placed(click: externalClick, at: externalClick.point)
                XCTAssertEqual(fromExternal.display, external, "click on the external icon: \(context)")
                XCTAssertEqual(fromExternal.anchor?.midX ?? 0, externalCopy.midX, accuracy: 0.5, "under the clicked icon: \(context)")
                guard iconOnLaptop else { continue } // a copy behind the notch cannot be clicked
                let laptopClick = try click(laptopCopy)
                let fromLaptop = placed(click: laptopClick, at: laptopClick.point)
                XCTAssertEqual(fromLaptop.display, laptop, "click on the MacBook icon: \(context)")
                XCTAssertEqual(fromLaptop.anchor?.midX ?? 0, laptopCopy.midX, accuracy: 0.5, "under the clicked icon: \(context)")
            }
        }
    }

    /// D627: the controller follows the app's target, never an icon on another display, the main (key) display or the
    /// display at the global origin. Without a target (no app) the icon's display; with neither, the first listed.
    func testD627AttachedScreenIsTheTarget() {
        let screens = displays.map { CockpitScreen(frame: $0.frame, visibleFrame: $0.visibleFrame, notchRightEdge: $0.notchRightEdge) }
        for order in [screens, Array(screens.reversed())] {
            XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: laptop.frame, anchor: externalCopy, screens: order)?.frame, laptop.frame,
                           "the widget's MacBook, though the icon was last laid out on the external")
            XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: external.frame, anchor: laptopCopy, screens: order)?.frame, external.frame)
            XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: external.frame, anchor: nil, screens: order)?.frame, external.frame,
                           "hidden icon: still the target, not the origin's display")
            XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: nil, anchor: externalCopy, screens: order)?.frame, external.frame)
        }
    }
}
