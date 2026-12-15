// SPDX-License-Identifier: MIT
import AppKit
import Metal
import XCTest
@testable import ModelPlanTEShell

final class TEWindowFrameTests: XCTestCase {
  @MainActor
  func testD831WindowRetainsSystemChromeAndOrdersItsNineNavigationKeys() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal device required") }
    let surface = try Self.surface("settings")
    let frame = try TEWindowFrame(surface: surface, finish: .silver, device: device)
    let window = frame.makeWindow(title: "Settings")
    XCTAssertEqual(window.contentView?.bounds.width, 640)
    XCTAssertNotNil(window.standardWindowButton(.closeButton))
    XCTAssertNotNil(window.standardWindowButton(.miniaturizeButton))
    XCTAssertEqual(window.standardWindowButton(.zoomButton)?.isEnabled, false)
    let keys = frame.navigationKeys
    XCTAssertEqual(keys.count, 9)
    XCTAssertTrue(window.initialFirstResponder === keys[0])
    for index in 0..<8 { XCTAssertTrue(keys[index].nextKeyView === keys[index + 1]) }

    frame.layout()
    let initial = frame.materialRenderCount
    frame.layout()
    frame.layout()
    XCTAssertEqual(frame.materialRenderCount, initial)
    frame.selectSection("section-about")
    frame.layout()
    XCTAssertEqual(frame.selectedSection, "section-about")
    XCTAssertGreaterThan(frame.materialRenderCount, initial)
  }

  @MainActor
  func testD831PrimaryKeyAndRockerExposeNativeValues() throws {
    let primary = TEWindowFrame.makeKey("Done", style: .primary, finish: .silver)
    XCTAssertEqual(primary.keyEquivalent, "\r")
    let secondary = TEWindowFrame.makeKey("Back", style: .grey, finish: .black)
    XCTAssertTrue(secondary.keyEquivalent.isEmpty)
    let rocker = TEWindowRocker(labels: ["Left", "Right"], selected: 0)
    rocker.selectDetent(1)
    XCTAssertEqual(rocker.selectedSegment, 1)
  }

  static func surface(_ id: String) throws -> TELayout.Surface {
    let desktop = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let url = desktop.appendingPathComponent("shared/te/layout/windows.layout.json")
    return try XCTUnwrap(TELayout.decode(Data(contentsOf: url)).surfaces.first { $0.id == id })
  }
}
