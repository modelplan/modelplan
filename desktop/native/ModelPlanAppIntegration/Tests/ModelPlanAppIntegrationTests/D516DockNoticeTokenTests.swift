// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanDock

/// D516 STANDARD section 3: the widget sliver's notice dots resolve from the generated token table (dark column), not RGB
/// literals in DockSliverView. Expected values are the table's dark hexes: status.warn #eac17b, info #9fd2ff, status.ok #5ad9ba.
@MainActor final class D516DockNoticeTokenTests: XCTestCase {
    private func rgb(_ hex: Int) -> [CGFloat] { [CGFloat((hex >> 16) & 255) / 255, CGFloat((hex >> 8) & 255) / 255, CGFloat(hex & 255) / 255] }
    func testBaseAndGlowColoursComeFromTheTokenTable() {
        for (tone, hex) in [(DockNotice.Tone.amber, 0xeac17b), (.blue, 0x9fd2ff), (.green, 0x5ad9ba)] {
            let got = DockSliverView.noticeComponents(tone)
            XCTAssertEqual(got.count, 3)
            for (a, b) in zip(got, rgb(hex)) { XCTAssertEqual(a, b, accuracy: 1.0 / 255) }
        }
        XCTAssertEqual(DockSliverView.noticeComponents(.white), [1, 1, 1])
    }
}
