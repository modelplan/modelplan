// SPDX-License-Identifier: MIT
import Foundation

/// Issue #2088: the hover card's decided lines that are built from readings. The card states facts and never advises.
public enum TEWidgetCardWords {
    /// The part of the window still ahead; nil without a future reset and a length.
    public static func timeLeft(resetsAt: Date?, durationSeconds: Double?, now: Date) -> Double? {
        guard let resetsAt, resetsAt > now, let duration = durationSeconds, duration.isFinite, duration > 0 else { return nil }
        return max(0, min(1, resetsAt.timeIntervalSince(now) / duration))
    }

    /// "周额度剩 34%，本周期时间还剩 61%" / "Week: 34% left, 61% of the time left". Nil without both figures.
    public static func quotaAndTime(period: DockQuotaPeriod, label: String, remainingPercent: Double?,
                                    timeLeft: Double?, chinese: Bool) -> String? {
        guard let remainingPercent, remainingPercent.isFinite, let timeLeft, timeLeft.isFinite else { return nil }
        let quota = Int(remainingPercent.rounded()), time = Int((timeLeft * 100).rounded())
        let name: String
        switch period {
        case .week: name = chinese ? "周额度" : "Week"
        case .fiveHour: name = chinese ? "5时额" : "5h"
        case .month: name = chinese ? "月额度" : "Month"
        case .day: name = chinese ? "日额度" : "Day"
        case .other: name = label
        }
        return chinese ? "\(name)剩 \(quota)%，本周期时间还剩 \(time)%" : "\(name): \(quota)% left, \(time)% of the time left"
    }

    public struct Legend: Sendable, Equatable {
        public let quota: String
        public let time: String?

        public init(quota: String, time: String?) {
            self.quota = quota
            self.time = time
        }
    }

    public static func legend(remainingPercent: Double, timeLeft: Double?, chinese: Bool) -> Legend {
        let quota = Int(remainingPercent.rounded())
        let time = timeLeft.map { Int(($0 * 100).rounded()) }
        return Legend(quota: chinese ? "额度剩 \(quota)%" : "quota left \(quota)%",
                      time: time.map { chinese ? "本周期时间剩 \($0)%" : "time left \($0)%" })
    }

    /// The two figures read together for the spoken text.
    public static func quotaLeftAndTimeLeft(remainingPercent: Double?, timeLeft: Double?, chinese: Bool) -> String? {
        guard let remainingPercent, remainingPercent.isFinite, let timeLeft, timeLeft.isFinite else { return nil }
        let words = legend(remainingPercent: remainingPercent, timeLeft: timeLeft, chinese: chinese)
        return [words.quota, words.time ?? ""].joined(separator: chinese ? "，" : ", ")
    }

    public static func reset(_ date: Date?, now: Date, chinese: Bool, calendar: Calendar = .modelPlan) -> String {
        guard let date, let duration = TEWidgetTime.duration(until: date, now: now, chinese: chinese) else { return "" }
        let when = resetClock(date, now: now, chinese: chinese, calendar: calendar)
        return (chinese ? "\(duration)后恢复" : "resets in \(duration)") + " · " + when
    }

    public static func resetClock(_ date: Date, now: Date, chinese: Bool, calendar: Calendar = .modelPlan) -> String {
        // The month names below are twelve: the month must be a Gregorian one, whatever calendar the caller holds.
        let calendar = Calendar.modelPlan(of: calendar)
        let parts = calendar.dateComponents([.month, .day, .weekday, .hour, .minute], from: date)
        let clock = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        let weekday = (parts.weekday ?? 1) - 1
        let month = (parts.month ?? 1) - 1
        let day = parts.day ?? 1
        let when: String
        if calendar.isDate(date, inSameDayAs: now) {
            when = clock
        } else if abs(date.timeIntervalSince(now)) < 7 * 86400 {
            let days = chinese ? ["日", "一", "二", "三", "四", "五", "六"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
            when = days[weekday] + " " + clock
        } else {
            let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
            when = (chinese ? "\(month + 1)/\(day)" : "\(months[month]) \(day)") + " " + clock
        }
        return when
    }

    /// The value of the card's Peak row while a peak runs: "现在，到 18:00" / "now, until 18:00".
    public static func peakNow(until end: Date?, chinese: Bool, calendar: Calendar = .modelPlan) -> String {
        guard let end else { return chinese ? "现在" : "now" }
        let parts = calendar.dateComponents([.hour, .minute], from: end)
        let clock = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        return chinese ? "现在，到 \(clock)" : "now, until \(clock)"
    }
}
