// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore
import XCTest

@testable import ModelPlanCockpitWeb

final class CockpitDeckShadowTests: XCTestCase {
  @MainActor func testDeckUsesOneOuterShadowInBothFinishes() throws {
    _ = NSApplication.shared
    let panel = CockpitPanel(contentRect: CGRect(x: 50, y: 50, width: 220, height: 180),
                             styleMask: [.borderless], backing: .buffered, defer: false)
    panel.isReleasedWhenClosed = false
    defer { panel.close() }
    panel.hasShadow = true
    XCTAssertTrue(panel.hasShadow)
    let hull = CGRect(x: 14, y: 12, width: 190, height: 130)
    panel.updateDeckShadow(hull: hull, radius: 15, dark: false)

    let shadow = try XCTUnwrap(panel.deckShadow)
    XCTAssertEqual(panel.childWindows?.count, 1)
    XCTAssertTrue(shadow.parent === panel)
    XCTAssertTrue(shadow.ignoresMouseEvents)
    XCTAssertTrue(shadow.frame.contains(panel.convertToScreen(hull)))
    XCTAssertFalse(panel.hasShadow)
    XCTAssertFalse(shadow.hasShadow)
    XCTAssertFalse(shadow.canBecomeKey)
    let visibleHull = panel.convertToScreen(hull)
    for dark in [false, true, false] {
      panel.updateDeckShadow(hull: hull, radius: 15, dark: dark)
      panel.hasShadow = true
      XCTAssertFalse(panel.hasShadow)
      XCTAssertFalse(shadow.hasShadow)
      XCTAssertTrue(panel.deckShadow === shadow)
      XCTAssertEqual(panel.childWindows?.count, 1)
      XCTAssertEqual(shadow.casts.map(\.shadowOpacity), dark ? [0.38, 0.50] : [0.16, 0.26])
      XCTAssertEqual(shadow.casts.map(\.shadowRadius), [2.5, 13])
      XCTAssertEqual(shadow.casts.map(\.shadowOffset), [CGSize(width: 0.47, height: -1.01), CGSize(width: 3.67, height: -7.92)])
      let contact = try XCTUnwrap(shadow.casts[0].shadowPath)
      XCTAssertEqual(shadow.convertToScreen(contact.boundingBoxOfPath), visibleHull)
      XCTAssertEqual(shadow.frame, visibleHull.insetBy(dx: -47, dy: -47))
    }

    panel.alphaValue = 0.4
    panel.level = .floating
    XCTAssertEqual(shadow.alphaValue, panel.alphaValue)
    XCTAssertEqual(shadow.level, panel.level)
  }
}
