// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest

@testable import ModelPlanCockpitWeb

/// Build 14c, G3-79: with two displays a detached open goes to the display the user clicked (the widget's ignition);
/// a drag takes it to any display; a remembered detached origin is replayed only while it is still on a display.
/// D627 (owner 12-08, supersedes build 15's G3-128): attached (open, rack, catch zone, put back) it goes to the app's
/// target display (`statusScreen`: the clicked icon's, else the widget's); without a target, the icon's display.
/// Uses a fixed two-display arrangement through the controller's `screens` seam.
@MainActor final class CockpitScreenSelectionTests: XCTestCase {
  /// A: the built-in 1512 x 982 display with the menu bar (33 pt) and the status item. B: a 2560 x 1440 display to its right.
  private let a = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 949))
  private let b = CockpitScreen(frame: CGRect(x: 1512, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: 1512, y: 0, width: 2560, height: 1415))
  /// The status item on A's menu bar.
  private let icon = CGRect(x: 1100, y: 949, width: 28, height: 24)
  /// The ignition click on the widget, resting on B's right edge.
  private let clickOnB = CGPoint(x: 3990, y: 700)

  private func bundle() throws -> VerifiedCockpitBundle {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-screens-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("<!doctype html><title>synthetic</title>".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
  }
  /// The production controller with the app's anchor and open-point closures, on the fixed arrangement.
  private func page(session: CockpitShellSession? = nil, click: CGPoint?, target: CGRect? = nil, reduceMotion: Bool = false) throws -> CockpitWindowController {
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let icon = self.icon
    let page = CockpitWindowController(bundle: try bundle(), context: context, appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: reduceMotion),
                                       shellSession: session ?? CockpitShellSession(), anchor: { icon },
                                       statusScreen: { target }, openPoint: { click })
    let displays = [a, b]
    page.screens = { displays }
    return page
  }
  private func assertInside(_ frame: CGRect, _ usable: CGRect, _ message: String, file: StaticString = #filePath, line: UInt = #line) {
    // b8-owner-44 (G3-159, D204, D500): a dragged or replayed cockpit may hang the whole reserve under the hull (bell row and
    // flame) below the visible frame, so the hull reaches the bottom edge; everything else stays inside it.
    let allowed = CGRect(x: usable.minX, y: usable.minY - CockpitShellLayout.baseReserve, width: usable.width, height: usable.height + CockpitShellLayout.baseReserve)
    XCTAssertTrue(allowed.contains(frame), "\(message): \(NSStringFromRect(frame)) is not inside \(NSStringFromRect(usable))", file: file, line: line)
  }

  /// D635: a dragged or replayed window only has to keep its title strip reachable on the display.
  private func assertReachable(_ frame: CGRect, handle: CGRect, on usable: CGRect, _ message: String, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(CockpitScreenSelection.reachable(frame, handle: handle, in: [usable]), "\(message): the strip of \(NSStringFromRect(frame)) is not reachable on \(NSStringFromRect(usable))", file: file, line: line)
  }

  private func hull(_ windowFrame: CGRect, reserve: CGFloat) -> CGRect {
    let (_, hull) = windowFrame.divided(atDistance: reserve, from: .minYEdge)
    return hull
  }

  func testTheClickScreenWinsOverTheIconScreen() {
    XCTAssertEqual(CockpitScreenSelection.openScreen(point: clickOnB, anchor: icon, screens: [a, b]), b, "a click on B opens on B")
    XCTAssertEqual(CockpitScreenSelection.openScreen(point: nil, anchor: icon, screens: [a, b]), a, "no click: the icon's display")
    XCTAssertEqual(CockpitScreenSelection.openScreen(point: CGPoint(x: -5000, y: 0), anchor: icon, screens: [a, b]), a,
                   "a click on no display falls back to the icon's display")
    XCTAssertEqual(CockpitScreenSelection.openScreen(point: nil, anchor: nil, screens: [b, a]), b, "nothing known: the first (main) display")
    XCTAssertEqual(CockpitScreenSelection.containing(CGPoint(x: 4072, y: 1440), in: [a, b]), b, "B's top-right corner is on B")
  }

  /// Without a target from the app (the controller alone), an attached open goes to the icon's display (A), under the
  /// icon, whatever the click point. With the app, D627 decides the target (see the D627 tests below).
  func testAnAttachedOpenFromTheSecondDisplayGoesUnderTheStatusItem() throws {
    let page = try page(click: clickOnB)
    let (usable, anchor) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, a.visibleFrame, "the cockpit lays out on the status item's display")
    XCTAssertEqual(anchor, icon, "under the status item itself")
    let placed = try XCTUnwrap(page.placement())
    assertInside(placed.frame, a.visibleFrame, "attached open from B")
    XCTAssertEqual(page.rackIcon(), icon, "the rack hangs from the status item")
    XCTAssertEqual(page.attachedHome(), placed.frame, "home is that same place")
  }

  func testSqueezedStatusItemKeepsTheCockpitAndRackOnItsDisplay() throws {
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let barDisplay = b
    let page = CockpitWindowController(bundle: try bundle(), context: context,
      appearance: .init(theme: .night, locale: .en, profile: .full), statusScreen: { barDisplay.frame },
      openPoint: { CGPoint(x: 500, y: 400) })
    let displays = [a, b]
    page.screens = { displays }
    let placement = try XCTUnwrap(page.placement())
    assertInside(placement.frame, barDisplay.visibleFrame, "a hidden icon still owns its cockpit display")
    XCTAssertEqual(page.rackIcon(), CockpitShellLayout.menuBarEdgeAnchor(screen: barDisplay))
    XCTAssertTrue(CockpitWindowController.opensRackFirst(.fromIcon, reduceMotion: false, detached: false, icon: page.rackIcon()))
  }

  /// A cockpit opened from B, detached and left on B: without a target its home is the icon's display, never the open's
  /// click point (the app's target replaces this under D627, see `testD627PutBackGoesHomeToTheTargetDisplay`).
  func testPutBackHomeIsOnTheStatusItemsDisplayAfterADetachToTheOtherDisplay() throws {
    let session = CockpitShellSession()
    let page = try page(session: session, click: clickOnB)
    session.detached = true
    session.remember(CGPoint(x: 2600, y: 300), arrangement: page.recordKey)
    let (usable, _) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, b.visibleFrame, "detached it stays where it was left, on B")
    let home = try XCTUnwrap(page.attachedHome())
    let attached = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width))
    XCTAssertEqual(home, attached.frame, "home is under the status item on A")
    XCTAssertEqual(page.rackIcon(), icon, "and the rack that catches it hangs from the status item")
    XCTAssertTrue(page.inCatchZone(home), "the catch zone is around that home")
    let bHome = try XCTUnwrap(CockpitShellLayout.fit(usable: b.visibleFrame, anchor: CockpitShellLayout.hiddenIconAnchor(usable: b.visibleFrame),
                                                     shutterClosed: false, screenWidth: b.frame.width))
    XCTAssertFalse(page.inCatchZone(bHome.frame), "B's top-right is not home")
    XCTAssertTrue(session.detached, "asking for home does not change the session")
  }

  #if MODELPLAN_TEST_ONLY_SPI
  /// Through the real window, without a target: prewarmed from a press on B it sits on A; dragged onto B and put back
  /// with the strip key it returns to A under the icon, attached. Window server: GUI leg.
  func testTheStripKeyPutBackReturnsToTheStatusItemsDisplay() throws {
    let session = CockpitShellSession()
    let page = try page(session: session, click: clickOnB, reduceMotion: true)
    page.prewarm()
    page.verificationWebView?.navigationDelegate = nil // the headless synthetic load must not discard the window
    defer { page.discard() }
    let window = try XCTUnwrap(page.window)
    let home = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width)).frame
    assertInside(window.frame, a.visibleFrame, "opened from B, attached under the status item on A")
    let from = CGPoint(x: window.frame.minX + 60, y: window.frame.maxY - 30)
    page.titleDrag(.began, point: from)
    page.titleDrag(.moved, point: CGPoint(x: from.x + 40, y: from.y))
    page.titleDrag(.moved, point: CGPoint(x: 2800, y: 900))
    page.titleDrag(.ended, point: CGPoint(x: 2800, y: 900))
    XCTAssertFalse(page.isAttached)
    assertInside(window.frame, b.visibleFrame, "detached on B")
    page.setAttached(true) // the strip's put-back key
    XCTAssertTrue(page.isAttached, "Reduce Motion: latched at once")
    XCTAssertEqual(window.frame, home, "back under the status item on A, not B's top right")
    XCTAssertEqual(page.verificationRack.target, 1, "the rack holds it from the status item")
  }
  #endif

  /// C-24 stays as it was: the menu bar icon (no click point) opens attached under the icon on A.
  func testTheIconStillOpensUnderTheIcon() throws {
    let page = try page(click: nil)
    let (usable, anchor) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, a.visibleFrame); XCTAssertEqual(anchor, icon)
    let placed = try XCTUnwrap(page.placement())
    assertInside(placed.frame, a.visibleFrame, "attached open from the icon")
    let attached = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width))
    XCTAssertEqual(placed.frame, attached.frame, "the attached place under the icon (CKP-SHELL-33: its left shoulder, kept on screen)")
  }

  /// D627 (owner 12-08): the app's target wins over the icon's display. The widget's ignition on B with the icon on A:
  /// the cockpit, its launch tower and home are on B, from B's menu bar right edge.
  func testD627AnAttachedOpenGoesToTheTargetDisplay() throws {
    let page = try page(click: clickOnB, target: b.frame)
    let edge = CockpitShellLayout.menuBarEdgeAnchor(screen: b)
    let (usable, anchor) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, b.visibleFrame); XCTAssertEqual(anchor, edge)
    let placed = try XCTUnwrap(page.placement())
    assertInside(placed.frame, b.visibleFrame, "attached open on the widget's display")
    XCTAssertEqual(page.rackIcon(), edge, "the launch tower stands at B's menu bar edge")
    XCTAssertEqual(page.attachedHome(), placed.frame)
  }

  /// D627 (3): a put back goes to the target display (the widget's), here A, after a detach to B; and with the widget on
  /// B it goes home on B, never to the icon's A.
  func testD627PutBackGoesHomeToTheTargetDisplay() throws {
    for (target, expected, icon) in [(a, a, self.icon), (b, b, CockpitShellLayout.menuBarEdgeAnchor(screen: b))] {
      let session = CockpitShellSession()
      let page = try page(session: session, click: clickOnB, target: target.frame)
      session.detached = true
      session.remember(CGPoint(x: 2600, y: 300), arrangement: page.recordKey)
      XCTAssertEqual(try XCTUnwrap(page.environment()).0, b.visibleFrame, "detached it stays where it was left, on B")
      // One cockpit size on every display (G3-132): the basis is the smallest display's, so home on B is A's size.
      let home = try XCTUnwrap(CockpitShellLayout.fit(usable: expected.visibleFrame, anchor: icon, shutterClosed: false,
                                                      screenWidth: expected.frame.width, basis: page.sizeBasis()))
      XCTAssertEqual(page.attachedHome(), home.frame, "home on the target display")
      XCTAssertEqual(page.rackIcon(), icon)
      XCTAssertTrue(page.inCatchZone(home.frame))
      XCTAssertTrue(session.detached, "asking for home does not change the session")
    }
  }

  func testADragOntoTheOtherDisplayEndsInsideIt() throws {
    let page = try page(click: nil)
    let placement = try XCTUnwrap(page.placement())
    let start = placement.frame
    let handle = placement.fit.scaledTitleDragFrame
    let from = CGPoint(x: start.minX + 100, y: start.maxY - 20)
    // Well into B, then hard against B's bottom-right corner: before 14c this was clamped back into A. D635: the window may
    // hang partly off B; its title strip stays on it.
    for to in [CGPoint(x: 2600, y: 600), CGPoint(x: 4071, y: 1)] {
      let moved = page.dragFrame(start: start, from: from, to: to)
      assertReachable(moved, handle: handle, on: b.visibleFrame, "drag to \(to)")
      XCTAssertEqual(moved.size, start.size, "a drag never resizes")
    }
    let back = page.dragFrame(start: start, from: from, to: CGPoint(x: 300, y: 300))
    assertReachable(back, handle: handle, on: a.visibleFrame, "and back onto A")
    XCTAssertEqual(back.size, start.size, "the return drag keeps the same size")
  }

  /// The normal drag entry: the title strip's phases move the real window onto B and remember the origin there.
  func testTheTitleStripDragsTheWindowOntoTheOtherDisplay() throws {
    let session = CockpitShellSession()
    let page = try page(session: session, click: nil)
    page.prewarm()
    defer { page.discard() }
    let window = try XCTUnwrap(page.window)
    assertInside(window.frame, a.visibleFrame, "prewarmed on the icon's display")
    let from = CGPoint(x: window.frame.minX + 60, y: window.frame.maxY - 30)
    page.titleDrag(.began, point: from)
    page.titleDrag(.moved, point: CGPoint(x: from.x + 40, y: from.y))
    page.titleDrag(.moved, point: CGPoint(x: 2800, y: 900))
    page.titleDrag(.ended, point: CGPoint(x: 2800, y: 900))
    XCTAssertFalse(page.isAttached, "a drag detaches")
    let handle = try XCTUnwrap(page.placement()).fit.scaledTitleDragFrame
    assertReachable(window.frame, handle: handle, on: b.visibleFrame, "the window followed the pointer onto B (D635: it may hang partly off it)")
    XCTAssertEqual(session.origin(for: page.recordKey), window.frame.origin, "the place on B is remembered")
  }

  /// G3-132 (owner, 11-18; replaces macrev2-845-1's refit at the drop): one cockpit size on every display, capped by
  /// the smallest one. A drag between displays never resizes it (no "too big then shrink", no "small then grow"), and it
  /// is fully inside whichever display it is dropped on. Window server: GUI leg.
  func testOneCockpitSizeOnEveryDisplayAndADragNeverResizesIt() throws {
    let short = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1280, height: 800), visibleFrame: CGRect(x: 0, y: 0, width: 1280, height: 775))
    let large = CockpitScreen(frame: CGRect(x: 1280, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: 1280, y: 0, width: 2560, height: 1415))
    let session = CockpitShellSession()
    let page = try page(session: session, click: CGPoint(x: 3000, y: 700))
    let displays = [short, large]
    page.screens = { displays }
    page.prewarm()
    defer { page.discard() }
    let window = try XCTUnwrap(page.window)
    let size = window.frame.size
    let smallest = try XCTUnwrap(CockpitShellLayout.fit(usable: short.visibleFrame, anchor: CockpitShellLayout.hiddenIconAnchor(usable: short.visibleFrame),
                                                        shutterClosed: false, screenWidth: short.frame.width))
    XCTAssertEqual(size, smallest.frame.size, "the short display's size")
    let from = CGPoint(x: window.frame.minX + 60, y: window.frame.maxY - 30)
    page.titleDrag(.began, point: from)
    page.titleDrag(.moved, point: CGPoint(x: from.x - 40, y: from.y))
    for to in [CGPoint(x: 1200, y: 500), CGPoint(x: 1600, y: 900), CGPoint(x: 3000, y: 1200)] {
      page.titleDrag(.moved, point: to)
      XCTAssertEqual(window.frame.size, size, "mid-drag at \(to): the size never changes")
    }
    page.titleDrag(.ended, point: CGPoint(x: 3000, y: 1200))
    XCTAssertFalse(page.isAttached)
    XCTAssertEqual(window.frame.size, size, "dropped on the large display: the same size")
    assertInside(window.frame, large.visibleFrame, "on the large display")
    let back = CGPoint(x: window.frame.minX + 60, y: window.frame.maxY - 30)
    page.titleDrag(.began, point: back)
    page.titleDrag(.moved, point: CGPoint(x: back.x - 40, y: back.y))
    page.titleDrag(.moved, point: CGPoint(x: 600, y: 400))
    page.titleDrag(.ended, point: CGPoint(x: 600, y: 400))
    XCTAssertEqual(window.frame.size, size, "and back on the short display: the same size")
    assertReachable(window.frame, handle: smallest.scaledTitleDragFrame, on: short.visibleFrame, "the title strip is on the short display (D635: the rest may hang off it)")
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame.size, size)
    XCTAssertEqual(session.origin(for: page.recordKey), window.frame.origin, "the place is remembered")
  }

  /// G3-132 (owner, 11-18) and D500 (owner, 11-30: no 85 % laptop cap): Auto is 100 %, and every choice is capped by the smallest display's visible height, down to
  /// the D444 floor. Headless: the pure fit with the displays' basis, and the controller's `screens` seam.
  func testAutoAndTheCapFollowTheSetOfDisplays() throws {
    let air = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1470, height: 956), visibleFrame: CGRect(x: 0, y: 70, width: 1470, height: 849))
    let wide = CockpitScreen(frame: CGRect(x: 1470, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: 1470, y: 0, width: 2560, height: 1415))
    let hd = CockpitScreen(frame: CGRect(x: -1920, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: -1920, y: 0, width: 1920, height: 1055))
    let small = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1280, height: 800), visibleFrame: CGRect(x: 0, y: 0, width: 1280, height: 775))
    func scales(_ set: [CockpitScreen], _ size: CockpitSize = .automatic) throws -> [CGFloat] {
      let basis = try XCTUnwrap(CockpitSizeBasis(screens: set))
      return try set.map { screen in
        let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: screen.visibleFrame, anchor: CockpitShellLayout.hiddenIconAnchor(usable: screen.visibleFrame),
                                                      shutterClosed: false, size: size, screenWidth: screen.frame.width, basis: basis))
        XCTAssertTrue(CockpitShellLayout.bodyContained(fit.frame, in: screen.visibleFrame), "body fully visible on \(NSStringFromRect(screen.frame))")
        return fit.scale
      }
    }
    // A laptop and an external display: Auto is 100 % capped on both by the Air's 839 pt under the gap (D500: 839 / 951, 88.2 %).
    for order in [[air, wide], [wide, air]] {
      for value in try scales(order) { XCTAssertEqual(value, 839 / 951, accuracy: 1e-9, "whichever display is listed first") }
    }
    // Two external displays: 100 % on both, capped by neither (the 1080p one has 1045 pt under the gap).
    XCTAssertEqual(try scales([wide, hd]), [1, 1])
    // A fixed 100 % with a small display connected: capped on both by the small display's room (765 / 951).
    for value in try scales([small, wide], .percent100) { XCTAssertEqual(value, 765 / 951, accuracy: 1e-9) }
    // D500: 80 % needs 761 pt of the 951 pt body, which the small display's 765 pt holds, so it draws at 80 % on both.
    for value in try scales([small, wide], .percent80) { XCTAssertEqual(value, 0.8, accuracy: 1e-9, "80 % fits the small display") }
    // D444: a display too short for the full cockpit at 75 % scales the one layout down on every display (no short version).
    let tiny = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1280, height: 720), visibleFrame: CGRect(x: 0, y: 0, width: 1280, height: 695))
    let basis = try XCTUnwrap(CockpitSizeBasis(screens: [tiny, wide]))
    let onWide = try XCTUnwrap(CockpitShellLayout.fit(usable: wide.visibleFrame, anchor: CockpitShellLayout.hiddenIconAnchor(usable: wide.visibleFrame),
                                                      shutterClosed: false, screenWidth: wide.frame.width, basis: basis))
    XCTAssertEqual(onWide.profile, .full)
    XCTAssertEqual(onWide.scale, (695 - 10) / 951, accuracy: 1e-9, "the tiny display's scale on the wide display too")
    XCTAssertFalse(onWide.forcedClosed)
    XCTAssertNil(CockpitSizeBasis(screens: []))

    // The controller: a drag (detached, remembered on either display) keeps the size; adding or removing a display
    // recomputes it.
    let session = CockpitShellSession()
    let page = try page(session: session, click: nil)
    page.screens = { [air, wide] }
    session.detached = true
    session.remember(CGPoint(x: 2000, y: 300), arrangement: page.recordKey)
    let onTheWide = try XCTUnwrap(page.placement()).frame
    session.remember(CGPoint(x: 200, y: 200), arrangement: page.recordKey)
    let onTheAir = try XCTUnwrap(page.placement()).frame
    XCTAssertEqual(onTheWide.size, onTheAir.size, "the same size on both displays")
    XCTAssertEqual(onTheWide.width, 562, "Auto 100 %, capped by the Air (D500: 839 / 951)")
    page.screens = { [wide] }
    session.remember(CGPoint(x: 2000, y: 300), arrangement: page.recordKey)
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame.width, 636, "the Air unplugged: the external display alone is 100 %")
    page.screens = { [wide, small] }
    session.remember(CGPoint(x: 2000, y: 300), arrangement: page.recordKey)
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame.width, (636 * 765 / 951).rounded(.up), accuracy: 1,
                   "a small display plugged in: Auto capped by its 775 pt")
  }

  /// A remembered origin on a display that is no longer there is not replayed; the open goes to the click's display.
  func testAStaleDetachedOriginIsPlacedOnTheClickScreen() throws {
    let session = CockpitShellSession()
    let page = try page(session: session, click: clickOnB)
    session.detached = true
    session.remember(CGPoint(x: -3000, y: 200), arrangement: page.recordKey)
    let (usable, _) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, b.visibleFrame, "the stale origin does not pick a display")
    assertInside(try XCTUnwrap(page.placement()).frame, b.visibleFrame, "placed on the click's display")
    XCTAssertNil(CockpitScreenSelection.replayFrame(origin: CGPoint(x: -3000, y: 200), size: CGSize(width: 636, height: 900), screens: [a, b]))
  }

  /// A remembered origin that is still on a display is replayed there, whichever display was clicked.
  func testARememberedOriginOnADisplayIsReplayed() throws {
    let session = CockpitShellSession()
    let page = try page(session: session, click: clickOnB)
    session.detached = true
    // D204 + D500: the cockpit is taller than A's room (its flame hangs below). An origin whose body is on screen is kept.
    // The home frame is the one on A (where the replay lands), not the open placement, which is on B (the click).
    let home = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width)).frame
    let origin = CGPoint(x: 200, y: home.minY + 5)
    XCTAssertLessThan(origin.y, a.visibleFrame.minY, "the remembered flame hangs below A")
    session.remember(origin, arrangement: page.recordKey)
    let (usable, _) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, a.visibleFrame)
    let placed = try XCTUnwrap(page.placement())
    XCTAssertEqual(placed.frame.origin, origin, "replayed where it was left")
    XCTAssertTrue(CockpitShellLayout.bodyContained(placed.frame, in: a.visibleFrame))
    // A bottom-flush origin has its body's top above the menu bar: it moves down by the least needed.
    session.remember(CGPoint(x: 200, y: 0), arrangement: page.recordKey)
    let pulled = try XCTUnwrap(page.placement())
    XCTAssertEqual(pulled.frame.origin.x, 200); XCTAssertEqual(pulled.frame.maxY, a.visibleFrame.maxY, accuracy: 1e-9)
    // Partly off A's bottom: pulled back inside A rather than dropped.
    let clamped = try XCTUnwrap(CockpitScreenSelection.replayFrame(origin: CGPoint(x: 1300, y: -100), size: CGSize(width: 400, height: 300), screens: [a, b]))
    assertInside(clamped, a.visibleFrame, "clamped into the display it overlaps most")
  }

  /// macrev2-1349-1 (D500/D204): a FRESH controller (no layout yet) judges a remembered detached origin by the fit of the display
  /// that holds it. A short display A beside a taller B: A's window is shorter than B's, so a probe at B's size overlapped B
  /// more and replayed the larger size onto A, shifting the window 20 pt and raising its top into A's menu-bar band.
  func testAColdDetachedReplayOnAShortDisplayKeepsItsOriginAndSize() throws {
    let shortA = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1024, height: 576), visibleFrame: CGRect(x: 0, y: 0, width: 1024, height: 546))
    let tallB = CockpitScreen(frame: CGRect(x: 1024, y: 0, width: 1920, height: 1080), visibleFrame: CGRect(x: 1024, y: 0, width: 1920, height: 1050))
    let shortIcon = CGRect(x: 900, y: 546, width: 28, height: 30)
    let displays = [shortA, tallB]
    let attached = try XCTUnwrap(CockpitShellLayout.fit(usable: shortA.visibleFrame, anchor: shortIcon, shutterClosed: false,
                                                        screenWidth: shortA.frame.width, basis: CockpitSizeBasis(screens: displays)))
    // Flush to A's right edge, at the permitted flame overhang: a legitimate remembered frame.
    let origin = CGPoint(x: shortA.visibleFrame.maxX - attached.frame.width, y: attached.frame.minY)
    XCTAssertLessThan(origin.y, shortA.visibleFrame.minY, "only the flame is below A")
    let session = CockpitShellSession()
    session.detached = true
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let fresh = CockpitWindowController(bundle: try bundle(), context: context, appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: false),
                                        shellSession: session, anchor: { shortIcon }, openPoint: { nil })
    fresh.screens = { displays }
    session.remember(origin, arrangement: fresh.recordKey)
    let (usable, _) = try XCTUnwrap(fresh.environment())
    XCTAssertEqual(usable, shortA.visibleFrame, "the display that holds the remembered window, not the taller one")
    let placed = try XCTUnwrap(fresh.placement())
    XCTAssertEqual(placed.fit.scale, attached.scale, accuracy: 1e-9, "A's real fit")
    XCTAssertEqual(placed.frame.size, attached.frame.size)
    XCTAssertEqual(placed.frame.origin, origin, "the valid origin is kept")
    XCTAssertTrue(CockpitShellLayout.bodyContained(placed.frame, in: shortA.visibleFrame))
  }

  func testReopeningAfterABottomEdgeDragKeepsTheTargetDisplayAndSize() throws {
    let session = CockpitShellSession()
    let drag = try page(session: session, click: nil)
    let start = try XCTUnwrap(drag.placement())
    let from = CGPoint(x: start.frame.minX + 100, y: start.frame.maxY - 20)
    let dropped = drag.dragFrame(start: start.frame, from: from, to: CGPoint(x: 2600, y: 1))
    session.detached = true
    session.remember(dropped.origin, arrangement: drag.recordKey)

    let reopened = try page(session: session, click: nil)
    let placement = try XCTUnwrap(reopened.placement())
    // D635: dropped at the bottom edge, the window hangs below it with the strip still on B, and reopening keeps that.
    assertReachable(placement.frame, handle: placement.fit.scaledTitleDragFrame, on: b.visibleFrame, "the reopened strip is on the display where it was dropped")
    XCTAssertEqual(placement.frame, dropped, "reopening keeps the origin and window size")
  }

  /// G3-159 (owner, build 2) superseded by D635: the detached cockpit may hang below the visible frame's bottom edge until only
  /// its title strip is left on it (macOS windows do the same); it never goes lower.
  func testADragToTheBottomLeavesOnlyTheTitleStripOnTheVisibleFrame() throws {
    let page = try page(click: nil)
    let start = try XCTUnwrap(page.placement())
    let from = CGPoint(x: start.frame.minX + 100, y: start.frame.maxY - 20)
    for (screen, target) in [(a, CGPoint(x: 700, y: 1)), (b, CGPoint(x: 2600, y: 1))] {
      let moved = page.dragFrame(start: start.frame, from: from, to: target)
      let handle = start.fit.scaledTitleDragFrame
      XCTAssertEqual(moved.minY + handle.minY, screen.visibleFrame.minY, accuracy: 1e-6, "strip bottom on \(NSStringFromRect(screen.visibleFrame))")
      XCTAssertLessThan(moved.minY + start.fit.hullBottomInset, screen.visibleFrame.minY, "D635: the hull hangs below the edge too")
      XCTAssertEqual(moved.size, start.frame.size)
    }
    // Top edge rule unchanged: dragged to the very top it stays under the menu bar.
    let top = page.dragFrame(start: start.frame, from: from, to: CGPoint(x: 700, y: 5000))
    XCTAssertLessThanOrEqual(top.maxY, a.visibleFrame.maxY)
  }
  /// D635: the pure rule, on one display and across two (multi-display): the strip stays reachable, the top edge stops
  /// at the visible frame's top, and a window is kept as it is while its strip is reachable on any display.
  func testTheTitleStripRuleOnOneAndTwoDisplays() throws {
    let usable = CGRect(x: 0, y: 0, width: 1000, height: 800)
    let handle = CGRect(x: 24, y: 360, width: 190, height: 32)   // in a 300 x 400 window
    let size = CGSize(width: 300, height: 400)
    func put(_ x: CGFloat, _ y: CGFloat) -> CGRect { CockpitScreenSelection.clamp(CGRect(origin: CGPoint(x: x, y: y), size: size), handle: handle, into: usable) }
    // Far left: 40 pt of the strip (x 24...214) stay on screen, so the window origin is at most 40 - 214 = -174.
    XCTAssertEqual(CockpitScreenSelection.reachMinWidth, 40, "D635: about 40 pt of the title bar stay on screen")
    XCTAssertEqual(put(-5000, 100).minX, -174, accuracy: 1e-9)
    // Far right: the strip's left 40 pt stay, origin.x + 24 + 40 = 1000.
    XCTAssertEqual(put(5000, 100).minX, 936, accuracy: 1e-9)
    // Bottom: the strip's bottom edge (window y + 360) rests on the visible frame's bottom.
    XCTAssertEqual(put(100, -5000).minY, -360, accuracy: 1e-9)
    // Top: the window's top edge stops at the visible frame's top.
    XCTAssertEqual(put(100, 5000).maxY, 800, accuracy: 1e-9)
    // Inside the allowed range nothing moves, and the size never changes.
    XCTAssertEqual(put(-100, -200), CGRect(x: -100, y: -200, width: 300, height: 400))
    XCTAssertTrue(CockpitScreenSelection.reachable(put(-5000, -5000), handle: handle, in: [usable]))
    XCTAssertFalse(CockpitScreenSelection.reachable(CGRect(x: 100, y: 500, width: 300, height: 400), handle: handle, in: [usable]), "the top edge above the visible frame's top is not reachable (it would be under the menu bar)")
    XCTAssertEqual(CockpitScreenSelection.replayFrame(origin: CGPoint(x: 100, y: 500), size: size, screens: [CockpitScreen(frame: usable, visibleFrame: usable)], handle: handle)?.maxY, 800, "a replay pulls it down to the top edge")
    XCTAssertFalse(CockpitScreenSelection.reachable(CGRect(x: -175, y: 100, width: 300, height: 400), handle: handle, in: [usable]), "39 pt of strip is too little")
    XCTAssertTrue(CockpitScreenSelection.reachable(CGRect(x: -174, y: 100, width: 300, height: 400), handle: handle, in: [usable]))
    // Two displays side by side: a window straddling the seam is kept (the strip is on B), and a strip on neither is pulled back.
    let left = CGRect(x: 0, y: 0, width: 1000, height: 800), right = CGRect(x: 1000, y: 0, width: 1000, height: 800)
    let straddling = CGRect(x: 900, y: 100, width: 300, height: 400)
    XCTAssertTrue(CockpitScreenSelection.reachable(straddling, handle: handle, in: [left, right]))
    let screens = [CockpitScreen(frame: left, visibleFrame: left), CockpitScreen(frame: right, visibleFrame: right)]
    XCTAssertEqual(CockpitScreenSelection.replayFrame(origin: straddling.origin, size: size, screens: screens, handle: handle), straddling, "a window hanging over the seam is replayed as it was")
    let gone = try XCTUnwrap(CockpitScreenSelection.replayFrame(origin: CGPoint(x: -149, y: -380), size: size, screens: screens, handle: handle))
    XCTAssertEqual(gone.minY, -360, "a remembered strip below every display is pulled up to the bottom edge")
    XCTAssertEqual(gone.minX, -149, "and only vertically")
    // Dragging to the right display's far edge keeps the strip on it.
    let dragged = CockpitScreenSelection.dragFrame(start: CGRect(x: 100, y: 100, width: 300, height: 400), from: CGPoint(x: 150, y: 480), to: CGPoint(x: 1990, y: 480),
                                                   screens: screens, fallback: nil, handle: handle)
    XCTAssertEqual(dragged.minX, 1000 + 1000 - 40 - 24, accuracy: 1e-9)
    XCTAssertTrue(CockpitScreenSelection.reachable(dragged, handle: handle, in: [right]))
    // A strip narrower than 40 pt is kept whole.
    let thin = CGRect(x: 10, y: 360, width: 40, height: 32)
    XCTAssertEqual(CockpitScreenSelection.clamp(CGRect(x: -5000, y: 0, width: 300, height: 400), handle: thin, into: usable).minX, -10, accuracy: 1e-9)
  }
  /// D635: a reopen pulls a mostly off-screen window back (centred on the display that holds most of it); a drag may leave it
  /// half out, and a window with at least half on screen is kept where it is.
  /// Through the controller: Center and Move to display place a detached cockpit on the chosen display, Bring Cockpit Back
  /// pulls a mostly off-screen one back, and a reopen pulls a remembered mostly off-screen origin back (D635).
  func testCenterMoveBringBackAndReopenOnTheController() throws {
    let session = CockpitShellSession()
    let page = try page(session: session, click: nil, reduceMotion: true)
    session.detached = true
    let fit = try XCTUnwrap(page.placement()).fit
    let handle = fit.scaledTitleDragFrame
    // Dropped on A's bottom edge with only the title strip on screen: mostly off-screen (D635: allowed while dragging, pulled back on reopen).
    let edge = CGPoint(x: 100, y: a.visibleFrame.minY - handle.minY)
    session.remember(edge, arrangement: page.recordKey)
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame.origin, edge, "while open the half-out window stays where it is")
    page.prewarm()
    defer { page.discard() }
    let window = try XCTUnwrap(page.window)
    // P2-50: the one decision of a cold open pulls it back (the open then clears the display it was decided for).
    page.prepareOpenPlacement()
    session.openingDisplay = nil
    let pulled = try XCTUnwrap(session.origin(for: CockpitDeckPlacement.key(for: a.frame)))
    XCTAssertNotEqual(pulled, edge, "a reopen pulls a mostly off-screen window back")
    XCTAssertGreaterThanOrEqual(CockpitScreenSelection.visibleFraction(CGRect(origin: pulled, size: fit.frame.size), in: [a.visibleFrame, b.visibleFrame]), 0.5)
    // Center on the display it is on, then Move to B.
    window.setFrame(CGRect(origin: edge, size: window.frame.size), display: false)
    // ghglm-1636-1: Bring Cockpit Back now orders the window front. With the synthetic displays AppKit then re-constrains the
    // ordered frame against the runner's real screen (hosted runs show it pulled to y = -126 on both legs, with or without
    // the activation stubbed), so the placement under test is the controller's remembered place, not the window's frame.
    page.bringCockpitBack()
    let size = window.frame.size
    let centred = CockpitScreenSelection.centered(size, in: a.visibleFrame, handle: handle)
    XCTAssertEqual(session.origin(for: page.recordKey), centred.origin, "Bring Cockpit Back centres a mostly off-screen window on its display")
    page.centerCockpit(onDisplay: b.frame)
    XCTAssertEqual(window.frame, CockpitScreenSelection.centered(size, in: b.visibleFrame, handle: handle), "Move to B")
    XCTAssertEqual(session.origin(for: page.recordKey), window.frame.origin, "the place is remembered")
    XCTAssertEqual(window.frame.size, size, "never resized")
    let before = window.frame
    page.bringCockpitBack()
    XCTAssertEqual(window.frame, before, "a window that is on screen stays where it is")
    page.centerCockpit()
    XCTAssertEqual(window.frame, CockpitScreenSelection.centered(size, in: b.visibleFrame, handle: handle), "Center keeps the display it is on")
  }
  func testAReopenPullsAMostlyOffScreenWindowBack() throws {
    let left = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1000, height: 800), visibleFrame: CGRect(x: 0, y: 0, width: 1000, height: 775))
    let right = CockpitScreen(frame: CGRect(x: 1000, y: 0, width: 1000, height: 800), visibleFrame: CGRect(x: 1000, y: 0, width: 1000, height: 775))
    let handle = CGRect(x: 24, y: 360, width: 190, height: 32)
    let size = CGSize(width: 300, height: 400)
    XCTAssertEqual(CockpitScreenSelection.visibleFraction(CGRect(x: -150, y: 100, width: 300, height: 400), in: [left.visibleFrame]), 0.5, accuracy: 1e-9)
    XCTAssertEqual(CockpitScreenSelection.visibleFraction(CGRect(x: 900, y: 100, width: 300, height: 400), in: [left.visibleFrame, right.visibleFrame]), 1, accuracy: 1e-9, "across the seam it is all on screen")
    XCTAssertNil(CockpitScreenSelection.reopenOrigin(origin: CGPoint(x: -150, y: 100), size: size, screens: [left, right], handle: handle), "half on screen is kept")
    XCTAssertNil(CockpitScreenSelection.reopenOrigin(origin: CGPoint(x: 100, y: 100), size: size, screens: [left, right], handle: handle), "fully on screen is kept")
    // Only the strip's 40 pt on screen: mostly off, pulled back and centred on the display that holds it.
    let pulled = try XCTUnwrap(CockpitScreenSelection.reopenOrigin(origin: CGPoint(x: -174, y: 100), size: size, screens: [left, right], handle: handle))
    XCTAssertEqual(pulled, CGPoint(x: 350, y: 188), "centred on the left display (visible 1000 x 775)")
    let onRight = try XCTUnwrap(CockpitScreenSelection.reopenOrigin(origin: CGPoint(x: 1936, y: -300), size: size, screens: [left, right], handle: handle))
    XCTAssertEqual(onRight, CGPoint(x: 1350, y: 188), "centred on the right display")
    XCTAssertNil(CockpitScreenSelection.reopenOrigin(origin: CGPoint(x: 5000, y: 5000), size: size, screens: [left, right], handle: handle), "on no display: the existing replay fallback applies")
    let centred = CockpitScreenSelection.centered(CGSize(width: 300, height: 900), in: left.visibleFrame, handle: CGRect(x: 24, y: 860, width: 190, height: 32))
    XCTAssertEqual(centred.maxY, 775, accuracy: 1e-9, "taller than the room: the top edge stops at the visible frame's top")
  }
  func testTheClampLetsOnlyTheBottomOverhang() {
    let usable = CGRect(x: 0, y: 0, width: 1000, height: 800)
    let rect = CGRect(x: 10, y: -500, width: 300, height: 400)
    XCTAssertEqual(CockpitScreenSelection.clamp(rect, into: usable).minY, 0)
    XCTAssertEqual(CockpitScreenSelection.clamp(rect, into: usable, bottomOverhang: 34).minY, -34)
    XCTAssertEqual(CockpitScreenSelection.clamp(CGRect(x: 10, y: 900, width: 300, height: 400), into: usable, bottomOverhang: 34).maxY, 800)
  }

  // MARK: P2-50 (where the full panel opens): the decision applied to the controller's session

  private func key(_ screen: CockpitScreen) -> String { CockpitDeckPlacement.key(for: screen.frame) }

  /// Rules 1 and 2: a dragged place is used on its own display only. The widget on B, a place only on A: attached under the mark
  /// on B; the widget on A: detached at the place. Every cold open decides this before its first layout.
  func testAnOpenReadsOnlyTheRecordOfTheClickedDisplay() throws {
    let session = CockpitShellSession()
    let homeA = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width)).frame
    let origin = CGPoint(x: 200, y: homeA.minY + 5)
    session.remember(origin, arrangement: key(a))
    session.detached = true
    let onB = try page(session: session, click: clickOnB, target: b.frame)
    onB.prepareOpenPlacement()
    XCTAssertFalse(session.detached, "B has no place: attached")
    XCTAssertNil(session.openingDisplay)
    let homeB = try XCTUnwrap(CockpitShellLayout.fit(usable: b.visibleFrame, anchor: CockpitShellLayout.menuBarEdgeAnchor(screen: b), shutterClosed: false,
                                                     screenWidth: b.frame.width, basis: onB.sizeBasis())).frame
    XCTAssertEqual(try XCTUnwrap(onB.placement()).frame, homeB, "under the mark on B")
    XCTAssertEqual(session.origin(for: key(a)), origin, "A's place is kept")
    let onA = try page(session: session, click: nil, target: a.frame)
    onA.prepareOpenPlacement()
    XCTAssertTrue(session.detached, "A has a place: detached there")
    XCTAssertEqual(session.openingDisplay, a.frame, "the open reads A's record")
    XCTAssertEqual(try XCTUnwrap(onA.placement()).frame.origin, origin, "at its last place")
    XCTAssertEqual(session.origin(for: key(a)), origin, "an open writes nothing")
  }

  /// Rule 8: a record of an unplugged display waits for it; an off-screen record is pulled into the clicked display.
  func testAnUnpluggedDisplaysRecordWaitsAndAnOffScreenRecordIsPulledBack() throws {
    let session = CockpitShellSession()
    let originOnB = CGPoint(x: 2000, y: 300)
    session.remember(originOnB, arrangement: key(b))
    session.detached = true
    let alone = try page(session: session, click: nil, target: a.frame)
    let onlyA = [a]
    alone.screens = { onlyA }
    alone.prepareOpenPlacement()
    XCTAssertFalse(session.detached, "B is unplugged and A has no place: under the mark on A")
    XCTAssertEqual(session.origin(for: key(b)), originOnB, "B's place is kept for B")
    let back = try page(session: session, click: clickOnB, target: b.frame)
    back.prepareOpenPlacement()
    XCTAssertTrue(session.detached, "B is back: its own place again")
    XCTAssertEqual(session.openingDisplay, b.frame)
    // Off screen: mostly off every display, pulled into the clicked one and stored as its record.
    let far = CockpitShellSession()
    far.remember(CGPoint(x: -9000, y: 9000), arrangement: key(a))
    let pulled = try page(session: far, click: nil, target: a.frame)
    pulled.prepareOpenPlacement()
    XCTAssertTrue(far.detached)
    let origin = try XCTUnwrap(far.origin(for: key(a)))
    XCTAssertNotEqual(origin, CGPoint(x: -9000, y: 9000))
    let size = try XCTUnwrap(pulled.attachedFit()).fit.frame.size
    XCTAssertGreaterThanOrEqual(CockpitScreenSelection.visibleFraction(CGRect(origin: origin, size: size), in: [a.visibleFrame, b.visibleFrame]), 0.5)
  }

  /// Rules 2 and 3: with no place on its display the Glance case takes Glance's place (top edge fixed), attached, and writes no
  /// record; a place there wins.
  func testAnExpandFromGlanceGrowsInPlaceAndWritesNothing() throws {
    let session = CockpitShellSession()
    let dragged = CGPoint(x: 2000, y: 300)
    session.remember(CGPoint(x: 200, y: 20), arrangement: key(a))
    session.detached = true
    let glance = CGRect(x: 2600, y: 1009, width: 352, height: 396)
    session.nextGlance = .glanceExpand(glance)
    let page = try page(session: session, click: nil, target: b.frame)
    page.prepareOpenPlacement()
    XCTAssertNil(session.nextGlance, "consumed by the open")
    XCTAssertFalse(session.detached, "the grown panel is not a dragged one")
    XCTAssertEqual(session.glanceGrown, glance)
    let placed = try XCTUnwrap(page.placement()).frame
    XCTAssertEqual(placed.maxY, glance.maxY, "the top edge stays")
    XCTAssertEqual(placed, CockpitDeckPlacement.grownFrame(from: glance, size: placed.size, displays: [a, b]))
    XCTAssertNil(session.origin(for: key(b)), "nothing is written")
    // Dragged on that display, the next press in Glance opens at that place, and the growth is gone.
    session.remember(dragged, arrangement: key(b))
    session.nextGlance = .glanceExpand(glance)
    let next = try self.page(session: session, click: nil, target: b.frame)
    next.prepareOpenPlacement()
    XCTAssertNil(session.glanceGrown); XCTAssertTrue(session.detached)
    XCTAssertEqual(session.openingDisplay, b.frame)
    XCTAssertEqual(try XCTUnwrap(next.placement()).frame.origin, dragged)
  }

  /// Rule 7: a put back clears the record of the display the panel is on, and no other.
  func testAPutBackClearsTheRecordOfTheDisplayItLeavesOnly() throws {
    let session = CockpitShellSession()
    session.remember(CGPoint(x: 200, y: 20), arrangement: key(a)); session.remember(CGPoint(x: 2000, y: 300), arrangement: key(b))
    session.glanceGrown = CGRect(x: 0, y: 0, width: 352, height: 396)
    let page = try page(session: session, click: nil)
    page.forgetPlace(CGRect(x: 2000, y: 300, width: 600, height: 800))
    XCTAssertNil(session.origin(for: key(b)))
    XCTAssertEqual(session.origin(for: key(a)), CGPoint(x: 200, y: 20))
    XCTAssertNil(session.glanceGrown)
    let next = try self.page(session: session, click: nil, target: b.frame)
    session.detached = true
    next.prepareOpenPlacement()
    XCTAssertFalse(session.detached, "B has no place any more: under the mark")
  }

  /// Rule 7: Reset Position, the context menu item and the keyboard put back apply to a panel grown from Glance: the
  /// record of its display goes, it lands under the mark, and the next open there is under the mark too.
  func testEveryPutBackReturnsAGrownPanelUnderTheMark() throws {
    let glance = CGRect(x: 600, y: a.visibleFrame.maxY - 406, width: 352, height: 396)
    let putBacks: [(String, @MainActor (CockpitWindowController) throws -> Void)] = [
      ("Reset Position", { $0.resetPosition() }),
      ("keyboard", { $0.setAttached(true) }),
      ("context menu", { page in
        let item = try XCTUnwrap(page.contextMenu()?.items.first)
        XCTAssertEqual(item.title, "Attach to menu bar")
        XCTAssertTrue(NSApplication.shared.sendAction(try XCTUnwrap(item.action), to: item.target, from: item))
      }),
    ]
    for (name, putBack) in putBacks {
      let session = CockpitShellSession()
      session.nextGlance = .glanceExpand(glance)
      let page = try page(session: session, click: nil, target: a.frame, reduceMotion: true)
      defer { page.discard() }
      page.open()
      XCTAssertEqual(session.glanceGrown, glance, name)
      XCTAssertTrue(page.isAwayFromMark, name)
      try putBack(page)
      XCTAssertNil(session.glanceGrown, name)
      XCTAssertNil(session.origin(for: key(a)), name)
      XCTAssertFalse(session.detached, name)
      XCTAssertEqual(try XCTUnwrap(page.placement()).frame, page.attachedHome(), name)
      page.prepareOpenPlacement()
      XCTAssertFalse(session.detached, "\(name): the next open is under the mark")
      XCTAssertNil(session.glanceGrown, name)
    }
  }

  /// Rule 3: Glance's expand while the panel's close still runs takes that close back and grows from Glance on B, where it
  /// has no place. The place on A the panel was leaving stays the record.
  func testAnExpandFromGlanceDuringACloseGrowsFromGlance() throws {
    let session = CockpitShellSession()
    let homeA = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width)).frame
    session.remember(CGPoint(x: 200, y: homeA.minY + 5), arrangement: key(a))
    let page = try page(session: session, click: nil, target: a.frame)
    defer { page.discard() }
    var presence: [Bool] = []
    page.onPresenceChanged = { presence.append($0) }
    page.open()
    XCTAssertTrue(session.detached, "at A's last place")
    let left = try XCTUnwrap(page.window).frame.origin
    page.requestClose()
    XCTAssertTrue(page.isClosing)
    let glance = CGRect(x: 2600, y: 1009, width: 352, height: 396)
    session.nextGlance = .glanceExpand(glance) // the console sets it around the open only
    page.open()
    session.nextGlance = nil
    XCTAssertFalse(page.isClosing)
    XCTAssertEqual(session.glanceGrown, glance)
    XCTAssertFalse(session.detached, "the grown panel is not a dragged one")
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame.maxY, glance.maxY, "the top edge is Glance's")
    XCTAssertEqual(session.origin(for: key(a)), left, "the place it left is still the record")
    XCTAssertEqual(presence.last, false, "the presence is re-read for the attached panel")
  }

  /// Owner finding of 2026-12-24: the panel was closed on A, then asked for on B. It opens at its place on B (the record
  /// there, else under the mark), also while the close on A still runs; A's place is kept.
  func testAPanelClosedOnOneDisplayAndAskedForOnAnotherOpensAtThatDisplaysPlace() throws {
    let homeA = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width)).frame
    let onA = CGPoint(x: 200, y: homeA.minY + 5), onB = CGPoint(x: 2000, y: 300)
    for placeOnB in [false, true] {
      let session = CockpitShellSession()
      session.remember(onA, arrangement: key(a))
      if placeOnB { session.remember(onB, arrangement: key(b)) }
      session.detached = true
      var target = a.frame
      let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
      let icon = self.icon
      let page = CockpitWindowController(bundle: try bundle(), context: context,
        appearance: .init(theme: .night, locale: .en, profile: .full), shellSession: session, anchor: { icon },
        statusScreen: { target }, openPoint: { nil })
      let displays = [a, b]
      page.screens = { displays }
      defer { page.discard() }
      page.open()
      XCTAssertTrue(session.detached, "fixture: open at A's place")
      let left = try XCTUnwrap(page.window).frame.origin
      page.requestClose()
      XCTAssertTrue(page.isClosing, "fixture: the close still runs")
      target = b.frame
      page.open()
      XCTAssertFalse(page.isClosing)
      XCTAssertEqual(session.detached, placeOnB, "a place on B is used, none means under the mark")
      XCTAssertEqual(session.origin(for: key(a)), left, "A's place is kept")
      let underMarkOnB = try XCTUnwrap(CockpitShellLayout.fit(usable: b.visibleFrame,
        anchor: CockpitShellLayout.menuBarEdgeAnchor(screen: b), shutterClosed: false, screenWidth: b.frame.width,
        basis: page.sizeBasis())).frame.origin
      XCTAssertEqual(try XCTUnwrap(page.placement()).frame.origin, placeOnB ? onB : underMarkOnB, "at its place on B")
    }
  }

  #if MODELPLAN_TEST_ONLY_SPI
  /// Rules 3 and 7: dragging a panel grown from Glance makes where it is dropped the user's own place. Window server: GUI leg.
  func testADragOfAGrownPanelMakesTheDropItsPlace() throws {
    let session = CockpitShellSession()
    session.nextGlance = .glanceExpand(CGRect(x: 600, y: a.visibleFrame.maxY - 406, width: 352, height: 396))
    let page = try page(session: session, click: nil, target: a.frame, reduceMotion: true)
    defer { page.discard() }
    page.open()
    page.verificationWebView?.navigationDelegate = nil // the headless synthetic load must not discard the window
    XCTAssertNotNil(session.glanceGrown)
    let window = try XCTUnwrap(page.window)
    let grab = CGPoint(x: window.frame.minX + 60, y: window.frame.maxY - 30)
    let drop = CGPoint(x: grab.x - 300, y: grab.y - 40)
    page.titleDrag(.began, point: grab)
    page.titleDrag(.moved, point: drop)
    page.titleDrag(.ended, point: drop)
    XCTAssertNil(session.glanceGrown)
    XCTAssertTrue(session.detached)
    XCTAssertEqual(session.origin(for: key(a)), window.frame.origin)
  }
  #endif
}
