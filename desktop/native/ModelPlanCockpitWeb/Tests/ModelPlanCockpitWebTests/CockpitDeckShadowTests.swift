// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore
import XCTest

@testable import ModelPlanCockpitWeb

final class CockpitDeckShadowTests: XCTestCase {
  @MainActor func testDeckUsesOneOuterShadowAcrossAttachmentChanges() throws {
    _ = NSApplication.shared
    let panel = CockpitPanel(contentRect: CGRect(x: 50, y: 50, width: 220, height: 180),
                             styleMask: [.borderless], backing: .buffered, defer: false)
    panel.isReleasedWhenClosed = false
    defer { panel.close() }
    panel.hasShadow = true
    XCTAssertTrue(panel.hasShadow)
    let hull = CGRect(x: 14, y: 12, width: 190, height: 130)
    panel.updateDeckShadow(hull: hull, radius: 15, detached: false)

    let shadow = try XCTUnwrap(panel.deckShadow)
    XCTAssertEqual(panel.childWindows?.count, 1)
    XCTAssertTrue(shadow.parent === panel)
    XCTAssertTrue(shadow.ignoresMouseEvents)
    XCTAssertTrue(shadow.frame.contains(panel.convertToScreen(hull)))
    XCTAssertFalse(panel.hasShadow)
    XCTAssertFalse(shadow.hasShadow)
    XCTAssertFalse(shadow.canBecomeKey)
    let layers = try XCTUnwrap(shadow.contentView?.layer?.sublayers)
    XCTAssertEqual(layers.count, 1)
    let layer = try XCTUnwrap(layers.first)
    let visibleHull = panel.convertToScreen(hull)
    for detached in [false, true, false] {
      panel.updateDeckShadow(hull: hull, radius: 15, detached: detached)
      panel.hasShadow = true
      XCTAssertFalse(panel.hasShadow)
      XCTAssertFalse(shadow.hasShadow)
      XCTAssertTrue(panel.deckShadow === shadow)
      XCTAssertEqual(panel.childWindows?.count, 1)
      let casts = try XCTUnwrap(shadow.contentView?.layer?.sublayers)
      XCTAssertEqual(casts.count, 1)
      let cast = try XCTUnwrap(casts.first)
      XCTAssertTrue(cast === layer)
      let expected: (offset: CGSize, radius: CGFloat, opacity: Float) = detached
        ? (CGSize(width: 13, height: -9.44), 15, 0.26)
        : (CGSize(width: 9, height: -6.53), 11, 0.18)
      XCTAssertEqual(cast.shadowOffset, expected.offset)
      XCTAssertEqual(cast.shadowRadius, expected.radius)
      XCTAssertEqual(cast.shadowOpacity, expected.opacity)
      let path = try XCTUnwrap(cast.shadowPath)
      XCTAssertEqual(shadow.convertToScreen(path.boundingBoxOfPath), visibleHull)
      XCTAssertEqual(shadow.frame, visibleHull.insetBy(dx: -73, dy: -73))
    }

    panel.alphaValue = 0.4
    panel.level = .floating
    XCTAssertEqual(shadow.alphaValue, panel.alphaValue)
    XCTAssertEqual(shadow.level, panel.level)
  }
}
