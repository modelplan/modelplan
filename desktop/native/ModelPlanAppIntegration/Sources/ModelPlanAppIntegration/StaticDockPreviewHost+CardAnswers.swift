// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanSettings
import ModelPlanWire

extension StaticDockPreviewHost {
    static func catalogueKey(for subscriptions: [SettingsSubscription]) -> String {
        subscriptions.map {
            "\($0.id)|\($0.name.english)|\($0.source)|\($0.isUnstable)|\($0.causeCode ?? "")|\($0.lastCauseCode ?? "")|\($0.cause?.reason.english ?? "")"
        }.joined(separator: "\n")
    }

    /// The open card takes the latest words without waiting for a ring redraw.
    func refreshOpenCard() {
        guard !retired, !card.isHidden, let id = cardID, id != Self.emptyCardID else { return }
        // A card the pointer did not open is not in the controller's hands, and one that is closing stays closed.
        if let controller = interactionController, controller.isActive, controller.presentation?.card.subscriptionID == id {
            controller.refresh()
        } else if cardDrawerClose == nil {
            showCard(id)
        }
    }

    private func retryAnswerRow(for id: String, rowID: String, language: SettingsLanguage) -> DockCardRow? {
        guard let answer = retryAnswer?(id) else { return nil }
        return .init(id: rowID, kind: .footnote, label: "", value: answer.value(language))
    }

    func cardCauseRows(_ row: DockContentRow, id: String, unreadable: Bool, kept: Bool, language: SettingsLanguage) -> [DockCardRow] {
        var lines: [DockCardRow] = []
        if unreadable {
            // DOCK-3.8-53: one cause sentence and the one step to fix it.
            if !row.reason.isEmpty { lines.append(.init(id: "cause", kind: .event, label: "", value: row.reason)) }
            if !row.nextStep.isEmpty { lines.append(.init(id: "cause-step", kind: .footnote, label: "", value: row.nextStep)) }
        } else if kept, !row.reason.isEmpty {
            // V1-FINAL §12: a kept reading says quietly why it is not new.
            lines.append(.init(id: "kept-cause", kind: .footnote, label: "", value: row.reason))
        }
        if unreadable || kept, let answer = retryAnswerRow(for: id, rowID: "retry-answer", language: language) {
            lines.append(answer)
        }
        return lines
    }

    // D41: keep the Keychain action even when an unreadable card has no retry.
    func cardActionLabel(_ row: DockContentRow, failed: Bool, language: SettingsLanguage) -> String {
        let readAgain = WidgetCardText.readAgain.value(language)
        if failed && row.actionLabel.isEmpty && row.allowsRetry { return readAgain }
        if !failed && row.actionLabel == readAgain { return "" }
        return row.actionLabel
    }

    func teFailureLines(_ row: DockContentRow, observed: Date?, now: Date, language: SettingsLanguage) -> (String, String) {
        let english = language == .english
        if let observed, let cause = row.failureCause, cause.kind == .userMustAct || cause.kind == .notApplicable {
            let clock = TEWidgetTime.lastRead(observed, now: now, chinese: !english)
            let conclusion = "? " + cause.reason.value(language) + (english ? " · last ok " : " · 上次成功 ") + clock
            return (conclusion, row.nextStep)
        }
        let conclusion = TEWidgetTime.cannotRead(lastReadAt: observed, now: now, chinese: !english)
        let reason = [row.reason, row.nextStep].filter { !$0.isEmpty }.joined(separator: " · ")
        return (conclusion, reason)
    }

    func teCardLines(conclusion: String, reason: String, failureID: String?, language: SettingsLanguage) -> [DockCardRow] {
        var lines = [DockCardRow(id: "te.conclusion", kind: .event, label: "", value: conclusion)]
        if !reason.isEmpty { lines.append(.init(id: "te.basis", kind: .footnote, label: "", value: reason)) }
        if let failureID, let answer = retryAnswerRow(for: failureID, rowID: "te.retryAnswer", language: language) {
            lines.append(answer)
        }
        return lines
    }
}
