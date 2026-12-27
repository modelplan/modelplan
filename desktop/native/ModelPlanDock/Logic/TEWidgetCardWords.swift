// SPDX-License-Identifier: MIT
import Foundation

/// Issue #2088: the hover card's decided lines that are built from readings. The card states facts and never advises.
public enum TEWidgetCardWords {
    public static func failedRead(_ failure: DockCardFailure, reason: String, nextStep: String,
                                  now: Date, chinese: Bool, signInCause: String? = nil,
                                  signInStep: String? = nil) -> (conclusion: String, basis: String) {
        let date = failure.lastSuccessfulReadAt.flatMap { $0 <= now ? $0 : nil }
        guard let tool = failure.expiredSignInTool else {
            return (TEWidgetTime.cannotRead(lastReadAt: date, now: now, chinese: chinese),
                    [reason, nextStep].filter { !$0.isEmpty }.joined(separator: " · "))
        }
        let cause = signInCause.flatMap { $0.isEmpty ? nil : "? " + $0 }
            ?? (chinese ? "? 登录过期" : "? Sign-in expired")
        let step = signInStep.flatMap { $0.isEmpty ? nil : $0 }
            ?? (chinese ? "重新登录 \(tool) 后再读" : "Sign in to \(tool) again")
        guard let date else { return (cause, step) }
        let label = chinese ? " · 上次成功 " : " · last ok "
        return (cause + label + TEWidgetTime.lastRead(date, now: now, chinese: chinese), step)
    }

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

    /// The large bar's two figures on a card whose headline already names the window:
    /// "额度剩 34%，本周期时间剩 61%" / "quota left 34%, time left 61%". Nil without both.
    public static func quotaLeftAndTimeLeft(remainingPercent: Double?, timeLeft: Double?, chinese: Bool) -> String? {
        guard let remainingPercent, remainingPercent.isFinite, let timeLeft, timeLeft.isFinite else { return nil }
        let quota = Int(remainingPercent.rounded()), time = Int((timeLeft * 100).rounded())
        return chinese ? "额度剩 \(quota)%，本周期时间剩 \(time)%" : "quota left \(quota)%, time left \(time)%"
    }

    /// The value of the card's Peak row while a peak runs: "现在，到 18:00" / "now, until 18:00".
    public static func peakNow(until end: Date?, chinese: Bool, calendar: Calendar = .current) -> String {
        guard let end else { return chinese ? "现在" : "now" }
        let parts = calendar.dateComponents([.hour, .minute], from: end)
        let clock = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        return chinese ? "现在，到 \(clock)" : "now, until \(clock)"
    }
}
