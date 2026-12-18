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
    let attachedPath = try XCTUnwrap(layer.shadowPath)
    XCTAssertEqual(shadow.convertToScreen(attachedPath.boundingBoxOfPath), panel.convertToScreen(hull))
    XCTAssertEqual(layer.shadowOffset, CGSize(width: 9, height: -6.53))
    XCTAssertEqual(layer.shadowRadius, 11)
    XCTAssertEqual(layer.shadowOpacity, 0.18)

    panel.updateDeckShadow(hull: hull, radius: 15, detached: true)
    panel.hasShadow = true
    XCTAssertFalse(panel.hasShadow)
    XCTAssertFalse(shadow.hasShadow)
    XCTAssertTrue(panel.deckShadow === shadow)
    XCTAssertEqual(panel.childWindows?.count, 1)
    XCTAssertEqual(shadow.contentView?.layer?.sublayers?.count, 1)
    XCTAssertTrue(shadow.contentView?.layer?.sublayers?.first === layer)
    XCTAssertEqual(layer.shadowOffset, CGSize(width: 13, height: -9.44))
    XCTAssertEqual(layer.shadowRadius, 15)
    XCTAssertEqual(layer.shadowOpacity, 0.26)

    panel.alphaValue = 0.4
    panel.level = .floating
    XCTAssertEqual(shadow.alphaValue, panel.alphaValue)
    XCTAssertEqual(shadow.level, panel.level)
  }
}
