// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanTEShell
import XCTest

final class TELayoutTests: XCTestCase {
  private func coordinates(_ rect: TELayout.Rect) -> [Double] { [rect.x, rect.y, rect.w, rect.h] }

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
      let expected: [String: (opening: [Double], bezel: [Double])]
      switch family {
      case .deck: expected = [
        "lcd-main": ([102, 50, 460, 364], [104, 52, 456, 360]),
        "lcd-model": ([354, 418, 80, 92], [356, 420, 76, 88]),
      ]
      case .glance: expected = ["lcd-main": ([10, 42, 332, 300], [12, 44, 328, 296])]
      case .widget, .windows: continue
      }
      for surface in layout.surfaces {
        for (id, dimensions) in expected {
          let part = try XCTUnwrap(surface.parts.first { $0.id == id })
          XCTAssertEqual(coordinates(part.rect), dimensions.opening, "\(family)/\(surface.id)/\(id)")
          XCTAssertEqual(coordinates(try XCTUnwrap(part.bezel)), dimensions.bezel)
        }
      }
    }
  }
}
