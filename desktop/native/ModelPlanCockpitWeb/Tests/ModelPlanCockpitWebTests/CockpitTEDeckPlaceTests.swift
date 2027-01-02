// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import QuartzCore
import XCTest

@testable import ModelPlanCockpitWeb

/// #2634, the place rules and the two-display rows of the table in #2624, on the real controller with the TE Deck: one place
/// per display, changed only by the user's drag; let go near the place under the mark it counts as never dragged; a press on
/// another display brings the open Deck to its place there; an unplugged display. The pure rules: `CockpitDeckPlacementTests`.
@MainActor final class CockpitTEDeckPlaceTests: XCTestCase {
  /// The two synthetic displays stand right of every real one. On top of a real display that is shorter than A, AppKit keeps
  /// the window below that display's menu bar (`CockpitPanel.constrainFrameRect` judges the real displays), so a drop near
  /// the top of A ended elsewhere: the hosted Mac did that.
  private static let left = ((NSScreen.screens.map(\.frame.maxX).max() ?? 0) + 100).rounded(.up)
  /// A: the built-in display with the mark. B: a larger display to its right.
  private var a: CockpitScreen {
    .init(frame: CGRect(x: Self.left, y: 0, width: 1512, height: 982), visibleFrame: CGRect(x: Self.left, y: 0, width: 1512, height: 949), identity: "A")
  }
  private var b: CockpitScreen {
    .init(frame: CGRect(x: Self.left + 1512, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: Self.left + 1512, y: 0, width: 2560, height: 1415), identity: "B")
  }
  private var mark: CGRect { CGRect(x: Self.left + 700, y: 949, width: 28, height: 24) }
  private var placeOnA: CGPoint { CGPoint(x: Self.left + 100, y: 100) }
  private var placeOnB: CGPoint { CGPoint(x: Self.left + 2000, y: 300) }

  /// What the app tells the controller: the connected displays and the display of the press (`cockpitStatusScreen`).
  @MainActor private final class Desk {
    var displays: [CockpitScreen]
    var target: CGRect
    init(_ displays: [CockpitScreen], target: CockpitScreen) { self.displays = displays; self.target = target.frame }
  }
  private func deck(_ desk: Desk, _ session: CockpitShellSession, reduceMotion: Bool = true,
                    signals: CockpitSystemSignalSource? = nil) throws -> CockpitWindowController {
    _ = NSApplication.shared
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("te-deck-place-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("<!doctype html><title>synthetic</title>".utf8)
    try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: [
      "schemaVersion": 1, "edition": "official", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)],
    ])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
    let mark = self.mark
    let page = CockpitWindowController(bundle: bundle, context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1),
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: reduceMotion, skin: .teBlack), shellSession: session,
      anchor: { mark }, statusScreen: { desk.target }, openPoint: { nil }, systemSignals: signals)
    page.screens = { desk.displays }
    page.onDisplayTaken = { desk.target = $0 }
    return page
  }
  private func remember(_ origin: CGPoint, on screen: CockpitScreen, in session: CockpitShellSession) {
    session.remember(origin, arrangement: CockpitDeckPlacement.key(for: screen), on: screen.frame)
  }
  private func place(on screen: CockpitScreen, in session: CockpitShellSession) -> CGPoint? {
    session.origin(for: CockpitDeckPlacement.key(for: screen), on: screen.frame)
  }
  /// The place of a Deck that was never dragged on `screen`.
  private func underMark(_ screen: CockpitScreen, connected: [CockpitScreen]? = nil) throws -> CGRect {
    let anchor = screen.frame.intersects(mark) ? mark : CockpitShellLayout.menuBarEdgeAnchor(screen: screen)
    return try XCTUnwrap(CockpitShellLayout.fit(usable: screen.visibleFrame, anchor: anchor,
                                                basis: CockpitSizeBasis(screens: connected ?? [a, b]))).frame
  }
  /// Drags the title strip until the Deck's top-left corner is at that of `frame`, and lets go.
  private func drag(_ page: CockpitWindowController, to frame: CGRect) throws {
    let start = try XCTUnwrap(page.window).frame
    let grab = CGPoint(x: start.minX + 60, y: start.maxY - 30)
    let drop = CGPoint(x: grab.x + frame.minX - start.minX, y: grab.y + frame.maxY - start.maxY)
    page.titleDrag(.began, point: grab)
    page.titleDrag(.moved, point: drop)
    XCTAssertEqual(try XCTUnwrap(page.window).frame, frame, "fixture: the window is where the pointer took it")
    page.titleDrag(.ended, point: drop)
  }

  /// Center and Move to display fly an attached Deck to its new place (`keyDetachBurn`, also under Reduce Motion). Until it
  /// lands the window is still near its attached place, so its frame then says nothing about where the command put it.
  /// The flight is stepped to its end here, not waited for: a turn of the run loop also loads the synthetic page, which has
  /// no `src/main.js`, and a page that cannot load is discarded with its window.
  private func land(_ page: CockpitWindowController, _ message: String) throws {
    if page.animation.isMoving { _ = page.animation.stepMotion(at: .infinity) }
    XCTAssertFalse(page.animation.isMoving, "fixture: the Deck landed, \(message)")
    XCTAssertEqual(try XCTUnwrap(page.window).frame, try XCTUnwrap(page.placement()).frame, "fixture: where the command put it, \(message)")
  }

  /// "Place: one per display, changed only by dragging": Center, Move to display, the detach key and a close move or end the
  /// open Deck and write nothing.
  func testOnlyTheUsersDragChangesAPlace() throws {
    let desk = Desk([a, b], target: a), session = CockpitShellSession()
    let page = try deck(desk, session)
    defer { page.discard() }
    page.open()
    XCTAssertTrue(page.isAttached, "never dragged")
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame, try underMark(a))
    page.setAttached(false)
    XCTAssertFalse(session.hasRecords, "the detach key writes nothing")
    let home = try underMark(a)
    try drag(page, to: CGRect(origin: placeOnA, size: home.size))
    XCTAssertEqual(place(on: a, in: session), placeOnA, "the drag does")
    page.centerCockpit()
    XCTAssertNotEqual(try XCTUnwrap(page.placement()).frame.origin, placeOnA, "centred")
    page.centerCockpit(onDisplay: b.frame)
    XCTAssertTrue(b.frame.contains(try XCTUnwrap(page.placement()).frame), "a relayout keeps it where the command put it")
    XCTAssertNil(place(on: b, in: session))
    page.closeAnimated()
    XCTAssertEqual(place(on: a, in: session), placeOnA)
    XCTAssertNil(place(on: b, in: session), "a close remembers nothing")
    for (screen, expected) in [(a, placeOnA), (b, try underMark(b).origin)] {
      desk.target = screen.frame
      let next = try deck(desk, session)
      defer { next.discard() }
      next.open()
      XCTAssertEqual(try XCTUnwrap(next.placement()).frame.origin, expected, "the next open on \(screen.frame)")
    }
  }

  /// "Dropped within 32 pt of that place it snaps and counts as never dragged", on the display it is let go on, wherever the
  /// drag began and whichever display the app aimed at; the other display keeps its place. It does not close and does not
  /// become the Glance.
  func testADropNearThePlaceUnderTheMarkResetsThatDisplayOnly() throws {
    for (from, to) in [(a, a), (a, b), (b, a), (b, b)] {
      for (offset, snaps) in [(CGVector(dx: 20, dy: -20), true), (CGVector(dx: 0, dy: -36), false)] {
        let state = "from \(from.identity ?? "") to \(to.identity ?? ""), \(offset)"
        let desk = Desk([a, b], target: from), session = CockpitShellSession()
        remember(placeOnA, on: a, in: session); remember(placeOnB, on: b, in: session)
        let page = try deck(desk, session)
        defer { page.discard() }
        page.open()
        XCTAssertFalse(page.isAttached, "fixture: at its place, \(state)")
        let home = try underMark(to), dropped = home.offsetBy(dx: offset.dx, dy: offset.dy)
        try drag(page, to: dropped)
        XCTAssertEqual(page.isAttached, snaps, state)
        XCTAssertEqual(place(on: to, in: session), snaps ? nil : dropped.origin, state)
        XCTAssertEqual(try XCTUnwrap(page.placement()).frame, snaps ? home : dropped, state)
        let other = to == a ? b : a
        XCTAssertEqual(place(on: other, in: session), other == a ? placeOnA : placeOnB, "the other display, \(state)")
        XCTAssertFalse(page.isClosing, state)
        XCTAssertEqual(desk.target, to.frame, state)
      }
    }
  }

  /// "press a cell, row or key on this display | Deck open on another display | the Deck moves to its place on this display".
  func testAPressOnAnotherDisplayBringsTheOpenDeckToItsPlaceThere() throws {
    for dragged in [false, true] {
      let desk = Desk([a, b], target: a), session = CockpitShellSession()
      remember(placeOnA, on: a, in: session)
      if dragged { remember(placeOnB, on: b, in: session) }
      let page = try deck(desk, session)
      defer { page.discard() }
      page.open()
      desk.target = b.frame
      page.goHome()
      XCTAssertEqual(page.isAttached, !dragged)
      let home = try underMark(b).origin
      XCTAssertEqual(try XCTUnwrap(page.placement()).frame.origin, dragged ? placeOnB : home, "its place on B, dragged \(dragged)")
      desk.target = a.frame
      page.goHome()
      XCTAssertEqual(try XCTUnwrap(page.placement()).frame.origin, placeOnA, "and back to its place on A")
      XCTAssertEqual(place(on: a, in: session), placeOnA)
      XCTAssertEqual(place(on: b, in: session), dragged ? placeOnB : nil, "a move writes nothing")
      XCTAssertNil(session.openingDisplay)
    }
  }

  /// "pull the Glance down | becomes the Deck where you let go, and remembers it": from a closed Deck, and with the Deck open on
  /// the other display.
  func testAPulledGlanceIsRememberedWhereItWasLetGo() throws {
    let released = CGRect(x: Self.left + 2600, y: 800, width: 368, height: 424)
    for open in [false, true] {
      let desk = Desk([a, b], target: a), session = CockpitShellSession()
      let page = try deck(desk, session)
      defer { page.discard() }
      if open { page.open() }
      desk.target = b.frame
      session.nextGlance = .glanceReleased(released)
      if open { page.goHome() } else { page.open() }
      XCTAssertNil(session.nextGlance)
      let frame = try XCTUnwrap(page.placement()).frame
      XCTAssertEqual(frame, CockpitDeckPlacement.grownFrame(from: released, size: frame.size, displays: [a, b]), "open \(open)")
      XCTAssertEqual(place(on: b, in: session), frame.origin, "open \(open)")
      XCTAssertNil(place(on: a, in: session))
      XCTAssertFalse(page.isAttached)
    }
  }

  /// A removed display: the open Deck takes its own place on the display that is left, also when that one moves to where
  /// the lost one stood, and nothing is written; the display that comes back has its place again.
  func testAnUnpluggedDisplayGivesTheDeckBackToTheOtherDisplaysPlace() throws {
    let moved = CockpitScreen(frame: CGRect(x: Self.left, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: Self.left, y: 0, width: 2560, height: 1415), identity: "B")
    let desk = Desk([a, b], target: a), session = CockpitShellSession()
    remember(placeOnA, on: a, in: session); remember(placeOnB, on: b, in: session)
    let page = try deck(desk, session)
    defer { page.discard() }
    page.open()
    XCTAssertFalse(page.leaveRemovedDisplay(), "both displays are there")
    desk.displays = [moved]; desk.target = moved.frame
    XCTAssertTrue(page.leaveRemovedDisplay())
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame.origin, CGPoint(x: placeOnB.x - 1512, y: placeOnB.y), "its place on B, where B is now")
    XCTAssertFalse(page.leaveRemovedDisplay(), "once")
    desk.displays = [a, b]; desk.target = a.frame
    page.goHome()
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame.origin, placeOnA, "A is back")
    XCTAssertEqual(place(on: b, in: session), placeOnB)
    // Only the lost display had a place: under the mark on the one that is left.
    let lone = Desk([a, b], target: b), only = CockpitShellSession()
    remember(placeOnB, on: b, in: only)
    let second = try deck(lone, only)
    defer { second.discard() }
    second.open()
    lone.displays = [a]; lone.target = a.frame
    XCTAssertTrue(second.leaveRemovedDisplay())
    XCTAssertTrue(second.isAttached)
    XCTAssertNil(place(on: a, in: only))
    XCTAssertEqual(place(on: b, in: only), placeOnB)
  }

  /// The same rule on the app's own path: with `systemSignals` the page has no screen observer, so the two display signals
  /// must do it. The Deck was attached, dragged or centred on A when A went.
  func testTheAppsDisplaySignalsTakeTheDeckOffARemovedDisplay() throws {
    for start in ["attached", "dragged", "centred"] {
      for recorded in [false, true] {
        let state = "\(start), a place on B \(recorded)"
        let desk = Desk([a, b], target: a), session = CockpitShellSession()
        if recorded { remember(placeOnB, on: b, in: session) }
        var send: (@MainActor (CockpitSystemSignal) -> Void)?
        let page = try deck(desk, session, signals: { handler in send = handler; return {} })
        defer { page.discard() }
        page.open()
        XCTAssertTrue(page.isAttached, "fixture: no place on A, \(state)")
        if start != "attached" { try drag(page, to: CGRect(origin: placeOnA, size: try underMark(a).size)) }
        if start == "centred" { page.centerCockpit() }
        let signal = try XCTUnwrap(send, "the page takes the app's signals")
        desk.displays = [b]; desk.target = b.frame
        let home = try underMark(b, connected: [b])
        for (name, event) in [("changed", CockpitSystemSignal.displaysChanged), ("settled", .displaysSettled)] {
          signal(event)
          let at = "\(state), \(name)"
          XCTAssertEqual(page.isAttached, !recorded, at)
          let frame = try XCTUnwrap(page.window).frame
          XCTAssertEqual(frame, CGRect(origin: recorded ? placeOnB : home.origin, size: home.size), at)
          XCTAssertEqual(try XCTUnwrap(page.placement()).frame, frame, at)
          XCTAssertEqual(place(on: a, in: session), start == "attached" ? nil : placeOnA, "A's place, \(at)")
          XCTAssertEqual(place(on: b, in: session), recorded ? placeOnB : nil, "B's place, \(at)")
        }
      }
    }
  }

  /// Center, Move to display and the detach key put the Deck somewhere on B. B then gets another frame: A is unplugged and B
  /// takes its corner, or the two are swapped, or B only moves down. The Deck keeps its distance from B's top-left corner.
  func testADeckACommandPlacedFollowsItsDisplay() throws {
    func display(_ like: CockpitScreen, x: CGFloat, y: CGFloat) -> CockpitScreen {
      let by = CGVector(dx: x - like.frame.minX, dy: y - like.frame.minY)
      return .init(frame: like.frame.offsetBy(dx: by.dx, dy: by.dy), visibleFrame: like.visibleFrame.offsetBy(dx: by.dx, dy: by.dy), identity: like.identity)
    }
    let first = display(b, x: Self.left, y: 0)
    let arrangements: [(String, [CockpitScreen], CockpitScreen)] = [
      ("A unplugged", [first], first),
      ("swapped", [first, display(a, x: Self.left + 2560, y: 0)], first),
      ("B lower", [a, display(b, x: b.frame.minX, y: -700)], display(b, x: b.frame.minX, y: -700)),
    ]
    let commands: [(String, CockpitScreen, @MainActor (CockpitWindowController, CGRect) -> Void)] = [
      ("Center", b, { page, _ in page.centerCockpit() }),
      ("Move to display", a, { page, target in page.centerCockpit(onDisplay: target) }),
      ("detach key", b, { page, _ in page.setAttached(false) }),
    ]
    for (command, openedOn, run) in commands {
      for (arrangement, displays, now) in arrangements {
        let state = "\(command), \(arrangement)"
        let desk = Desk([a, b], target: openedOn), session = CockpitShellSession()
        var send: (@MainActor (CockpitSystemSignal) -> Void)?
        let page = try deck(desk, session, signals: { handler in send = handler; return {} })
        defer { page.discard() }
        page.open()
        run(page, b.frame)
        try land(page, state)
        let before = try XCTUnwrap(page.window).frame
        XCTAssertFalse(page.isAttached, "fixture, \(state)")
        XCTAssertTrue(b.visibleFrame.contains(before), "fixture: on B, \(state)")
        let signal = try XCTUnwrap(send, "the page takes the app's signals")
        desk.displays = displays; desk.target = displays[0].frame
        for (name, event) in [("changed", CockpitSystemSignal.displaysChanged), ("settled", .displaysSettled)] {
          signal(event)
          let at = "\(state), \(name)"
          let frame = try XCTUnwrap(page.window).frame
          XCTAssertEqual(frame.minX - now.frame.minX, before.minX - b.frame.minX, "from B's left edge, \(at)")
          XCTAssertEqual(now.frame.maxY - frame.maxY, b.frame.maxY - before.maxY, "from B's top edge, \(at)")
          XCTAssertTrue(now.visibleFrame.contains(frame), "fully visible on B, \(at)")
          XCTAssertEqual(try XCTUnwrap(page.placement()).frame, frame, at)
          XCTAssertFalse(page.isAttached, at)
          XCTAssertFalse(session.hasRecords, "nothing is written, \(at)")
        }
      }
    }
  }

  /// #3156: A and B swap positions under an open Deck that stands where the user dragged it on B. Its old coordinates lie
  /// on A then, with or without a place on A: it stays on B, at the same distance from B's top-left corner, and no record
  /// changes. It was dragged in this open, opened at the dragged place, or pulled from Glance.
  func testADraggedDeckFollowsItsDisplayWhenTheDisplaysSwap() throws {
    func display(_ like: CockpitScreen, x: CGFloat) -> CockpitScreen {
      let dx = x - like.frame.minX
      return .init(frame: like.frame.offsetBy(dx: dx, dy: 0), visibleFrame: like.visibleFrame.offsetBy(dx: dx, dy: 0), identity: like.identity)
    }
    let newB = display(b, x: Self.left), newA = display(a, x: Self.left + 2560)
    let dropped = CGPoint(x: Self.left + 2800, y: 300)
    for start in ["dragged now", "opened at its place", "pulled from Glance"] {
      for placeOnOther in [false, true] {
        let state = "\(start), a place on A \(placeOnOther)"
        let desk = Desk([a, b], target: start == "dragged now" ? a : b), session = CockpitShellSession()
        if placeOnOther { remember(placeOnA, on: a, in: session) }
        if start == "opened at its place" { remember(dropped, on: b, in: session) }
        if start == "pulled from Glance" { session.nextGlance = .glanceReleased(CGRect(x: dropped.x, y: dropped.y, width: 368, height: 424)) }
        var send: (@MainActor (CockpitSystemSignal) -> Void)?
        let page = try deck(desk, session, signals: { handler in send = handler; return {} })
        defer { page.discard() }
        page.open()
        if start == "dragged now" { try drag(page, to: CGRect(origin: dropped, size: try underMark(b).size)) }
        let before = try XCTUnwrap(page.window).frame
        let record = try XCTUnwrap(place(on: b, in: session), "fixture: B has the Deck's place, \(state)")
        XCTAssertFalse(page.isAttached, "fixture, \(state)")
        XCTAssertEqual(before.origin, record, "fixture: it stands at that place, \(state)")
        XCTAssertEqual(CockpitScreenSelection.overlapping(before, in: [newA, newB])?.identity, "A", "fixture: the old coordinates are on A, \(state)")
        let signal = try XCTUnwrap(send, "the page takes the app's signals")
        let swaps: [(String, [CockpitScreen], CGRect)] = [
          ("swapped", [newA, newB], before.offsetBy(dx: newB.frame.minX - b.frame.minX, dy: 0)), ("swapped back", [a, b], before),
        ]
        for (arrangement, displays, expected) in swaps {
          desk.displays = displays; desk.target = displays[0].frame
          for (name, event) in [("changed", CockpitSystemSignal.displaysChanged), ("settled", .displaysSettled)] {
            signal(event)
            let at = "\(state), \(arrangement), \(name)"
            XCTAssertEqual(try XCTUnwrap(page.window).frame, expected, at)
            XCTAssertEqual(try XCTUnwrap(page.placement()).frame, expected, at)
            XCTAssertFalse(page.isAttached, at)
            XCTAssertEqual(place(on: b, in: session), record, "B's place, \(at)")
            XCTAssertEqual(place(on: a, in: session), placeOnOther ? placeOnA : nil, "A's place, \(at)")
          }
        }
      }
    }
  }

  /// A click on the title strip is no drag: a Deck that Center put somewhere stays there, and the dragged place stays too.
  func testAClickOnTheTitleStripChangesNoPlace() throws {
    let desk = Desk([a, b], target: a), session = CockpitShellSession()
    let page = try deck(desk, session)
    defer { page.discard() }
    page.open()
    try drag(page, to: CGRect(origin: placeOnA, size: try underMark(a).size))
    page.centerCockpit()
    let centred = try XCTUnwrap(page.window).frame
    XCTAssertNotEqual(centred.origin, placeOnA, "fixture: centred")
    let press = CGPoint(x: centred.minX + 60, y: centred.maxY - 30)
    page.titleDrag(.began, point: press)
    page.titleDrag(.ended, point: press)
    XCTAssertEqual(place(on: a, in: session), placeOnA)
    XCTAssertEqual(try XCTUnwrap(page.window).frame, centred)
    XCTAssertEqual(try XCTUnwrap(page.placement()).frame, centred, "a relayout keeps it there too")
    XCTAssertFalse(page.isAttached)
  }

  /// A click on the title strip while an attached Deck still flies to its new place ends the flight: the Deck stands where
  /// it stopped, and a later layout does not take it on to the landing. The detach key flies with motion on, Center also
  /// under Reduce Motion.
  func testAClickDuringADetachKeepsTheDeckWhereItStopped() throws {
    for detachKey in [true, false] {
      let state = detachKey ? "the detach key" : "Center"
      let desk = Desk([a, b], target: a), session = CockpitShellSession()
      let page = try deck(desk, session, reduceMotion: !detachKey)
      defer { page.discard() }
      page.open()
      let window = try XCTUnwrap(page.window), home = window.frame
      if detachKey { page.setAttached(false) } else { page.centerCockpit() }
      XCTAssertTrue(page.animation.isMoving, "fixture: in flight, \(state)")
      let landing = try XCTUnwrap(page.placement()).frame
      _ = page.animation.stepMotion(at: CACurrentMediaTime() + 0.3) // half of the 0.6 s flight
      let stopped = window.frame
      XCTAssertNotEqual(stopped.origin, home.origin, "fixture: it has left, \(state)")
      XCTAssertNotEqual(stopped.origin, landing.origin, "fixture: it has not landed, \(state)")
      let press = CGPoint(x: stopped.minX + 60, y: stopped.maxY - 30)
      page.titleDrag(.began, point: press)
      page.titleDrag(.ended, point: press)
      XCTAssertFalse(page.animation.isMoving, state)
      XCTAssertEqual(window.frame, stopped, state)
      XCTAssertEqual(try XCTUnwrap(page.placement()).frame, stopped, "a layout keeps it there, \(state)")
      page.applyLayout()
      XCTAssertEqual(window.frame, stopped, state)
      XCTAssertFalse(page.isAttached, state)
      XCTAssertFalse(session.hasRecords, "nothing is written, \(state)")
    }
  }

  /// A place that is mostly off screen is shown pulled into view, and stays what the user made it.
  func testAPlaceOffScreenIsPulledIntoViewWithoutBeingRewritten() throws {
    let desk = Desk([a, b], target: a), session = CockpitShellSession()
    remember(CGPoint(x: -9000, y: 9000), on: a, in: session)
    let page = try deck(desk, session)
    defer { page.discard() }
    page.open()
    let frame = try XCTUnwrap(page.placement()).frame
    XCTAssertGreaterThanOrEqual(CockpitScreenSelection.visibleFraction(frame, in: [a.visibleFrame]), 0.5)
    XCTAssertEqual(place(on: a, in: session), CGPoint(x: -9000, y: 9000))
  }
}
