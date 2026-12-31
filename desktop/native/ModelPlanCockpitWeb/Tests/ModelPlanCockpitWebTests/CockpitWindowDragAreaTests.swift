// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanCockpitWeb

/// #3302: the area that moves the window, as a view alone: it draws nothing (D227, G3-99), reports a drag, and hands the
/// window to the system when asked to. On the real Deck: `CockpitMetalDragTests`.
@MainActor final class CockpitWindowDragAreaTests: XCTestCase {
  private func view() -> CockpitWindowDragArea { CockpitWindowDragArea(frame: NSRect(x: 0, y: 0, width: 390, height: 28)) }
  private func click(_ type: NSEvent.EventType, _ flags: NSEvent.ModifierFlags = []) throws -> NSEvent {
    try XCTUnwrap(NSEvent.mouseEvent(with: type, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
  }
  /// Whether the area paints any pixel: it is rendered into a clear bitmap and every alpha is read.
  private func paintsAnything(_ area: CockpitWindowDragArea) throws -> Bool {
    let rep = try XCTUnwrap(area.bitmapImageRepForCachingDisplay(in: area.bounds))
    area.cacheDisplay(in: area.bounds, to: rep)
    let data = try XCTUnwrap(rep.bitmapData), count = rep.bytesPerRow * rep.pixelsHigh
    return (0..<count).contains { data[$0] != 0 }
  }
  func testNothingIsDrawnAtRestOrWhileDragging() throws {
    let area = view()
    XCTAssertFalse(try paintsAnything(area))
    area.mouseDown(with: try click(.leftMouseDown))
    XCTAssertTrue(area.isDragging)
    XCTAssertFalse(try paintsAnything(area), "dragging draws no grip")
    area.mouseUp(with: try click(.leftMouseUp))
    XCTAssertFalse(area.isDragging)
  }
  func testDraggingReportsEveryPhaseOnce() throws {
    let area = view(); var phases: [CockpitWindowDragArea.Phase] = []
    area.event = { phase, _ in phases.append(phase) }
    area.mouseDown(with: try click(.leftMouseDown))
    area.mouseDragged(with: try click(.leftMouseDragged))
    area.mouseUp(with: try click(.leftMouseUp))
    area.mouseUp(with: try click(.leftMouseUp))
    XCTAssertEqual(phases, [.began, .moved, .ended])
  }
  func testAPressWhileTheDeckInputIsOwnedStartsNothing() throws {
    let area = view(); var phases: [CockpitWindowDragArea.Phase] = []
    area.event = { phase, _ in phases.append(phase) }
    area.inputOwned = { true }
    area.mouseDown(with: try click(.leftMouseDown))
    area.mouseDragged(with: try click(.leftMouseDragged))
    area.mouseUp(with: try click(.leftMouseUp))
    XCTAssertEqual(phases, [])
  }
  /// The system moves the window: this view reports the press and one release, and no step between.
  func testASystemDragReportsOnlyItsPressAndItsRelease() async throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 390, height: 28), styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let area = view(); var phases: [CockpitWindowDragArea.Phase] = [], given = 0, held = true
    window.contentView?.addSubview(area)
    area.event = { phase, _ in phases.append(phase) }
    area.systemMoves = { true }
    area.systemDrag = { _, _ in given += 1 }
    area.buttonHeld = { held }
    area.mouseDown(with: try click(.leftMouseDown))
    area.mouseDragged(with: try click(.leftMouseDragged))
    XCTAssertEqual(given, 1, "the window server has the press")
    XCTAssertEqual(phases, [.began])
    // The window server may keep the release to itself: the button being up ends the drag.
    held = false
    for _ in 0..<200 where area.isDragging { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(phases, [.began, .ended])
    area.mouseUp(with: try click(.leftMouseUp))
    XCTAssertEqual(phases, [.began, .ended], "a release that does arrive is not a second one")
  }
  func testNewDisplayPlacementSurvivesReleaseOfACancelledSystemDrag() async throws {
    _ = NSApplication.shared
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let html = Data("<!doctype html><title>synthetic</title>".utf8)
    try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: [
      "schemaVersion": 1, "edition": "official", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)],
    ])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)

    // Keep both synthetic displays beyond the real menu bars so AppKit cannot constrain the frames.
    let left = ((NSScreen.screens.map(\.frame.maxX).max() ?? 0) + 100).rounded(.up)
    let frame = CGRect(x: left, y: 0, width: 1512, height: 982)
    let a = CockpitScreen(frame: frame, visibleFrame: frame, identity: "A")
    let b = CockpitScreen(frame: frame.offsetBy(dx: frame.width, dy: 0), visibleFrame: frame.offsetBy(dx: frame.width, dy: 0), identity: "B")
    let session = CockpitShellSession()
    let start = CGPoint(x: left + 100, y: 100)
    session.remember(start, arrangement: CockpitDeckPlacement.key(for: a), on: a.frame)
    var target = a.frame
    let page = CockpitWindowController(bundle: bundle, context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1),
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: true, skin: .teBlack), shellSession: session,
      anchor: { CGRect(x: left + 700, y: 958, width: 28, height: 24) }, statusScreen: { target })
    page.screens = { [a, b] }
    defer { page.discard() }
    page.open()
    let window = try XCTUnwrap(page.window)
    let area = try XCTUnwrap(page.dragRegion)
    XCTAssertEqual(window.frame.origin, start)
    let heldPoll = expectation(description: "The drag monitor completed a held-button iteration")
    var signalled = false
    area.buttonHeld = {
      if !signalled {
        signalled = true
        // The monitor calls holdPutBack synchronously before the main queue can run this block.
        DispatchQueue.main.async { heldPoll.fulfill() }
      }
      return true
    }
    area.systemDrag = { window, _ in window.setFrameOrigin(CGPoint(x: start.x + 50, y: start.y)) }
    area.mouseDown(with: try click(.leftMouseDown))
    XCTAssertTrue(area.isDragging)
    XCTAssertNotEqual(window.frame.origin, start)

    target = b.frame
    page.goHome()
    XCTAssertFalse(area.isDragging)
    let placed = window.frame
    XCTAssertTrue(b.frame.intersects(placed))
    // The window server can still move the Deck while the button is held.
    window.setFrameOrigin(start)
    XCTAssertNotEqual(window.frame, placed)
    await fulfillment(of: [heldPoll], timeout: 3)
    XCTAssertEqual(window.frame, placed)

    window.setFrameOrigin(CGPoint(x: start.x + 50, y: start.y))
    area.mouseUp(with: try click(.leftMouseUp))
    XCTAssertEqual(window.frame, placed)
  }
  func testARightClickAndAControlClickReachTheContextMenuAndStartNoDrag() throws {
    let area = view(); var asked = 0, phases: [CockpitWindowDragArea.Phase] = []
    area.contextMenu = { _ in asked += 1 }
    area.event = { phase, _ in phases.append(phase) }
    area.rightMouseDown(with: try click(.rightMouseDown))
    XCTAssertEqual(asked, 1)
    area.mouseDown(with: try click(.leftMouseDown, .control))
    area.mouseUp(with: try click(.leftMouseUp, .control))
    XCTAssertEqual(asked, 2)
    XCTAssertEqual(phases, [])
  }
}
