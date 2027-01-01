// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

/// The unread alerts of the Glance, as its lower half lists them (`top-key-alerts` in
/// desktop/tests/shared/states/glance.json). The engine says which quota windows are unread. Their percentages
/// follow the displayed Glance rows, in the words of `AlertSentence`.
struct TEGlanceAlerts: Equatable {
    struct Row: Equatable {
        let id: String
        /// Empty for the app update, which belongs to no subscription.
        let memberID: String
        let name: String
        let message: String
        let time: String
    }
    /// The screen holds four lines. With more alerts the last one says how many are left.
    static let most = 4

    let rows: [Row]
    /// The unread records behind the list, also those that `more` counts.
    let ids: [String]
    let update: UUID?
    let chinese: Bool
    var canUpdate = false

    /// A count in the last line gives no permission to acknowledge the omitted records.
    var shownIDs: [String] { rows.filter { !$0.memberID.isEmpty }.map(\.id) }
    private var locale: String { chinese ? "zh-CN" : "en" }

    var count: Int { ids.count + (update == nil ? 0 : 1) }
    /// The alerts without a line of their own; with the rows they add up to the heading.
    var more: String? {
        let left = count - rows.count
        return left <= 0 ? nil : chinese ? "另外 \(left) 条" : "+\(left) more"
    }
    var heading: String {
        if count == 0 { return WireCatalogue.sentence("alerts.none", locale: locale)! }
        return chinese ? "\(count) 条未读提醒" : count == 1 ? "1 unread alert" : "\(count) unread alerts"
    }
    /// What the Alerts key does while the list is open.
    var hint: String {
        if count == 0 { return WireCatalogue.sentence("alerts.closeEmpty", locale: locale)! }
        return WireCatalogue.sentence("alerts.close", locale: locale)!
    }
    var note: String {
        count == 0 ? "" : WireCatalogue.sentence("alerts.newUnread", locale: locale)!
    }

    /// What a row says of a window without a current reading: no old number.
    static func unreadable(chinese: Bool) -> String { chinese ? "现在读不到" : "can't read now" }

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
         runOuts: [String: [String: Date]], names: [String: String], now: Date, chinese: Bool, countsUsed: Bool = false,
         canUpdate: Bool = false) {
        // A hidden subscription has no row, so it has no alert here either (as in the menu bar).
        let unread = records.filter { !hidden.contains($0.subscriptionRef) }
        let sorted = unread.filter { $0.severity == .critical } + unread.filter { $0.severity != .critical }
        let offer = update.flatMap { $0.read ? nil : $0.id }
        var rows: [Row] = []
        if let offer, let update {
            let locale = chinese ? "zh-CN" : "en"
            let version = chinese ? update.chineseVersion : update.version
            let message = canUpdate && !version.isEmpty
                ? WireCatalogue.sentence("alerts.glanceUpdate", locale: locale, params: ["version": version])!
                : [WireCatalogue.sentence("alerts.updateAvailable", locale: locale)!, version]
                    .filter { !$0.isEmpty }.joined(separator: " ")
            rows.append(Row(id: offer.uuidString, memberID: "", name: "", message: message, time: ""))
        }
        for record in sorted {
            let input = inputs.first { $0.id == record.subscriptionRef }
            guard let name = names[record.subscriptionRef] ?? input?.duplicateDisplayName, !name.isEmpty else { continue }
            let said = Self.say(record, input: input, runOut: runOuts[record.subscriptionRef]?[record.windowId],
                                now: now, chinese: chinese, countsUsed: countsUsed)
            rows.append(Row(id: record.id, memberID: record.subscriptionRef, name: name, message: said.message, time: said.time))
        }
        // One that nobody can name is among the rest.
        let all = unread.count + (offer == nil ? 0 : 1)
        let fits = rows.count == all && all <= Self.most
        self.init(rows: Array(rows.prefix(fits ? Self.most : Self.most - 1)), ids: unread.map(\.id), update: offer, chinese: chinese)
        self.canUpdate = canUpdate
    }

    private static func say(_ record: WireUnreadRecord, input: DockInstrumentInput?, runOut: Date?, now: Date,
                            chinese: Bool, countsUsed: Bool) -> (message: String, time: String) {
        guard let input, let window = input.windows.first(where: { $0.id == record.windowId }),
              let remaining = DockInstrumentProjection.admittedRemaining(window, in: input, now: now) else {
            return (unreadable(chinese: chinese), "")
        }
        func ahead(_ date: Date?) -> String? {
            if chinese { return TEWidgetTime.duration(until: date, now: now, chinese: true) }
            guard let minutes = date.map({ $0.timeIntervalSince(now) / 60 }), minutes.isFinite, minutes > 0 else { return nil }
            return AlertSentence.duration(minutes: minutes.rounded(.up))
        }
        let language: SettingsLanguage = chinese ? .chinese : .english
        // The sentence begins with the subscription, which has a column of its own here.
        let sentence = AlertSentence.quota(subscription: SettingsText(input.name, input.name), window: SettingsText(window.label, window.label),
                                           remaining: remaining, runOutMinutes: nil, resetMinutes: nil,
                                           countsUsed: countsUsed).short.value(language)
        let message = String(sentence.dropFirst(input.name.count + 1))
        if remaining > 0, let time = ahead(runOut ?? window.runOutAt) {
            return (message, RunOutWording.narrow(time, english: !chinese))
        }
        guard let time = ahead(window.resetsAt) else { return (message, "") }
        return (message, chinese ? "\(time)后重置" : "resets in \(time)")
    }
}
