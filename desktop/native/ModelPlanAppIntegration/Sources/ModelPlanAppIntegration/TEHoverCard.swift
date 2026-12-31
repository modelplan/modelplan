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
                       revision: UInt64, links: () -> [DockCardLink]) throws -> DockCardContent? {
        // An engine-backed tile has no hover content until its own answer arrives.
        guard let row else { return nil }
        let preview = previewing ? row.previewCard : nil
        guard let card = preview ?? row.surfaceCard else { return nil }
        // A late timer must never redraw a finished line past its own window's proof.
        guard card.windows.allSatisfy({ window in
            guard let fact = row.input.windows.first(where: { $0.id == window.windowId }) else { return false }
            return DockInstrumentProjection.admittedRemaining(fact, in: row.input, now: now) != nil
        }) else { return nil }
        return try teCardContent(card, row: row, now: now, language: language, revision: revision, links: links())
    }

    func teCardContent(_ card: WireSurfaceCard, row: DockContentRow, now: Date, language: SettingsLanguage,
                       revision: UInt64, links: [DockCardLink]) throws -> DockCardContent {
        func words(_ text: RowsText) -> String { language == .english ? text.en : text.zh }
        let id = row.input.id
        let state = DockCardReadingState(rawValue: card.readingState)
        let failureID = state == .errorLastGood || state == .error ? id : nil
        let pinned = memberSafePreferences.applying(to: row.input).selectedWindowID
        let pinnedAge = card.windows.first { $0.windowId == pinned }?.hover?.age
        let basis = state == .stale ? pinnedAge ?? card.basis : card.basis
        var conclusion = words(card.conclusion), reason = words(basis), lastOK = words(card.lastOk)
        // #3820: a failed read with no quota keeps no observation, so the engine has no date; this Mac kept it.
        if failureID != nil, lastOK.isEmpty, card.windows.isEmpty,
           let read = row.cardFailure?.lastSuccessfulReadAt, read <= now {
            lastOK = (language == .english ? "last ok " : "上次成功 ")
                + TEWidgetTime.lastRead(read, now: now, chinese: language == .chinese)
            if reason.isEmpty { conclusion += " · " + lastOK } else { reason += " · " + lastOK }
        }
        var lines = teCardLines(conclusion: conclusion, reason: reason,
                                step: failureID == nil ? "" : words(card.guidance),
                                failureID: failureID, language: language)
        for window in card.windows {
            guard let windowID = window.windowId, let hover = window.hover else { continue }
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
        lines += row.additionalRows.filter { $0.kind == .notice && $0.id.hasPrefix("reset-event:") }
        // A kept reading of a failed read still has a hatched bar, so its card names the peak too.
        if state != .loading, state != .error, let peak = row.peaks.first(where: {
            !$0.tentative && $0.from <= now && ($0.to.map { now < $0 } ?? true)
        }) {
            lines.append(.init(id: "te.peak", kind: .reserve, label: language == .english ? "Peak" : "高峰",
                               value: TEWidgetCardWords.peakNow(until: peak.to, chinese: language == .chinese)))
        }
        var content = DockCardContent(subscriptionID: id, revision: revision, name: words(card.name),
            plan: words(card.plan), sourceAndAge: words(card.headerAge), stateLabel: words(card.stateLabel), rows: lines, links: links,
            enterLabel: EngineRowsText.cockpitAction.value(language), dismissLabel: EngineRowsText.contextClose.value(language),
            actionLabel: words(card.actionLabel))
        if failureID != nil, !lastOK.isEmpty {
            content.teLastOK = lastOK
        }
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
