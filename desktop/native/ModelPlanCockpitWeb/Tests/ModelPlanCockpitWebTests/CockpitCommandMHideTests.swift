// SPDX-License-Identifier: MIT
#if MODELPLAN_TEST_ONLY_SPI
import AppKit
import Foundation
import WebKit
import XCTest
@testable import ModelPlanCockpitWeb

/// D510 (owner 2026-11-30): the cockpit window has no minimize button; Command-M / performMiniaturize hide it
/// through the close path (attached or detached) and never miniaturize it. Window tests skip without a display.
@MainActor final class CockpitCommandMHideTests: XCTestCase {
  private func make(detached: Bool, session: CockpitShellSession? = nil) throws -> CockpitWindowController {
    _ = NSApplication.shared
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-cmdm-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("synthetic".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true, "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
    let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
    let session = session ?? CockpitShellSession(); session.detached = detached
    let page = CockpitWindowController(bundle: bundle, context: context,
      appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: true), shellSession: session)
    page.onFailure = { XCTFail("Unexpected cockpit failure: \($0)") }
    addTeardownBlock { @MainActor in page.discard() }
    return page
  }
  private func open(_ page: CockpitWindowController) throws -> NSWindow {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    page.open()
    let window = try XCTUnwrap(page.window)
    (window.contentView?.subviews.first as? WKWebView)?.navigationDelegate = nil
    return window
  }
  private func commandM() throws -> NSEvent {
    try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0, windowNumber: 0,
      context: nil, characters: "m", charactersIgnoringModifiers: "m", isARepeat: false, keyCode: 46))
  }

  func testTheWindowHasNoMinimizeButton() throws {
    for detached in [false, true] {
      let window = try open(make(detached: detached))
      XCTAssertFalse(window.styleMask.contains(.miniaturizable), "no minimize button (detached \(detached))")
      XCTAssertFalse(window.styleMask.contains(.titled), "no title bar buttons at all")
    }
  }

  func testPerformMiniaturizeHidesThroughTheCloseOriginAndNeverMiniaturizes() throws {
    for detached in [false, true] {
      let page = try make(detached: detached)
      var origins: [String] = []
      page.verificationCloseOrigin = { origins.append($0) }
      let window = try open(page)
      window.performMiniaturize(nil)
      XCTAssertEqual(origins, ["requested"], "same code path as the close control (detached \(detached))")
      XCTAssertFalse(window.isMiniaturized, "never miniaturized")
    }
  }

  func testCommandMHidesLikeTheCloseControl() throws {
    for detached in [false, true] {
      let page = try make(detached: detached)
      var origins: [String] = []
      page.verificationCloseOrigin = { origins.append($0) }
      let window = try open(page)
      XCTAssertTrue(window.performKeyEquivalent(with: try commandM()))
      XCTAssertEqual(origins, ["requested"])
      XCTAssertFalse(window.isMiniaturized)
    }
  }

  func testDetachedReopenKeepsItsLastPosition() throws {
    let session = CockpitShellSession()
    let page = try make(detached: true, session: session)
    guard let screen = NSScreen.main else { throw XCTSkip("needs a display") }
    // A remembered origin is replayed clamped into the display's visible frame, so the origin must be one the cockpit
    // can occupy on this display (hosted runners have a short one: a fixed y of 140 was clamped to 14 by the open
    // itself, before any hide). The visible frame's bottom edge always fits; the assertion below is unchanged.
    let origin = CGPoint(x: screen.visibleFrame.minX + 120, y: screen.visibleFrame.minY)
    session.remember(origin, arrangement: page.arrangement)
    let window = try open(page)
    window.performMiniaturize(nil)
    XCTAssertEqual(session.origin(for: page.arrangement), origin, "hiding forgets nothing (D204)")
  }
}
#endif
