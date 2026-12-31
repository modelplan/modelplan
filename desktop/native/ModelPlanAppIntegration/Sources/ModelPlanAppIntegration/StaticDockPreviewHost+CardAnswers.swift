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

    /// The provider's keptLine includes the account age. The glass card uses the cause
    /// itself and the selected window's clock so the reading is dated only once.
    func teFailureLines(_ row: DockContentRow, cause: ReaderCause, kept: String?, lastOK: String?,
                        language: SettingsLanguage) -> (String, String, String) {
        let message = cause.reason.value(language) + (lastOK.map { " · " + $0 } ?? "")
        if cause.kind == .userMustAct || cause.kind == .notApplicable {
            return ("? " + message, "", row.nextStep)
        }
        if let kept { return (kept, message, row.nextStep) }
        return (message, "", row.nextStep)
    }

    func teCardLines(conclusion: String, reason: String, step: String, failureID: String?,
                     language: SettingsLanguage) -> [DockCardRow] {
        var lines = [DockCardRow(id: "te.conclusion", kind: .event, label: "", value: conclusion)]
        let answer = failureID.flatMap { retryAnswerRow(for: $0, rowID: "te.retryAnswer", language: language) }
        if !reason.isEmpty { lines.append(.init(id: "te.basis", kind: .footnote, label: "", value: reason)) }
        // A cooldown answer gives the actual retry time. Keep the instruction, but don't
        // repeat the generic promise from the engine's step above it.
        var instruction = step
        if let answer, answer.value.contains(language == .english ? "retry on its own" : "自动重试") {
            let promise = language == .english ? "retries on its own" : "自动重试"
            if step.contains(promise) {
                let clauses = step.split { $0 == ";" || $0 == "；" || $0 == "，" }
                instruction = clauses.filter { !$0.contains(promise) }.map { $0.trimmingCharacters(in: .whitespaces) }
                    .joined(separator: language == .english ? "; " : "；")
                if language == .english, let first = instruction.first {
                    instruction = first.uppercased() + String(instruction.dropFirst())
                }
            }
        }
        if !instruction.isEmpty {
            lines.append(.init(id: reason.isEmpty ? "te.basis" : "te.step", kind: .footnote, label: "", value: instruction))
        }
        if let answer { lines.append(answer) }
        return lines
    }
}
