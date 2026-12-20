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

  /// F05: Command-W is the page's close gesture, but a page that cannot take keys (loading, or blocked by a clear while the
  /// engine restarts) never sees it. The window then closes through the close origin itself.
  func testCommandWClosesNativelyWhileThePageCannotTakeKeys() throws {
    for detached in [false, true] {
      let page = try make(detached: detached)
      var origins: [String] = []
      page.verificationCloseOrigin = { origins.append($0) }
      let window = try open(page)
      XCTAssertTrue(page.bridge.blocked, "the synthetic page never became ready")
      let commandW = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
        windowNumber: 0, context: nil, characters: "w", charactersIgnoringModifiers: "w", isARepeat: false, keyCode: 13))
      XCTAssertTrue(window.performKeyEquivalent(with: commandW))
      XCTAssertEqual(origins, ["requested"], "detached \(detached)")
    }
  }

  func testDetachedReopenKeepsItsLastPosition() throws {
    let session = CockpitShellSession()
    let page = try make(detached: true, session: session)
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    session.remember(CGPoint(x: 120, y: 140), arrangement: page.arrangement)
    let window = try open(page)
    // Opening replays the remembered origin clamped into the display's visible frame, and a short display (hosted
    // runners) can clamp it: the cockpit's fitted size may be taller than the room. What hiding must keep is the
    // origin the window actually had just before the hide, whatever this display made of the request.
    let before = window.frame.origin
    window.performMiniaturize(nil)
    XCTAssertEqual(session.origin(for: page.arrangement), before, "hiding forgets nothing (D204)")
  }
}
#endif
