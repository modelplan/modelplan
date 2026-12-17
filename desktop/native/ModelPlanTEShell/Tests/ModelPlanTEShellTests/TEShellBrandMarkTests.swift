// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import Metal
import ModelPlanTEShell
import ModelPlanTEShellVisuals
import XCTest

final class TEShellBrandMarkTests: XCTestCase {
  private struct MarkManifest: Decodable {
    let md5: [String: String]
  }

  func testD828TheVisualBundleLoadsTheExactSharedRingFiles() throws {
    let manifest = Self.desktop.appendingPathComponent("shared/te/logo/manifest.json")
    let hashes = try JSONDecoder().decode(MarkManifest.self, from: Data(contentsOf: manifest)).md5
    for finish in ["silver", "black"] {
      for size in [24, 32] {
        let packaged = try XCTUnwrap(TEShellVisuals.ringMarkURL(finish: finish, points: size))
        let name = "ring-\(finish)-ink-\(size).svg"
        XCTAssertEqual(packaged.lastPathComponent, name)
        let digest = Insecure.MD5.hash(data: try Data(contentsOf: packaged))
          .map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(digest, try XCTUnwrap(hashes[name]))
        XCTAssertEqual(NSImage(contentsOf: packaged)?.size, NSSize(width: size, height: size))
      }
    }
  }

  @MainActor
  func testDeckViewDisplaysTheRingAtItsSharedLayoutPosition() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("no Metal device on this runner") }
    let url = Self.desktop.appendingPathComponent("shared/te/layout/deck.layout.json")
    let surface = try XCTUnwrap(TELayout.decode(Data(contentsOf: url)).surfaces.first)
    let view = try TEShellView(scene: TEShellScene.bundled("silver"), device: device, layout: surface)
    view.layout()
    let image = try XCTUnwrap(view.subviews.compactMap { $0 as? NSImageView }.first)
    XCTAssertEqual(image.image?.size, NSSize(width: 32, height: 32))
    XCTAssertEqual(image.frame.minX, 84)
    XCTAssertEqual(view.isFlipped ? image.frame.minY : view.bounds.height - image.frame.maxY, 80)
    view.show(try TEShellScene.bundled("black"))
    XCTAssertEqual(image.image?.size, NSSize(width: 32, height: 32))
  }

  private static let desktop = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
}
