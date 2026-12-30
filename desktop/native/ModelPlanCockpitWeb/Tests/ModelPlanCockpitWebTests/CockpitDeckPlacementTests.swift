// SPDX-License-Identifier: MIT
import CoreGraphics
import XCTest

@testable import ModelPlanCockpitWeb

/// P2-50: where the full panel opens, replayed through the one pure decision (`CockpitDeckPlacement.resolve`) over
/// several displays, an unplugged display, an off-screen record, each entry and the Glance case.
final class CockpitDeckPlacementTests: XCTestCase {
  /// A: the built-in display with the menu bar and the mark. B: a larger display to its right. C: a portrait one to the left.
  private let a = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 949))
  private let b = CockpitScreen(frame: CGRect(x: 1512, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: 1512, y: 0, width: 2560, height: 1415))
  private let c = CockpitScreen(frame: CGRect(x: -1080, y: 0, width: 1080, height: 1920), visibleFrame: CGRect(x: -1080, y: 0, width: 1080, height: 1895))
  private let markOnA = CGRect(x: 1100, y: 949, width: 28, height: 24)
  private let size = CGSize(width: 600, height: 800)
  /// The title strip in window points, as in the controller's fit.
  private let handle = CGRect(x: 24, y: 760, width: 190, height: 32)

  /// The attached place: 10 below the display's menu bar, the mark's middle over 100 pt from the left edge, kept on the display.
  private func underMark(_ display: CockpitScreen, _ mark: CGRect?) -> CGRect? {
    let usable = display.visibleFrame
    let anchor = mark.flatMap { display.frame.intersects($0) ? $0 : nil }?.midX ?? usable.maxX - 100
    let x = max(usable.minX, min(anchor - 100, usable.maxX - size.width))
    return CGRect(x: x, y: usable.maxY - 10 - size.height, width: size.width, height: size.height)
  }
  private func resolve(_ entry: CockpitDeckPlacement.Entry = .open, on click: CockpitScreen?, displays: [CockpitScreen], records: [CockpitDeckPlacement.Record] = [],
                       mark: CGRect? = nil) -> CockpitDeckPlacement.Result? {
    CockpitDeckPlacement.resolve(entry: entry, displays: displays, clickDisplay: click?.frame, mark: mark ?? markOnA, records: records, size: size, handle: handle,
                                 underMark: underMark)
  }
  private func record(_ display: CockpitScreen, _ x: CGFloat, _ y: CGFloat) -> CockpitDeckPlacement.Record {
    .init(display: display.frame, origin: CGPoint(x: x, y: y))
  }

  /// Rule 1: never dragged, the panel is under the mark on the display that was clicked, whichever display that is.
  func testNeverDraggedOpensUnderTheMarkOnTheClickedDisplay() throws {
    for display in [a, b, c] {
      let result = try XCTUnwrap(resolve(on: display, displays: [a, b, c]))
      XCTAssertEqual(result.source, .underMark, "\(display.frame)")
      XCTAssertEqual(result.frame, underMark(display, markOnA), "under the mark of \(display.frame)")
      XCTAssertEqual(result.display, display.frame)
    }
    // The mark is only on A: elsewhere the panel hangs from that display's right side (kept on it), never from A's mark.
    XCTAssertEqual(try XCTUnwrap(resolve(on: b, displays: [a, b])).frame.minX, b.visibleFrame.maxX - size.width)
    // No click display: the first (main) display.
    XCTAssertEqual(try XCTUnwrap(resolve(on: nil, displays: [b, a])).display, b.frame)
  }

  /// #2636: the widget's arrival and the attached open use the same display even when AppKit reports the mark on A.
  @MainActor func testWidgetPreviewUsesThePressedDisplayWithTheMarkElsewhere() throws {
    let session = CockpitShellSession()
    let point = CGPoint(x: b.frame.midX, y: b.frame.midY)
    let screens = [a, b]
    let preview = try XCTUnwrap(session.landing(at: point, glance: nil, size: .automatic,
                                                anchor: markOnA, screens: { screens }))
    let opening = CockpitWindowLayout(
      shellSession: session, screens: { screens }, anchor: { self.markOnA },
      statusScreen: { self.b.frame }, openPoint: { point }, size: { .automatic },
      usesTE: { true }, currentLayout: { nil }, windowFrame: { nil }, placementOverride: { nil })
    let actual = try XCTUnwrap(opening.openPlacement(.open)?.1)
    XCTAssertEqual(preview.source, .underMark)
    XCTAssertEqual(preview.display, b.frame)
    XCTAssertTrue(b.visibleFrame.contains(preview.frame))
    XCTAssertEqual(preview, actual)
  }

  /// Rule 2: a dragged panel opens at its last place on the clicked display; a display with no place there uses rule 1.
  func testADraggedPanelOpensAtItsLastPlaceOnTheClickedDisplayOnly() throws {
    let records = [record(a, 200, 60), record(b, 2000, 300)]
    let onA = try XCTUnwrap(resolve(on: a, displays: [a, b, c], records: records))
    XCTAssertEqual(onA.source, .record); XCTAssertEqual(onA.frame.origin, CGPoint(x: 200, y: 60)); XCTAssertEqual(onA.display, a.frame)
    let onB = try XCTUnwrap(resolve(on: b, displays: [a, b, c], records: records))
    XCTAssertEqual(onB.source, .record); XCTAssertEqual(onB.frame.origin, CGPoint(x: 2000, y: 300)); XCTAssertEqual(onB.display, b.frame)
    // C has no place: under the mark there, even though the panel was dragged on A and B.
    let onC = try XCTUnwrap(resolve(on: c, displays: [a, b, c], records: records))
    XCTAssertEqual(onC.source, .underMark); XCTAssertEqual(onC.frame, underMark(c, markOnA))
    // The record of A alone does not follow a click on B.
    let only = try XCTUnwrap(resolve(on: b, displays: [a, b], records: [record(a, 200, 60)]))
    XCTAssertEqual(only.source, .underMark); XCTAssertEqual(only.display, b.frame)
  }

  /// Rule 8, unplugged display: a record of a display that is gone is neither used nor lost; the display coming back uses it again.
  func testARecordOfAnUnpluggedDisplayIsNotUsedAndComesBack() throws {
    let records = [record(b, 2000, 300)]
    let without = try XCTUnwrap(resolve(on: a, displays: [a], records: records))
    XCTAssertEqual(without.source, .underMark, "B is unplugged: a click on A is rule 1")
    XCTAssertEqual(without.display, a.frame)
    // A click that names a display that is not connected falls to the first connected display, and does not read B's record.
    let ghost = try XCTUnwrap(resolve(on: b, displays: [a], records: records))
    XCTAssertEqual(ghost.display, a.frame); XCTAssertEqual(ghost.source, .underMark)
    // B is plugged in again: the same record, untouched.
    let back = try XCTUnwrap(resolve(on: b, displays: [a, b], records: records))
    XCTAssertEqual(back.source, .record); XCTAssertEqual(back.frame.origin, CGPoint(x: 2000, y: 300))
    // The display moved (another frame): that is another display, rule 1 until it is dragged there.
    let moved = CockpitScreen(frame: CGRect(x: 1512, y: -200, width: 2560, height: 1440), visibleFrame: CGRect(x: 1512, y: -200, width: 2560, height: 1415))
    XCTAssertEqual(try XCTUnwrap(resolve(on: moved, displays: [a, moved], records: records)).source, .underMark)
  }

  /// Rule 8, off-screen record: mostly off every display, it is pulled back into the clicked display (D635); half on screen is kept.
  func testAnOffScreenRecordIsPulledIntoTheClickedDisplay() throws {
    let far = try XCTUnwrap(resolve(on: a, displays: [a, b], records: [record(a, -9000, 9000)]))
    XCTAssertEqual(far.source, .pulledBack)
    XCTAssertEqual(far.frame, CockpitScreenSelection.centered(size, in: a.visibleFrame, handle: handle))
    XCTAssertGreaterThanOrEqual(CockpitScreenSelection.visibleFraction(far.frame, in: [a.visibleFrame, b.visibleFrame]), CockpitScreenSelection.mostlyOffScreenBelow)
    XCTAssertEqual(far.display, a.frame)
    // Only the strip on screen (below A's bottom edge): mostly off, pulled back on A.
    let edge = CGPoint(x: 100, y: a.visibleFrame.minY - handle.minY)
    XCTAssertEqual(try XCTUnwrap(resolve(on: a, displays: [a, b], records: [.init(display: a.frame, origin: edge)])).source, .pulledBack)
    // Partly off the left edge but mostly on screen, the strip reachable: kept where it was, replayed (D635).
    let half = try XCTUnwrap(resolve(on: a, displays: [a, b], records: [record(a, -100, 100)]))
    XCTAssertEqual(half.source, .record); XCTAssertEqual(half.frame.origin, CGPoint(x: -100, y: 100))
    // A record that reaches into the next display is replayed, not pulled.
    let seam = try XCTUnwrap(resolve(on: a, displays: [a, b], records: [record(a, 1300, 100)]))
    XCTAssertEqual(seam.source, .record); XCTAssertEqual(seam.frame.origin, CGPoint(x: 1300, y: 100))
  }

  /// Rule 6, and every entry: the widget tile and top key, the menu, the shortcut and the mark all open a closed panel with the
  /// same rule (the entry router, `TEEntryRouterTests`, sends them all to one effect); an open panel is returned unchanged.
  func testAnOpenPanelIsOnlyBroughtForwardAndEveryOpeningEntryUsesTheSameRule() throws {
    let records = [record(a, 200, 60), record(b, 2000, 300)]
    let open = CGRect(x: 2100, y: 120, width: 600, height: 800)
    for click in [a, b, c] {
      let kept = try XCTUnwrap(resolve(.alreadyOpen(open), on: click, displays: [a, b, c], records: records))
      XCTAssertEqual(kept.frame, open, "not moved by an entry on \(click.frame)")
      XCTAssertEqual(kept.source, .unchanged); XCTAssertEqual(kept.display, b.frame)
    }
    let widgetTile = try XCTUnwrap(resolve(.open, on: b, displays: [a, b], records: records))
    for entry in ["widget tile", "widget top key", "menu", "shortcut", "mark"] {
      XCTAssertEqual(try XCTUnwrap(resolve(.open, on: b, displays: [a, b], records: records)), widgetTile, entry)
    }
    // The record is a value: nothing in a decision can write it (rule 7 is the callers' drag, put back and Glance rules below).
    XCTAssertEqual(records, [record(a, 200, 60), record(b, 2000, 300)])
  }

  /// Rules 2 and 3: a press in Glance opens the panel at its remembered place on Glance's display. Never dragged there, Glance
  /// grows into it in place, top edge fixed, middle fixed, tucked into the display, and nothing is stored from it.
  func testGlanceGrowsInPlaceAndIsNotARecord() throws {
    // Glance under the mark on A: top 6 below the visible top.
    let glance = CGRect(x: 938, y: 547, width: 352, height: 396)
    let remembered = try XCTUnwrap(resolve(.glanceExpand(glance), on: b, displays: [a, b], records: [record(a, 200, 60), record(b, 2000, 300)]))
    XCTAssertEqual(remembered.source, .record); XCTAssertEqual(remembered.frame.origin, CGPoint(x: 200, y: 60), "the place on Glance's display")
    let grown = try XCTUnwrap(resolve(.glanceExpand(glance), on: a, displays: [a, b], records: [record(b, 2000, 300)]))
    XCTAssertEqual(grown.source, .glance)
    XCTAssertEqual(grown.frame.maxY, glance.maxY, "the top edge does not move")
    XCTAssertEqual(grown.frame.midX, glance.midX, accuracy: 1, "it grows from the middle")
    XCTAssertEqual(grown.frame.size, size)
    XCTAssertEqual(grown.display, a.frame)
    // Glance near A's right edge: tucked in, top edge still fixed.
    let edge = CGRect(x: 1152, y: 547, width: 352, height: 396)
    let tucked = try XCTUnwrap(resolve(.glanceExpand(edge), on: a, displays: [a, b]))
    XCTAssertEqual(tucked.frame.maxX, a.visibleFrame.maxX, "moved just enough to fit"); XCTAssertEqual(tucked.frame.maxY, edge.maxY)
    // Glance on B grows on B whichever display the click names.
    let onB = CGRect(x: 2600, y: 1009, width: 352, height: 396)
    let grownB = try XCTUnwrap(resolve(.glanceExpand(onB), on: a, displays: [a, b]))
    XCTAssertEqual(grownB.display, b.frame); XCTAssertEqual(grownB.frame.maxY, onB.maxY)
    // Not enough room below the top: the panel stays inside the display (the bottom edge wins over the top).
    let low = CGRect(x: 938, y: 100, width: 352, height: 396)
    let lifted = try XCTUnwrap(resolve(.glanceExpand(low), on: a, displays: [a, b]))
    XCTAssertGreaterThanOrEqual(lifted.frame.minY, a.visibleFrame.minY)
    // Glance on no display: the entry falls back to a plain open.
    let lost = try XCTUnwrap(resolve(.glanceExpand(CGRect(x: -9000, y: 0, width: 352, height: 396)), on: a, displays: [a, b]))
    XCTAssertEqual(lost.source, .underMark)
    XCTAssertEqual(CockpitDeckPlacement.grownFrame(from: edge, size: size, displays: [a, b]), tucked.frame)
    XCTAssertNil(CockpitDeckPlacement.grownFrame(from: CGRect(x: CGFloat.nan, y: 0, width: 352, height: 396), size: size, displays: [a, b]))
  }

  /// Rules 4 and 5 (#2624, "pull the Glance down"): the panel stands where Glance was let go, on that display, whatever was
  /// remembered there; let go so that it lands near the place under the mark, it goes there.
  func testAPulledGlanceBecomesThePanelWhereItWasLetGo() throws {
    let glance = CGRect(x: 938, y: 519, width: 368, height: 424)
    let released = glance.offsetBy(dx: 0, dy: -100)
    for records in [[], [record(a, 200, 60)]] {
      let result = try XCTUnwrap(resolve(.glanceReleased(released), on: b, displays: [a, b], records: records))
      XCTAssertEqual(result.source, .released); XCTAssertEqual(result.display, a.frame)
      XCTAssertEqual(result.frame, CockpitDeckPlacement.grownFrame(from: released, size: size, displays: [a, b]))
    }
    // The panel's own middle over Glance's: 20 pt under the place of the mark.
    let home = try XCTUnwrap(underMark(a, markOnA))
    let near = CGRect(x: home.midX - 184, y: home.maxY - 20 - 424, width: 368, height: 424)
    let snapped = try XCTUnwrap(resolve(.glanceReleased(near), on: a, displays: [a, b], records: [record(a, 200, 60)]))
    XCTAssertEqual(snapped.source, .underMark); XCTAssertEqual(snapped.frame, home)
    XCTAssertEqual(try XCTUnwrap(resolve(.glanceReleased(CGRect(x: -9000, y: 0, width: 368, height: 424)), on: a, displays: [a, b])).source, .underMark)
  }

  /// Rule 5: 32 pt from the place under the mark, in any direction, and not one point more.
  func testTheSnapReachesThirtyTwoPoints() throws {
    let home = try XCTUnwrap(underMark(a, markOnA))
    for (dx, dy, snaps) in [(0, 0, true), (32, 0, true), (-32, 0, true), (0, -32, true), (0, 32, true), (22, -22, true),
                            (33, 0, false), (0, -33, false), (23, -23, false), (-300, -40, false)] as [(CGFloat, CGFloat, Bool)] {
      XCTAssertEqual(CockpitDeckPlacement.snaps(home.offsetBy(dx: dx, dy: dy), to: home), snaps, "\(dx), \(dy)")
    }
  }

  /// #2624: never dragged, the TE Deck stands under the mark on top of Glance: the frame Glance grows into is the same place
  /// every other entry opens it at.
  func testTheTEPlaceUnderTheMarkIsWhereGlanceGrows() throws {
    for midX: CGFloat in [30, 700, 1114, 1330, 1490] {
      let mark = CGRect(x: midX - 14, y: 949, width: 28, height: 24)
      let home = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: mark)).frame
      // Glance: centred under the mark, 6 below the menu bar, kept 8 from the display's sides (TEGlanceGeometry.place).
      let x = min(max((mark.midX - 184).rounded(), 8), a.visibleFrame.maxX - 8 - 368)
      let glance = CGRect(x: x, y: a.visibleFrame.maxY - 6 - 424, width: 368, height: 424)
      XCTAssertEqual(CockpitDeckPlacement.grownFrame(from: glance, size: home.size, displays: [a, b]), home, "mark at \(midX)")
    }
  }

  /// #2634: a place belongs to the display, not to where the display stands: moved in the arrangement or with another
  /// resolution it keeps its distance from the display's top-left corner. A display that only takes over a frame is another one.
  @MainActor func testAPlaceFollowsItsDisplay() {
    func screen(_ frame: CGRect, _ identity: String) -> CockpitScreen {
      .init(frame: frame, visibleFrame: CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height - 25), identity: identity)
    }
    let session = CockpitShellSession()
    let before = screen(b.frame, "B")
    session.remember(CGPoint(x: 2000, y: 300), arrangement: CockpitDeckPlacement.key(for: before), on: before.frame)
    // A was unplugged, so B is the main display at the origin now.
    let alone = screen(CGRect(x: 0, y: 0, width: 2560, height: 1440), "B")
    XCTAssertEqual(session.records(on: [alone]), [.init(display: alone.frame, origin: CGPoint(x: 488, y: 300))])
    let smaller = screen(CGRect(x: 1512, y: 0, width: 1920, height: 1080), "B")
    XCTAssertEqual(session.records(on: [smaller]), [.init(display: smaller.frame, origin: CGPoint(x: 2000, y: -60))])
    XCTAssertEqual(session.records(on: [screen(b.frame, "C")]), [], "another display in B's place")
    XCTAssertEqual(session.records(on: [before]), [.init(display: b.frame, origin: CGPoint(x: 2000, y: 300))])
  }

  /// The session store behind it: per display, put back clears one display, and the eight-place limit still holds.
  @MainActor func testTheSessionKeepsOnePlacePerDisplay() {
    let session = CockpitShellSession()
    let keyA = CockpitDeckPlacement.key(for: a.frame), keyB = CockpitDeckPlacement.key(for: b.frame)
    XCTAssertNotEqual(keyA, keyB)
    XCTAssertFalse(session.hasRecords)
    session.remember(CGPoint(x: 1, y: 2), arrangement: keyA); session.remember(CGPoint(x: 3, y: 4), arrangement: keyB)
    session.remember(CGPoint(x: 5, y: 6), arrangement: keyA)
    XCTAssertEqual(session.records(on: [a, b, c]), [.init(display: a.frame, origin: CGPoint(x: 5, y: 6)), .init(display: b.frame, origin: CGPoint(x: 3, y: 4))])
    XCTAssertEqual(session.records(on: [a]).count, 1, "a display that is gone is not listed")
    session.forget(keyA)
    XCTAssertEqual(session.records(on: [a, b]), [.init(display: b.frame, origin: CGPoint(x: 3, y: 4))], "put back clears one display")
    XCTAssertTrue(session.hasRecords)
  }

  /// #3050, glance.json `top-key-full-panel`: the small screen on the Glance key shows where the Deck will land. The place
  /// is the Deck's in the room it can move in, so a Deck remembered at a corner of the display is at that corner of the
  /// block's travel, not a little off the middle as its centre is.
  @MainActor func testTheKeysSmallScreenShowsADeckAtACornerInThatCorner() throws {
    func place(_ origin: CGPoint, width: CGFloat, _ label: String) throws -> CGPoint {
      let display = CockpitScreen(frame: CGRect(x: 0, y: 0, width: width, height: 900),
                                  visibleFrame: CGRect(x: 0, y: 0, width: width, height: 875))
      let session = CockpitShellSession()
      session.remember(origin, arrangement: CockpitDeckPlacement.key(for: display), on: display.frame)
      return try XCTUnwrap(session.deckPlace(fromGlance: CGRect(x: 100, y: 445, width: 368, height: 424), size: .automatic,
                                             anchor: CGRect(x: 400, y: 875, width: 28, height: 24), screens: { [display] }), label)
    }
    // A 580 x 528 pt Deck on 1440 x 875 pt of usable room: 860 pt to move across, 347 pt down.
    let corners: [(String, CGPoint, CGPoint)] = [
      ("top left", CGPoint(x: 0, y: 347), CGPoint(x: 0, y: 0)), ("top right", CGPoint(x: 860, y: 347), CGPoint(x: 1, y: 0)),
      ("bottom left", CGPoint(x: 0, y: 0), CGPoint(x: 0, y: 1)), ("bottom right", CGPoint(x: 860, y: 0), CGPoint(x: 1, y: 1)),
      // Hanging over the left edge, its title strip still in reach: held at the left.
      ("over the left edge", CGPoint(x: -100, y: 347), CGPoint(x: 0, y: 0)),
    ]
    for (label, origin, expected) in corners {
      let shown = try place(origin, width: 1440, label)
      XCTAssertEqual(shown.x, expected.x, accuracy: 0.001, label)
      XCTAssertEqual(shown.y, expected.y, accuracy: 0.001, label)
    }
    // As wide as the display, the Deck has no room across: the middle.
    let narrow = try place(.zero, width: 520, "no room across")
    XCTAssertEqual(narrow.x, 0.5, accuracy: 0.001)
    XCTAssertEqual(narrow.y, 1, accuracy: 0.001)
  }
}
