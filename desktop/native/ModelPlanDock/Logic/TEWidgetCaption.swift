// SPDX-License-Identifier: MIT
import Foundation

/// Issue #2088: the decided words of a widget tile. They are the same at S, M and L.
public enum TEWidgetCaption {
    public enum State: Equatable, Sendable { case consent, reading, unreadable, stale, usedUp, ready, paidToday, empty }

    /// Nil for a ready window the decided words do not name (a model or pool window); its own label stays.
    public static func text(_ state: State, period: DockQuotaPeriod?, chinese: Bool) -> String? {
        switch state {
        case .consent: return chinese ? "待同意" : "Allow?"
        case .reading: return chinese ? "读取中" : "Reading"
        case .unreadable: return chinese ? "读不到" : "No data"
        case .stale: return chinese ? "旧" : "old"
        case .usedUp: return chinese ? "恢复" : "back"
        case .paidToday: return chinese ? "今天" : "today"
        case .empty: return chinese ? "接入" : "Add"
        case .ready:
            switch period {
            case .week: return chinese ? "周" : "wk"
            case .fiveHour: return chinese ? "5时" : "5h"
            case .month: return chinese ? "月" : "mo"
            case .day: return chinese ? "日" : "day"
            case .other, nil: return nil
            }
        }
    }

    /// Two subscriptions of one provider are told apart by the plan word beside the mark (#2601). Entries without a
    /// second one of their provider, or without a plan name, get none.
    public static func planWords(_ shown: [(id: String, provider: String?, plan: String)]) -> [String: String] {
        let count = Dictionary(shown.compactMap { $0.provider.map { ($0, 1) } }, uniquingKeysWith: +)
        var words: [String: String] = [:]
        for entry in shown {
            let plan = entry.plan.trimmingCharacters(in: .whitespacesAndNewlines)
            if let provider = entry.provider, count[provider, default: 0] > 1, !plan.isEmpty { words[entry.id] = plan }
        }
        return words
    }
}

/// Issue #2088: why the widget has no subscription to draw. "+ Add" is for no subscriptions only.
public enum TEWidgetEmpty: Equatable, Sendable {
    case noSubscriptions, reading, held

    /// The sign in the cell; nil draws the three reading dots.
    public var sign: String? {
        switch self {
        case .noSubscriptions: return "+"
        case .reading: return nil
        case .held: return "—"
        }
    }

    /// The word under the sign; a held widget has none.
    public var caption: TEWidgetCaption.State? {
        switch self {
        case .noSubscriptions: return .empty
        case .reading: return .reading
        case .held: return nil
        }
    }
}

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
