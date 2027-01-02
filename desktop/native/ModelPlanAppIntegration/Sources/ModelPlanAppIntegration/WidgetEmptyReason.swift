// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire

/// G3-136 (owner 11-18, WP-15): the one line that says why the widget is an empty ring: still reading, a tool that is
/// not allowed to be read or cannot be read (the engine's sentence), or no subscriptions yet. Never a "?".
enum WidgetEmptyReason {
    static func text(status: DockContentStatus, rows: [RowsRow], language: SettingsLanguage) -> String {
        explanation(status: status, rows: rows, language: language).reason
    }

    static func explanation(status: DockContentStatus, rows: [RowsRow], language: SettingsLanguage) -> (reason: String, step: String?) {
        let english = language == .english
        if status == .loading || rows.contains(where: { $0.state == .pending }) { return (WidgetCardText.stillReading.value(language), nil) }
        if let row = rows.first(where: { $0.consent != .allowed && $0.consent != .implicit && $0.consent != .notRequired }) {
            return (english ? row.name.en + " · " + row.reason.text.en : row.name.zh + " · " + row.reason.text.zh, nil)
        }
        // G8 (owner 58, macrevb-1407-1): a row that cannot be read says its cause, the engine's sentence, never a generic line.
        for row in rows where row.state == .failed || row.state == .needsAction || row.state == .needsKeychain {
            let stated = ReaderCause(row.reason, nextStep: row.nextStep)
            let cause = row.accounts.lazy.compactMap { ReaderCause($0.lastFailure, row: stated) }.first ?? stated
            guard !ReaderCause.notOpen(cause.code, tool: row.id) else { continue }
            let reason = AlertSentence.unreadable(subscription: SettingsText(row.name.en, row.name.zh), cause: cause.reason)
            return (reason.text.value(language), cause.stepBesideReason?.value(language))
        }
        // Master spec §3.4: subscriptions are there, but none has given a good reading yet.
        if !rows.isEmpty { return (WidgetCardText.noReadingYet.value(language), nil) }
        return (WidgetCardText.noSubscriptions.value(language), nil)
    }
}
