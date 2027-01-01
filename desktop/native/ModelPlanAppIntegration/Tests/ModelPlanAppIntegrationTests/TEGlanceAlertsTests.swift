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
            DockQuotaWindowInput(id: window, period: .week, label: label, remainingPercent: remaining,
                                 resetsAt: hours.map { now.addingTimeInterval($0 * 3600) }, durationSeconds: 7 * 86_400),
        ])
        value.dataState = .fresh
        return value
    }

    private func list(_ records: [WireUnreadRecord], hidden: Set<String> = [], update: TEUpdateAlert? = nil, inputs: [DockInstrumentInput] = [],
                      runOuts: [String: [String: Date]] = [:], names: [String: String] = [:], chinese: Bool = false,
                      countsUsed: Bool = false) -> TEGlanceAlerts {
        TEGlanceAlerts(records: records, hidden: hidden, update: update, inputs: inputs, runOuts: runOuts, names: names,
                       now: now, chinese: chinese, countsUsed: countsUsed)
    }

    func testUsedPercentagesRoundAfterConversionAndKeepExhaustionAndTimes() throws {
        let records = [try record("1", a, "weekly", .warning)]
        for chinese in [false, true] {
            let window = chinese ? "周" : "Week"
            for (remaining, used, left) in [(64.0, "36%", "64%"), (100, "0%", "100%"), (63.5, "37%", "64%")] {
                let inputs = [input(a, "First", "weekly", window, remaining: remaining, resets: 2)]
                let shown = try XCTUnwrap(list(records, inputs: inputs, chinese: chinese, countsUsed: true).rows.first)
                let original = try XCTUnwrap(list(records, inputs: inputs, chinese: chinese).rows.first)
                XCTAssertEqual(shown.message, "\(window) \(used)")
                XCTAssertEqual(original.message, "\(window) \(left)")
                XCTAssertEqual(shown.time, original.time)
            }
            let spent = [input(a, "First", "weekly", window, remaining: 0, resets: 2)]
            let exhausted = list(records, inputs: spent, chinese: chinese, countsUsed: true)
            XCTAssertEqual(exhausted.rows.first?.message, chinese ? "周 已用完" : "Week used up")
            XCTAssertEqual(exhausted, list(records, inputs: spent, chinese: chinese))
        }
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
        XCTAssertEqual(chinese.rows.map(\.time), ["3时18分后重置", "2天16时用完"])
        XCTAssertEqual(chinese.heading, "2 条未读提醒")
        XCTAssertEqual(chinese.hint, "再按收起，本次提醒标为已读")
        XCTAssertEqual(chinese.note, "之后新到的仍算未读")
    }

    func testAWindowWithoutACurrentReadingSaysSoAndNoNumber() throws {
        let records = [try record("1", a, "weekly", .warning)]
        var old = input(a, "First", "weekly", "Weekly", remaining: 53, resets: 100)
        old.dataState = .unavailable
        for inputs in [[old], [input(a, "First", "other", "Weekly", remaining: 53, resets: 100)]] {
            let row = try XCTUnwrap(list(records, inputs: inputs).rows.first)
            XCTAssertEqual([row.name, row.message, row.time], ["First", "can't read now", ""])
            XCTAssertEqual(list(records, inputs: inputs, chinese: true).rows.first?.message, "现在读不到")
        }
        XCTAssertEqual(list(records, names: [a: "First"]).rows.first?.message, "can't read now", "a subscription without a reading")
        // Nobody can name it: it is counted, but has no line and stays unread.
        let nameless = list(records)
        XCTAssertEqual(nameless.rows, [])
        XCTAssertEqual(nameless.more, "+1 more")
        XCTAssertEqual(nameless.count, 1)
        XCTAssertEqual(nameless.heading, "1 unread alert")
        XCTAssertEqual(nameless.shownIDs, [])
    }

    func testAHiddenSubscriptionHasNoAlert() throws {
        let records = [try record("1", a, "weekly", .warning), try record("2", b, "weekly", .warning)]
        let shown = list(records, hidden: [a], names: [a: "First", b: "Second"])
        XCTAssertEqual(shown.rows.map(\.name), ["Second"])
        XCTAssertEqual(shown.ids, [records[1].id])
        let none = list(records, hidden: [a, b], names: [a: "First", b: "Second"])
        XCTAssertEqual(none.count, 0)
        XCTAssertEqual(none.heading, "No unread alerts")
        XCTAssertEqual(none.hint, "Press Alerts again to close")
        XCTAssertEqual(none.note, "")
    }

    /// The lines and the number in the last one are the number in the heading.
    func testTheRowsAndTheRestAddUpToTheHeading() throws {
        for count in 0...7 {
            let records = try "1234567".prefix(count).map { try record($0, a, "weekly", .warning) }
            for names in [[a: "First"], [:]] {
                for chinese in [true, false] {
                    let shown = list(records, names: names, chinese: chinese)
                    let more = shown.more.flatMap { Int($0.filter(\.isNumber)) } ?? 0
                    XCTAssertEqual(shown.rows.count + more, count)
                    XCTAssertLessThanOrEqual(shown.rows.count + (more > 0 ? 1 : 0), TEGlanceAlerts.most)
                }
            }
        }
        let seven = try "1234567".map { try record($0, a, "weekly", .warning) }
        XCTAssertEqual(list(seven, names: [a: "First"]).more, "+4 more")
        XCTAssertEqual(list(seven, names: [a: "First"], chinese: true).more, "另外 4 条")
        XCTAssertNil(list(Array(seven.prefix(4)), names: [a: "First"]).more, "four have a line each")
    }

    func testUpdateUsesAboutVersionOnlyAndDoesNotOfferAnUnavailableUpdater() throws {
        var reminder = AppUpdateReminder()
        reminder.automaticChecks = true
        reminder.observe(.available, offer: .init(buildVersion: "9", displayVersion: "1.0.0-beta.9",
                                                  summary: "New charts", chineseSummary: "新增图表"))
        let offer = try XCTUnwrap(reminder.alert)
        XCTAssertEqual(offer.version, "1.0 Beta 9")
        XCTAssertEqual(offer.chineseVersion, "1.0 测试版 9")
        XCTAssertEqual(offer.summary, "New charts")
        XCTAssertEqual(offer.chineseSummary, "新增图表")
        for chinese in [false, true] {
            let shown = list([], update: offer, chinese: chinese)
            XCTAssertFalse(shown.canUpdate)
            XCTAssertEqual(shown.rows.first?.message, chinese ? "ModelPlan 有新版本 1.0 测试版 9" :
                "ModelPlan update available 1.0 Beta 9")
        }
    }

    func testFourLinesAtMostAndTheUpdateFirst() throws {
        let records = try "123456".map { try record($0, a, "weekly", .warning) }
        let offer = UUID()
        let full = list(records, update: TEUpdateAlert(id: offer, read: false), names: [a: "First"])
        XCTAssertEqual(full.rows.count, 3)
        XCTAssertEqual(full.more, "+4 more")
        XCTAssertEqual(full.rows.first?.memberID, "")
        XCTAssertEqual(full.count, 7)
        XCTAssertEqual(full.ids, records.map(\.id))
        XCTAssertEqual(full.shownIDs, records.prefix(2).map(\.id))
        XCTAssertEqual(full.update, offer)
        XCTAssertNil(list([], update: TEUpdateAlert(id: offer, read: true)).update, "an offer that was read is no alert")
    }
}
