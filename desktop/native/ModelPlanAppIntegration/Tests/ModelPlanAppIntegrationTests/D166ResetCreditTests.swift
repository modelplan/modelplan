// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanDock
import ModelPlanWire
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// D166: public Codex reset credits and direct resets reach the widget. A forecast is a hollow ring with its
/// expected window, a confirmation a solid dot with its time for three hours (colours per `DockNotice.resetPalette`);
/// the balance is the local reading.
final class D166ResetCreditTests: XCTestCase {
    private let shanghai: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        return calendar
    }()
    private func at(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

    /// The event exactly as CLI v0.5.59+ projects the live 2026-11-11 publication record (date-precision
    /// schedule, no confirmation time), decoded by the production decoder.
    private func liveShapedRows(_ overrides: [String: Any] = [:]) throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var event: [String: Any] = ["version": 1, "id": "banked-2120410480204525936-1-1", "provider": "openai", "rowId": "codex",
            "status": "announced", "kind": "reset_credit", "publishedAt": "2026-11-11T06:57:08Z", "expiresAt": "2026-11-13T08:00:00Z",
            "schedule": ["precision": "date", "from": "2026-11-12T08:00:00Z", "through": "2026-11-13T08:00:00Z"],
            "source": ["kind": "publication", "publicationId": "0123456789abcdef01234567", "links": [
                ["type": "aihot", "url": "https://aihot.news/codex-reset"],
                ["type": "original", "url": "https://x.com/thsottiaux/status/2120410480204525936"]]]]
        for (key, value) in overrides { event[key] = value is NSNull ? nil : value }
        projection["resetEvents"] = [event]
        root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }
    private func decoded(_ rows: WireRowsSnapshot) throws -> EngineResetEvent {
        guard case .available(let events) = EngineRowsEventDecoder.decode(rows) else { XCTFail("events absent"); throw CocoaError(.coderInvalidValue) }
        XCTAssertEqual(events.count, 1, "the live-shaped event must decode")
        return try XCTUnwrap(events.first)
    }

    func testLiveShapedResetCreditForecast() throws {
        let event = try decoded(liveShapedRows())
        XCTAssertTrue(event.isResetCredit)
        XCTAssertEqual(event.status, "announced")
        XCTAssertNil(event.confirmedAt)
        XCTAssertEqual(event.schedulePrecision, "date")
        let zh = EngineResetEventWording(english: false, calendar: shanghai), en = EngineResetEventWording(english: true, calendar: shanghai)
        let before = at("2026-11-11T20:00:00Z")
        XCTAssertEqual(zh.label(event), "官方额外重置")
        XCTAssertEqual(en.label(event), "Official extra reset")
        XCTAssertEqual(zh.title(event, now: before), "预计 11月12日–11月13日 之间")
        XCTAssertEqual(en.title(event, now: before), "Expected between Nov 12 and Nov 13")
        XCTAssertEqual(zh.detail(rose: false), "余量以本机读数为准")
        XCTAssertEqual(zh.title(event, now: at("2026-11-13T08:00:00Z")), "等待确认")
        XCTAssertEqual(en.title(event, now: at("2026-11-13T08:00:00Z")), "Awaiting confirmation")
        for text in [zh.label(event), zh.title(event, now: before), en.label(event), en.title(event, now: before)] {
            XCTAssertFalse(text.contains("重置卡") || text.lowercased().contains("reset card"), "LBL-2.2-11 (D428 bans 重置卡 / reset card): \(text)")
        }

        var signal = DockSubscriptionSignal(id: "member"); signal.dataState = .fresh
        var reset = DockResetSignal(id: event.id, status: .announced, announcedAt: event.publishedAt,
                                    scheduledThrough: event.expiresAt, expiresAt: event.expiresAt)
        reset.kind = .resetCredit; signal.reset = reset
        let notice = try XCTUnwrap(DockNoticeProjection.selected(for: signal, at: before))
        XCTAssertEqual(notice.tone, DockNotice.resetAnnouncedTone); XCTAssertEqual(notice.shape, .hollow)
        XCTAssertNil(DockNoticeProjection.selected(for: signal, at: event.expiresAt))
    }

    func testConfirmedResetCreditAndDirectReset() throws {
        let confirmedAt = "2026-11-12T10:20:00Z"
        let base: [String: Any] = ["status": "confirmed", "confirms": "banked-2120410480204525936-1-1", "schedule": NSNull(),
                                   "confirmedAt": confirmedAt, "confirmedAtBasis": "observed", "expiresAt": "2026-11-13T10:20:00Z"]
        let credit = try decoded(liveShapedRows(base))
        XCTAssertEqual(credit.confirmedAt, at(confirmedAt))
        XCTAssertEqual(credit.confirmedAtBasis, "observed")
        let zh = EngineResetEventWording(english: false, calendar: shanghai), en = EngineResetEventWording(english: true, calendar: shanghai)
        let now = at("2026-11-12T11:00:00Z")
        for basis in ["observed", "firstSeen"] {
            var record = base
            record["confirmedAtBasis"] = basis
            let local = try decoded(liveShapedRows(record))
            XCTAssertEqual(local.confirmedAtBasis, basis)
            XCTAssertEqual(zh.title(local, now: now), "收到确认", basis)
            XCTAssertEqual(en.title(local, now: now), "Confirmation received", basis)
            XCTAssertEqual(zh.detail(local, reading: .observed, now: now), "可用重置次数 +1", basis)
            XCTAssertEqual(en.detail(local, reading: .observed, now: now), "+1 spare reset", basis)
            XCTAssertEqual(zh.confirmedNotice(local, now: now), "额外重置（已确认）", basis)
            XCTAssertEqual(en.confirmedNotice(local, now: now), "extra reset (confirmed)", basis)
        }
        var published = base
        published["confirmedAtBasis"] = "published"
        let timed = try decoded(liveShapedRows(published))
        XCTAssertEqual(zh.title(timed, now: now), "18:20 收到确认")
        XCTAssertEqual(en.title(timed, now: now), "Confirmation received 18:20")
        XCTAssertEqual(zh.detail(timed, reading: .observed, now: now), "今天 18:20 发放，可用重置次数 +1")
        XCTAssertEqual(en.detail(timed, reading: .observed, now: now), "Issued today 18:20: +1 spare reset")
        XCTAssertEqual(zh.confirmedNotice(timed, now: now), "18:20 额外重置（已确认）")
        XCTAssertEqual(en.confirmedNotice(timed, now: now), "extra reset 18:20 (confirmed)")
        var missing = base
        missing["confirmedAt"] = NSNull()
        missing["confirmedAtBasis"] = NSNull()
        let untimed = try decoded(liveShapedRows(missing))
        XCTAssertEqual(en.detail(untimed, reading: .observed, now: now), "+1 spare reset")
        XCTAssertEqual(zh.detail(untimed, reading: .observed, now: now), "可用重置次数 +1")
        XCTAssertEqual(zh.notification(credit, rose: false).title, "Codex 额外重置已确认")
        XCTAssertEqual(zh.notification(credit, rose: false).body, "余量以本机读数为准。")

        var direct = base; direct["kind"] = "direct_reset"; direct["confirmedAtBasis"] = "firstSeen"
        let reset = try decoded(liveShapedRows(direct))
        XCTAssertFalse(reset.isResetCredit)
        XCTAssertEqual(zh.label(reset), "官方额度重置")
        XCTAssertEqual(zh.title(reset, now: now), "收到确认")
        XCTAssertEqual(en.title(reset, now: now), "Confirmation received")
        XCTAssertEqual(en.confirmedNotice(reset, now: now), "extra reset (confirmed)")
        XCTAssertEqual(en.notification(reset, rose: true).title, "Codex limit reset confirmed")
        XCTAssertEqual(zh.notification(reset, rose: true).body, "已生效：本机读数已回升。")
        XCTAssertEqual(zh.detail(rose: true), "本机读数已回升 · 余量以本机读数为准")
        // D428: a direct reset keeps its own wording and never uses the banked wording.
        for text in [zh.label(reset), zh.title(reset, now: now), en.label(reset), en.title(reset, now: now),
                     zh.notification(reset, rose: true).title, en.notification(reset, rose: true).title] {
            XCTAssertFalse(text.contains("额外重置") || text.lowercased().contains("banked reset"), "D428: \(text)")
        }

        // Older producers: no kind is a direct reset. The post time cannot date it.
        var legacy = base; legacy["kind"] = NSNull(); legacy["confirmedAt"] = NSNull(); legacy["confirmedAtBasis"] = NSNull()
        let old = try decoded(liveShapedRows(legacy))
        XCTAssertFalse(old.isResetCredit); XCTAssertNil(old.confirmedAt)
        XCTAssertEqual(zh.title(old, now: now), "收到确认")
        XCTAssertEqual(zh.confirmedNotice(old, now: now), "额外重置（已确认）")
    }

    func testConfirmedNoticeAfterWake() throws {
        let wake = at("2026-11-12T03:46:00Z")
        let en = EngineResetEventWording(english: true, calendar: shanghai)
        let zh = EngineResetEventWording(english: false, calendar: shanghai)
        let reset = try decoded(liveShapedRows(["status": "confirmed", "kind": "direct_reset", "schedule": NSNull(),
            "confirms": "banked-2120410480204525936-1-1",
            "confirmedAt": "2026-11-12T01:10:00Z", "confirmedAtBasis": "published", "expiresAt": "2026-11-13T01:10:00Z"]))
        XCTAssertEqual(reset.confirmedAtBasis, "published")
        XCTAssertEqual(reset.confirmedAt, at("2026-11-12T01:10:00Z"))
        XCTAssertEqual(en.confirmedNotice(reset, now: wake), "extra reset 09:10 (confirmed)")
        XCTAssertEqual(zh.confirmedNotice(reset, now: wake), "09:10 额外重置（已确认）")
        XCTAssertEqual(en.cardTitle(reset, arrivedAt: wake.addingTimeInterval(-158 * 60), now: wake), "Reset on this account since 09:08")
    }

    /// b8-owner-73 (D519 §2): the card says the deadline in body words ("明天 16:00 前"), counts down on the next line, and a
    /// confirmation says what this Mac shows (the public message alone does not prove the account changed).
    func testB8Owner73CardWordsAnAnnouncedDeadlineAndWhatThisMacShows() throws {
        let zh = EngineResetEventWording(english: false, calendar: shanghai), en = EngineResetEventWording(english: true, calendar: shanghai)
        let now = at("2026-11-12T11:00:00Z")// 19:00 +08
        let announced = try decoded(liveShapedRows(["kind": "direct_reset", "schedule": ["precision": "deadline",
            "from": "2026-11-13T08:00:00Z", "through": "2026-11-13T08:00:00Z"]]))
        XCTAssertEqual(zh.title(announced, now: now), "明天 16:00 前")
        XCTAssertEqual(en.title(announced, now: now), "By Tomorrow 16:00")
        XCTAssertEqual(zh.detail(announced, rose: false, now: now), "距截止 21h00")
        XCTAssertEqual(en.detail(announced, rose: false, now: now), "21h00 to the deadline")
        XCTAssertEqual(zh.detail(announced, rose: false, now: at("2026-11-13T07:20:00Z")), "距截止 40m")
        XCTAssertEqual(zh.detail(announced, rose: false, now: at("2026-11-13T08:00:00Z")), "今天 16:00 已到截止时间", "no countdown once the deadline has passed: the elapsed deadline instead (LIFECYCLE.md awaiting confirmation)")
        let confirmed = try decoded(liveShapedRows(["status": "confirmed", "kind": "direct_reset", "confirms": "banked-2120410480204525936-1-1", "schedule": NSNull(),
            "confirmedAt": "2026-11-12T10:20:00Z", "confirmedAtBasis": "observed", "expiresAt": "2026-11-13T10:20:00Z"]))
        XCTAssertEqual(zh.detail(confirmed, rose: false, now: now), "本机读到的每周额度还没重置")
        XCTAssertEqual(en.detail(confirmed, rose: false, now: now), "This Mac's weekly limit has not shown a reset yet")
        XCTAssertEqual(zh.detail(confirmed, rose: true, now: now), "本机已读到新的每周周期")
        let credit = try decoded(liveShapedRows(["status": "confirmed", "confirms": "banked-2120410480204525936-1-1", "schedule": NSNull(),
            "confirmedAt": "2026-11-12T10:20:00Z", "confirmedAtBasis": "observed", "expiresAt": "2026-11-13T10:20:00Z"]))
        XCTAssertEqual(zh.detail(credit, rose: false, now: now), zh.bankedConfirmedDetail(credit, now: now), "a banked reset says where it went")
        XCTAssertEqual(zh.countdown(2 * 86_400 + 3 * 3_600), "2d03h")
    }

    /// 12-03 design (LIFECYCLE.md): the confirmed message says only what this Mac can know, including when the reading is out
    /// of date or cannot be read (a second Mac, an app opened after the confirmation), and an undated announcement is "time to be set".
    func testResetCardRecovery_D466_D537_WordsSayOnlyWhatThisMacKnows() throws {
        let zh = EngineResetEventWording(english: false, calendar: shanghai), en = EngineResetEventWording(english: true, calendar: shanghai)
        let now = at("2026-11-12T11:00:00Z")
        let direct = try decoded(liveShapedRows(["status": "confirmed", "kind": "direct_reset", "confirms": "banked-2120410480204525936-1-1", "schedule": NSNull(),
            "confirmedAt": "2026-11-12T10:20:00Z", "confirmedAtBasis": "observed", "expiresAt": "2026-11-13T10:20:00Z"]))
        XCTAssertEqual(zh.detail(direct, reading: .notSeen, now: now), "本机读到的每周额度还没重置")
        XCTAssertEqual(zh.detail(direct, reading: .observed, now: now), "本机已读到新的每周周期")
        XCTAssertEqual(zh.detail(direct, reading: .stale, now: now), "本机读数过期，变化待核对")
        XCTAssertEqual(en.detail(direct, reading: .stale, now: now), "This Mac's reading is out of date; the change is to be checked")
        XCTAssertEqual(zh.detail(direct, reading: .unreadable, now: now), "本机读不到，账号变化待核对")
        XCTAssertEqual(en.detail(direct, reading: .unreadable, now: now), "This Mac cannot read the account; the change is to be checked")
        let credit = try decoded(liveShapedRows(["status": "confirmed", "confirms": "banked-2120410480204525936-1-1", "schedule": NSNull(),
            "confirmedAt": "2026-11-12T10:20:00Z", "confirmedAtBasis": "observed", "expiresAt": "2026-11-13T10:20:00Z"]))
        XCTAssertEqual(zh.detail(credit, reading: .notSeen, now: now), "", "an unobserved banked reset never claims the +1")
        XCTAssertEqual(en.detail(credit, reading: .notSeen, now: now), "", "an unobserved banked reset never claims the +1")
        XCTAssertEqual(zh.detail(credit, reading: .observed, now: now), zh.bankedConfirmedDetail(credit, now: now))
        XCTAssertEqual(zh.detail(credit, reading: .unreadable, now: now), "本机读不到，账号变化待核对")
        let undated = try decoded(liveShapedRows(["schedule": NSNull()]))
        XCTAssertEqual(zh.title(undated, now: now), "时间待定")
        XCTAssertEqual(en.title(undated, now: now), "Time to be set")
        XCTAssertEqual(zh.detail(undated, reading: .notSeen, now: now), "", "an announcement claims nothing about this Mac")
    }

    /// Codex P1 on #1597: a banked reset's arrival comes from reserve-count evidence (a count read at or after the confirmation
    /// above the one read before it), not from the direct-reset dot-retirement predicate, which is always false for a credit.
    func testReserveRose_D466_D537_BankedArrivalNeedsBaselineAndALargerLaterCount() {
        let confirmed = at("2026-11-12T10:20:00Z"), before = confirmed.addingTimeInterval(-3_600), after = confirmed.addingTimeInterval(600)
        XCTAssertTrue(EngineDockContentProvider.reserveRose([(1, before), (2, after)], confirmedAt: confirmed))
        XCTAssertTrue(EngineDockContentProvider.reserveRose([(0, before), (1, after)], confirmedAt: confirmed), "an empty reserve is a baseline of 0")
        XCTAssertFalse(EngineDockContentProvider.reserveRose([(2, before), (2, after)], confirmedAt: confirmed), "an unchanged count is not arrival")
        XCTAssertFalse(EngineDockContentProvider.reserveRose([(2, after)], confirmedAt: confirmed), "no baseline: to be checked")
        XCTAssertFalse(EngineDockContentProvider.reserveRose([(1, before)], confirmedAt: confirmed), "nothing read after the confirmation")
    }

    /// The confirmed dot shows for three hours after the confirmation, inside a 24-hour hard cap.
    func testConfirmedDotLifetime() throws {
        let confirmed = at("2026-11-12T10:20:00Z")
        var signal = DockSubscriptionSignal(id: "member"); signal.dataState = .fresh
        var reset = DockResetSignal(id: "event", status: .confirmed, confirmedAt: confirmed, expiresAt: confirmed.addingTimeInterval(24 * 3600))
        reset.kind = .resetCredit; signal.reset = reset
        let notice = try XCTUnwrap(DockNoticeProjection.selected(for: signal, at: confirmed.addingTimeInterval(60)))
        XCTAssertEqual(notice.tone, DockNotice.resetConfirmedTone); XCTAssertEqual(notice.shape, .solid)
        XCTAssertNotNil(DockNoticeProjection.selected(for: signal, at: confirmed.addingTimeInterval(3 * 3600 - 1)))
        XCTAssertNil(DockNoticeProjection.selected(for: signal, at: confirmed.addingTimeInterval(3 * 3600)))
        signal.reset?.confirmedDotUntil = confirmed.addingTimeInterval(40 * 3600)
        XCTAssertNil(DockNoticeProjection.selected(for: signal, at: confirmed.addingTimeInterval(24 * 3600)), "hard cap")
        let event = EngineResetEvent(id: "event", rowID: "codex", provider: "openai", status: "confirmed",
            publishedAt: confirmed.addingTimeInterval(-3600), expiresAt: confirmed.addingTimeInterval(24 * 3600), planIDs: nil,
            confirms: "event", kind: "reset_credit", confirmedAt: confirmed, confirmedAtBasis: "published")
        XCTAssertEqual(EngineResetEventWording(english: true, calendar: shanghai).title(event, now: confirmed), "Confirmation received 18:20")
    }

    private func currentAccount(observed: Date, resets: Date, duration: Int64 = 18000) throws -> RowsAccount {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        let projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var raw = try XCTUnwrap(((projection["rows"] as? [[String: Any]])?.first?["accounts"] as? [[String: Any]])?.first)
        var window = try XCTUnwrap((raw["windows"] as? [[String: Any]])?.first)
        let iso = ISO8601DateFormatter()
        window.removeValue(forKey: "modelScope"); window["current"] = true; window["durationSeconds"] = duration
        window["observedAt"] = iso.string(from: observed); window["resetsAt"] = iso.string(from: resets)
        raw["valueState"] = "current"; raw["windows"] = [window]
        return try WireDecoder.decode(RowsAccount.self, from: JSONSerialization.data(withJSONObject: raw))
    }
    private func event(_ id: String, kind: String, confirmed: Date, arrivals: [String: EngineResetArrival] = [:]) -> EngineResetEvent {
        EngineResetEvent(id: id, rowID: "codex", provider: "openai", status: "confirmed", publishedAt: confirmed.addingTimeInterval(-60),
            expiresAt: confirmed.addingTimeInterval(86400), planIDs: nil, confirms: id, kind: kind, confirmedAt: confirmed, confirmedAtBasis: "published",
            arrivals: arrivals)
    }

    /// #3494: once the engine says the reset has reached this account, a direct reset has no dot left; a banked reset has
    /// no arrival, so it stays news whatever an answer under its identity says.
    @MainActor func testAnArrivedResetRetiresDirectResetNewsButNotBankedNews() throws {
        let confirmed = at("2026-11-12T10:00:00Z"), now = confirmed.addingTimeInterval(180)
        let account = try currentAccount(observed: confirmed.addingTimeInterval(60), resets: confirmed.addingTimeInterval(86400))
        let ref = try XCTUnwrap(account.subscriptionRef)
        let arrived = [ref: EngineResetArrival.arrived(since: confirmed.addingTimeInterval(-60))]
        let clock = DockNewsClockStore()
        for answer in [EngineResetArrival.notArrived, .cannotTell] {
            let unanswered = event("direct", kind: "direct_reset", confirmed: confirmed, arrivals: [ref: answer])
            XCTAssertEqual(EngineDockContentProvider.newsEvent([unanswered], account: account, clock: clock, at: now)?.id, "direct")
        }
        let direct = event("direct", kind: "direct_reset", confirmed: confirmed, arrivals: arrived)
        let banked = event("banked", kind: "reset_credit", confirmed: confirmed, arrivals: arrived)
        XCTAssertNil(EngineDockContentProvider.newsEvent([direct], account: account, clock: clock, at: now), "arrived: no dot")
        XCTAssertEqual(banked.arrival(for: account), .cannotTell, "a banked reset has no arrival")
        XCTAssertEqual(EngineDockContentProvider.newsEvent([banked], account: account, clock: clock, at: now)?.id, "banked")
    }

    /// Reset lifecycle: the dot goes out with the news clock, the card keeps saying the message until the record settles,
    /// the same on a second Mac that never saw the dot. #3494: an arrival stays on the card too, and gives way only to an
    /// announcement that is still ahead.
    @MainActor func testCardKeepsTheArrivalAndGivesWayToAResetStillAhead() throws {
        let confirmed = at("2026-11-12T10:00:00Z")
        let account = try currentAccount(observed: confirmed.addingTimeInterval(60), resets: confirmed.addingTimeInterval(86400))
        let ref = try XCTUnwrap(account.subscriptionRef)
        let direct = event("direct", kind: "direct_reset", confirmed: confirmed, arrivals: [ref: .arrived(since: confirmed)])
        let later = confirmed.addingTimeInterval(180)
        XCTAssertEqual(EngineDockContentProvider.cardEvent([direct], account: account, at: later)?.id, "direct", "the card says it arrived")
        let ahead = EngineResetEvent(id: "ahead", rowID: "codex", provider: "openai", status: "announced", publishedAt: confirmed.addingTimeInterval(-3600),
            expiresAt: confirmed.addingTimeInterval(86400), planIDs: nil, confirms: nil, arrivals: [ref: .notArrived])
        XCTAssertEqual(EngineDockContentProvider.cardEvent([direct, ahead], account: account, at: later)?.id, "ahead", "a second reset stays ahead")
        // News keeps the card, unless a reset published after it has arrived on this account.
        let banked = EngineResetEvent(id: "banked", rowID: "codex", provider: "openai", status: "confirmed", publishedAt: confirmed.addingTimeInterval(-3600),
            expiresAt: confirmed.addingTimeInterval(86400), planIDs: nil, confirms: "banked", kind: "reset_credit")
        XCTAssertEqual(EngineDockContentProvider.cardEvent([banked, direct], account: account, news: banked, at: later)?.id, "direct")
        XCTAssertEqual(EngineDockContentProvider.cardEvent([banked, direct, ahead], account: account, news: banked, at: later)?.id, "ahead",
                       "a reset still ahead takes the card from the arrival, the older news does not")
        let newer = EngineResetEvent(id: "newer", rowID: "codex", provider: "openai", status: "confirmed", publishedAt: confirmed,
            expiresAt: confirmed.addingTimeInterval(86400), planIDs: nil, confirms: "newer", kind: "reset_credit")
        XCTAssertEqual(EngineDockContentProvider.cardEvent([direct, newer], account: account, news: newer, at: later)?.id, "newer",
                       "news published after the arrival")
        // An older announcement takes the card only while its window is open, a direct reset and an extra one alike.
        for kind in ["direct_reset", "reset_credit"] {
            func older(through: Date) -> EngineResetEvent {
                EngineResetEvent(id: "older", rowID: "codex", provider: "openai", status: "announced", publishedAt: confirmed.addingTimeInterval(-3600),
                    expiresAt: confirmed.addingTimeInterval(86400), planIDs: nil, confirms: nil, scheduledFrom: confirmed.addingTimeInterval(-3600),
                    scheduledThrough: through, schedulePrecision: "window", kind: kind, arrivals: kind == "direct_reset" ? [ref: .notArrived] : [:])
            }
            XCTAssertEqual(EngineDockContentProvider.cardEvent([direct, older(through: later)], account: account, at: later)?.id, "direct", kind)
            XCTAssertEqual(EngineDockContentProvider.cardEvent([direct, older(through: later.addingTimeInterval(1))], account: account, at: later)?.id, "older", kind)
        }
        // An announcement whose window has passed is awaiting confirmation for 24 h, then the record retires.
        let through = confirmed.addingTimeInterval(3600)
        let announced = EngineResetEvent(id: "a", rowID: "codex", provider: "openai", status: "announced", publishedAt: confirmed.addingTimeInterval(-3600),
            expiresAt: confirmed.addingTimeInterval(30 * 86400), planIDs: nil, confirms: nil, scheduledFrom: through, scheduledThrough: through, schedulePrecision: "deadline")
        XCTAssertEqual(EngineDockContentProvider.cardEvent([announced], account: account, at: through.addingTimeInterval(23 * 3600))?.id, "a")
        XCTAssertNil(EngineDockContentProvider.cardEvent([announced], account: account, at: through.addingTimeInterval(24 * 3600)))
        // A second Mac: a clock with no entry for a confirmed event first seen late still shows the card.
        let unanswered = event("late", kind: "direct_reset", confirmed: confirmed)
        XCTAssertEqual(EngineDockContentProvider.cardEvent([unanswered], account: account, at: confirmed.addingTimeInterval(20 * 3600))?.id, "late")
    }

    /// macrev2-1586: late banked confirmation is unverified; a forecast ahead lives in Next only; the cap never outlives expiry.
    @MainActor func testLateBankedConfirmationIsUnverifiedAndPendingCapNeverOutlivesExpiry() throws {
        let confirmed = at("2026-11-12T10:00:00Z")
        let wording = EngineResetEventWording(english: true)
        XCTAssertEqual(wording.bankedUnverifiedDetail(), "")
        let early = EngineResetEvent(id: "u", rowID: "codex", provider: "openai", status: "announced", publishedAt: confirmed,
            expiresAt: confirmed.addingTimeInterval(3600), planIDs: nil, confirms: nil)
        XCTAssertFalse(early.pendingRetired(at: confirmed.addingTimeInterval(47 * 3600)), "the cap is a bound, expiry is checked by the caller")
        XCTAssertTrue(early.pendingRetired(at: confirmed.addingTimeInterval(48 * 3600)))
        // A10: a date-only window is kept 24 h past the END of its day, the cockpit's deadline, not 24 h past the date marker.
        let marker = confirmed.addingTimeInterval(48 * 3600)
        let dateOnly = EngineResetEvent(id: "date", rowID: "codex", provider: "openai", status: "announced", publishedAt: confirmed,
            expiresAt: confirmed.addingTimeInterval(30 * 86400), planIDs: nil, confirms: nil, scheduledFrom: marker, scheduledThrough: marker, schedulePrecision: "date")
        XCTAssertFalse(dateOnly.pendingRetired(at: marker.addingTimeInterval(30 * 3600)))
        XCTAssertFalse(dateOnly.pendingRetired(at: marker.addingTimeInterval(48 * 3600 - 1)))
        XCTAssertTrue(dateOnly.pendingRetired(at: marker.addingTimeInterval(48 * 3600)))
        // D537: an announcement published two hours before its deadline has no dot at the deadline.
        let through = confirmed.addingTimeInterval(7200)
        let late = EngineResetEvent(id: "l", rowID: "codex", provider: "openai", status: "announced", publishedAt: confirmed,
            expiresAt: confirmed.addingTimeInterval(30 * 86400), planIDs: nil, confirms: nil, scheduledFrom: through, scheduledThrough: through, schedulePrecision: "deadline")
        let account = try currentAccount(observed: confirmed, resets: confirmed.addingTimeInterval(86400))
        XCTAssertEqual(EngineDockContentProvider.newsEvent([late], account: account, clock: DockNewsClockStore(), at: through.addingTimeInterval(-1))?.id, "l")
        XCTAssertNil(EngineDockContentProvider.newsEvent([late], account: account, clock: DockNewsClockStore(), at: through))
        XCTAssertEqual(EngineDockContentProvider.cardEvent([late], account: account, at: through)?.id, "l", "awaiting confirmation stays on the card")
    }

    /// macrev2-1586-3: the card says an announcement once. The shown card-only event is left out of Next.
    @MainActor func testNextDoesNotRepeatTheAnnouncementTheCardAlreadySays() throws {
        let t = at("2026-11-12T10:00:00Z"), through = t.addingTimeInterval(72 * 3600)
        let a = EngineResetEvent(id: "a", rowID: "codex", provider: "openai", status: "announced", publishedAt: t,
            expiresAt: t.addingTimeInterval(30 * 86400), planIDs: nil, confirms: nil, scheduledFrom: through, scheduledThrough: through, schedulePrecision: "deadline")
        let b = EngineResetEvent(id: "b", rowID: "codex", provider: "openai", status: "announced", publishedAt: t,
            expiresAt: t.addingTimeInterval(30 * 86400), planIDs: nil, confirms: nil, scheduledFrom: through, scheduledThrough: through, schedulePrecision: "deadline")
        XCTAssertEqual(EngineDockContentProvider.nextOfficialResets([a, b], excluding: [], cardOnly: nil).count, 2, "in the news phase Next lists both")
        XCTAssertEqual(EngineDockContentProvider.nextOfficialResets([a, b], excluding: [], cardOnly: "a").count, 1, "the card-only event is not listed twice")
        XCTAssertEqual(EngineDockContentProvider.nextOfficialResets([a, b], excluding: ["b"], cardOnly: "a").count, 0)
    }

    /// macrev2-1289-2: a retired newer event gives the slot to a still-live older one.
    @MainActor func testAStillLiveOlderEventTakesTheSlotWhenTheNewerRetires() throws {
        let confirmed = at("2026-11-12T10:00:00Z")
        let account = try currentAccount(observed: confirmed.addingTimeInterval(60), resets: confirmed.addingTimeInterval(4 * 3600))
        let older = event("older", kind: "reset_credit", confirmed: confirmed)
        let newer = event("newer", kind: "reset_credit", confirmed: confirmed.addingTimeInterval(600))
        let clock = DockNewsClockStore()
        let now = confirmed.addingTimeInterval(900)
        XCTAssertEqual(EngineDockContentProvider.newsEvent([older, newer], account: account, clock: clock, at: now)?.id, "newer")
        clock.look([DockNewsClock.key(eventID: "newer", status: "confirmed")], at: now)
        let later = now.addingTimeInterval(DockNewsClock.lookGrace)
        XCTAssertEqual(EngineDockContentProvider.newsEvent([older, newer], account: account, clock: clock, at: later)?.id, "older",
                       "the newer one retired 30 min after its look; the older, never looked at, is still news")
    }

    /// macrev2-862-2 / -5: a reset credit through the normal entry: forecast card and ring with no notification,
    /// "awaiting confirmation" after the window on the existing deadline path, then confirmed in place once.
    @MainActor func testNormalEntryResetCreditForecastAwaitingAndConfirmation() async throws {
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/proposals/fixtures/app-journey-plan-scoped.json").standardizedFileURL
        let document = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        var data = try XCTUnwrap((document["result"] as? [String: Any])?["data"] as? [String: Any])
        var projection = try XCTUnwrap(data["projection"] as? [String: Any])
        var events = try XCTUnwrap(projection["resetEvents"] as? [[String: Any]])
        let iso = ISO8601DateFormatter(), start = Date()
        var clock = start
        let through = start.addingTimeInterval(3600)
        events[0]["kind"] = "reset_credit"
        events[0]["publishedAt"] = iso.string(from: start.addingTimeInterval(-7200))
        events[0]["schedule"] = ["precision": "window", "from": iso.string(from: start.addingTimeInterval(-3600)), "through": iso.string(from: through)]
        events[0]["expiresAt"] = iso.string(from: through.addingTimeInterval(86400))
        projection["resetEvents"] = events; S4QuotaJourney.restoreDockSurface(&projection); data["projection"] = projection
        let forecast = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("d166-862-credit-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try SettingsStore(url: directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.notifications.optedIn = true; $0.notifications.kinds = [.official] }
        let entry = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/never-launched"),
            applicationVersion: "d166-862", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: true,
            makeClient: { _, store in S4RowsClient(store: store, rows: forecast) },
            isolatedResetNotificationLedger: directory.appendingPathComponent("ledger-862.json"), activateSettings: {})
        entry.composition.currentDate = { clock }
        var titles: [String] = []
        entry.composition.setResetNotificationDelivery { _, title in titles.append(title) }
        try teAnswerCards(entry.composition)
        await entry.prepare(); await entry.composition.start()
        defer { entry.composition.dock.close() }
        let member = "0123456789abcdef", id = try XCTUnwrap(events[0]["id"] as? String)
        func notice() throws -> DockCardRow? {
            entry.composition.dock.refreshDockContent()
            return try entry.composition.dock.cardContent(for: member)?.rows.first { $0.id.hasPrefix("reset-event:" + id) }
        }
        var row = try XCTUnwrap(notice())
        XCTAssertEqual(row.label, "Official extra reset")
        XCTAssertTrue(row.value.hasPrefix("Expected between"), row.value)
        XCTAssertEqual(entry.composition.resetSignals.first { $0.id == member }?.reset?.status, .announced)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(titles, [], "a forecast never notifies")

        clock = through.addingTimeInterval(60)
        row = try XCTUnwrap(notice(), "the forecast stays after its window, awaiting confirmation")
        XCTAssertEqual(row.value, "Awaiting confirmation")
        // D537 / LIFECYCLE.md (awaiting confirmation): the dot ends at the scheduled time; the card keeps the message.
        XCTAssertNil(entry.composition.resetSignals.first { $0.id == member }?.reset, "no dot once the deadline has passed")
        XCTAssertEqual(row.pill, "Pending", "the state word is neutral and says it awaits confirmation")
        XCTAssertTrue(row.detail.hasPrefix("Deadline "), "the elapsed deadline, no countdown: " + row.detail)
        XCTAssertEqual(titles, [])

        let confirmedAt = clock.addingTimeInterval(-30)
        events[0]["status"] = "confirmed"; events[0]["confirms"] = id; events[0].removeValue(forKey: "schedule")
        events[0]["confirmedAt"] = iso.string(from: confirmedAt); events[0]["confirmedAtBasis"] = "observed"
        events[0]["expiresAt"] = iso.string(from: confirmedAt.addingTimeInterval(86400))
        projection["resetEvents"] = events; data["projection"] = projection
        let confirmed = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data))
        let client = try XCTUnwrap(entry.composition.client as? S4RowsClient)
        try await client.replaceRows(confirmed)
        for _ in 0..<100 where titles.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(titles, ["Codex banked resets confirmed"])
        row = try XCTUnwrap(notice())
        XCTAssertEqual(row.value, "Confirmation received")
        // 12-03 design (LIFECYCLE.md): "cannot read the account" is a member with no reading now (this fixture's accounts have valueState
        // none); "has not read the new count yet" is a readable account with no larger count (D166ResetCreditTests unit assertions above).
        XCTAssertEqual(row.detail, "This Mac cannot read the account; the change is to be checked", "12-03: no reading at all never claims the +1")
        let signal = try XCTUnwrap(entry.composition.resetSignals.first { $0.id == member })
        XCTAssertEqual(DockNoticeProjection.selected(for: signal, at: clock)?.tone, DockNotice.resetConfirmedTone)
        XCTAssertNotNil(DockNoticeProjection.selected(for: signal, at: confirmedAt.addingTimeInterval(3 * 3600)), "D466: the news clock, not a 3 h wall clock, retires the dot")
        XCTAssertNil(DockNoticeProjection.selected(for: signal, at: confirmedAt.addingTimeInterval(24 * 3600)), "the hard cap is 24 h after confirmation")
        try await client.replaceRows(confirmed); try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(titles.count, 1, "one notification per confirmation")
        await entry.composition.stop()
    }
}
