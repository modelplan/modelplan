// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@testable import ModelPlanCockpitWeb

/// #3261: the detached cycle of the WP-17 measurement, once, in the pull request's ordinary GUI tests. The measurement
/// itself runs only when asked for, so a change of where the Deck opens left it counting nothing (#3089). Both move the
/// Deck with `dragOffTheMark`. The page is synthetic, so this needs no CLI and no official cockpit and never skips.
@MainActor final class CockpitDetachedDeckTests: XCTestCase {
  /// The user's way off the mark: press the free metal beside the logo, pull towards the middle of the display, let go. #2624: only this
  /// is remembered; the detach key, Center and Move to display last until the Deck closes.
  static func dragOffTheMark(_ page: CockpitWindowController) throws {
    let window = try XCTUnwrap(page.window), content = try XCTUnwrap(window.contentView)
    let area = try XCTUnwrap(content.subviews.compactMap { $0 as? CockpitWindowDragArea }.first, "the Deck has its drag area")
    // Between the logo and the range control: free on the native Deck and on a page that draws its own shell.
    let free = try XCTUnwrap(page.layout).scaledTitleDragFrame
    let grab = content.convert(CGPoint(x: free.midX, y: free.midY), to: nil)
    XCTAssertIdentical(content.hitTest(try XCTUnwrap(content.superview).convert(grab, from: nil)), area, "a press reaches the drag area")
    let start = window.convertPoint(toScreen: grab)
    let inward: CGFloat = window.frame.midX > (window.screen?.visibleFrame.midX ?? window.frame.midX) ? -180 : 180
    let end = CGPoint(x: start.x + inward, y: start.y - 120)
    // The window follows the pointer, so each event's place in the window is taken when it is sent.
    func event(_ type: NSEvent.EventType, at point: CGPoint) throws -> NSEvent {
      try XCTUnwrap(NSEvent.mouseEvent(with: type, location: window.convertPoint(fromScreen: point), modifierFlags: [], timestamp: 0,
                                       windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }
    area.mouseDown(with: try event(.leftMouseDown, at: start))
    area.mouseDragged(with: try event(.leftMouseDragged, at: end))
    area.mouseUp(with: try event(.leftMouseUp, at: end))
  }

  /// One TE Deck window on the real display, on the app's shared session. Each open after a close builds a new one.
  private func deck(_ bundle: VerifiedCockpitBundle, _ session: CockpitShellSession, mark: CGRect, display: CGRect) throws -> CockpitWindowController {
    let page = CockpitWindowController(bundle: bundle, context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1),
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: true, skin: .teBlack), shellSession: session,
      anchor: { mark }, statusScreen: { display }, openPoint: { nil })
    addTeardownBlock { @MainActor in page.discard() }
    return page
  }

  private func syntheticTEBundle() throws -> VerifiedCockpitBundle {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("detached-deck-" + UUID().uuidString)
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

  func testADeckDraggedOffTheMarkOpensDetachedAgain() throws {
    _ = NSApplication.shared
    let screen = try XCTUnwrap(NSScreen.main, "a window server")
    let mark = CGRect(x: screen.visibleFrame.maxX - 200, y: screen.visibleFrame.maxY, width: 28, height: 24)
    let bundle = try syntheticTEBundle(), session = CockpitShellSession()

    let first = try deck(bundle, session, mark: mark, display: screen.frame)
    first.open()
    XCTAssertTrue(first.isAttached, "never dragged: under the mark")
    let home = try XCTUnwrap(first.window).frame
    try Self.dragOffTheMark(first)
    XCTAssertFalse(first.isAttached, "the drag detaches the Deck")
    let place = try XCTUnwrap(first.window).frame
    XCTAssertFalse(CockpitDeckPlacement.snaps(place, to: home), "fixture: dropped clear of the place under the mark")
    first.closeAnimated()

    let next = try deck(bundle, session, mark: mark, display: screen.frame)
    next.open()
    XCTAssertFalse(next.isAttached, "the next open is detached")
    XCTAssertEqual(try XCTUnwrap(next.window).frame.origin, place.origin, "at the place it was dragged to")
    next.closeAnimated()
  }
}
