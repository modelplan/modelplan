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

    func teCardLines(conclusion: String, reason: String, step: String, cooldownStep: String?,
                     failureID: String?,
                     language: SettingsLanguage) -> [DockCardRow] {
        var lines = [DockCardRow(id: "te.conclusion", kind: .event, label: "", value: conclusion)]
        let answer = failureID.flatMap { retryAnswer?($0) }
        let instruction = answer?.isCooldown == true ? (cooldownStep ?? step) : step
        if !reason.isEmpty { lines.append(.init(id: "te.basis", kind: .footnote, label: "", value: reason)) }
        if !instruction.isEmpty {
            lines.append(.init(id: reason.isEmpty ? "te.basis" : "te.step", kind: .footnote, label: "", value: instruction))
        }
        if let answer {
            lines.append(.init(id: "te.retryAnswer", kind: .footnote, label: "", value: answer.text.value(language)))
        }
        return lines
    }
}
