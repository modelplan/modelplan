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
    func teCardContent(for row: DockContentRow?, previewing: Bool, now: Date, language: SettingsLanguage,
                       revision: UInt64, links: () -> [DockCardLink], tape: Date? = nil) throws -> DockCardContent? {
        guard let row else { return nil }
        // A late timer must never redraw a finished line past its own window's proof.
        if let card = previewing ? row.previewCard : row.surfaceCard, card.windows.allSatisfy({ window in
            guard let fact = row.input.windows.first(where: { $0.id == window.windowId }) else { return false }
            if window.remainingFraction == nil {
                return row.missingWindowDeadlines[fact.id].map { now < $0 } == true
            }
            return DockInstrumentProjection.admittedRemaining(fact, in: row.input, now: now) != nil
        }) {
            return try teCardContent(card, row: row, now: now, language: language, revision: revision, links: links(),
                                     at: previewing ? tape ?? now : now)
        }
        // The public notice has its own member, plan and lifetime. A missing
        // private answer must not take the notice or its sources with it.
        var lines = row.resetNotices(at: now)
        if lines.isEmpty, !previewing, row.spendUnavailable {
            let unavailable = WireCatalogue.sentence("hover.legacyUnavailable", locale: language.rawValue)!
            lines = [.init(id: "te.conclusion", kind: .event, label: "", value: unavailable)]
        }
        guard !lines.isEmpty else { return nil }
        let input = memberSafePreferences.applying(to: row.input)
        let buttons = cardButtons(language, opensSettings: false)
        let content = DockCardContent(subscriptionID: input.id, revision: revision, name: input.duplicateDisplayName,
            rows: lines, links: links(), enterLabel: buttons.enter, dismissLabel: buttons.dismiss)
        try content.validate()
        return content
    }

    func teCardContent(_ card: WireSurfaceCard, row: DockContentRow, now: Date, language: SettingsLanguage,
                       revision: UInt64, links: [DockCardLink], at: Date? = nil) throws -> DockCardContent {
        func words(_ text: RowsText) -> String { language == .english ? text.en : text.zh }
        let id = row.input.id
        let state = DockCardReadingState(rawValue: card.readingState)
        let failureID = state == .errorLastGood || state == .error ? id : nil
        let pinned = memberSafePreferences.applying(to: row.input).selectedWindowID
        let pinnedAge = card.windows.first { $0.windowId == pinned }?.hover?.age
        let basis = state == .stale ? pinnedAge ?? card.basis : card.basis
        let lastOK = words(card.lastOk)
        // Usage without a cap is not a quota, so the engine's card carries no figure for it. The amount is the
        // admitted row's, and it ends at the window's own reset.
        var monthly = state != .loading && state != .error && (at ?? now) < (row.monthlyCreditsUntil ?? .distantFuture)
            ? row.additionalRows.first { $0.id == "monthly-credits" } : nil
        // The engine words an old amount, with the time it was read. It is a line below, never the headline.
        if let shown = monthly, let old = card.oldMonthly {
            monthly = DockCardRow(id: shown.id, kind: shown.kind, label: shown.label, value: words(old.text), hint: shown.hint)
            monthly?.teReadTime = words(old.read)
        }
        var conclusion = words(card.conclusion), reason = words(basis)
        // A "?" line asks the user to act and keeps its place; the amount then stands below it.
        if let monthly, card.oldMonthly == nil, card.windows.isEmpty, !conclusion.hasPrefix("? ") {
            if state == .errorLastGood { reason = conclusion }
            conclusion = monthly.value
        }
        var lines = teCardLines(conclusion: conclusion, reason: reason,
                                step: words(card.guidance), cooldownStep: card.cooldownGuidance.map(words),
                                failureID: failureID, language: language)
        for window in card.windows {
            guard let windowID = window.windowId, let hover = window.hover else { throw DockLogicError.invalidCatalogue }
            let fact = row.input.windows.first { $0.id == windowID }
            let kind: DockCardRow.Kind = fact?.isGeneral == false ? .extraQuota : .quota
            let tone = try cardTone(window, fact: fact, input: row.input, now: now)
            var line = DockCardRow(id: "quota:" + windowID, kind: kind,
                                   label: words(hover.name), value: words(hover.value),
                                   detail: words(hover.detail), remainingFraction: window.remainingFraction,
                                   tone: tone, emphasised: windowID == card.mainWindowId)
            line.timeLeftFraction = window.bar?.needle
            lines.append(line)
        }
        if let reserve = card.hoverReserve {
            lines.append(.init(id: "reserve", kind: .reserve, label: words(reserve.name),
                               value: words(reserve.value), detail: words(reserve.expiry)))
        }
        if let monthly, conclusion != monthly.value { lines.append(monthly) }
        lines += row.resetNotices(at: now)
        // A kept reading of a failed read still has a hatched bar, so its card names the peak too.
        if state != .loading, state != .error, let peak = row.peaks.first(where: {
            !$0.tentative && $0.from <= now && ($0.to.map { now < $0 } ?? true)
        }) {
            lines.append(.init(id: "te.peak", kind: .reserve, label: language == .english ? "Peak" : "高峰",
                               value: TEWidgetCardWords.peakNow(until: peak.to, chinese: language == .chinese)))
        }
        let age = isLegacySnapshot && words(card.headerAge).isEmpty
            ? CommunityObservationAge.cardHeaderText(observedAt: row.originalObservedAt, now: now,
                                                     english: language == .english, connectionOnly: row.input.windows.isEmpty)
            : words(card.headerAge)
        let buttons = cardButtons(language, opensSettings: isLegacySnapshot && cardUsesSettings(id))
        var content = DockCardContent(subscriptionID: id, revision: revision, name: words(card.name),
            plan: words(card.plan), sourceAndAge: age, stateLabel: words(card.stateLabel), rows: lines, links: links,
            enterLabel: buttons.enter, dismissLabel: buttons.dismiss,
            actionLabel: words(card.actionLabel))
        if failureID != nil, !lastOK.isEmpty {
            content.teLastOK = lastOK
        }
        content.teDimmed = card.dimmed
        content.teDimmedHeadline = card.dimmedHeadline || card.dimmed && conclusion == monthly?.value
        content.teWrapBasis = card.wrapBasis
        content.teMainRowID = card.mainWindowId.map { "quota:" + $0 }
        let quota = words(card.legendQuota), time = words(card.legendTime)
        if !quota.isEmpty {
            content.teLegend = .init(quota: quota, time: time.isEmpty ? nil : time)
        }
        try content.validate()
        return content
    }

    private func cardButtons(_ language: SettingsLanguage, opensSettings: Bool) -> (enter: String, dismiss: String) {
        ((opensSettings ? EngineRowsText.contextSettings : EngineRowsText.cockpitAction).value(language),
         EngineRowsText.contextClose.value(language))
    }

    // The same threshold and forecast rules as the ring, applied to the engine's displayed figure.
    private func cardTone(_ window: WireSurfaceWindow, fact: DockQuotaWindowInput?,
                          input: DockInstrumentInput, now: Date) throws -> DockQuotaStatus {
        guard var fact, let fraction = window.remainingFraction else { return .unknown }
        fact.isGeneral = true
        fact.remainingPercent = fraction * 100
        var scoped = input
        scoped.windows = [fact]
        scoped.selectedWindowID = fact.id
        return try DockInstrumentProjection.evaluate(scoped, now: now, redBelow: effectiveRedBelow,
                                                     yellowBelow: effectiveYellowBelow).status
    }
}
