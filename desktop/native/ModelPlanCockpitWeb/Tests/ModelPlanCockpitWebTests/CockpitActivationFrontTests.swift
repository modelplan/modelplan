// SPDX-License-Identifier: MIT
#if MODELPLAN_TEST_ONLY_SPI
import AppKit
import Foundation
import WebKit
import XCTest

@testable import ModelPlanCockpitWeb

/// b9-owner-81: every cockpit open path activates the app before ordering the window front. Needs the test-only seams,
/// so the class is listed in the SPI leg of desktop.yml (test_spi_gated_tests_run).
@MainActor final class CockpitActivationFrontTests: XCTestCase {
  private let icon = CGRect(x: 1100, y: 949, width: 28, height: 24)

  private func bundle() throws -> VerifiedCockpitBundle {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-front-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("<!doctype html><title>synthetic</title>".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
  }
  private func page(session: CockpitShellSession, click: CGPoint?) throws -> CockpitWindowController {
    _ = NSApplication.shared
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let icon = self.icon
    let page = CockpitWindowController(bundle: try bundle(), context: context, appearance: .init(theme: .night, locale: .en, profile: .full),
                                       shellSession: session, anchor: { icon }, openPoint: { click })
    let screen = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1512, height: 982), visibleFrame: CGRect(x: 0, y: 0, width: 1512, height: 949))
    page.screens = { [screen] }
    return page
  }
  private func detachSyntheticLoad(_ page: CockpitWindowController) {
    (page.window?.contentView?.subviews.first as? WKWebView)?.navigationDelegate = nil
  }
  /// b9-owner-81: opening an already shown detached cockpit while the app is inactive (menu bar icon, card rocket, menu
  /// item) activates the app, so the window comes in front of the other app's windows like the widget's ignition does.
  func testOpenOfShownDetachedCockpitActivatesInactiveApp() throws {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    let session = CockpitShellSession(); session.detached = true
    let page = try page(session: session, click: nil)
    defer { page.discard() }
    var active = false, activations = 0
    page.verificationApplicationActive = { active }
    page.verificationActivateApplication = { active = true; activations += 1 }
    page.prewarm(); detachSyntheticLoad(page)
    page.open()
    active = false; activations = 0
    page.open()
    XCTAssertEqual(activations, 1, "a second open of the shown detached cockpit activates the inactive app")
    page.open()
    XCTAssertEqual(activations, 1, "already active: nothing more")
  }

  func testReopenDuringRackEntranceActivatesInactiveApp() throws {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    let session = CockpitShellSession()
    let page = try page(session: session, click: nil)
    defer { page.discard() }
    var active = true, activations = 0
    page.verificationApplicationActive = { active }
    page.verificationActivateApplication = { active = true; activations += 1 }
    page.prewarm(); detachSyntheticLoad(page)
    session.nextEntrance = .fromIcon
    page.open()
    XCTAssertTrue(page.entersWithRack, "fixture: the opening animation is still in progress")
    let window = try XCTUnwrap(page.window)
    active = false

    page.open()

    XCTAssertEqual(activations, 1)
    XCTAssertTrue(page.window === window)
    XCTAssertTrue(page.entersWithRack, "raising the window lets the entrance finish")
  }

  /// ghglm-1636-1 (D635): Bring Cockpit Back from the icon menu, with another app frontmost over a shown cockpit
  /// (attached or detached), activates the app once; already active, nothing more.
  func testBringCockpitBackActivatesInactiveApp() throws {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    for detached in [false, true] {
      let session = CockpitShellSession(); session.detached = detached
      let page = try page(session: session, click: nil)
      defer { page.discard() }
      var active = false, activations = 0
      page.verificationApplicationActive = { active }
      page.verificationActivateApplication = { active = true; activations += 1 }
      page.prewarm(); detachSyntheticLoad(page)
      page.open()
      active = false; activations = 0
      page.bringCockpitBack()
      XCTAssertEqual(activations, 1, "Bring Cockpit Back (detached: \(detached)) activates the inactive app")
      page.bringCockpitBack()
      XCTAssertEqual(activations, 1, "already active: nothing more")
    }
  }

  /// b9-owner-81 (owner correction): the cockpit was closed, another app is frontmost, and the menu bar icon opens it:
  /// the open activates the app before ordering the window front, attached or detached, like the red button's press.
  func testColdOpenWhileAnotherAppIsActiveActivatesBeforeFront() throws {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    for detached in [false, true] {
      let session = CockpitShellSession(); session.detached = detached
      let page = try page(session: session, click: nil)
      var active = false, activations = 0
      page.verificationApplicationActive = { active }
      page.verificationActivateApplication = { active = true; activations += 1 }
      page.prewarm(); detachSyntheticLoad(page)
      page.open()
      XCTAssertEqual(activations, 1, "cold open (detached: \(detached)) activates the inactive app")
      page.discard()
    }
  }
}
#endif
