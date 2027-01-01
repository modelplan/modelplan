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

    func teCardLines(conclusion: String, reason: String, step: String, failureID: String?,
                     language: SettingsLanguage) -> [DockCardRow] {
        var lines = [DockCardRow(id: "te.conclusion", kind: .event, label: "", value: conclusion)]
        let answer = failureID.flatMap { retryAnswerRow(for: $0, rowID: "te.retryAnswer", language: language) }
        if !reason.isEmpty { lines.append(.init(id: "te.basis", kind: .footnote, label: "", value: reason)) }
        if !step.isEmpty {
            lines.append(.init(id: reason.isEmpty ? "te.basis" : "te.step", kind: .footnote, label: "", value: step))
        }
        if let answer { lines.append(answer) }
        return lines
    }
}
