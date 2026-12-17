// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import WebKit
import XCTest

@testable import ModelPlanCockpitWeb

#if MODELPLAN_TEST_ONLY_SPI
/// ghglm-1704-7 (D695, prototype `flash19`): a Deck that is already visible where the user asked for it answers with a
/// 2 pt #df604c edge that fades out over 300 ms (150 ms with Reduce Motion), over the whole window, without moving the
/// window or taking focus. A second flash replaces the first. Needs a display. An extension of a display class the
/// SPI-gated hosted job already runs (desktop.yml cockpit-spi-tests), so it is compiled with the flag it needs.
extension CockpitCatchZoneDisplayTests {
  fileprivate func flashBundle() throws -> VerifiedCockpitBundle {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-flash-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    let html = Data("<!doctype html><title>synthetic</title>".utf8); try html.write(to: root.appendingPathComponent("index.html"))
    let manifest = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "edition": "community", "interfaceOnly": true,
                                                               "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
    try manifest.write(to: root.appendingPathComponent("bundle-manifest.json"))
    return try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
  }

  func testD695FlashEdgeDrawsTheRingFadesAndNeitherMovesNorTakesFocus() throws {
    guard NSScreen.main != nil else { throw XCTSkip("needs a display") }
    _ = NSApplication.shared
    for reduce in [false, true] {
      let context = try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1)
      let page = CockpitWindowController(bundle: try flashBundle(), context: context,
        appearance: .init(theme: .night, locale: .en, profile: .full, reduceMotion: reduce))
      defer { page.discard() }
      page.flashEdge()
      XCTAssertNil(page.window?.contentView?.layer?.sublayers?.first { $0.name == "te.deck.flash" }, "a page that is not shown never flashes")
      page.open()
      (page.window?.contentView?.subviews.first as? WKWebView)?.navigationDelegate = nil
      page.verificationShowUnready()
      let window = try XCTUnwrap(page.window)
      let frame = window.frame, key = NSApp.keyWindow
      page.flashEdge()
      let host = try XCTUnwrap(window.contentView?.layer)
      let ring = try XCTUnwrap(host.sublayers?.first { $0.name == "te.deck.flash" })
      XCTAssertEqual(ring.frame, host.bounds, "the edge follows the whole window")
      XCTAssertEqual(ring.borderWidth, 2)
      let color = try XCTUnwrap(ring.borderColor?.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil)?.components)
      XCTAssertEqual(color[0] * 255, 223, accuracy: 0.5); XCTAssertEqual(color[1] * 255, 96, accuracy: 0.5); XCTAssertEqual(color[2] * 255, 76, accuracy: 0.5)
      let fade = try XCTUnwrap(ring.animation(forKey: "flash") as? CABasicAnimation)
      XCTAssertEqual(fade.keyPath, "opacity")
      XCTAssertEqual(fade.fromValue as? Int, 1); XCTAssertEqual(fade.toValue as? Int, 0)
      XCTAssertEqual(fade.duration, reduce ? 0.15 : 0.3, accuracy: 0.0001)
      XCTAssertEqual(ring.opacity, 0, "it ends invisible")
      page.flashEdge()
      XCTAssertEqual(host.sublayers?.filter { $0.name == "te.deck.flash" }.count, 1, "a second flash replaces the first")
      XCTAssertEqual(window.frame, frame, "nothing moves")
      XCTAssertTrue(NSApp.keyWindow === key, "focus is not taken")
    }
  }
}
#endif
