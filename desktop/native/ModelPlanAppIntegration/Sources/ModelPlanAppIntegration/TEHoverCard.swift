// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

extension EngineDockMenuApplication {
    func wireTEHoverCard() {
        composition.dock.teCardAllowed = { [weak self] id in self?.teEntry.opensCard(id) ?? false }
        composition.dock.teDeckFrame = { [weak self] in self?.console?.deckFrame }
    }
}

extension StaticDockPreviewHost {
    func teCardContent(_ card: WireSurfaceCard, row: DockContentRow, now: Date, language: SettingsLanguage,
                       revision: UInt64, links: [DockCardLink]) throws -> DockCardContent {
        func words(_ text: RowsText) -> String { language == .english ? text.en : text.zh }
        let id = row.input.id
        let failureID = words(card.cause).isEmpty ? nil : id
        var lines = teCardLines(conclusion: words(card.conclusion), reason: words(card.basis),
                                failureID: failureID, language: language)
        for window in card.windows {
            guard let windowID = window.windowId else { continue }
            var line = DockCardRow(id: "quota:" + windowID, kind: .quota,
                                   label: words(window.name), value: words(window.value) + words(window.unit),
                                   detail: words(window.detail), remainingFraction: window.remainingFraction,
                                   emphasised: windowID == card.mainWindowId)
            line.timeLeftFraction = window.bar?.needle
            lines.append(line)
        }
        if let reserve = card.reserve {
            lines.append(.init(id: "reserve", kind: .reserve, label: words(reserve.name),
                               value: words(reserve.value), detail: words(reserve.expiry)))
        }
        lines += row.additionalRows.filter { $0.kind == .notice && $0.id.hasPrefix("reset-event:") }
        // A kept reading of a failed read still has a hatched bar, so its card names the peak too.
        if !card.windows.isEmpty, let peak = row.peaks.first(where: {
            !$0.tentative && $0.from <= now && ($0.to.map { now < $0 } ?? true)
        }) {
            lines.append(.init(id: "te.peak", kind: .reserve, label: language == .english ? "Peak" : "高峰",
                               value: TEWidgetCardWords.peakNow(until: peak.to, chinese: language == .chinese)))
        }
        var content = DockCardContent(subscriptionID: id, revision: revision, name: words(card.name),
            plan: words(card.plan), stateLabel: words(card.stateLabel), rows: lines, links: links,
            enterLabel: EngineRowsText.cockpitAction.value(language), dismissLabel: EngineRowsText.contextClose.value(language),
            actionLabel: row.actionLabel)
        content.teDimmed = card.dimmed
        content.teDimmedHeadline = card.dimmedHeadline
        content.teWrapBasis = card.wrapBasis
        content.teMainRowID = card.mainWindowId.map { "quota:" + $0 }
        let quota = words(card.legendQuota), time = words(card.legendTime)
        if !quota.isEmpty {
            content.teLegend = .init(quota: quota, time: time.isEmpty ? nil : time)
        }
        try content.validate()
        return content
    }

}
