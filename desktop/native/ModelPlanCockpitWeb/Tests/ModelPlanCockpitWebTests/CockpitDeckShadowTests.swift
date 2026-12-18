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
    XCTAssertEqual(layers.count, 2)
    let visibleHull = panel.convertToScreen(hull)
    for detached in [false, true, false] {
      panel.updateDeckShadow(hull: hull, radius: 15, detached: detached)
      panel.hasShadow = true
      XCTAssertFalse(panel.hasShadow)
      XCTAssertFalse(shadow.hasShadow)
      XCTAssertTrue(panel.deckShadow === shadow)
      XCTAssertEqual(panel.childWindows?.count, 1)
      let casts = try XCTUnwrap(shadow.contentView?.layer?.sublayers)
      XCTAssertEqual(casts.count, 2)
      let expected: [(CGSize, CGFloat, Float)] = detached
        ? [(CGSize(width: 1, height: -2), 1.5, 0.20), (CGSize(width: 10, height: -16), 16, 0.22)]
        : [(CGSize(width: 0.5, height: -1), 1, 0.16), (CGSize(width: 5, height: -8), 10, 0.14)]
      for (index, cast) in casts.enumerated() where index < expected.count && index < layers.count {
        XCTAssertTrue(cast === layers[index])
        XCTAssertEqual(cast.shadowOffset, expected[index].0)
        XCTAssertEqual(cast.shadowRadius, expected[index].1)
        XCTAssertEqual(cast.shadowOpacity, expected[index].2)
        let path = try XCTUnwrap(cast.shadowPath)
        XCTAssertEqual(shadow.convertToScreen(path.boundingBoxOfPath), visibleHull)
      }
      XCTAssertEqual(shadow.frame, visibleHull.insetBy(dx: -80, dy: -80))
    }

    panel.alphaValue = 0.4
    panel.level = .floating
    XCTAssertEqual(shadow.alphaValue, panel.alphaValue)
    XCTAssertEqual(shadow.level, panel.level)
  }
}
