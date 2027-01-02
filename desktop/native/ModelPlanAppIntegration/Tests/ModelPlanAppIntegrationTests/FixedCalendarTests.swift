// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanWire
import ModelPlanDock
@testable import ModelPlanAppIntegration

/// Issue #4289: dates and figures are counted in one Gregorian calendar whatever calendar the Mac is set to, and the hover
/// card writes its spend as the Usage page does.
@MainActor final class FixedCalendarTests: XCTestCase {
    private let zone = TimeZone(identifier: "Asia/Shanghai")!
    private let settings: [Calendar.Identifier] = [.gregorian, .hebrew, .buddhist, .islamicUmmAlQura, .persian]

    /// The calendar of a Mac set to another calendar system.
    private func mac(_ identifier: Calendar.Identifier, firstWeekday: Int = 2) -> Calendar {
        var calendar = Calendar(identifier: identifier)
        calendar.timeZone = zone
        calendar.firstWeekday = firstWeekday
        return calendar
    }

    private func date(_ text: String) throws -> Date {
        try XCTUnwrap(ISO8601DateFormatter().date(from: text + "+08:00"))
    }

    func testTheSharedCalendarKeepsTheZoneAndFirstWeekdayOfTheMac() {
        for identifier in settings {
            let calendar = Calendar.modelPlan(of: mac(identifier, firstWeekday: 7))
            XCTAssertEqual(calendar.identifier, .gregorian)
            XCTAssertEqual(calendar.timeZone, zone)
            XCTAssertEqual(calendar.firstWeekday, 7)
        }
        XCTAssertEqual(Calendar.modelPlan.identifier, .gregorian)
        XCTAssertEqual(Calendar.modelPlan.firstWeekday, Calendar.current.firstWeekday)
        XCTAssertEqual(Calendar.modelPlan.timeZone.identifier, TimeZone.current.identifier)
    }

    func testResetAndReadTimesAreTheSameInEveryCalendar() throws {
        // 2026-09-05 is in Elul, the thirteenth month of the Hebrew calendar.
        let now = try date("2026-08-20T12:00:00"), far = try date("2026-09-05T18:00:00")
        XCTAssertEqual(mac(.hebrew).component(.month, from: far), 13)
        let today = try date("2026-08-20T18:05:00"), thisWeek = try date("2026-08-25T09:30:00")
        for identifier in settings {
            let calendar = mac(identifier), name = "\(identifier)"
            for (reset, english, chinese) in [(today, "18:05", "18:05"), (thisWeek, "Tue 09:30", "二 09:30"),
                                              (far, "Sep 5 18:00", "9/5 18:00")] {
                XCTAssertEqual(TEWidgetCardWords.resetClock(reset, now: now, chinese: false, calendar: calendar), english, name)
                XCTAssertEqual(TEWidgetCardWords.resetClock(reset, now: now, chinese: true, calendar: calendar), chinese, name)
            }
            XCTAssertTrue(TEWidgetCardWords.reset(far, now: now, chinese: false, calendar: calendar).hasSuffix(" · Sep 5 18:00"), name)
            XCTAssertTrue(TEWidgetCardWords.reset(far, now: now, chinese: true, calendar: calendar).hasSuffix(" · 9/5 18:00"), name)
            let later = try date("2026-09-20T12:00:00")
            XCTAssertEqual(TEWidgetTime.lastRead(far, now: later, chinese: false, calendar: calendar), "9/5", name)
            XCTAssertEqual(EngineResetEventWording(english: true, calendar: calendar).time(far, now: now), "Sep 5 18:00", name)
            XCTAssertEqual(EngineResetEventWording(english: false, calendar: calendar).time(far, now: now), "9月5日 18:00", name)
        }
    }

    private typealias Day = (at: String, priced: Int64, unpriced: Int64, usd: Double)

    /// The captured cockpit reply with these cost days for its one subscription.
    private func cockpit(_ days: [Day]) throws -> WireCockpitData {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireCockpitData.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var history = try XCTUnwrap(root["history"] as? [String: Any])
        var cost = try XCTUnwrap(history["cost"] as? [String: Any])
        var subscriptions = try XCTUnwrap(history["subscriptions"] as? [[String: Any]])
        var sources = try XCTUnwrap(subscriptions[0]["sources"] as? [[String: Any]])
        sources[0]["source"] = "codex"
        subscriptions[0]["sources"] = sources
        cost["basis"] = "api-list-price"
        cost["currency"] = "USD"
        cost["daily"] = days.map { ["at": $0.at, "source": "codex", "estimatedUsd": $0.usd,
                                    "pricedTokens": $0.priced, "unpricedTokens": $0.unpriced] as [String: Any] }
        history["coverage"] = "local-history"
        history["cost"] = cost
        history["subscriptions"] = subscriptions
        root["history"] = history
        return try JSONDecoder().decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: root))
    }
    private let ref = "0123456789abcdef"

    func testTodaySevenAndThirtyDaysAreTheSameInEveryCalendar() throws {
        let now = try date("2026-08-20T12:00:00")
        // Each day has its own power of ten: a sum names the days it took.
        let data = try cockpit([("2026-08-20", 1, 0, 1), ("2026-08-14", 10, 0, 1), ("2026-08-13", 100, 0, 1),
                                ("2026-07-22", 1_000, 0, 1), ("2026-07-21", 10_000, 0, 1)])
        for identifier in settings {
            let calendar = mac(identifier), name = "\(identifier)"
            for (range, tokens) in [(CockpitRange.today, Int64(1)), (.sevenDays, 11), (.thirtyDays, 1_111)] {
                XCTAssertEqual(CockpitCostTotals.subscription(data, ref: ref, range: range, now: now, calendar: calendar)?.tokens,
                               tokens, name)
                XCTAssertEqual(CockpitCostTotals.total(data, range: range, now: now, calendar: calendar)?.tokens, tokens, name)
            }
        }
    }

    func testSpendIsAnEstimateOfThePricedPartOrNothing() async throws {
        let now = try date("2026-08-20T12:00:00")
        let cases: [(name: String, scene: String, days: [Day], today: String?, week: String?)] = [
            ("all priced", "spent_today", [("2026-08-20", 1_000, 0, 3.4), ("2026-08-18", 1_000, 0, 17.6)], "≈$3.4", "≈$21"),
            ("partly priced", "spent_partial", [("2026-08-20", 600, 400, 3.4), ("2026-08-18", 0, 1_000, 0)], "≈$3.4", "≈$3.4"),
            ("nothing priced", "spent_none", [("2026-08-20", 0, 1_000, 0), ("2026-08-18", 0, 1_000, 0)], nil, nil),
        ]
        for sample in cases {
            let data = try cockpit(sample.days)
            for identifier in settings {
                for (range, expected) in [(CockpitRange.today, sample.today), (.sevenDays, sample.week)] {
                    let sum = CockpitCostTotals.subscription(data, ref: ref, range: range, now: now, calendar: mac(identifier))
                    XCTAssertEqual(sum?.estimatedUSD.flatMap(CockpitCostTotals.text), expected, "\(sample.name) \(identifier)")
                }
            }
            for language in [SettingsLanguage.english, .chinese] {
                try await assertCard(scene: sample.scene, today: sample.today, week: sample.week, language: language, at: now, sample.name)
            }
        }
    }

    /// The pay-as-you-go card with these amounts: the decided words around them, and no amount where there is none.
    private func assertCard(scene: String, today: String?, week: String?, language: SettingsLanguage, at wall: Date,
                            _ name: String) async throws {
        let english = language == .english
        var input = DockInstrumentInput(id: "paid", name: "Paid", windows: [])
        input.dataState = .fresh
        var row = DockContentRow(input: input, reason: "", nextStep: "")
        row.payAsYouGo = true
        row.surfaceCard = try teHoverCard(scene)
        let provider = SpendCardContent(.init(snapshot: .init(inputs: [input], subscriptions: [],
                                                              presentationRows: [input.id: row])))
        let host = StaticDockPreviewHost(currentDate: { wall }, createsNativePanels: false, contentProvider: provider,
                                         usesTEWidget: true)
        defer { host.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("fixed-calendar-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        _ = try await store.update { $0.language = language }
        let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        await coordinator.reload(); host.setPresentationAllowed(true); host.refreshDockContent()
        let content = try XCTUnwrap(host.cardContent(for: "paid", at: wall))
        let payment = english ? "pay as you go" : "按量付费，没有额度"
        // The engine keeps cents on the card where Usage abbreviates the same estimate.
        XCTAssertEqual(content.rows.first?.value, today.map { english ? "Today \($0)0" : "今天 \($0)0" } ?? payment, name)
        if let week {
            let amount = week == today ? week + "0" : week
            XCTAssertEqual(content.rows.first { $0.id == "te.basis" }?.value,
                           (english ? "7 days \(amount)" : "7天 \(amount)") + " · " + payment, name)
        } else {
            XCTAssertFalse(content.rows.contains { $0.value.contains("$") }, name)
        }
    }
}

@MainActor private final class SpendCardContent: DockContentProvider {
    private let value: DockContent
    init(_ value: DockContent) { self.value = value }
    func makeContent(_ context: DockContentContext) -> DockContent { value }
}
