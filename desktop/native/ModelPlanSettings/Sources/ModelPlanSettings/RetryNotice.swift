// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// #3344: what a press of "Retry" says when it started no read: why not, and when the reader asks again on its own.
public struct RetryNotice: Equatable, Sendable {
    public let text: SettingsText
    /// The same answer for the subscription manager, whose state column is 132 points wide.
    public let short: SettingsText
    /// The engine reads the tool then without another press. Nil when it named no time.
    public let until: Date?
    /// The words say that the reader asks again on its own. False on a row the engine does not read.
    public let promisesRead: Bool
    /// In the answer for every tool: when each waiting tool is read next.
    private let waits: [String: Date]
    public init(text: SettingsText, short: SettingsText, until: Date? = nil, promisesRead: Bool = false, waits: [String: Date] = [:]) {
        self.text = text; self.short = short; self.until = until; self.promisesRead = promisesRead; self.waits = waits
    }

    /// The answer promised a next read of this tool.
    func promises(_ tool: String) -> Bool { waits[tool] != nil }
    /// In the answer for every tool: the next read of this one.
    public func next(of tool: String, timeZone: TimeZone = .current) -> SettingsText? {
        waits[tool].map { Self.waiting(until: $0, timeZone: timeZone).short }
    }
    /// The answer for every tool beside a problem of `tools`: a time there is that of the others, and says so. Nil when
    /// no other tool waits for its next read.
    public func besideProblem(of tools: Set<String>, timeZone: TimeZone = .current) -> SettingsText? {
        guard promisesRead else { return short }
        guard let next = waits.filter({ !tools.contains($0.key) }).values.min() else { return nil }
        let at = Self.minute(next, timeZone)
        return .init("others: next read \(at)", "其他订阅 \(at) 读取")
    }

    /// The request failed, so nothing was asked and nothing is planned.
    public static let unanswered = RetryNotice(text: .init("Not read: the reader did not answer. Try again", "没有读取：读取服务没有回应，请再试一次"),
                                               short: .init("No reply; try again", "没回应，请重试"))

    /// The reader asks again on its own, at `next` when the engine named a time.
    private static func waiting(until next: Date?, timeZone: TimeZone, waits: [String: Date] = [:]) -> RetryNotice {
        guard let next else {
            return .init(text: .init("Asked too recently; it will retry on its own", "刚问过，稍后自动重试"),
                         short: .init("Retries on its own", "稍后自动重试"), promisesRead: true)
        }
        let at = minute(next, timeZone)
        return .init(text: .init("Asked too recently; it will retry on its own at \(at)", "刚问过，\(at) 会自动重试"),
                     short: .init("Retries at \(at)", "\(at) 自动重试"), until: next, promisesRead: true, waits: waits)
    }

    /// The engine's reply for `tool`, or for every tool when nil (#3496: the menu's Refresh). Nil when a read of its quota
    /// started: the row then shows the result itself.
    public static func reply(_ scheduled: [WireRefreshScheduled], tool: String?, timeZone: TimeZone = .current) -> RetryNotice? {
        // A press asks for every source. The tool's local records say nothing about its quota.
        var own = scheduled.filter { entry in tool.map { entry.scope.hasPrefix($0 + ".") } ?? true && !entry.scope.hasSuffix(".local_history") }
        // For every tool, a hidden subscription is the reason only when nothing else was asked.
        if tool == nil, own.contains(where: { $0.disabledReason != .withheld }) { own.removeAll { $0.disabledReason == .withheld } }
        guard !own.contains(where: { $0.disabledReason == nil }) else { return nil }
        let waiting = own.filter { $0.disabledReason == .cooldown }
        if !waiting.isEmpty {
            let waits: [String: Date] = tool == nil ? Dictionary(waiting.compactMap { entry in
                date(entry.at).map { (String(entry.scope.prefix(while: { $0 != "." })), $0) }
            }, uniquingKeysWith: min) : [:]
            return RetryNotice.waiting(until: waiting.compactMap { date($0.at) }.min(), timeZone: timeZone, waits: waits)
        }
        let reasons = own.compactMap(\.disabledReason)
        if reasons.contains(.withheld) { return .init(text: .init("Not read: this subscription is hidden", "没有读取：这项订阅已隐藏"), short: .init("Hidden", "已隐藏")) }
        if reasons.contains(.offline) { return .init(text: .init("Not read: reading is offline", "没有读取：当前离线"), short: .init("Offline", "离线")) }
        // The engine could not read its own limits: it read nothing and queued nothing.
        if reasons.contains(.budgetUnknown) {
            return .init(text: .init("Not read: the reader could not check whether it may ask now", "没有读取：读取服务查不出现在能不能读"),
                         short: .init("Not read", "没有读取"))
        }
        return .init(text: .init("Not read: reading is not allowed right now", "没有读取：现在不允许读取"), short: .init("Not allowed now", "现在不允许读取"))
    }

    /// Rounded up to the full minute, like every time still to wait in the app: never written earlier than the truth.
    private static func minute(_ date: Date, _ timeZone: TimeZone) -> String {
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX"); clock.timeZone = timeZone; clock.dateFormat = "HH:mm"
        return clock.string(from: Date(timeIntervalSince1970: (date.timeIntervalSince1970 / 60).rounded(.up) * 60))
    }
    static func date(_ stamp: WireTimestamp) -> Date? {
        let fractional = ISO8601DateFormatter(); fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: stamp.rawValue) ?? ISO8601DateFormatter().date(from: stamp.rawValue)
    }
}
