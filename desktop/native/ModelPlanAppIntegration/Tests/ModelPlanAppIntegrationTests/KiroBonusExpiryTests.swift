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

    /// The block has nothing timed to list for a grant, even one that lapses within 24 hours, so it is exactly the approved
    /// "nothing ahead" sentence. That sentence contains the word "reset", so the rows are compared whole, not searched.
    func testNextBlockListsNoResetForTheGrant() {
        var utc = Calendar(identifier: .gregorian); utc.timeZone = TimeZone(identifier: "UTC")!
        for hours in [5 * 24 + 18, 3] {
            var row = row()
            row.expiryTimes = ["bonus": now.addingTimeInterval(Double(hours) * 3_600)]
            XCTAssertEqual(row.cardNextRows(at: now, english: true, calendar: utc).map(\.value), ["No resets or peaks in the next 24 h"])
            XCTAssertEqual(row.cardNextRows(at: now, english: false, calendar: utc).map(\.value), ["接下来 24 小时没有重置，也没有高峰"])
        }
        // The same date as a plan window's reset is listed, so the check above can fail.
        var input = DockInstrumentInput(id: "member", name: "Kiro", windows: [
            .init(id: "plan", period: .month, label: "Credits", remainingPercent: 80, resetsAt: now.addingTimeInterval(3 * 3_600), durationSeconds: 2_592_000)])
        input.dataState = .fresh
        XCTAssertEqual(DockContentRow(input: input, reason: "", nextStep: "").cardNextRows(at: now, english: true, calendar: utc).map(\.value),
                       ["Next", "11:00 monthly reset"])
    }
}
