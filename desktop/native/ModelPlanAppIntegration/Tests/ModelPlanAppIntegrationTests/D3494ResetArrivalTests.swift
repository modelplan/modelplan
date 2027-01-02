// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanWire
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
@testable import ModelPlanAppIntegration

/// The synthetic engine of #3494 around the instant `now`: two Codex accounts and the public events. The capture tests
/// (D3515) draw the same data.
@MainActor struct D3494Scene {
    let now: Date

    /// The two account locators of this fixture are independent of the
    /// engine's window names. Bind the corresponding finished answers.
    func supplyCards(_ snapshot: WireRowsSnapshot, to app: EngineDockMenuApplication, picture: String) throws {
        let card = try teHoverCard(picture)
        let answers = try snapshot.projection.rows.flatMap { row in
            try row.accounts.compactMap { account -> WireSurfaceRow? in
                guard let id = account.subscriptionRef else { return nil }
                return try teCardRow(card, id: id, tool: row.id)
            }
        }
        app.composition.contentProvider.surfaceRows = { answers }
    }

    func iso(_ offset: TimeInterval) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(offset)) }
    func arrived(_ ref: String, at offset: TimeInterval) -> [String: Any] {
        ["subscriptionRef": ref, "state": "arrived", "arrivedAt": iso(offset)]
    }
    func answer(_ ref: String, _ state: String) -> [String: Any] { ["subscriptionRef": ref, "state": state] }

    func event(_ id: String, _ status: String, published: TimeInterval, through: TimeInterval? = nil,
               arrivals: [[String: Any]]? = nil) -> [String: Any] {
        var event: [String: Any] = ["version": 1, "id": id, "provider": "openai", "rowId": "codex", "planIds": ["pro"],
            "status": status, "publishedAt": iso(published), "expiresAt": iso(86_400),
            "source": ["kind": "publication", "publicationId": "0123456789abcdef01234567", "url": "https://example.test/reset"]]
        if status == "confirmed" { event["confirms"] = id }
        if let through { event["schedule"] = ["precision": "window", "from": iso(published), "through": iso(through)] }
        if let arrivals { event["arrivals"] = arrivals }
        return event
    }

    func confirmation(_ id: String, at offset: TimeInterval, basis: String = "published",
                      arrivals: [[String: Any]]? = nil) -> [String: Any] {
        var record = event(id, "confirmed", published: offset - 60, arrivals: arrivals)
        record["kind"] = "direct_reset"
        record["confirmedAt"] = iso(offset)
        record["confirmedAtBasis"] = basis
        return record
    }

    func rows(_ events: [[String: Any]], week: (reset: TimeInterval, observed: TimeInterval) = (3 * 86_400, -60),
              fiveHour: Bool = false, without forgotten: String? = nil, outOfDate: Bool = false,
              weekLimitKey: String = "weekly") throws -> WireRowsSnapshot {
        let data = try reply(events, week: week, fiveHour: fiveHour, without: forgotten, outOfDate: outOfDate,
                             weekLimitKey: weekLimitKey)
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data))
    }

    /// Two Codex accounts on the events' plan, both with a current reading. `week` is the weekly window's next reset and
    /// when it was read; `fiveHour` adds a five-hour window whose period just began; `outOfDate` lets both readings,
    /// taken two hours ago, run past their freshness.
    func reply(_ events: [[String: Any]], week: (reset: TimeInterval, observed: TimeInterval) = (3 * 86_400, -60),
               fiveHour: Bool = false, without forgotten: String? = nil, outOfDate: Bool = false,
               weekLimitKey: String = "weekly") throws -> [String: Any] {
        let schema = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli").standardizedFileURL
        func object(_ path: String) throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: schema.appendingPathComponent(path))) as? [String: Any])
        }
        let capture = try object("captures/WireRowsSnapshot.json")
        let captured = try XCTUnwrap(((capture["projection"] as? [String: Any])?["rows"] as? [[String: Any]])?.first)
        var template = try XCTUnwrap(((captured["accounts"] as? [[String: Any]])?.first?["windows"] as? [[String: Any]])?.first)
        for key in ["modelScope", "source", "expiresAt", "displayUntil", "displayEnds", "nextChangeAt"] { template.removeValue(forKey: key) }
        func window(_ id: String, _ role: String, duration: Int, reset: TimeInterval, observed: TimeInterval) -> [String: Any] {
            var window = template
            window["id"] = id; window["role"] = role; window["durationSeconds"] = duration; window["current"] = true
            window["limitKey"] = role == "weekly" ? weekLimitKey : "five_hour"
            window["label"] = role == "weekly" ? ["en": "Weekly", "zh": "每周"] : ["en": "5 hours", "zh": "5 小时"]
            window["poolKey"] = "main"; window["remainingPercent"] = 80
            window["resetsAt"] = iso(reset); window["observedAt"] = iso(observed); window["validUntil"] = iso(reset)
            return window
        }
        var windows = [window("week", "weekly", duration: 604_800, reset: week.reset, observed: week.observed)]
        if fiveHour { windows.append(window("five", "session", duration: 18_000, reset: 18_000 - 60, observed: -30)) }

        var data = try XCTUnwrap((try object("proposals/fixtures/app-journey-plan-scoped.json")["result"] as? [String: Any])?["data"] as? [String: Any])
        var projection = try XCTUnwrap(data["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        let plan = try XCTUnwrap(accounts[0]["plan"])
        for index in accounts.indices {
            accounts[index]["plan"] = plan; accounts[index]["valueState"] = "current"
            accounts[index]["observedAt"] = iso(week.observed); accounts[index]["freshUntil"] = "2099-01-01T00:00:00Z"
            accounts[index]["windows"] = windows
        }
        if let forgotten { accounts.removeAll { $0["subscriptionRef"] as? String == forgotten } }
        rows[0]["accounts"] = accounts; rows[0]["state"] = "fresh"; rows[0]["expiresAt"] = "2099-01-01T00:00:00Z"
        rows[0]["reason"] = ["code": "ok", "text": ["en": "Reading available", "zh": "已读到用量"]]
        rows[0]["nextStep"] = NSNull()
        if outOfDate {
            for index in accounts.indices {
                accounts[index]["observedAt"] = iso(-7_200); accounts[index]["freshUntil"] = iso(-3_600)
                accounts[index]["windows"] = windows.map { window -> [String: Any] in
                    var window = window
                    window["current"] = false; window["observedAt"] = iso(-7_200); window["validUntil"] = iso(-3_600)
                    return window
                }
            }
            rows[0]["accounts"] = accounts; rows[0]["state"] = "stale"
        }
        projection["rows"] = rows; projection["resetEvents"] = events
        S4QuotaJourney.restoreDockSurface(&projection)
        data["projection"] = projection
        return data
    }
}

/// #3494 (cases of #3395): the engine says per event and account whether an official reset has arrived; the card and the
/// one notification per reset and account follow that answer. Real normal entry, synthetic engine.
@MainActor final class D3494ResetArrivalTests: XCTestCase {
    private let a = "0123456789abcdef", b = "fedcba9876543210"
    private let first = "synthetic-reset-1", second = "synthetic-reset-2"
    /// Noon today, so the card names a time ten minutes earlier with its clock alone.
    private let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 12))!
    private var sent: [String] = []
    private var directory: URL!
    /// The settings of the app last launched.
    private var settings: SettingsStore!

    override func setUp() async throws {
        try await super.setUp()
        await MainActor.run {
            sent = []
            directory = FileManager.default.temporaryDirectory.appendingPathComponent("d3494-" + UUID().uuidString)
        }
    }
    override func tearDown() async throws {
        await MainActor.run { try? FileManager.default.removeItem(at: directory) }
        try await super.tearDown()
    }

    private var scene: D3494Scene { .init(now: now) }
    private func clockText(_ offset: TimeInterval) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: now.addingTimeInterval(offset))
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
    private func arrived(_ ref: String, at offset: TimeInterval) -> [String: Any] { scene.arrived(ref, at: offset) }
    private func answer(_ ref: String, _ state: String) -> [String: Any] { scene.answer(ref, state) }
    private func event(_ id: String, _ status: String, published: TimeInterval, through: TimeInterval? = nil,
                       arrivals: [[String: Any]]? = nil) -> [String: Any] {
        scene.event(id, status, published: published, through: through, arrivals: arrivals)
    }
    private func rows(_ events: [[String: Any]], week: (reset: TimeInterval, observed: TimeInterval) = (3 * 86_400, -60),
                      fiveHour: Bool = false, without forgotten: String? = nil) throws -> WireRowsSnapshot {
        try scene.rows(events, week: week, fiveHour: fiveHour, without: forgotten)
    }

    /// One run of the app. A second call on the same test is a restart: the same settings and notification ledger.
    private func launch(_ snapshot: WireRowsSnapshot, kinds: Set<NotificationKind> = [.official],
                        byKind: Bool = false, language: SettingsLanguage = .english) async throws -> EngineDockMenuApplication {
        let store = try SettingsStore(url: directory.appendingPathComponent("settings.json"))
        _ = try await store.update { $0.language = language; $0.notifications.optedIn = true; $0.notifications.kinds = kinds }
        settings = store
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/never-launched"),
            applicationVersion: "d3494", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: true,
            makeClient: { _, store in S4RowsClient(store: store, rows: snapshot) },
            isolatedResetNotificationLedger: directory.appendingPathComponent("ledger.json"), activateSettings: {})
        let clock = now
        app.composition.currentDate = { clock }
        let picture = snapshot.projection.rows.first?.accounts.first?.windows.count == 2 ? "arrivalBoth" : "arrivalWeek"
        try scene.supplyCards(snapshot, to: app, picture: picture)
        if byKind {
            app.composition.setNotificationDelivery { [weak self] kind, episode in self?.sent.append(kind.rawValue + "|" + episode) }
        } else {
            app.composition.setResetNotificationDelivery { [weak self] episode, title in self?.sent.append(episode + "|" + title) }
        }
        await app.prepare(); await app.composition.start()
        tearDownOnMain { app.composition.dock.close(); await app.composition.stop() }
        return app
    }

    private func read(_ app: EngineDockMenuApplication, _ snapshot: WireRowsSnapshot, picture: String = "arrivalWeek") async throws {
        try scene.supplyCards(snapshot, to: app, picture: picture)
        let client = try XCTUnwrap(app.composition.client as? S4RowsClient)
        try await client.replaceRows(snapshot)
    }
    /// Waits for `count` notifications, then long enough for one too many to show.
    private func notifications(_ count: Int) async throws -> [String] {
        for _ in 0..<200 where sent.count < count { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(100))
        return sent
    }
    private func card(_ app: EngineDockMenuApplication, _ member: String, _ id: String) throws -> DockCardRow {
        app.composition.dock.refreshDockContent()
        let content = try app.composition.dock.cardContent(for: member)
        return try XCTUnwrap(content?.rows.first { $0.id.hasPrefix("reset-event:" + id + ":") }, "no reset card for " + member)
    }
    private func dot(_ app: EngineDockMenuApplication, _ member: String) -> DockResetSignal? {
        app.composition.resetSignals.first { $0.id == member }?.reset
    }

    func testCompactAnnouncementKeepsTheDeadlineOrExactTimeInBothLanguages() async throws {
        let time = scene.iso(5 * 3600)
        for language in [SettingsLanguage.english, .chinese] {
            let english = language == .english
            for precision in ["deadline", "window"] {
                var announcement = event(first, "announced", published: -60)
                announcement["schedule"] = ["precision": precision, "from": time, "through": time]
                let app = try await launch(rows([announcement]), language: language)
                let notice = try card(app, a, first)
                let content = try XCTUnwrap(app.composition.dock.cardContent(for: a))
                let view = DockCardView(frame: .zero)
                var style = DockCardStyle()
                style.width = 240
                style.teFont = StaticDockPreviewHost.teWidgetFont
                try view.apply(content, style: style)
                let field = try XCTUnwrap(view.subviews.compactMap { $0 as? NSTextField }.first {
                    $0.accessibilityIdentifier() == "dock.card.text.row." + notice.id + ".value"
                })
                let line = field.stringValue
                XCTAssertEqual(line, notice.teNotice)
                if precision == "deadline" {
                    let deadline = english ? "By Today 17:00" : "今天 17:00 前"
                    XCTAssertEqual(notice.value, deadline)
                    XCTAssertTrue(line.contains(deadline), line)
                } else {
                    XCTAssertEqual(line, english ? "announced reset 17:00 (unconfirmed)" : "官宣 17:00 重置（待确认）")
                }
                XCTAssertEqual(field.bounds.width - 4, 212)
                XCTAssertLessThanOrEqual(field.attributedStringValue.size().width, 212, line)
                await app.composition.stop()
            }
        }
    }

    private func checkArrivalOrder(_ app: EngineDockMenuApplication, _ notice: DockCardRow) throws {
        let host = app.composition.dock
        let content = try XCTUnwrap(host.cardContent(for: a))
        let view = DockCardView(frame: .zero)
        try view.apply(content, style: host.teGlassCardStyle)
        let prefix = "dock.card.text.row." + notice.id + "."
        let fields: [NSTextField] = view.subviews.compactMap { $0 as? NSTextField }
        let lines: [NSTextField] = fields.filter { ($0.accessibilityIdentifier() ?? "").hasPrefix(prefix) }
        func baseline(_ field: NSTextField) -> CGFloat { field.frame.minY + field.firstBaselineOffsetFromTop }
        let ordered = lines.sorted {
            if baseline($0) == baseline($1) { return $0.frame.minX < $1.frame.minX }
            return baseline($0) < baseline($1)
        }
        let title = try XCTUnwrap(ordered.first)
        let status = try XCTUnwrap(ordered.dropFirst().first)
        XCTAssertEqual(baseline(title), baseline(status))
        XCTAssertEqual(view.teLinesForChecks("row." + notice.id + ".label").map(\.text), [notice.label])
        XCTAssertEqual(view.teLinesForChecks("row." + notice.id + ".pill").map(\.text), [notice.pill])
        XCTAssertEqual(title.textColor, host.teGlassCardStyle.ink)
        XCTAssertGreaterThan(try XCTUnwrap(title.font).pointSize, try XCTUnwrap(status.font).pointSize)
        XCTAssertLessThanOrEqual(title.frame.maxX, status.frame.minX)
        let shown: [String] = ordered.map { $0.stringValue }
        let parts: [String] = [notice.label, notice.pill, notice.value, notice.detail]
        XCTAssertEqual(shown, parts.filter { !$0.isEmpty })
    }

    func testAnArrivalBeforeTheConfirmationNotifiesThatAccountOnce() async throws {
        let announced = event(first, "announced", published: -3_600, through: 3_600,
                              arrivals: [arrived(a, at: -600), answer(b, "not_arrived")])
        let app = try await launch(rows([announced]))
        var seen = try await notifications(1)
        XCTAssertEqual(seen, [first + "|Quota reset"])
        let mine = try card(app, a, first)
        XCTAssertEqual(mine.value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(mine.pill, "Announced")
        try checkArrivalOrder(app, mine)
        XCTAssertEqual(mine.detail, "This Mac now reads the new weekly period")
        XCTAssertNil(dot(app, a), "an arrived reset leaves no dot")
        let other = try card(app, b, first)
        XCTAssertFalse(other.value.hasPrefix("Reset on this account"), "the other account is still waiting: " + other.value)
        XCTAssertEqual(dot(app, b)?.status, .announced)

        try await read(app, rows([event(first, "confirmed", published: -30,
                                        arrivals: [arrived(a, at: -600), answer(b, "not_arrived")])]))
        seen = try await notifications(1)
        XCTAssertEqual(seen, [first + "|Quota reset"], "the confirmation adds nothing")
        XCTAssertEqual(try card(app, a, first).value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(try card(app, b, first).detail, "This Mac's weekly limit has not shown a reset yet")

        try await read(app, rows([event(first, "confirmed", published: -30,
                                        arrivals: [arrived(a, at: -600), arrived(b, at: -120)])]))
        seen = try await notifications(2)
        XCTAssertEqual(seen, [first + "|Quota reset", first + "|Quota reset"], "the second account hears of its own arrival")
    }

    func testAnArrivalWithoutAConfirmationDropsAwaitingConfirmation() async throws {
        let announced = event(first, "announced", published: -7_200, through: -60,
                              arrivals: [arrived(a, at: -600), answer(b, "not_arrived")])
        let app = try await launch(rows([announced]))
        let seen = try await notifications(1)
        XCTAssertEqual(seen, [first + "|Quota reset"])
        let mine = try card(app, a, first)
        XCTAssertEqual(mine.value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(mine.pill, "Announced")
        let other = try card(app, b, first)
        XCTAssertEqual(other.value, "Awaiting confirmation")
        XCTAssertEqual(other.pill, "Pending")
    }

    func testArrivalHeadlineAndDetailUseThePlanWeek() async throws {
        let reset = event(first, "announced", published: -3_600, through: 3_600, arrivals: [arrived(a, at: -600)])
        let app = try await launch(rows([reset]))
        _ = try await notifications(1)
        let arrival = try card(app, a, first)
        let known = try XCTUnwrap(app.composition.dock.cardContent(for: a))
        XCTAssertEqual(known.rows.first { $0.id == "te.conclusion" }?.value, "Can't tell yet if it will last")
        XCTAssertEqual(known.teMainRowID, "quota:week")
        XCTAssertEqual(known.teLegend?.quota, "quota left 80%")
        XCTAssertEqual(known.teLegend?.time, "time left 43%")
        XCTAssertEqual(known.rows.first { $0.id == "te.basis" }?.value,
                       TEWidgetCardWords.reset(now.addingTimeInterval(3 * 86_400), now: now, chinese: false))
        XCTAssertEqual(known.rows.first { $0.id == "quota:week" }?.value, "80%")
        XCTAssertEqual(arrival.value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(arrival.detail, "This Mac now reads the new weekly period")

        // A weekly extra pool can have a number while the plan's weekly limit is unknown.
        try await read(app, scene.rows([reset], weekLimitKey: "week"), picture: "arrivalExtra")
        let notice = try card(app, a, first)
        let unknown = try XCTUnwrap(app.composition.dock.cardContent(for: a))
        XCTAssertEqual(unknown.rows.first { $0.id == "quota:week" }?.kind, .extraQuota)
        XCTAssertEqual(unknown.rows.first { $0.id == "te.conclusion" }?.value, "No quota reading")
        XCTAssertEqual(notice.value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(notice.detail, "")
    }

    func testAnArrivedResetNeedsAReadableWeekForTheNewPeriodSentence() async throws {
        let reset = event(first, "confirmed", published: -30, arrivals: [arrived(a, at: -600)])
        let app = try await launch(rows([reset], fiveHour: true))
        _ = try await notifications(1)
        XCTAssertEqual(try card(app, a, first).detail, "This Mac now reads the new weekly period")

        // The weekly reading expires at its reset. The session still has a number.
        try await read(app, rows([reset], week: (0, -60), fiveHour: true), picture: "arrivalFive")
        let notice = try card(app, a, first)
        let content = try XCTUnwrap(app.composition.dock.cardContent(for: a))
        XCTAssertNotNil(content.rows.first { $0.id == "quota:five" }?.remainingFraction)
        XCTAssertNil(content.rows.first { $0.id == "quota:week" }?.remainingFraction)
        XCTAssertEqual(notice.value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(notice.detail, "")
    }

    func testAConfirmationFirstStaysTheOnlyNotification() async throws {
        let app = try await launch(rows([event(first, "confirmed", published: -900)]))
        var seen = try await notifications(1)
        XCTAssertEqual(seen, [first + "|Codex limit reset confirmed"])
        XCTAssertEqual(try card(app, a, first).detail, "", "without an answer the card claims neither way")

        try await read(app, rows([event(first, "confirmed", published: -900, arrivals: [arrived(a, at: -600)])]))
        seen = try await notifications(1)
        XCTAssertEqual(seen.count, 1, "no second notification for the same reset")
        let mine = try card(app, a, first)
        XCTAssertEqual(mine.value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(mine.pill, "Confirmed")
        try checkArrivalOrder(app, mine)
        XCTAssertNil(dot(app, a))
    }

    /// The one banner of a confirmation speaks for both accounts, so "in effect" needs both to have arrived.
    func testAConfirmationSaysInEffectOnlyWhenEveryAccountHasArrived() async throws {
        let languages: [(SettingsLanguage, String, String)] = [
            (.english, "Already in effect: your local reading rose.", "Your balance is the local reading."),
            (.chinese, "已生效：本机读数已回升。", "余量以本机读数为准。")]
        for (language, inEffect, localReading) in languages {
            for (other, expected) in [(answer(b, "not_arrived"), localReading), (arrived(b, at: -120), inEffect)] {
                sent = []
                try? FileManager.default.removeItem(at: directory)
                let app = try await launch(rows([]), language: language)
                var bodies: [String] = []
                app.composition.resetNotifier?.bodyObserver = { bodies.append($0) }
                try await read(app, rows([event(first, "confirmed", published: -30, arrivals: [arrived(a, at: -600), other])]))
                _ = try await notifications(1)
                XCTAssertEqual(bodies, [expected])
                await app.composition.stop()
            }
        }
    }

    /// A weekly period that began on schedule after the confirmation, and a five-hour one that just began: the engine says
    /// the reset has not arrived, and the app has no rule of its own that says otherwise.
    func testARegularResetNearAnAnnouncementIsNotAnArrival() async throws {
        let confirmed = scene.confirmation(first, at: -3_600, arrivals: [answer(a, "not_arrived")])
        let app = try await launch(rows([confirmed], week: (604_800 - 1_800, -60), fiveHour: true))
        _ = try await notifications(1)
        let mine = try card(app, a, first)
        XCTAssertEqual(mine.value, "Confirmation received " + clockText(-3_600))
        XCTAssertEqual(mine.detail, "This Mac's weekly limit has not shown a reset yet")
        XCTAssertEqual(dot(app, a)?.status, .confirmed)
    }

    func testTwoResetsWithinADayAndTheSecondOneEarly() async throws {
        let done = event(first, "announced", published: -80_000, through: -70_000, arrivals: [arrived(a, at: -72_000)])
        let ahead = event(second, "announced", published: -3_600, through: 3_600, arrivals: [answer(a, "not_arrived")])
        let app = try await launch(rows([done, ahead]))
        var seen = try await notifications(1)
        XCTAssertEqual(seen, [first + "|Quota reset"])
        XCTAssertFalse(try card(app, a, second).value.hasPrefix("Reset on this account"), "the second reset stays ahead")
        XCTAssertEqual(dot(app, a)?.id, second)

        try await read(app, rows([done, event(second, "announced", published: -3_600, through: 3_600,
                                              arrivals: [arrived(a, at: -600)])]))
        seen = try await notifications(2)
        XCTAssertEqual(seen, [first + "|Quota reset", second + "|Quota reset"])
        let since = now.addingTimeInterval(-600)
        let at = EngineResetEventWording(english: true).time(since, now: now).replacingOccurrences(of: " ", with: "\u{00A0}")
        XCTAssertEqual(try card(app, a, second).value, "Reset on this account since " + at)
    }

    func testAnOverdueAnnouncementDoesNotTakeTheCardFromAnArrival() async throws {
        let newer = event(second, "announced", published: -3_600, through: 3_600, arrivals: [arrived(a, at: -600)])
        let titles: [(SettingsLanguage, String)] = [(.english, "Reset on this account since " + clockText(-600)),
                                                    (.chinese, "本账号 " + clockText(-600) + " 起已重置")]
        for kind in ["direct_reset", "reset_credit"] {
            var overdue = event(first, "announced", published: -7_200, through: -60,
                                arrivals: kind == "direct_reset" ? [answer(a, "not_arrived")] : nil)
            overdue["kind"] = kind
            for (language, title) in titles {
                sent = []
                try? FileManager.default.removeItem(at: directory)
                let app = try await launch(rows([overdue, newer]), language: language)
                let seen = try await notifications(1)
                XCTAssertEqual(seen.count, 1, "the rows are in once the arrival was told")
                XCTAssertEqual(try card(app, a, second).value, title, kind)
                await app.composition.stop()
            }
        }
    }

    func testOlderNewsKeepsItsDotAndLeavesTheCardToANewerArrival() async throws {
        var banked = event(first, "confirmed", published: -7_200)
        banked["kind"] = "reset_credit"
        let direct = event(second, "announced", published: -3_600, through: 3_600, arrivals: [arrived(a, at: -600)])
        let app = try await launch(rows([banked, direct]))
        _ = try await notifications(2)
        XCTAssertEqual(try card(app, a, second).value, "Reset on this account since " + clockText(-600))
        XCTAssertEqual(try card(app, a, second).pill, "Announced")
        XCTAssertEqual(dot(app, a)?.id, first, "the banked reset is still news")
        XCTAssertEqual(dot(app, a)?.kind, .resetCredit)
    }

    func testANewerAnnouncementGivesTheCardBackAtItsDeadline() async throws {
        let done = event(first, "announced", published: -7_200, through: -3_600, arrivals: [arrived(a, at: -4_000)])
        for kind in ["direct_reset", "reset_credit"] {
            func newer(through: TimeInterval) -> [String: Any] {
                var next = event(second, "announced", published: -1_800, through: through,
                                 arrivals: kind == "direct_reset" ? [answer(a, "not_arrived")] : nil)
                next["kind"] = kind
                return next
            }
            sent = []
            try? FileManager.default.removeItem(at: directory)
            let app = try await launch(rows([done, newer(through: 60)]))
            _ = try await notifications(1)
            XCTAssertEqual(try card(app, a, second).pill, "○ Announced", kind)
            XCTAssertEqual(dot(app, a)?.id, second, kind)

            try await read(app, rows([done, newer(through: 0)]))
            XCTAssertEqual(try card(app, a, first).value, "Reset on this account since " + clockText(-4_000), kind)
            XCTAssertNil(dot(app, a), kind)
            await app.composition.stop()
        }
    }

    func testARestartOfTheAppKeepsOneNotificationPerReset() async throws {
        let before = try await launch(rows([event(first, "announced", published: -3_600, through: 3_600,
                                                  arrivals: [answer(a, "not_arrived")])]))
        var seen = try await notifications(0)
        XCTAssertEqual(seen, [])
        await before.composition.stop()

        let answered = try rows([event(first, "announced", published: -3_600, through: 3_600, arrivals: [arrived(a, at: -600)])])
        let between = try await launch(answered)
        seen = try await notifications(1)
        XCTAssertEqual(seen, [first + "|Quota reset"], "it arrived while the app was closed")
        await between.composition.stop()

        let after = try await launch(answered)
        try await read(after, rows([event(first, "confirmed", published: -30, arrivals: [arrived(a, at: -600)])]))
        seen = try await notifications(1)
        XCTAssertEqual(seen.count, 1, "nothing again after a restart, or on the confirmation")
    }

    func testStaleOrMissingReadingsSayNeitherArrivedNorNotArrived() async throws {
        let answers: [(String, [[String: Any]]?)] = [("absent", nil), ("cannot tell", [answer(a, "cannot_tell")]),
            ("unknown state", [answer(a, "later")]), ("arrived without a time", [answer(a, "arrived")])]
        let app = try await launch(rows([scene.confirmation(first, at: -900)]))
        for (name, arrivals) in answers {
            try await read(app, rows([scene.confirmation(first, at: -900, arrivals: arrivals)]))
            let mine = try card(app, a, first)
            XCTAssertEqual(mine.value, "Confirmation received " + clockText(-900), name)
            XCTAssertEqual(mine.detail, "", name)
            XCTAssertEqual(dot(app, a)?.status, .confirmed, name)
        }
        try await read(app, rows([scene.confirmation(first, at: -900, basis: "observed")]))
        let observed = try card(app, a, first)
        XCTAssertEqual(observed.value, "Confirmation received")
        XCTAssertEqual(observed.teNotice, "extra reset (confirmed)")
        XCTAssertEqual(observed.detail, "")
        XCTAssertEqual(dot(app, a)?.status, .confirmed)
        let seen = try await notifications(1)
        XCTAssertEqual(seen, [first + "|Codex limit reset confirmed"])
    }

    func testArrivalDuringDeliveryIsRecheckedWithoutAnotherSnapshot() async throws {
        let app = try await launch(rows([]))
        let members = app.composition.accountMembers.members
        let nameA = try XCTUnwrap(members.first { $0.subscriptionRef == a }).name(english: true)
        let nameB = try XCTUnwrap(members.first { $0.subscriptionRef == b }).name(english: true)
        var bodies: [String] = []
        app.composition.resetNotifier?.bodyObserver = { bodies.append($0) }
        var held: CheckedContinuation<Void, Never>?
        app.composition.setResetNotificationDelivery { [weak self] episode, title in
            guard let self else { return }
            self.sent.append(episode + "|" + title)
            if self.sent.count == 1 {
                await withCheckedContinuation { held = $0 }
            }
        }
        let onlyB = event(first, "announced", published: -3_600, through: 3_600,
                          arrivals: [answer(a, "not_arrived"), arrived(b, at: -600)])
        let both = event(first, "announced", published: -3_600, through: 3_600,
                         arrivals: [arrived(a, at: -120), arrived(b, at: -600)])
        try await read(app, rows([onlyB]))
        for _ in 0..<200 where held == nil { try await Task.sleep(for: .milliseconds(10)) }
        let release = try XCTUnwrap(held)
        defer { held?.resume() }
        try await read(app, rows([both]))
        XCTAssertEqual(sent, [first + "|Quota reset"])
        release.resume()
        held = nil

        let seen = try await notifications(2)
        XCTAssertEqual(seen, [first + "|Quota reset", first + "|Quota reset"])
        XCTAssertEqual(bodies.count, 2)
        XCTAssertTrue(bodies.first?.hasPrefix(nameB + ": ") == true)
        XCTAssertTrue(bodies.last?.hasPrefix(nameA + ": ") == true)
    }

    /// Two accounts have arrived and the first delivery is awaited. What is withdrawn in the meantime holds for the second.
    func testEachSendAfterAnAwaitedOneChecksTheAccountAgain() async throws {
        let waiting = event(first, "announced", published: -3_600, through: 3_600,
                            arrivals: [answer(a, "not_arrived"), answer(b, "not_arrived")])
        let both = event(first, "announced", published: -3_600, through: 3_600,
                         arrivals: [arrived(a, at: -600), arrived(b, at: -600)])
        for (name, expected) in [("nothing changes", 2), ("consent is withdrawn", 1), ("the other account is forgotten", 1),
                                 ("the answer is withdrawn", 1), ("notifications are turned off", 1)] {
            sent = []
            try? FileManager.default.removeItem(at: directory)
            let app = try await launch(rows([waiting]))
            let client = try XCTUnwrap(app.composition.client as? S4RowsClient)
            let refs = app.composition.accountMembers.members.compactMap(\.account.subscriptionRef)
            XCTAssertEqual(Set(refs), [a, b], name)
            var changed = false
            app.composition.setResetNotificationDelivery { [weak self] episode, _ in
                guard let self else { return }
                self.sent.append(episode)
                guard self.sent.count == 1 else { return }
                switch name {
                case "consent is withdrawn":
                    await app.composition.store.consume(.clearPrivateViews(.init(revision: 100, reason: .generationAdvanced,
                        previous: app.composition.store.snapshot.delivery, nextFloor: nil)))
                case "the other account is forgotten":
                    // The members are told in this order, so the second one is the one still to be told.
                    try await client.replaceRows(self.rows([both], without: refs[1]))
                case "the answer is withdrawn":
                    try await client.replaceRows(self.rows([waiting]))
                case "notifications are turned off":
                    _ = try await self.settings.update { $0.notifications.optedIn = false }
                default: break
                }
                changed = true
            }
            try await client.replaceRows(rows([both]))
            for _ in 0..<200 where !changed { try await Task.sleep(for: .milliseconds(10)) }
            let seen = try await notifications(expected)
            XCTAssertEqual(seen.count, expected, name)
            await app.composition.stop()
        }
    }

    func testTheQuotaResetChoiceAloneStillHearsOfAnEarlyReset() async throws {
        _ = try await launch(rows([event(first, "announced", published: -3_600, through: 3_600, arrivals: [arrived(a, at: -600)])]),
                             kinds: [.reset], byKind: true)
        let seen = try await notifications(1)
        XCTAssertEqual(seen, ["reset|" + first])
    }

    /// The app slept past the old deadline: the new period is the one the official reset started, so it is not also told
    /// as a "quota reset".
    func testTheNewPeriodOfAnArrivedResetIsNotASecondNotification() async throws {
        let app = try await launch(rows([], week: (-3_600, -7_200)), kinds: [.reset, .official], byKind: true)
        _ = try await notifications(0)
        let announced = event(first, "announced", published: -6_000, arrivals: [arrived(a, at: -5_400), arrived(b, at: -5_400)])
        try await read(app, rows([announced], week: (604_800 - 5_400, -60)))
        let seen = try await notifications(2)
        XCTAssertEqual(seen, ["official|" + first, "official|" + first], "one per account, and no quota reset beside them")
    }

    func testTheWordsInBothLanguagesNeverSayCompleteForEveryone() {
        let since = now.addingTimeInterval(-600)
        let announced = EngineResetEvent(id: first, rowID: "codex", provider: "openai", status: "announced",
            publishedAt: now.addingTimeInterval(-3_600), expiresAt: now.addingTimeInterval(3_600), planIDs: nil, confirms: nil,
            arrivals: [a: .arrived(since: since)])
        let zh = EngineResetEventWording(english: false), en = EngineResetEventWording(english: true)
        XCTAssertEqual(zh.title(announced, arrivedAt: since, now: now), "本账号 " + clockText(-600) + " 起已重置")
        XCTAssertEqual(en.title(announced, arrivedAt: since, now: now), "Reset on this account since " + clockText(-600))
        let december = ISO8601DateFormatter().date(from: "2026-12-25T12:00:00Z")!
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(secondsFromGMT: 0)!
        let cardWords = EngineResetEventWording(english: true, calendar: utc)
        XCTAssertEqual(cardWords.cardTitle(announced, arrivedAt: december, now: december.addingTimeInterval(86_400)),
                       "Reset on this account since Dec\u{00A0}25\u{00A0}12:00")
        XCTAssertEqual(zh.detail(announced, reading: .observed, now: now), "本机已读到新的每周周期")
        let chinese = EngineResetNotifier.arrivalText(announced, since: since, now: now, name: "Codex", english: false, showNames: true)
        XCTAssertEqual(chinese.0, "额度已重置")
        XCTAssertEqual(chinese.1, "Codex：本账号 " + clockText(-600) + " 起已重置。")
        let english = EngineResetNotifier.arrivalText(announced, since: since, now: now, name: "Codex", english: true, showNames: false)
        XCTAssertEqual(english.0, "Quota reset")
        XCTAssertEqual(english.1, "One of your accounts has reset since " + clockText(-600) + ".", "no name and no \"this\" with project names off")
        let unnamed = EngineResetNotifier.arrivalText(announced, since: since, now: now, name: "Codex", english: false, showNames: false)
        XCTAssertEqual(unnamed.0, "额度已重置")
        XCTAssertEqual(unnamed.1, "有账号 " + clockText(-600) + " 起已重置。")
        // Another day keeps its date, as the card title writes it.
        let yesterday = now.addingTimeInterval(-86_400)
        let dated = en.title(announced, arrivedAt: yesterday, now: now).replacingOccurrences(of: "Reset on this account since ", with: "")
        XCTAssertNotEqual(dated, clockText(-86_400))
        XCTAssertEqual(EngineResetNotifier.arrivalText(announced, since: yesterday, now: now, name: "Codex", english: true, showNames: false).1,
                       "One of your accounts has reset since " + dated + ".")
    }
}
