// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// The answer to a press of "Retry" on a quota row.
public struct RetryNotice: Equatable, Sendable {
    public let text: SettingsText
    /// The same answer, short, for a Settings row that offers Retry beside it.
    public let short: SettingsText
    /// The engine reads the tool then without another press. Nil when it named no time.
    public let until: Date?
    /// The reader is working or will try again on its own. Both answers require a visible, enabled row.
    public let promisesRead: Bool
    /// A scheduled retry already explains the wait. A read in progress has its own start time.
    public var isCooldown: Bool { promisesRead && readingSince == nil }
    /// The app holds the press and has not sent it: the tool keeps its row until it does.
    public let isHeld: Bool
    /// The engine's admission time, used to distinguish this attempt from the reading already on the row.
    let readingSince: Date?
    /// In the answer for every tool: when each waiting tool is read next.
    private let waits: [String: Date]
    public init(text: SettingsText, short: SettingsText, until: Date? = nil, promisesRead: Bool = false,
                isHeld: Bool = false, waits: [String: Date] = [:]) {
        self.text = text
        self.short = short
        self.until = until
        self.promisesRead = promisesRead
        self.isHeld = isHeld
        self.waits = waits
        self.readingSince = nil
    }

    private init(text: SettingsText, short: SettingsText, readingSince: Date) {
        self.text = text
        self.short = short
        self.until = nil
        self.promisesRead = true
        self.isHeld = false
        self.readingSince = readingSince
        self.waits = [:]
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

    /// What a press waits for while the app holds it.
    public enum Wait: CaseIterable, Sendable {
        case readerStart, readings, permissionCheck, reader, failedPermissionCheck, failedReadings
    }

    /// The app sends a held press once that is there, so each says what it waits for.
    public static func waiting(_ wait: Wait) -> RetryNotice {
        let words = words(wait)
        return .init(text: words.text, short: words.short, isHeld: true)
    }

    private static func words(_ wait: Wait) -> (text: SettingsText, short: SettingsText) {
        switch wait {
        case .readerStart:
            return (text: .init("The reader is starting; Retry is sent when it is ready", "读取服务正在启动，启动好后发送这次重试"),
                    short: .init("Sends once started", "启动后发送"))
        case .readings:
            return (text: .init("Waiting for current readings; Retry is sent when they arrive", "正在等待读数更新，读数到了就发送这次重试"),
                    short: .init("Sends after readings", "读数到了发送"))
        case .permissionCheck:
            return (text: .init("Checking reading permissions; Retry is sent when that is done", "正在确认读取权限，确认后发送这次重试"),
                    short: .init("Sends after check", "确认权限后发送"))
        case .reader:
            return (text: .init("The reader is not running; Retry is sent when it is back", "读取服务没有运行，恢复后发送这次重试"),
                    short: .init("Not running; will send", "没运行，恢复后发送"))
        case .failedPermissionCheck:
            return (text: .init("Could not check reading permissions; Retry is sent once they are checked", "无法确认读取权限，确认到权限后发送这次重试"),
                    short: .init("Sends after check", "确认权限后发送"))
        case .failedReadings:
            return (text: .init("Could not load readings; Retry is sent once they load", "无法载入读数，载入后发送这次重试"),
                    short: .init("Sends after readings", "读数到了发送"))
        }
    }

    /// A read waits for the engine's cooldown and the engine named no time for it.
    static let retriesOnItsOwn = RetryNotice(text: .init("Asked too recently; it will retry on its own", "刚问过，稍后自动重试"),
                                             short: .init("Retries on its own", "稍后自动重试"), promisesRead: true)

    /// The reader asks again on its own, at `next` when the engine named a time.
    private static func waiting(until next: Date?, timeZone: TimeZone, waits: [String: Date] = [:]) -> RetryNotice {
        guard let next else { return retriesOnItsOwn }
        let at = minute(next, timeZone)
        return .init(text: .init("Asked too recently; it will retry on its own at \(at)", "刚问过，\(at) 会自动重试"),
                     short: .init("Retries at \(at)", "\(at) 自动重试"), until: next, promisesRead: true, waits: waits)
    }

    /// A single row shows the running read. The menu's Refresh (#3496) only needs an answer if no quota read started.
    public static func reply(_ scheduled: [WireRefreshScheduled], tool: String?, timeZone: TimeZone = .current) -> RetryNotice? {
        // A press asks for every source. The tool's local records say nothing about its quota.
        var own = scheduled.filter { entry in
            (tool.map { entry.scope.hasPrefix($0 + ".") } ?? true) && !entry.scope.hasSuffix(".local_history")
        }
        // For every tool, a hidden subscription is the reason only when nothing else was asked.
        if tool == nil, own.contains(where: { $0.disabledReason != .withheld }) { own.removeAll { $0.disabledReason == .withheld } }
        let admitted = own.filter { $0.disabledReason == nil }
        if !admitted.isEmpty {
            guard tool != nil, let started = admitted.compactMap({ date($0.at) }).min() else { return nil }
            return RetryNotice(text: .init(catalogue: { WireCatalogue.sentence("hover.reading", locale: $0)! }), short: .init(catalogue: { WireCatalogue.sentence("hover.reading", locale: $0)! }),
                               readingSince: started)
        }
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
