// SPDX-License-Identifier: MIT
import XCTest
import AppKit
import ModelPlanDock
import ModelPlanCockpitWeb
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// Deck range keys and the status menu's fixed commands.
final class MenuRangeSummaryTests: XCTestCase {
    func testRangeWordsMatchTheCockpitKeys() {
        XCTAssertEqual(CockpitRange.allCases.map(\.rawValue), ["today", "7d", "30d"], "the page's range keys")
    }
    @MainActor func testMenuHasNoRangeRowsEvenWhenHidden() {
        let menu = DockStatusMenu(labels: [:], handlers: [:])
        menu.replace(with: SurfaceMenu.status(hasUpdate: false).items(language: .english, actions: [:]))
        XCTAssertTrue(menu.menu.items.allSatisfy { !$0.isHidden && $0.view == nil })
        XCTAssertFalse(menu.menu.items.contains { $0.accessibilityIdentifier().hasPrefix("status.range") })
    }
}
