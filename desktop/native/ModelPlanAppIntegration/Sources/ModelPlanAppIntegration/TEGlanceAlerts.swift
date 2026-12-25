// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

/// The unread alerts of the Glance, as its lower half lists them (`top-key-alerts` in
/// desktop/tests/shared/states/glance.json). The engine says which quota windows are unread; the numbers are the ones the
/// menu and the card show for the same window, in the words of `AlertSentence`.
struct TEGlanceAlerts: Equatable {
    struct Row: Equatable {
        let id: String
        /// Empty for the app update, which belongs to no subscription.
        let memberID: String
        let name: String
        let message: String
        let time: String
    }
    /// The screen holds four.
    static let most = 4

    let rows: [Row]
    /// The unread records behind the list, also those without a line of their own.
    let ids: [String]
    let update: UUID?
    let chinese: Bool

    var count: Int { ids.count + (update == nil ? 0 : 1) }
    var heading: String {
        if count == 0 { return chinese ? "没有未读提醒" : "No unread alerts" }
        return chinese ? "\(count) 条未读提醒" : count == 1 ? "1 unread alert" : "\(count) unread alerts"
    }
    /// What the Alerts key does while the list is open.
    var hint: String {
        if count == 0 { return chinese ? "再按「提醒」收起" : "press Alerts again to close" }
        return chinese ? "再按「提醒」= 全部已读" : "press Alerts again = all read"
    }

    init(rows: [Row], ids: [String], update: UUID?, chinese: Bool) {
        self.rows = rows
        self.ids = ids
        self.update = update
        self.chinese = chinese
    }

    /// - Parameters:
    ///   - runOuts: the estimated run-outs by subscription and window.
    ///   - names: what the rows above call each subscription.
    init(records: [WireUnreadRecord], hidden: Set<String>, update: TEUpdateAlert?, inputs: [DockInstrumentInput],
         runOuts: [String: [String: Date]], names: [String: String], now: Date, chinese: Bool) {
        // A hidden subscription has no row, so it has no alert here either (as in the menu bar).
        let unread = records.filter { !hidden.contains($0.subscriptionRef) }
        let sorted = unread.filter { $0.severity == .critical } + unread.filter { $0.severity != .critical }
        let offer = update.flatMap { $0.read ? nil : $0.id }
        var rows: [Row] = offer.map {
            [Row(id: $0.uuidString, memberID: "", name: "ModelPlan", message: chinese ? "有可用的应用更新" : "App update available", time: "")]
        } ?? []
        for record in sorted {
            let input = inputs.first { $0.id == record.subscriptionRef }
            guard let name = names[record.subscriptionRef] ?? input?.duplicateDisplayName, !name.isEmpty else { continue }
            let said = Self.say(record, input: input, runOut: runOuts[record.subscriptionRef]?[record.windowId], now: now, chinese: chinese)
            rows.append(Row(id: record.id, memberID: record.subscriptionRef, name: name, message: said.message, time: said.time))
        }
        self.init(rows: Array(rows.prefix(Self.most)), ids: unread.map(\.id), update: offer, chinese: chinese)
    }

    /// Nothing about a window without a current reading: the row then only names the subscription.
    private static func say(_ record: WireUnreadRecord, input: DockInstrumentInput?, runOut: Date?, now: Date,
                            chinese: Bool) -> (message: String, time: String) {
        guard let input, let window = input.windows.first(where: { $0.id == record.windowId }),
              let remaining = DockInstrumentProjection.admittedRemaining(window, in: input, now: now) else { return ("", "") }
        func ahead(_ date: Date?) -> Double? {
            guard let minutes = date.map({ $0.timeIntervalSince(now) / 60 }), minutes.isFinite, minutes > 0 else { return nil }
            return minutes.rounded(.up)
        }
        let language: SettingsLanguage = chinese ? .chinese : .english
        // The sentence begins with the subscription, which has a column of its own here.
        let sentence = AlertSentence.quota(subscription: SettingsText(input.name, input.name), window: SettingsText(window.label, window.label),
                                           remaining: remaining, runOutMinutes: nil, resetMinutes: nil).short.value(language)
        let message = String(sentence.dropFirst(input.name.count + 1))
        if remaining > 0, let minutes = ahead(runOut ?? window.runOutAt) {
            return (message, RunOutWording.narrow(AlertSentence.duration(minutes: minutes), english: !chinese))
        }
        guard let minutes = ahead(window.resetsAt) else { return (message, "") }
        let time = AlertSentence.duration(minutes: minutes)
        return (message, chinese ? "\(time) 后重置" : "resets in \(time)")
    }
}
