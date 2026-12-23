// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanDock
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// #2866: a one-time grant (Kiro bonus credits) lapses on its date. The widget card says so and never calls it a reset.
@MainActor final class KiroBonusExpiryTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func row() -> DockContentRow {
        var input = DockInstrumentInput(id: "member", name: "Kiro", windows: [
            .init(id: "bonus", period: .other, label: "Extra", remainingPercent: 80, resetsAt: nil, durationSeconds: nil)])
        input.dataState = .fresh
        input.windows[0].isGeneral = false
        var row = DockContentRow(input: input, reason: "", nextStep: "")
        row.expiryTimes = ["bonus": now.addingTimeInterval(5 * 86_400 + 18 * 3_600)]
        return row
    }

    func testCardWordsTheGrantAsAnExpiry() throws {
        let row = row()
        let english = try XCTUnwrap(row.cardRowDetails(at: now, language: .english)["bonus"])
        let chinese = try XCTUnwrap(row.cardRowDetails(at: now, language: .chinese)["bonus"])
        XCTAssertTrue(english.hasPrefix("expires in 5d"), english)
        XCTAssertTrue(chinese.hasSuffix("后到期"), chinese)
        for detail in [english, chinese] + Array(row.resetDetails(at: now, english: true).values) {
            XCTAssertFalse(detail.contains("reset") || detail.contains("重置"), detail)
        }
        XCTAssertEqual(TEWidgetTime.expires(until: row.expiryTimes["bonus"], now: now, chinese: false), "Expires in 5d 18h")
        XCTAssertEqual(TEWidgetTime.expires(until: row.expiryTimes["bonus"], now: now, chinese: true), "5天18时后到期")
        XCTAssertNil(TEWidgetTime.expires(until: now, now: now, chinese: false))
    }

    func testNextBlockListsNoResetForTheGrant() {
        XCTAssertFalse(row().cardNextRows(at: now, english: true).contains { $0.value.localizedCaseInsensitiveContains("reset") })
    }
}
