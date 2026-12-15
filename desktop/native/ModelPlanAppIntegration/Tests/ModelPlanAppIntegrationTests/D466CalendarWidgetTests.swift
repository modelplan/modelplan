// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanDock
import ModelPlanWire
import ModelPlanCockpitWeb
import ModelPlanEngineStore
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// D466 (calendar and time system, section 1, 2 and 5): one dot meaning on the widget, one news clock for every native
/// surface, a banked reset that only adds to the Reserve, and the card's "接下来" block.
final class D466CalendarWidgetTests: XCTestCase {
    private let utc: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()
    private func at(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

    // MARK: dot vocabulary

    private func signal(_ reset: DockResetSignal?) -> DockSubscriptionSignal {
        var s = DockSubscriptionSignal(id: "member"); s.dataState = .fresh; s.reset = reset
        return s
    }

    /// Only reset news draws a dot: hollow blue announced, solid blue confirmed. A forecast, a reserve about to expire and
    /// credits in use (the old amber and white dots) draw nothing.
    func testOnlyBlueResetNewsDrawsADot() {
        let now = at("2026-11-26T20:00:00Z")
        var s = signal(nil)
        s.forecast = .init(windowID: "5h", validUntil: now.addingTimeInterval(600))
        s.cards = [.init(id: "card", expiresAt: now.addingTimeInterval(3600))]
        s.drawingCredits = true; s.creditsKnown = true; s.exhaustedQuotaObserved = true; s.alert = .critical
        XCTAssertTrue(DockNoticeProjection.candidates(for: s, at: now).isEmpty, "amber and white dots are gone")

        s.reset = DockResetSignal(id: "e", status: .announced, announcedAt: now.addingTimeInterval(-60))
        var notice = DockNoticeProjection.selected(for: s, at: now)
        XCTAssertEqual(notice?.tone, .blue); XCTAssertEqual(notice?.shape, .hollow)
        XCTAssertEqual(DockNoticeProjection.candidates(for: s, at: now).count, 1)

        s.reset = DockResetSignal(id: "e", status: .confirmed, confirmedAt: now.addingTimeInterval(-60))
        notice = DockNoticeProjection.selected(for: s, at: now)
        XCTAssertEqual(notice?.tone, .blue); XCTAssertEqual(notice?.shape, .solid)
    }

    /// The menu-bar and sliver dots follow the same projection and clear on the first look.
    func testPointerSurfacesClearOnFirstLook() throws {
        let now = at("2026-11-26T20:00:00Z")
        var state = DockAttentionState()
        let s = signal(DockResetSignal(id: "e", status: .confirmed, confirmedAt: now.addingTimeInterval(-60)))
        var projection = try state.project([s], stationBySubscription: ["member": "one"], at: now)
        XCTAssertNotNil(projection.menuNotice); XCTAssertEqual(projection.dots.count, 1)
        // Master spec §5.1 (D474): not looked yet, nothing clears; the first look clears both pointer dots.
        try state.acknowledgeLooked([s], looked: { _ in false }, at: now)
        projection = try state.project([s], stationBySubscription: ["member": "one"], at: now)
        XCTAssertNotNil(projection.menuNotice); XCTAssertEqual(projection.dots.count, 1)
        try state.acknowledgeLooked([s], looked: { $0 == s.reset?.newsKey }, at: now)
        projection = try state.project([s], stationBySubscription: ["member": "one"], at: now)
        XCTAssertNil(projection.menuNotice); XCTAssertTrue(projection.dots.isEmpty)
    }

    /// Master spec C6 / §3.3 (D474): revealing the widget and opening the cockpit are not looks. Only a card that shows the
    /// item, the cockpit page's own `newsLook` (visible page or alert list) start the 30 minutes.
    @MainActor func testRevealAndCockpitOpeningAreNotLooks() async throws {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var checked = false
        _ = try await S4QuotaJourney.announcedMenuIndicator(capture: capture) { app in
            let clock = try XCTUnwrap(app.composition.dock.newsClock, "the host shares the provider's clock")
            XCTAssertFalse(clock.clock.entries.isEmpty, "the announced item was drawn, so its clock started")
            app.composition.dock.acknowledgeDockReveal()
            app.composition.dock.acknowledgeCockpitOpening()
            XCTAssertTrue(clock.clock.entries.values.allSatisfy { $0.firstLooked == nil }, "no look from a reveal or an opening")
            checked = true
        }
        XCTAssertTrue(checked)
    }

    // MARK: ignition tooltip (master spec §7.4, D473)

    /// Three cockpit states, two languages; the short words only, the same text as the accessibility label.
    func testIgnitionTooltipWordsPerCockpitState() {
        let cases: [(IgnitionCockpitState, String, String)] = [
            (.closed, "Open full panel", "打开完整面板"), (.dockedOpen, "Close full panel", "收起完整面板"), (.detachedOpen, "Show full panel", "切到完整面板")]
        for (state, en, zh) in cases {
            XCTAssertEqual(state.text.value(.english), en)
            XCTAssertEqual(state.text.value(.chinese), zh)
        }
    }

    /// The key shows the state's words as its tooltip and accessibility label, and follows each change.
    @MainActor func testIgnitionKeyFollowsTheCockpitState() async throws {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var checked = false
        _ = try await S4QuotaJourney.announcedMenuIndicator(capture: capture) { app in
            let dock = app.composition.dock
            for state in [IgnitionCockpitState.dockedOpen, .detachedOpen, .closed] {
                dock.ignitionCockpitState = state
                let label = dock.ignitionLabelForChecks
                XCTAssertTrue([state.text.value(.english), state.text.value(.chinese)].contains(label.toolTip ?? ""), "\(state): \(label)")
                XCTAssertEqual(label.accessibility, label.toolTip, "the accessibility label says the same")
            }
            checked = true
        }
        XCTAssertTrue(checked)
    }

    // MARK: news clock (fake clock)

    private let key = DockNewsClock.key(eventID: "banked-1", status: "confirmed")

    func testNewsClockRetiresThirtyMinutesAfterTheFirstLook() {
        let confirmed = at("2026-11-26T08:29:00Z")
        var clock = DockNewsClock()
        XCTAssertTrue(clock.isLive(key, anchor: confirmed, at: confirmed), "never drawn: live")
        clock.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(60))
        XCTAssertTrue(clock.isLive(key, anchor: confirmed, at: confirmed.addingTimeInterval(600)), "not looked at: stays")
        let looked = confirmed.addingTimeInterval(900)
        clock.look([key], at: looked)
        XCTAssertTrue(clock.hasBeenLooked(key))
        XCTAssertTrue(clock.isLive(key, anchor: confirmed, at: looked.addingTimeInterval(30 * 60 - 1)))
        XCTAssertFalse(clock.isLive(key, anchor: confirmed, at: looked.addingTimeInterval(30 * 60)), "30 min after the first look")
        clock.look([key], at: looked.addingTimeInterval(20 * 60))
        XCTAssertFalse(clock.isLive(key, anchor: confirmed, at: looked.addingTimeInterval(30 * 60)), "a second look does not extend it")
    }

    func testNewsClockCountsPresentHoursOnly() throws {
        let confirmed = at("2026-11-26T08:00:00Z")
        var clock = DockNewsClock()
        var now = confirmed
        clock.tick(shown: [key], present: true, at: now)
        // Ten minutes of refreshes while present, repeated: 3 h.
        for _ in 0..<18 { now = now.addingTimeInterval(600); clock.tick(shown: [key], present: true, at: now) }
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, 3 * 3600, accuracy: 0.001)
        XCTAssertFalse(clock.isLive(key, anchor: confirmed, at: now), "3 present hours")
    }

    func testNewsClockSkipsLockedAndSleptTime() throws {
        let confirmed = at("2026-11-26T08:00:00Z")
        var clock = DockNewsClock()
        clock.tick(shown: [key], present: true, at: confirmed)
        // Locked for two hours: not counted.
        clock.tick(shown: [key], present: false, at: confirmed.addingTimeInterval(7200))
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, 0, accuracy: 0.001)
        // A long gap with no refresh (sleep) counts at most one refresh interval.
        clock.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(7260))
        clock.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(7260 + 5 * 3600))
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, DockNewsClock.maxCountedGap, accuracy: 0.001)
        XCTAssertTrue(clock.isLive(key, anchor: confirmed, at: confirmed.addingTimeInterval(7260 + 5 * 3600)))
    }

    /// Master spec §5.3: idle counts as not present (idle seconds read at the refresh tick), and a sleep, screen-sleep or
    /// lock notification closes the present span so the next gap is never counted.
    func testNewsClockIdleIsNotPresentAndSleepClosesTheSpan() throws {
        XCTAssertTrue(DockNewsClock.isPresent(locked: false, onConsole: true, idleSeconds: 299))
        XCTAssertTrue(DockNewsClock.isPresent(locked: false, onConsole: true, idleSeconds: 300), "exactly five minutes is still present")
        XCTAssertFalse(DockNewsClock.isPresent(locked: false, onConsole: true, idleSeconds: 301), "idle past five minutes")
        XCTAssertFalse(DockNewsClock.isPresent(locked: true, onConsole: true, idleSeconds: 0), "locked")
        XCTAssertFalse(DockNewsClock.isPresent(locked: false, onConsole: false, idleSeconds: 0), "another user is on the console")
        XCTAssertTrue(DockNewsClock.isPresent(locked: false, onConsole: true, idleSeconds: nil), "no idle reading: awake and unlocked")

        let confirmed = at("2026-11-26T08:00:00Z")
        var clock = DockNewsClock()
        clock.tick(shown: [key], present: true, at: confirmed)
        clock.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(600))
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, 600, accuracy: 0.001)
        // The Mac sleeps right after; it wakes 10 minutes later (under the 15-minute gap rule): not counted.
        clock.endPresence()
        clock.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(1200))
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, 600, accuracy: 0.001, "the slept gap is not presence")
        // The span restarts at that tick.
        clock.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(1800))
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, 1200, accuracy: 0.001)
        // An idle tick (read as not present) breaks the span the same way.
        clock.tick(shown: [key], present: false, at: confirmed.addingTimeInterval(2400))
        clock.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(3000))
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, 1200, accuracy: 0.001)
    }

    /// macrev2-1289-3: presence is counted once per event however many accounts draw it; 90 minutes are 90 minutes, and
    /// the 3 present hours end at 180.
    func testNewsClockCountsPresenceOncePerEvent() throws {
        let confirmed = at("2026-11-26T08:00:00Z")
        var clock = DockNewsClock()
        var now = confirmed
        clock.tick(shown: [key, key], present: true, at: now)
        for _ in 0..<9 { now = now.addingTimeInterval(600); clock.tick(shown: [key, key], present: true, at: now) }
        XCTAssertEqual(try XCTUnwrap(clock.entries[key]).presentSeconds, 90 * 60, accuracy: 0.001, "two accounts, one event")
        XCTAssertTrue(clock.isLive(key, anchor: confirmed, at: now))
        for _ in 0..<9 { now = now.addingTimeInterval(600); clock.tick(shown: [key, key], present: true, at: now) }
        XCTAssertFalse(clock.isLive(key, anchor: confirmed, at: now), "retired at 180 present minutes")
    }

    /// macrev2-1289-3: the present span is not persisted; the first tick after a relaunch counts nothing for the time the
    /// app was closed, even under the 15-minute gap rule.
    func testNewsClockDoesNotCountTheClosedTimeAfterARelaunch() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("news-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("news-clock.json")
        let confirmed = at("2026-11-26T08:00:00Z")
        let store = DockNewsClockStore(url: url)
        store.tick(shown: [key], present: true, at: confirmed)
        store.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(120))
        store.look([key], at: confirmed.addingTimeInterval(121)) // a look always saves
        let reopened = DockNewsClockStore(url: url)
        reopened.tick(shown: [key], present: true, at: confirmed.addingTimeInterval(121 + 600))
        XCTAssertEqual(try XCTUnwrap(reopened.clock.entries[key]).presentSeconds, 120, accuracy: 0.001, "no closed time counted")
    }

    /// macrev2-1289-2: a look at an item the clock has not drawn yet (the cockpit's alert list shows every live event)
    /// starts its 30 minutes; the host's answer then says so.
    func testALookAtAnUndrawnItemStartsItsThirtyMinutes() {
        let now = at("2026-11-26T20:00:00Z")
        var clock = DockNewsClock()
        clock.look([key], at: now)
        XCTAssertEqual(clock.liveUntil(key, anchor: now.addingTimeInterval(-60), at: now), now.addingTimeInterval(DockNewsClock.lookGrace))
    }

    func testNewsClockHardCapIsTwentyFourHoursAfterTheAnchor() {
        let confirmed = at("2026-11-26T08:00:00Z")
        var clock = DockNewsClock()
        clock.tick(shown: [key], present: true, at: confirmed)
        XCTAssertTrue(clock.isLive(key, anchor: confirmed, at: confirmed.addingTimeInterval(24 * 3600 - 1)))
        XCTAssertFalse(clock.isLive(key, anchor: confirmed, at: confirmed.addingTimeInterval(24 * 3600)))
    }

    func testNewsClockIsCodableAndAStoreSurvivesARestart() throws {
        let confirmed = at("2026-11-26T08:00:00Z")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("news-clock-" + UUID().uuidString + ".json")
        defer { try? FileManager.default.removeItem(at: url) }
        let store = DockNewsClockStore(url: url)
        store.tick(shown: [key], present: true, at: confirmed)
        store.look([key], at: confirmed.addingTimeInterval(120))
        let reopened = DockNewsClockStore(url: url)
        XCTAssertTrue(reopened.clock.hasBeenLooked(key), "the first look is persisted")
        XCTAssertFalse(reopened.isLive(key, anchor: confirmed, at: confirmed.addingTimeInterval(120 + 30 * 60)))
    }

    /// The retired clock removes the dot (the card block and alert row read the same `newsLive`).
    func testRetiredClockRemovesTheDot() {
        let now = at("2026-11-26T20:00:00Z")
        var reset = DockResetSignal(id: "banked-1", status: .confirmed, confirmedAt: now.addingTimeInterval(-60))
        reset.kind = .resetCredit
        XCTAssertEqual(reset.newsKey, key)
        XCTAssertNotNil(DockNoticeProjection.selected(for: signal(reset), at: now))
        reset.newsLive = false
        XCTAssertNil(DockNoticeProjection.selected(for: signal(reset), at: now))
    }

    // MARK: a banked reset is not a window reset

    func testBankedResetNeverWaitsForAWindowRestart() {
        let now = at("2026-11-26T20:00:00Z")
        var banked = DockResetSignal(id: "banked-1", status: .confirmed, confirmedAt: now.addingTimeInterval(-60))
        banked.kind = .resetCredit
        banked.restartedReading = true
        XCTAssertFalse(banked.readingRetiresDot, "a reading is no evidence for a banked reset")
        XCTAssertNotNil(DockNoticeProjection.selected(for: signal(banked), at: now), "only the news clock retires it")
        var direct = banked; direct.kind = .directReset
        XCTAssertTrue(direct.readingRetiresDot)
        XCTAssertNil(DockNoticeProjection.selected(for: signal(direct), at: now), "a direct limit reset is cleared by a restarted window")
    }

    func testBankedConfirmationWordsAddToTheReserve() throws {
        let event = EngineResetEvent(id: "banked-1", rowID: "codex", provider: "openai", status: "confirmed",
            publishedAt: at("2026-11-26T08:00:00Z"), expiresAt: at("2026-11-27T08:29:00Z"), planIDs: nil, confirms: "banked-1",
            kind: "reset_credit", confirmedAt: at("2026-11-26T00:29:00Z"), confirmedAtBasis: "firstSeen")
        let now = at("2026-11-26T09:11:00Z")
        let zh = EngineResetEventWording(english: false, calendar: utc), en = EngineResetEventWording(english: true, calendar: utc)
        XCTAssertEqual(zh.title(event, now: now), "00:29 收到确认", "an absolute time, never \"09:11 前\"")
        XCTAssertEqual(en.title(event, now: now), "Confirmation received 00:29")
        XCTAssertEqual(zh.bankedConfirmedDetail(event, now: now), "今天 00:29 发放，你多了 1 次重置，已在储备里")
        XCTAssertEqual(en.bankedConfirmedDetail(event, now: now), "Issued today 00:29: +1 reset, now in Reserve")
        XCTAssertFalse(event.restartedReading(in: try restartedAccount(after: event), at: now), "a banked reset is never a window reset")
    }

    private func restartedAccount(after event: EngineResetEvent) throws -> RowsAccount {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        let projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var raw = try XCTUnwrap(((projection["rows"] as? [[String: Any]])?.first?["accounts"] as? [[String: Any]])?.first)
        var window = try XCTUnwrap((raw["windows"] as? [[String: Any]])?.first)
        let confirmed = event.confirmedAt ?? event.publishedAt, iso = ISO8601DateFormatter()
        window.removeValue(forKey: "modelScope"); window["current"] = true; window["durationSeconds"] = 604800
        // A weekly window that began after the confirmation: what would retire a direct reset (macrev2-1289-4).
        window["observedAt"] = iso.string(from: confirmed.addingTimeInterval(120))
        window["resetsAt"] = iso.string(from: confirmed.addingTimeInterval(60 + 604800))
        raw["valueState"] = "current"; raw["windows"] = [window]
        return try WireDecoder.decode(RowsAccount.self, from: JSONSerialization.data(withJSONObject: raw))
    }

    // MARK: the card's 接下来 block

    func testNextBlockInWordsOffPeakNow() {
        let now = at("2026-11-26T20:00:00Z")
        let facts = [DockNextFact(kind: .fiveHourReset, at: at("2026-11-26T21:04:00Z")),
                     DockNextFact(kind: .weeklyReset, at: at("2026-12-02T05:42:00Z"))]
        let peaks = [DockPeakWindow(from: at("2026-11-26T22:00:00Z"), to: at("2026-11-27T02:00:00Z"))]
        let zh = DockNextBlock.rows(facts: facts, peaks: peaks, hasPeakRules: true, now: now, english: false, calendar: utc)
        XCTAssertEqual(zh.map(\.value), ["接下来 · 闲时", "21:04 5小时额度重置", "22:00 进入高峰 · 持续 4h"])
        XCTAssertEqual(zh.map(\.showsNoticeInk), [false, false, true])
        let en = DockNextBlock.rows(facts: facts, peaks: peaks, hasPeakRules: true, now: now, english: true, calendar: utc)
        XCTAssertEqual(en.map(\.value), ["Next · Off-peak", "21:04 5h reset", "22:00 Peak starts · lasts 4h"])
        XCTAssertEqual(en.map(\.showsNoticeInk), [false, false, true])
    }

    func testNextBlockInPeakAndRunOutAndTomorrow() {
        let now = at("2026-11-26T23:00:00Z")
        let facts = [DockNextFact(kind: .runOut, at: at("2026-11-27T01:30:00Z")),
                     DockNextFact(kind: .fiveHourReset, at: at("2026-11-27T05:00:00Z"))]
        let peaks = [DockPeakWindow(from: at("2026-11-26T22:00:00Z"), to: at("2026-11-27T02:00:00Z"))]
        let zh = DockNextBlock.rows(facts: facts, peaks: peaks, hasPeakRules: true, now: now, english: false, calendar: utc).map(\.value)
        XCTAssertEqual(zh, ["接下来 · 高峰中 · 02:00 结束", "明天 01:30 预计用完", "明天 05:00 5小时额度重置"])
        let en = DockNextBlock.rows(facts: facts, peaks: peaks, hasPeakRules: true, now: now, english: true, calendar: utc).map(\.value)
        XCTAssertEqual(en, ["Next · In peak · ends 02:00", "Tomorrow 01:30 est. run-out", "Tomorrow 05:00 5h reset"])
    }

    /// AUD-10: a peak the producer did not confirm is worded "tentative" on the upcoming line only (glossary 高峰（暂定）); the state line is the approved "In peak / Off-peak",
    /// a confirmed peak keeps its plain wording.
    func testAUD10TentativePeakIsQualifiedOnTheUpcomingLineOnly() {
        let facts = [DockNextFact(kind: .fiveHourReset, at: at("2026-11-27T05:00:00Z"))]
        let tentativeNow = [DockPeakWindow(from: at("2026-11-26T22:00:00Z"), to: at("2026-11-27T02:00:00Z"), tentative: true)]
        let now = at("2026-11-26T23:00:00Z")
        XCTAssertEqual(DockNextBlock.rows(facts: facts, peaks: tentativeNow, hasPeakRules: true, now: now, english: false, calendar: utc).first?.value, "接下来 · 高峰中 · 02:00 结束")
        XCTAssertEqual(DockNextBlock.rows(facts: facts, peaks: tentativeNow, hasPeakRules: true, now: now, english: true, calendar: utc).first?.value, "Next · In peak · ends 02:00")
        let later = [DockPeakWindow(from: at("2026-11-26T22:00:00Z"), to: at("2026-11-27T02:00:00Z"), tentative: true)]
        let early = at("2026-11-26T20:00:00Z")
        XCTAssertEqual(DockNextBlock.rows(facts: [], peaks: later, hasPeakRules: true, now: early, english: false, calendar: utc).map(\.value),
                       ["接下来 · 闲时", "22:00 进入高峰（暂定） · 持续 4h"])
        XCTAssertEqual(DockNextBlock.rows(facts: [], peaks: later, hasPeakRules: true, now: early, english: true, calendar: utc).map(\.value),
                       ["Next · Off-peak", "22:00 Peak starts (tentative) · lasts 4h"])
        let confirmed = [DockPeakWindow(from: at("2026-11-26T22:00:00Z"), to: at("2026-11-27T02:00:00Z"))]
        XCTAssertEqual(DockNextBlock.rows(facts: [], peaks: confirmed, hasPeakRules: true, now: early, english: true, calendar: utc).map(\.value),
                       ["Next · Off-peak", "22:00 Peak starts · lasts 4h"])
    }

    /// D514: the calendar (接下来) says a run-out in its clock-time form, "明天 09:00 预计用完", in the one run-out red, and
    /// never in the relative form; the other lines stay uncoloured.
    func testD514NextBlockRunOutIsTheClockFormInRed() {
        let now = at("2026-11-26T23:00:00Z")
        let facts = [DockNextFact(kind: .runOut, at: at("2026-11-27T09:00:00Z")),
                     DockNextFact(kind: .fiveHourReset, at: at("2026-11-27T10:00:00Z"))]
        for english in [false, true] {
            let rows = DockNextBlock.rows(facts: facts, peaks: [], hasPeakRules: false, now: now, english: english, calendar: utc)
            let runOut = rows.filter { $0.tone == RunOutWording.tone }
            XCTAssertEqual(runOut.count, 1, "the run-out line is the only red line")
            XCTAssertEqual(runOut.first?.value, english ? "Tomorrow 09:00 est. run-out" : "明天 09:00 预计用完")
            XCTAssertFalse(rows.contains { $0.value.contains("后用完") || $0.value.contains("est. out in ") }, "never the relative form here")
            XCTAssertFalse(rows.contains { $0.value.contains("预" + "估") })
        }
    }

    func testNextBlockWithNothingIn24HoursListsTheNextTwoAfter() {
        let now = at("2026-11-26T20:00:00Z")
        let facts = [DockNextFact(kind: .weeklyReset, at: at("2026-12-02T05:42:00Z")),
                     DockNextFact(kind: .monthlyReset, at: at("2026-12-20T00:00:00Z")),
                     DockNextFact(kind: .fiveHourReset, at: at("2026-11-28T05:00:00Z"))]
        let zh = DockNextBlock.rows(facts: facts, peaks: [], hasPeakRules: false, now: now, english: false, calendar: utc).map(\.value)
        XCTAssertEqual(zh, ["接下来 24 小时没有重置，也没有高峰", "之后 周六 05:00 5小时额度重置", "之后 周三 05:42 每周额度重置"])
        let en = DockNextBlock.rows(facts: facts, peaks: [], hasPeakRules: false, now: now, english: true, calendar: utc).map(\.value)
        XCTAssertEqual(en, ["No resets or peaks in the next 24 h", "Later Sat 05:00 5h reset", "Later Wed 05:42 weekly reset"])
        // Master spec §3.2: in an alert state the footer sentence already says it, so the block is left out.
        XCTAssertTrue(DockNextBlock.rows(facts: facts, peaks: [], hasPeakRules: false, now: now, english: false, inAlert: true, calendar: utc).isEmpty)
    }

    /// Master spec §3.2: at most three lines in the next 24 h; an alert state keeps them when something falls in 24 h.
    func testNextBlockShowsAtMostThreeLinesIn24Hours() {
        let now = at("2026-11-26T20:00:00Z")
        let facts = [DockNextFact(kind: .fiveHourReset, at: at("2026-11-26T21:00:00Z")),
                     DockNextFact(kind: .runOut, at: at("2026-11-26T22:00:00Z")),
                     DockNextFact(kind: .weeklyReset, at: at("2026-11-26T23:00:00Z")),
                     DockNextFact(kind: .monthlyReset, at: at("2026-11-27T01:00:00Z"))]
        let zh = DockNextBlock.rows(facts: facts, peaks: [], hasPeakRules: false, now: now, english: false, inAlert: true, calendar: utc).map(\.value)
        XCTAssertEqual(zh, ["接下来", "21:00 5小时额度重置", "22:00 预计用完", "23:00 每周额度重置"])
    }

    /// macrev2-1289-6 (§3.2, approved): a normal card with no known reset, run-out or peak rule still says
    /// "接下来 24 小时没有重置，也没有高峰"; only an alert card leaves the block out.
    func testNextBlockSaysNothingFallsIn24HoursWhenNothingIsKnown() {
        let now = at("2026-11-26T20:00:00Z")
        XCTAssertEqual(DockNextBlock.rows(facts: [], peaks: [], hasPeakRules: false, now: now, english: false, calendar: utc).map(\.value),
                       ["接下来 24 小时没有重置，也没有高峰"])
        XCTAssertEqual(DockNextBlock.rows(facts: [], peaks: [], hasPeakRules: false, now: now, english: true, calendar: utc).map(\.value),
                       ["No resets or peaks in the next 24 h"])
        XCTAssertTrue(DockNextBlock.rows(facts: [], peaks: [], hasPeakRules: false, now: now, english: false, inAlert: true, calendar: utc).isEmpty)
    }

    /// The card row reads the same windows and reset times as the quota rows above it. D519: the run-out is said once, in
    /// its quota row, so 接下来 does not repeat it even though the window has a forecast.
    func testCardRowBuildsTheBlockFromItsWindows() throws {
        let now = at("2026-11-26T20:00:00Z")
        var input = DockInstrumentInput(id: "member", name: "Codex", windows: [
            .init(id: "five", period: .fiveHour, label: "5h", remainingPercent: 40, resetsAt: at("2026-11-26T21:04:00Z"), durationSeconds: 18000),
            .init(id: "week", period: .week, label: "Weekly", remainingPercent: 60, resetsAt: at("2026-12-02T05:42:00Z"), durationSeconds: 604800)])
        input.dataState = .fresh
        var row = DockContentRow(input: input, reason: "", nextStep: "", runOutTimes: ["week": at("2026-11-26T23:30:00Z")])
        row.peaks = [DockPeakWindow(from: at("2026-11-26T22:00:00Z"), to: at("2026-11-27T02:00:00Z"))]
        row.hasPeakRules = true
        let values = row.cardNextRows(at: now, english: false, calendar: utc).map(\.value)
        XCTAssertEqual(values, ["接下来 · 闲时", "21:04 5小时额度重置", "22:00 进入高峰 · 持续 4h"])
        XCTAssertTrue(row.cardNextRows(at: now, english: false, calendar: utc).allSatisfy { $0.kind == .event })
    }

    // MARK: cockpit news bridge (host -> page answers, page -> host looks)

    private func event(_ id: String, _ status: String, published: Date, confirmed: Date? = nil) -> EngineResetEvent {
        EngineResetEvent(id: id, rowID: "codex", provider: "openai", status: status, publishedAt: published,
                         expiresAt: published.addingTimeInterval(5 * 86400), planIDs: nil, confirms: status == "confirmed" ? id : nil,
                         kind: "reset_credit", confirmedAt: confirmed)
    }

    @MainActor func testNewsItemsAreBuiltFromTheSharedClock() {
        let published = at("2026-11-26T08:00:00Z"), confirmed = at("2026-11-26T08:29:00Z"), now = at("2026-11-26T09:00:00Z")
        let store = DockNewsClockStore()
        let confirmedKey = DockNewsClock.key(eventID: "banked-1", status: "confirmed")
        let announcedKey = DockNewsClock.key(eventID: "limit-2", status: "announced")
        store.tick(shown: [confirmedKey, announcedKey], present: true, at: now)
        let events = [event("banked-1", "confirmed", published: published, confirmed: confirmed),
                      event("limit-2", "announced", published: published.addingTimeInterval(-60))]
        var items = CockpitNewsBridge.items(events: events, clock: store, now: now)
        XCTAssertEqual(items.map(\.id), ["banked-1", "limit-2"], "newest first")
        XCTAssertEqual(items[0].status, .confirmed)
        XCTAssertEqual(items[0].until, confirmed.addingTimeInterval(24 * 3600), "24 h after the confirmation")
        XCTAssertEqual(items[1].until, published.addingTimeInterval(-60 + 24 * 3600), "24 h after the publication of an announcement")
        store.look([confirmedKey], at: now)
        items = CockpitNewsBridge.items(events: events, clock: store, now: now)
        XCTAssertEqual(items[0].until, now.addingTimeInterval(30 * 60), "30 min after the first look")
        items = CockpitNewsBridge.items(events: events, clock: store, now: now.addingTimeInterval(30 * 60))
        XCTAssertNil(items[0].until, "retired: no longer news"); XCTAssertNotNil(items[1].until)
    }

    @MainActor func testNewsItemsAreCappedAtSixtyFour() {
        let published = at("2026-11-26T08:00:00Z")
        let events = (0..<80).map { event("e\($0)", "announced", published: published.addingTimeInterval(Double($0))) }
        let items = CockpitNewsBridge.items(events: events, clock: DockNewsClockStore(), now: published.addingTimeInterval(100))
        XCTAssertEqual(items.count, 64)
        XCTAssertEqual(items.first?.id, "e79")
    }

    @MainActor func testBridgeAnswersTheCoordinatorAndRecordsLooks() {
        let published = at("2026-11-26T08:00:00Z"), now = at("2026-11-26T09:00:00Z")
        let provider = EngineDockContentProvider(source: EngineDockMenuProvider(store: EngineStore()))
        let key = DockNewsClock.key(eventID: "banked-1", status: "confirmed")
        provider.newsClock.tick(shown: [key], present: true, at: now)
        let coordinator = EngineCockpitCoordinator { _ in throw CockpitBridgeError.unavailable }
        let bridge = CockpitNewsBridge(coordinator: coordinator, provider: provider,
                                       events: { [self] in [event("banked-1", "confirmed", published: published, confirmed: published)] }, now: { now })
        XCTAssertEqual(coordinator.newsItems.map(\.id), ["banked-1"], "answered on creation")
        XCTAssertFalse(provider.newsClock.clock.hasBeenLooked(key))
        coordinator.onNewsLook?([CockpitNewsLookEvent(id: "banked-1", status: .confirmed)])
        XCTAssertTrue(provider.newsClock.clock.hasBeenLooked(key), "the page's first look lands in the shared clock")
        XCTAssertEqual(coordinator.newsItems.first?.until, now.addingTimeInterval(30 * 60), "and the answer changes")
        // A look replayed from before negotiation keeps its original time.
        let other = DockNewsClock.key(eventID: "limit-2", status: "announced")
        provider.newsClock.tick(shown: [other], present: true, at: now)
        coordinator.onNewsLook?([CockpitNewsLookEvent(id: "limit-2", status: .announced, at: now.addingTimeInterval(-3600))])
        XCTAssertEqual(provider.newsClock.clock.entries[other]?.firstLooked, now.addingTimeInterval(-3600))
        // A refresh of the content (the clock ticking) re-answers the page.
        provider.onNewsTick?()
        withExtendedLifetime(bridge) {}
    }

    // MARK: b8-owner-65: one AIhot post, a done reset and the next one

    /// The two Codex events the CLI projects from the publication of 2026-12-02 (AIhot post 2127987172976529572 confirms the
    /// reset of 12-02 08:00 +08:00 and announces the next one "before 12-03 16:00 +08:00"), as the app decodes them.
    private func b8Owner65Events() -> (done: EngineResetEvent, next: EngineResetEvent) {
        let confirmedAt = at("2026-12-02T04:44:12Z"), deadline = at("2026-12-03T08:00:00Z")
        let done = EngineResetEvent(id: "reset-2127647342405054646-1-1", rowID: "codex", provider: "openai", status: "confirmed",
            publishedAt: at("2026-12-01T06:13:50Z"), expiresAt: confirmedAt.addingTimeInterval(86400), planIDs: nil,
            confirms: "reset-2127647342405054646-1-1", confirmedAt: confirmedAt, confirmedAtBasis: "published")
        let next = EngineResetEvent(id: "reset-2127987172976529572-2-1", rowID: "codex", provider: "openai", status: "announced",
            publishedAt: confirmedAt, expiresAt: deadline.addingTimeInterval(86400), planIDs: nil, confirms: nil,
            scheduledFrom: deadline, scheduledThrough: deadline, schedulePrecision: "deadline")
        return (done, next)
    }

    /// The owner's card at 16:30 +08:00 said "接下来 24 小时没有重置，也没有高峰" although the announced reset was 23.5 h away:
    /// 接下来 only knew the window resets. The announced reset is a timed fact there, whether or not it is still news.
    func testB8Owner65NextBlockShowsTheAnnouncedOfficialReset() throws {
        var shanghai = Calendar(identifier: .gregorian); shanghai.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let now = at("2026-12-02T08:30:13Z")
        let (done, next) = b8Owner65Events()
        XCTAssertNil(done.scheduledResetFact, "the done reset is not ahead")
        let fact = try XCTUnwrap(next.scheduledResetFact)
        XCTAssertEqual(fact, DockNextFact(kind: .officialReset, at: at("2026-12-03T08:00:00Z"), byDeadline: true))
        var input = DockInstrumentInput(id: "member", name: "Codex", windows: [
            .init(id: "week", period: .week, label: "Weekly", remainingPercent: 68, resetsAt: at("2026-12-09T05:00:00Z"), durationSeconds: 604800)])
        input.dataState = .fresh
        var row = DockContentRow(input: input, reason: "", nextStep: "")
        row.officialResets = [done, next].compactMap(\.scheduledResetFact)
        XCTAssertEqual(row.cardNextRows(at: now, english: false, calendar: shanghai).map(\.value),
                       ["接下来", "明天 16:00 前 官方额度重置 · 已公告"])
        XCTAssertEqual(row.cardNextRows(at: now, english: true, calendar: shanghai).map(\.value),
                       ["Next", "By Tomorrow 16:00 official reset · announced"])
        // Past its time it leaves 接下来 (the calendar keeps the marker until it is confirmed).
        XCTAssertEqual(row.cardNextRows(at: at("2026-12-03T08:01:00Z"), english: false, calendar: shanghai).first?.value,
                       "接下来 24 小时没有重置，也没有高峰")
    }

    /// The announcement's first clock was spent (the cockpit calendar drew it: a look, 30 min). In the 24 h before its
    /// scheduled time it is news again under its own clock id, `<id>~due`, which the cockpit derives the same way.
    @MainActor func testB8Owner65AnnouncedResetIsNewsAgainInTheDayBeforeIt() {
        let (done, next) = b8Owner65Events()
        let store = DockNewsClockStore()
        let seenAt = at("2026-12-02T05:10:00Z"), due = at("2026-12-02T08:00:00Z")
        XCTAssertEqual(next.newsIdentity(at: seenAt).id, next.id)
        store.look([DockNewsClock.key(eventID: next.id, status: "announced")], at: seenAt)
        var items = CockpitNewsBridge.items(events: [done, next], clock: store, now: due.addingTimeInterval(-60))
        XCTAssertEqual(items.first { $0.status == .announced }?.id, next.id)
        XCTAssertNil(items.first { $0.status == .announced }?.until, "retired 30 min after the look")
        let now = at("2026-12-02T08:30:13Z")
        let identity = next.newsIdentity(at: now)
        XCTAssertEqual(identity.id, next.id + DockNewsClock.dueSuffix)
        XCTAssertEqual(identity.anchor, due)
        items = CockpitNewsBridge.items(events: [done, next], clock: store, now: now)
        XCTAssertEqual(items.first { $0.status == .announced }?.id, next.id + "~due")
        XCTAssertEqual(items.first { $0.status == .announced }?.until, at("2026-12-03T08:00:00Z"), "news until its time at the latest")
        var reset = DockResetSignal(id: next.id, status: .announced, announcedAt: next.publishedAt, scheduledThrough: next.expiresAt, expiresAt: next.expiresAt)
        reset.newsID = identity.id
        XCTAssertNotNil(DockNoticeProjection.selected(for: signal(reset), at: now), "the hollow blue dot is back")
        XCTAssertEqual(reset.newsKey, DockNewsClock.key(eventID: next.id + "~due", status: "announced"), "a card look retires the due clock")
        // A confirmation keeps its own clock; an announcement published inside the lead has no second phase.
        XCTAssertEqual(done.newsIdentity(at: now).id, done.id)
        XCTAssertEqual(DockNewsClock.identity(eventID: "late", status: "announced", publishedAt: at("2026-12-02T10:00:00Z"),
                                              scheduledThrough: at("2026-12-03T08:00:00Z"), at: at("2026-12-02T11:00:00Z")).id, "late")
    }

    // MARK: Calendar is a fixed tab, not a plugin

    func testCalendarIsNotListedAsAPluginButStaysCatalogued() {
        XCTAssertFalse(CockpitPluginCatalogue.listed().contains { $0.id == "calendar" })
        XCTAssertTrue(CockpitPluginCatalogue.builtIn.contains { $0.id == "calendar" }, "the card's pluginScreen for it stays valid")
        XCTAssertTrue(CockpitPluginWire.validID("calendar"))
    }
}
