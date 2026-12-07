// SPDX-License-Identifier: MIT
import Foundation

/// A published peak window of one subscription; `to` is nil when the publication shows no end.
/// AUD-10: `tentative` is a window the producer did not confirm (unverified plan applicability or extra conditions); the card says so.
public struct DockPeakWindow: Equatable, Sendable {
    public var from: Date, to: Date?
    public var tentative: Bool
    public init(from: Date, to: Date?, tentative: Bool = false) { self.from = from; self.to = to; self.tentative = tentative }
}

/// One timed fact for the card's "接下来" block.
public struct DockNextFact: Equatable, Sendable {
    /// `officialReset` (b8-owner-65): a vendor-wide reset the vendor announced for a scheduled time (D519 wording).
    public enum Kind: Equatable, Sendable { case fiveHourReset, weeklyReset, monthlyReset, peak, runOut, officialReset }
    public var kind: Kind
    public var at: Date
    /// A peak's end, when known.
    public var until: Date?
    /// An official reset announced "before" `at` (a deadline), not at it.
    public var byDeadline: Bool
    /// A peak the producer did not confirm (AUD-10): worded "(tentative)", as the cockpit's alert list says it.
    public var tentative: Bool
    public init(kind: Kind, at: Date, until: Date? = nil, byDeadline: Bool = false, tentative: Bool = false) {
        self.kind = kind; self.at = at; self.until = until; self.byDeadline = byDeadline; self.tentative = tentative
    }
}

/// D466 section 5 / master spec §3.2 (D474): the widget card's "接下来" / "Next" block. The same lines as the cockpit
/// strip hover: what falls in the next 24 hours (resets, peak windows, an estimated run-out), at most `maxLines`; when
/// nothing does, say so and list the next two items (`之后`). A plan with peak rules also states the state now (off-peak,
/// or in the peak and when it ends). In an alert state (`inAlert`) the footer sentence already says what matters, so
/// with nothing in 24 h the block is left out entirely.
public enum DockNextBlock {
    public static let horizon: TimeInterval = 24 * 3600
    public static let maxLines = 3

    public static func rows(facts: [DockNextFact], peaks: [DockPeakWindow], hasPeakRules: Bool, now: Date,
                            english: Bool, inAlert: Bool = false, calendar: Calendar = .current) -> [DockCardRow] {
        guard now.timeIntervalSinceReferenceDate.isFinite else { return [] }
        let clock: (Date) -> String = { date in
            let c = calendar.dateComponents([.hour, .minute], from: date)
            return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
        }
        let weekdays = english ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] : ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]
        // Within 24 h: "13:04", or "Tomorrow 02:00" past midnight; beyond: "Wed 05:42".
        func stamp(_ date: Date, later: Bool) -> String {
            if later {
                let day = weekdays[max(0, min(6, calendar.component(.weekday, from: date) - 1))]
                return day + " " + clock(date)
            }
            if calendar.isDate(date, inSameDayAs: now) { return clock(date) }
            return (english ? "Tomorrow " : "明天 ") + clock(date)
        }
        // Every timed item: the user's own facts plus each peak start still ahead.
        var all = facts.filter { $0.at > now && $0.at.timeIntervalSinceReferenceDate.isFinite }
        for peak in peaks where peak.from > now && peak.from.timeIntervalSinceReferenceDate.isFinite { all.append(DockNextFact(kind: .peak, at: peak.from, until: peak.to, tentative: peak.tentative)) }
        all.sort { $0.at < $1.at }
        func words(_ fact: DockNextFact, later: Bool) -> String {
            let head = stamp(fact.at, later: later)
            switch fact.kind {
            case .fiveHourReset: return head + (english ? " 5h reset" : " 5小时额度重置")
            case .weeklyReset: return head + (english ? " weekly reset" : " 每周额度重置")
            case .monthlyReset: return head + (english ? " monthly reset" : " 每月额度重置")
            // D514: the clock-time form of the one run-out wording ("明天 09:00 预计用完"), in the one run-out red.
            case .runOut: return RunOutWording.clock(head, english: english)
            // D519 (2): the official reset's words with 已公告 (预计 is only for our own forecast); a deadline says 前.
            case .officialReset:
                if english { return (fact.byDeadline ? "By " + head : head) + " official reset · announced" }
                return head + (fact.byDeadline ? " 前" : "") + " 官方额度重置 · 已公告"
            case .peak:
                let title = head + (english ? " Peak starts" : " 进入高峰") + (fact.tentative ? (english ? " (tentative)" : "（暂定）") : "")
                guard let until = fact.until else { return title }
                let minutes = (until.timeIntervalSince(fact.at) / 60).rounded()
                guard minutes.isFinite, minutes >= 1, minutes <= 31 * 24 * 60 else { return title }
                let duration = Int(minutes) % 60 == 0 ? "\(Int(minutes) / 60)h" : DockWidgetFigures.duration(minutes: minutes)
                return title + (english ? " · lasts " : " · 持续 ") + duration
            }
        }
        // The state now, only for a plan with peak rules.
        var state = ""
        if hasPeakRules {
            if let current = peaks.first(where: { $0.from <= now && ($0.to.map { $0 > now } ?? true) }) {
                state = english ? "In peak" : "高峰中"
                if current.tentative { state += english ? " (tentative)" : "（暂定）" }
                if let end = current.to { let at = clock(end); state += english ? " · ends \(at)" : " · \(at) 结束" }
            } else { state = english ? "Off-peak" : "闲时" }
        }
        let within = all.filter { $0.at <= now.addingTimeInterval(horizon) }
        let beyond = all.filter { $0.at > now.addingTimeInterval(horizon) }
        // An alert state with nothing in 24 h: the footer sentence already says it, so the block is left out (§3.2).
        if inAlert && within.isEmpty { return [] }
        var rows = [DockCardRow]()
        func line(_ text: String, fact: DockNextFact? = nil) {
            let tone = fact?.kind == .runOut ? RunOutWording.tone : .unknown
            var row = DockCardRow(id: "next." + String(rows.count), kind: .event, label: "", value: text, tone: tone)
            row.showsNoticeInk = fact?.kind == .peak
            rows.append(row)
        }
        // macrev2-1289-6 (§3.2, approved): a normal card with nothing known still says so, in the strip hover's words.
        let suffix = state.isEmpty ? "" : " · " + state
        if within.isEmpty {
            // The heading is the sentence itself (the strip hover's words), then the next two items.
            line((english ? "No resets or peaks in the next 24 h" : "接下来 24 小时没有重置，也没有高峰") + suffix)
            for fact in beyond.prefix(2) { line((english ? "Later " : "之后 ") + words(fact, later: true), fact: fact) }
        } else {
            line((english ? "Next" : "接下来") + suffix)
            for fact in within.prefix(maxLines) { line(words(fact, later: false), fact: fact) }
        }
        return rows
    }
}
