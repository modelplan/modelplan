// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanTEShell

final class TELayoutTests: XCTestCase {
  private var layoutURL: URL {
    let desktop = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in
      url.deletingLastPathComponent()
    }
    return desktop.appendingPathComponent("shared/te/layout/layout.json")
  }

  func testSharedLayout() throws {
    let layout = try TELayout.load(layoutURL)
    let screen = try XCTUnwrap(layout.deck.parts.first { $0.id == "screen" })
    XCTAssertEqual([screen.rect.x, screen.rect.y, screen.rect.w, screen.rect.h], [102, 50, 460, 364])
    let glance = try XCTUnwrap(layout.glance.parts.first { $0.id == "screen" })
    XCTAssertEqual([glance.rect.x, glance.rect.y, glance.rect.w, glance.rect.h], [10, 42, 332, 300])
    XCTAssertEqual(layout.deckWithRangeLever.parts.first?.id, "range-lever")
    XCTAssertEqual(layout.deckWithRangeLever.parts.count, layout.deck.parts.count - 2)
  }

  func testRejectsAnOverlappingRangeLever() throws {
    let source = try Data(contentsOf: layoutURL)
    var document = try XCTUnwrap(JSONSerialization.jsonObject(with: source) as? [String: Any])
    document["deckRangeLever"] = ["x": 102, "y": 50, "w": 460, "h": 364]
    let invalid = try JSONSerialization.data(withJSONObject: document)
    XCTAssertThrowsError(try TELayout.load(invalid)) { error in
      XCTAssertEqual(error as? TELayout.LayoutError, .overlap("screen", "range-lever"))
    }
  }
}
