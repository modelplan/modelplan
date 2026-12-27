// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// The answer to a press of "Retry" on a quota row.
public struct RetryNotice: Equatable, Sendable {
    public let text: SettingsText
    /// The same answer for the subscription manager, whose state column is 132 points wide.
    public let short: SettingsText
    /// The engine reads the tool then without another press. Nil when it named no time.
    public let until: Date?
    /// The reader is working or will try again on its own. Both answers require a visible, enabled row.
    public let promisesRead: Bool
    /// The engine's admission time, used to distinguish this attempt from the reading already on the row.
    let readingSince: Date?
    public init(text: SettingsText, short: SettingsText, until: Date? = nil, promisesRead: Bool = false) {
        self.text = text; self.short = short; self.until = until; self.promisesRead = promisesRead
        self.readingSince = nil
    }

    private init(text: SettingsText, short: SettingsText, readingSince: Date) {
        self.text = text
        self.short = short
        self.until = nil
        self.promisesRead = true
        self.readingSince = readingSince
    }

    /// The request failed, so nothing was asked and nothing is planned.
    public static let unanswered = RetryNotice(text: .init("Not read: the reader did not answer. Try again", "没有读取：读取服务没有回应，请再试一次"),
                                               short: .init("No reply; try again", "没回应，请重试"))

    /// The engine's reply for `tool`.
    public static func reply(_ scheduled: [WireRefreshScheduled], tool: String, timeZone: TimeZone = .current) -> RetryNotice? {
        // A press asks for every source. The tool's local records say nothing about its quota.
        let own = scheduled.filter { $0.scope.hasPrefix(tool + ".") && !$0.scope.hasSuffix(".local_history") }
        let admitted = own.filter { $0.disabledReason == nil }
        if let started = admitted.compactMap({ date($0.at) }).min() {
            return RetryNotice(text: .init("Reading…", "正在读取…"), short: .init("Reading…", "正在读取…"),
                               readingSince: started)
        }
        let waiting = own.filter { $0.disabledReason == .cooldown }
        if !waiting.isEmpty {
            guard let next = waiting.compactMap({ date($0.at) }).min() else {
                return .init(text: .init("Asked too recently; it will retry on its own", "刚问过，稍后自动重试"),
                             short: .init("Retries on its own", "稍后自动重试"), promisesRead: true)
            }
            let clock = DateFormatter()
            clock.locale = Locale(identifier: "en_US_POSIX"); clock.timeZone = timeZone; clock.dateFormat = "HH:mm"
            // Rounded up to the full minute, like every time still to wait in the app: never written earlier than the truth.
            let at = clock.string(from: Date(timeIntervalSince1970: (next.timeIntervalSince1970 / 60).rounded(.up) * 60))
            return .init(text: .init("Asked too recently; it will retry on its own at \(at)", "刚问过，\(at) 会自动重试"),
                         short: .init("Retries at \(at)", "\(at) 自动重试"), until: next, promisesRead: true)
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

    static func date(_ stamp: WireTimestamp) -> Date? {
        let fractional = ISO8601DateFormatter(); fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: stamp.rawValue) ?? ISO8601DateFormatter().date(from: stamp.rawValue)
    }
}
