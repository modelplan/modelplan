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
    panel.updateDeckShadow(radius: 15, detached: false)

    let shadow = try XCTUnwrap(panel.deckShadow)
    XCTAssertEqual(panel.childWindows?.count, 1)
    XCTAssertTrue(shadow.parent === panel)
    XCTAssertTrue(shadow.ignoresMouseEvents)
    XCTAssertTrue(shadow.frame.contains(panel.frame))
    XCTAssertFalse(panel.hasShadow)
    XCTAssertFalse(shadow.hasShadow)
    XCTAssertFalse(shadow.canBecomeKey)
    let layers = try XCTUnwrap(shadow.contentView?.layer?.sublayers)
    XCTAssertEqual(layers.count, 2)
    XCTAssertTrue(layers.allSatisfy { $0.shadowPath != nil })
    XCTAssertEqual(layers.map(\.shadowOffset), [CGSize(width: 0.5, height: -1), CGSize(width: 5, height: -8)])
    XCTAssertEqual(layers.map(\.shadowRadius), [2, 20])
    XCTAssertEqual(layers.map(\.shadowOpacity), [0.16, 0.14])

    panel.updateDeckShadow(radius: 15, detached: true)
    panel.hasShadow = true
    XCTAssertFalse(panel.hasShadow)
    XCTAssertFalse(shadow.hasShadow)
    XCTAssertTrue(panel.deckShadow === shadow)
    XCTAssertEqual(panel.childWindows?.count, 1)
    XCTAssertEqual(layers.map(\.shadowOffset), [CGSize(width: 1, height: -2), CGSize(width: 10, height: -16)])
    XCTAssertEqual(layers.map(\.shadowRadius), [3, 32])
    XCTAssertEqual(layers.map(\.shadowOpacity), [0.20, 0.22])

    panel.alphaValue = 0.4
    panel.level = .floating
    XCTAssertEqual(shadow.alphaValue, panel.alphaValue)
    XCTAssertEqual(shadow.level, panel.level)
  }
}
