// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

/// The list behind the Alerts key of the native Glance: which records it names, in which order and with what words.
final class TEGlanceAlertsTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_797_000_000)
    private let a = "aaaaaaaaaaaaaaaa", b = "bbbbbbbbbbbbbbbb"

    private func record(_ id: Character, _ subscription: String, _ window: String, _ severity: WireUnreadSeverity) throws -> WireUnreadRecord {
        try WireUnreadRecord(id: String(repeating: id, count: 32), source: "quota", subscriptionRef: subscription, windowId: window,
                             severity: severity, expiresAt: try WireTimestamp("2026-12-30T20:00:00Z"))
    }

    private func input(_ id: String, _ name: String, _ window: String, _ label: String, remaining: Double, resets hours: Double?) -> DockInstrumentInput {
        var value = DockInstrumentInput(id: id, name: name, windows: [
            DockQuotaWindowInput(id: window, period: .weekly, label: label, remainingPercent: remaining,
                                 resetsAt: hours.map { now.addingTimeInterval($0 * 3600) }, durationSeconds: 7 * 86_400),
        ])
        value.dataState = .fresh
        return value
    }

    private func list(_ records: [WireUnreadRecord], hidden: Set<String> = [], update: TEUpdateAlert? = nil, inputs: [DockInstrumentInput] = [],
                      runOuts: [String: [String: Date]] = [:], names: [String: String] = [:], chinese: Bool = false) -> TEGlanceAlerts {
        TEGlanceAlerts(records: records, hidden: hidden, update: update, inputs: inputs, runOuts: runOuts, names: names, now: now, chinese: chinese)
    }

    func testARowNamesTheSubscriptionTheWindowAndOneTime() throws {
        let records = [try record("1", a, "weekly", .warning), try record("2", b, "session", .critical)]
        let inputs = [input(a, "First", "weekly", "Weekly", remaining: 53, resets: 100), input(b, "Second", "session", "5 hours", remaining: 0, resets: 3.3)]
        let runOuts = [a: ["weekly": now.addingTimeInterval(64 * 3600)]]
        let english = list(records, inputs: inputs, runOuts: runOuts, names: [a: "Mine"])
        // What is used up comes first.
        XCTAssertEqual(english.rows.map(\.name), ["Second", "Mine"])
        XCTAssertEqual(english.rows.map(\.message), ["5 hours used up", "Weekly 53%"])
        XCTAssertEqual(english.rows.map(\.time), ["resets in 3h18", "out 2d16h"])
        XCTAssertEqual(english.rows.map(\.memberID), [b, a])
        let chinese = list(records, inputs: inputs, runOuts: runOuts, chinese: true)
        XCTAssertEqual(chinese.rows.map(\.time), ["3h18 后重置", "2d16h用完"])
        XCTAssertEqual(chinese.heading, "2 条未读提醒")
        XCTAssertEqual(chinese.hint, "再按「提醒」= 全部已读")
    }

    func testAWindowWithoutACurrentReadingSaysNoNumber() throws {
        let records = [try record("1", a, "weekly", .warning)]
        var old = input(a, "First", "weekly", "Weekly", remaining: 53, resets: 100)
        old.dataState = .unavailable
        for inputs in [[old], [input(a, "First", "other", "Weekly", remaining: 53, resets: 100)]] {
            let row = try XCTUnwrap(list(records, inputs: inputs).rows.first)
            XCTAssertEqual([row.name, row.message, row.time], ["First", "", ""])
        }
        // Nobody can name it: it is counted and marked as read, but it has no line.
        let nameless = list(records)
        XCTAssertEqual(nameless.rows, [])
        XCTAssertEqual(nameless.count, 1)
        XCTAssertEqual(nameless.heading, "1 unread alert")
    }

    func testAHiddenSubscriptionHasNoAlert() throws {
        let records = [try record("1", a, "weekly", .warning), try record("2", b, "weekly", .warning)]
        let shown = list(records, hidden: [a], names: [a: "First", b: "Second"])
        XCTAssertEqual(shown.rows.map(\.name), ["Second"])
        XCTAssertEqual(shown.ids, [records[1].id])
        let none = list(records, hidden: [a, b], names: [a: "First", b: "Second"])
        XCTAssertEqual(none.count, 0)
        XCTAssertEqual(none.heading, "No unread alerts")
        XCTAssertEqual(none.hint, "press Alerts again to close")
    }

    func testFourRowsAtMostAndTheUpdateFirst() throws {
        let records = try "123456".map { try record($0, a, "weekly", .warning) }
        let offer = UUID()
        let full = list(records, update: TEUpdateAlert(id: offer, read: false), names: [a: "First"])
        XCTAssertEqual(full.rows.count, 4)
        XCTAssertEqual(full.rows.first?.memberID, "")
        XCTAssertEqual(full.count, 7)
        XCTAssertEqual(full.ids, records.map(\.id), "all of them are marked as read")
        XCTAssertEqual(full.update, offer)
        XCTAssertNil(list([], update: TEUpdateAlert(id: offer, read: true)).update, "an offer that was read is no alert")
    }
}
