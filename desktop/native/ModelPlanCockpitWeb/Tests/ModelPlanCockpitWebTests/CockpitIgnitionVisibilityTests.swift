// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import WebKit
import XCTest

@testable import ModelPlanCockpitWeb

/// D204 v3 (G3-94, relates to G3-79): the ignition toggles an attached cockpit and brings a detached one to the
/// front. Here on the real controller: an open brings an already shown cockpit in front, the visibility rule, the
/// display an attached open uses on two displays, and the ignition's mouse-down no longer closing the attached cockpit
/// as an outside click (the root cause of G3-94: that close was followed by the mouse-up's open). Tests that need a
/// window skip without a display (window server: GUI leg).
@MainActor final class CockpitIgnitionVisibilityTests: XCTestCase {
  /// A: the built-in display with the menu bar and the status item. B: a larger display to its right.
  private let a = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 949))
  private let b = CockpitScreen(frame: CGRect(x: 1512, y: 0, width: 2560, height: 1440), visibleFrame: CGRect(x: 1512, y: 0, width: 2560, height: 1415))
  private let icon = CGRect(x: 1100, y: 949, width: 28, height: 24)
  private let pressOnB = CGPoint(x: 3990, y: 700)

  private func bundle() throws -> VerifiedCockpitBundle {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-ign-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("<!doctype html><title>synthetic</title>".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
  }
  private func page(session: CockpitShellSession? = nil, click: CGPoint?, target: CGRect? = nil) throws -> CockpitWindowController {
    _ = NSApplication.shared
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let icon = self.icon
    let page = CockpitWindowController(bundle: try bundle(), context: context, appearance: .init(theme: .night, locale: .en, profile: .full),
                                       shellSession: session ?? CockpitShellSession(), anchor: { icon },
                                       statusScreen: { target }, openPoint: { click })
    let displays = [a, b]
    page.screens = { displays }
    return page
  }

  /// The synthetic document is not the cockpit page; its load must not reach the controller.
  private func detachSyntheticLoad(_ page: CockpitWindowController) {
    (page.window?.contentView?.subviews.first as? WKWebView)?.navigationDelegate = nil
  }

  // MARK: visibility

  /// Visible only when ordered in, not minimised, on the active Space, not fully covered and the app not hidden.
  /// Partly covered keeps the occlusion state's `.visible`, so it counts as visible.
  func testVisibilityRule() {
    let seen = CockpitUserVisibility(onScreen: true, miniaturized: false, onActiveSpace: true, occluded: false, appHidden: false)
    XCTAssertTrue(seen.visible, "open and visible (also when partly covered)")
    var value = seen; value.onScreen = false
    XCTAssertFalse(value.visible, "closed")
    value = seen; value.occluded = true
    XCTAssertFalse(value.visible, "fully covered by other windows")
    value = seen; value.onActiveSpace = false
    XCTAssertFalse(value.visible, "on another Space")
    value = seen; value.miniaturized = true
    XCTAssertFalse(value.visible, "minimised")
    value = seen; value.appHidden = true
    XCTAssertFalse(value.visible, "app hidden")
  }

  /// A page that was never opened, and one that is closing, is not visible; an open one is.
  func testControllerVisibilityFollowsOpenAndClose() throws {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    _ = NSApplication.shared
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let page = CockpitWindowController(bundle: try bundle(), context: context,
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: false))
    defer { page.discard() }
    XCTAssertFalse(page.isVisibleToUser, "never opened")
    page.prewarm(); detachSyntheticLoad(page)
    XCTAssertFalse(page.isVisibleToUser, "a prewarmed page is not shown")
    page.open()
    XCTAssertTrue(page.isVisibleToUser, "opened in front of the user")
    page.requestClose()
    XCTAssertNotNil(page.window, "still fading")
    XCTAssertFalse(page.isVisibleToUser, "a closing cockpit is not visible")
  }

  /// Detached and covered by another window, an open (the ignition's press) brings it in front of that window and
  /// keeps it at its place; nothing closes.
  func testOpenBringsADetachedCoveredCockpitToTheFront() throws {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    _ = NSApplication.shared
    let session = CockpitShellSession()
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let page = CockpitWindowController(bundle: try bundle(), context: context,
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: true), shellSession: session)
    defer { page.discard() }
    page.open(); detachSyntheticLoad(page)
    let window = try XCTUnwrap(page.window)
    session.detached = true
    let place = window.frame
    let cover = NSPanel(contentRect: place.insetBy(dx: -20, dy: -20), styleMask: [.borderless], backing: .buffered, defer: false)
    cover.level = window.level; cover.isReleasedWhenClosed = false; cover.hidesOnDeactivate = false
    cover.orderFront(nil)
    defer { cover.close() }
    // The window server's on-screen list is front to back.
    func order() -> Bool? {
      let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [])
        .compactMap { $0[kCGWindowNumber as String] as? Int }
      guard let cockpit = list.firstIndex(of: window.windowNumber), let other = list.firstIndex(of: cover.windowNumber) else { return nil }
      return cockpit < other
    }
    // Hosted runners without a logged-in window server session list no on-screen windows; the order is then unknowable.
    guard order() != nil else { throw XCTSkip("the window server lists no on-screen windows here (GUI session needed)") }
    XCTAssertEqual(order(), false, "the other window covers the cockpit")
    page.open()
    XCTAssertEqual(order(), true, "the cockpit is in front again")
    XCTAssertNotNil(page.window, "and still open")
    XCTAssertEqual(window.frame, place, "at the same place")
  }

  // MARK: G3-94 root cause

  /// The ignition's mouse-down reached the attached cockpit's press monitor as an outside click and closed it; the
  /// button's action on mouse-up then opened it again. A press on the ignition is now left to the ignition.
  func testIgnitionPressIsNotAnOutsideClick() throws {
    guard let screen = NSScreen.main else { throw XCTSkip("needs a display") }
    _ = NSApplication.shared
    let usable = screen.visibleFrame
    let menuIcon = CGRect(x: usable.midX - 14, y: usable.maxY, width: 28, height: max(1, screen.frame.maxY - usable.maxY))
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let page = CockpitWindowController(bundle: try bundle(), context: context,
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: true), anchor: { menuIcon })
    defer { page.discard() }
    page.open(); detachSyntheticLoad(page)
    XCTAssertTrue(page.isAttached)
    let cockpit = try XCTUnwrap(page.window).frame
    let ignition = CGRect(x: usable.minX + 8, y: usable.minY + 8, width: 29, height: 29)
    XCTAssertFalse(cockpit.intersects(ignition), "the widget's ignition is outside the cockpit")
    page.ignitionFrame = { ignition }
    page.localPress(in: nil, at: CGPoint(x: ignition.midX, y: ignition.midY), eventType: .leftMouseDown)
    XCTAssertNotNil(page.window, "the ignition's mouse-down leaves the cockpit to the ignition's action")
    XCTAssertTrue(page.isVisibleToUser)
    page.localPress(in: nil, at: CGPoint(x: ignition.maxX + 40, y: ignition.midY), eventType: .leftMouseDown)
    XCTAssertNil(page.window, "a press elsewhere outside still closes the attached cockpit")
  }

  // MARK: two displays

  /// D627 (owner 12-08, supersedes G3-128): attached, the cockpit goes to the app's target display (the clicked icon's,
  /// else the widget's), whichever display the icon was last laid out on and whichever display is main. Without a
  /// target (no app) the icon's display; with neither, the first listed.
  func testAttachedScreenIsTheTargetDisplay() {
    let iconOnB = CGRect(x: 3660, y: 1415, width: 28, height: 25)
    for order in [[a, b], [b, a]] {
      XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: b.frame, anchor: icon, screens: order), b, "the widget's B, the icon on A")
      XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: a.frame, anchor: iconOnB, screens: order), a, "the widget's A, the icon on B")
      XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: b.frame, anchor: nil, screens: order), b, "icon hidden: still the target")
      XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: nil, anchor: iconOnB, screens: order), b, "no target: the icon's display")
    }
    XCTAssertEqual(CockpitScreenSelection.attachedScreen(target: nil, anchor: nil, screens: [b, a]), b, "nothing known: the first listed")
  }

  /// D627 (2): the ignition pressed on B (the widget's display) opens the attached cockpit on B even though the icon
  /// is reported on A: it drops from B's menu bar right edge, where the launch tower stands, not at B's top right.
  func testAttachedOpenFromTheWidgetOnTheSecondDisplayStaysThere() throws {
    let page = try page(click: pressOnB, target: b.frame)
    let (usable, anchor) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, b.visibleFrame, "the widget's display, not the icon's")
    XCTAssertEqual(anchor, CockpitShellLayout.menuBarEdgeAnchor(screen: b), "from B's menu bar edge")
    let placement = try XCTUnwrap(page.placement())
    XCTAssertTrue(CockpitShellLayout.bodyContained(placement.frame, in: b.visibleFrame))
    XCTAssertEqual(page.rackIcon(), CockpitShellLayout.menuBarEdgeAnchor(screen: b), "the launch tower hangs from that edge")
    // The same open with the widget on A: under the real icon there.
    let home = try self.page(click: CGPoint(x: 300, y: 300), target: a.frame)
    XCTAssertEqual(try XCTUnwrap(home.environment()).1, icon)
    XCTAssertEqual(home.rackIcon(), icon)
  }

  /// Detached: its own display (the remembered place), wherever the ignition was pressed.
  func testDetachedOpenStaysOnItsOwnDisplay() throws {
    let session = CockpitShellSession()
    let page = try page(session: session, click: pressOnB)
    session.detached = true
    // D204 + D500: the cockpit is taller than A's room (its flame hangs below). A remembered origin whose BODY is on screen
    // (under the top edge, only the flame below the bottom edge) is replayed as it was.
    // The home frame is the one on A (the display the replay lands on), not the open placement, which is on B (the click).
    let home = try XCTUnwrap(CockpitShellLayout.fit(usable: a.visibleFrame, anchor: icon, shutterClosed: false, screenWidth: a.frame.width)).frame
    let origin = CGPoint(x: 200, y: home.minY + 5)
    XCTAssertLessThan(origin.y, a.visibleFrame.minY, "the remembered flame hangs below A")
    session.remember(origin, arrangement: page.arrangement)
    let (usable, _) = try XCTUnwrap(page.environment())
    XCTAssertEqual(usable, a.visibleFrame)
    let placed = try XCTUnwrap(page.placement()).frame
    XCTAssertEqual(placed.origin, origin, "at its last position")
    XCTAssertTrue(CockpitShellLayout.bodyContained(placed, in: a.visibleFrame))
    // An origin whose body would leave the frame (bottom-flush: the body's top is above the menu bar) moves by the least needed.
    session.remember(CGPoint(x: 200, y: 0), arrangement: page.arrangement)
    let pulled = try XCTUnwrap(page.placement()).frame
    XCTAssertEqual(pulled.origin.x, 200); XCTAssertEqual(pulled.maxY, a.visibleFrame.maxY, accuracy: 1e-9, "only down, to the top edge")
  }

}
