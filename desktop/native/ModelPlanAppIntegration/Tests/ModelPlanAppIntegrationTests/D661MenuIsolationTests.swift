// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanDock
@testable import ModelPlanAppIntegration
import ModelPlanSettings

/// Ruling 1646b: the menu-bar title reads the least-remaining window even when the widget would show the binding one.
@MainActor final class D661MenuIsolationTests: XCTestCase {
    func testMenuTitleReadsTheTightestPercentage() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var week = DockQuotaWindowInput(id: "week", period: .week, label: "week", remainingPercent: 55, resetsAt: now.addingTimeInterval(86_400 * 5), durationSeconds: 604_800)
        week.runOutAt = now.addingTimeInterval(86_400 * 2)
        var five = DockQuotaWindowInput(id: "5h", period: .fiveHour, label: "5h", remainingPercent: 46, resetsAt: now.addingTimeInterval(1320), durationSeconds: 18_000)
        five.runOutAt = now.addingTimeInterval(14_000)
        var input = DockInstrumentInput(id: "sub", name: "Synthetic", windows: [week, five])
        input.dataState = .fresh; input.selectionMemory = DockWindowSelectionMemory()
        var preferences = SettingsPreferences(); preferences.menuDisplay = .tightest
        XCTAssertEqual(EngineMenuBarTitle.make(inputs: [input], preferences: preferences, now: now), "46%")
    }
}
