// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanWire

/// D166: the words for a public Codex reset event on the Quota Gauges card and in its one notification.
/// Banked resets issued (a reset credit) and a direct limit reset are named apart; a forecast shows its
/// expected window, a confirmation its time. Personal balance always comes from the local reading.
/// "重置卡" / "reset card" is banned (LBL-2.2-11, D428): the product word is 额外重置次数 / banked resets; a direct reset keeps its own wording (D166).
public struct EngineResetEventWording: Sendable {
    public let english: Bool
    private var locale: String { english ? "en" : "zh-CN" }
    public var calendar: Calendar
    public init(english: Bool, calendar: Calendar = .modelPlan) { self.english = english; self.calendar = .modelPlan(of: calendar) }

    public func label(_ event: EngineResetEvent) -> String {
        // D519 §2: the official wording, no glyph; the state (announced / confirmed) sits on the right of the same line.
        event.isResetCredit ? (english ? "Official extra reset" : "官方额外重置") : (english ? "Official limit reset" : "官方额度重置")
    }

    /// Keep the date and clock together on the wrapping card. Notifications use ordinary spaces.
    func cardTitle(_ event: EngineResetEvent, arrivedAt: Date?, now: Date) -> String {
        guard english, let since = arrivedAt else { return title(event, arrivedAt: arrivedAt, now: now) }
        let at = time(since, now: now).replacingOccurrences(of: " ", with: "\u{00A0}")
        return "Reset on this account since " + at
    }

    private func confirmationTime(_ event: EngineResetEvent, now: Date) -> Date? {
        guard event.confirmedAtBasis != "observed", event.confirmedAtBasis != "firstSeen",
              let at = event.confirmedAt, at <= now else { return nil }
        return at
    }

    func confirmedNotice(_ event: EngineResetEvent, now: Date) -> String {
        guard let date = confirmationTime(event, now: now) else {
            return WireCatalogue.sentence("reset.confirmed", locale: locale)!
        }
        let clock = TEWidgetCardWords.resetClock(date, now: now, chinese: !english, calendar: calendar)
        return WireCatalogue.sentence("reset.confirmedAt", locale: locale, params: ["time": clock])
            ?? WireCatalogue.sentence("reset.confirmed", locale: locale)!
    }

    public func title(_ event: EngineResetEvent, arrivedAt: Date? = nil, now: Date) -> String {
        // #3494: what this account's own reading shows, with or without a public confirmation, and only about this account.
        if let since = arrivedAt {
            let at = time(since, now: now)
            return english ? "Reset on this account since \(at)" : "本账号 \(at) 起已重置"
        }
        if event.status == "confirmed" {
            // b8-owner-73: the time the confirmation arrived, in plain words ("20:40 收到确认"); the state is the line's own tag.
            let at = confirmationTime(event, now: now)
            let clock = at.map { time($0, now: now) } ?? ""
            return english ? "Confirmation received" + (clock.isEmpty ? "" : " " + clock)
                           : (clock.isEmpty ? "" : clock + " ") + "收到确认"
        }
        guard let from = event.scheduledFrom, let through = event.scheduledThrough else {
            // 12-03 design: no schedule at all says "time to be set"; the line's label already names the kind.
            return english ? "Time to be set" : "时间待定"
        }
        if now >= through { return english ? "Awaiting confirmation" : "等待确认" }
        switch event.schedulePrecision ?? "" {
        case "deadline" where from == through:
            // b8-owner-73 / D519: "明天 16:00 前" in body type; the countdown goes on the next line (detail).
            let at = dayClock(through, now: now)
            return english ? "By " + at : at + " 前"
        case "date":
            let first = day(from), last = day(through.addingTimeInterval(-1))
            if first == last { return english ? "Expected " + first : "预计 " + first }
            return english ? "Expected between " + first + " and " + last : "预计 " + first + "–" + last + " 之间"
        default:
            if from == through { return english ? "Expected around " + time(from, now: now) : "预计 " + time(from, now: now) + " 前后" }
            return english ? "Expected between " + time(from, now: now) + " and " + time(through, now: now)
                           : "预计 " + time(from, now: now) + "–" + time(through, now: now) + " 之间"
        }
    }

    /// D466: the card's second line for a confirmed banked reset: when it was issued. The reset only adds
    /// a spare reset; no window was reset.
    public func bankedConfirmedDetail(_ event: EngineResetEvent, now: Date) -> String {
        let added = WireCatalogue.sentence("reset.spareAdded", locale: locale)!
        guard let date = confirmationTime(event, now: now) else { return added }
        let at = pastTime(date, now: now)
        let clock = english ? at.replacingOccurrences(of: "Today ", with: "today ") : at
        return WireCatalogue.sentence("reset.spareIssued", locale: locale, params: ["time": clock]) ?? added
    }

    /// Reset lifecycle: a banked confirmation first seen late, before this Mac's inventory shows a new count.
    public func bankedUnverifiedDetail() -> String {
        ""
    }

    /// b8-owner-73: the card's second line, said once. An announcement counts down to its deadline; a confirmation says what
    /// this Mac's own reading shows, because the public message alone does not prove the account changed (a banked reset says
    /// where it went, see `bankedConfirmedDetail`).
    public func detail(_ event: EngineResetEvent, rose: Bool, now: Date) -> String {
        if event.status == "confirmed", event.isResetCredit { return bankedConfirmedDetail(event, now: now) }
        return detail(event, reading: rose ? .observed : .notSeen, now: now)
    }

    /// What this Mac's own reading says about a confirmed message (12-03 design, LIFECYCLE.md). A second Mac or an app opened
    /// after the confirmation lands on the current state from the published event, the clock and this reading alone.
    public enum Reading: Sendable, Equatable {
        /// The reading is current and shows no change yet.
        case notSeen
        /// The reading is current and shows the change (the engine's arrival, a larger reserve count).
        case observed
        /// The reading is current, and the engine cannot say whether the reset has arrived.
        case cannotTell
        /// The reading is out of date, so a change cannot be told either way.
        case stale
        /// The account cannot be read now.
        case unreadable
    }

    public func detail(_ event: EngineResetEvent, reading: Reading, now: Date) -> String {
        // #3494: an arrival is said with or without a confirmation, and then there is no deadline left to wait for.
        if event.status == "confirmed" || reading == .observed {
            switch reading {
            case .unreadable: return english ? "This Mac cannot read the account; the change is to be checked" : "本机读不到，账号变化待核对"
            case .cannotTell: return ""
            case .stale: return english ? "This Mac's reading is out of date; the change is to be checked" : "本机读数过期，变化待核对"
            case .observed:
                if event.isResetCredit { return bankedConfirmedDetail(event, now: now) }
                return english ? "This Mac now reads the new weekly period" : "本机已读到新的每周周期"
            case .notSeen:
                if event.isResetCredit { return bankedUnverifiedDetail() }
                return english ? "This Mac's weekly limit has not shown a reset yet" : "本机读到的每周额度还没重置"
            }
        }
        guard let through = event.scheduledThrough else { return "" }
        // The elapsed deadline, without a countdown: the card now awaits the confirmation.
        if through <= now { return english ? "Deadline " + pastTime(through, now: now).replacingOccurrences(of: "Today ", with: "today ") + " passed" : pastTime(through, now: now) + " 已到截止时间" }
        let left = countdown(through.timeIntervalSince(now))
        return english ? left + " to the deadline" : "距截止 " + left
    }

    /// "19h06", "42m", "2d03h": how far a moment is, in the cockpit's own form.
    public func countdown(_ seconds: TimeInterval) -> String {
        let minutes = max(1, Int((seconds / 60).rounded()))
        if minutes < 60 { return "\(minutes)m" }
        let hours = minutes / 60
        if hours < 24 { return String(format: "%dh%02d", hours, minutes % 60) }
        return String(format: "%dd%02dh", hours / 24, hours % 24)
    }

    /// The local reading is the only personal fact; a rise after the confirmation is an observation.
    public func detail(rose: Bool) -> String {
        if rose { return english ? "Local reading rose · your balance is the local reading" : "本机读数已回升 · 余量以本机读数为准" }
        return english ? "Your balance is the local reading" : "余量以本机读数为准"
    }

    /// One notification for the whole row, on confirmation.
    public func notification(_ event: EngineResetEvent, rose: Bool) -> (title: String, body: String) {
        let title = event.isResetCredit ? (english ? "Codex banked resets confirmed" : "Codex 额外重置已确认")
                                        : (english ? "Codex limit reset confirmed" : "Codex 额度重置已确认")
        if rose { return (title, english ? "Already in effect: your local reading rose." : "已生效：本机读数已回升。") }
        return (title, english ? "Your balance is the local reading." : "余量以本机读数为准。")
    }

    private func clock(_ date: Date) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
    private func day(_ date: Date) -> String {
        let c = calendar.dateComponents([.month, .day], from: date)
        let month = c.month ?? 1, day = c.day ?? 1
        if english {
            let names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
            return names[max(0, min(11, month - 1))] + " \(day)"
        }
        return "\(month)月\(day)日"
    }
    /// Today: "今天 00:29" / "Today 00:29"; another day: the day and the clock. Forecast times in the future on the
    /// same day keep the plain clock ("预计 13:04–15:00 之间").
    func time(_ date: Date, now: Date) -> String {
        calendar.isDate(date, inSameDayAs: now) ? clock(date) : day(date) + " " + clock(date)
    }
    /// "今天 16:00" / "明天 16:00" / "12月5日 16:00" (English: Today / Tomorrow / Dec 5).
    func dayClock(_ date: Date, now: Date) -> String {
        if calendar.isDate(date, inSameDayAs: now) { return (english ? "Today " : "今天 ") + clock(date) }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return (english ? "Tomorrow " : "明天 ") + clock(date)
        }
        return day(date) + " " + clock(date)
    }
    private func pastTime(_ date: Date, now: Date) -> String {
        calendar.isDate(date, inSameDayAs: now) ? (english ? "Today " : "今天 ") + clock(date) : day(date) + " " + clock(date)
    }
}
