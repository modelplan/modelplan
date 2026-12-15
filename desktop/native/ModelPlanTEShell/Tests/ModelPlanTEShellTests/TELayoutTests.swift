// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanTEShell
import XCTest

final class TELayoutTests: XCTestCase {
  func testSharedLayoutsDecodeAndKeepTheirCutoutsAndFocusOrder() throws {
    let desktop = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let directory = desktop.appendingPathComponent("shared/te/layout", isDirectory: true)
    for family in TELayout.Family.allCases {
      let data = try Data(contentsOf: directory.appendingPathComponent("\(family.rawValue).layout.json"))
      let layout = try TELayout.decode(data)
      XCTAssertEqual(layout.family, family)
      for surface in layout.surfaces {
        let focus = surface.parts.compactMap(\.focusIndex).sorted()
        XCTAssertEqual(focus, Array(focus.indices), surface.id)
      }
      if family == .deck {
        let part = try XCTUnwrap(layout.surfaces.first?.parts.first { $0.id == "lcd-main" })
        XCTAssertEqual(part.opening?.y, 50)
        XCTAssertEqual(part.rect.y, 52)
      }
    }
  }
}
