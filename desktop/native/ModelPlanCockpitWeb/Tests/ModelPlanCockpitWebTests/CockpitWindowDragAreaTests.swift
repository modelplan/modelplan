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
