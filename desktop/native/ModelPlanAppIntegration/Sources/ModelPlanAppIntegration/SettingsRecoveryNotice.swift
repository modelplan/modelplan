// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings

/// SWIFT-03: the one visible notice for a launch that could not read the settings document. Either the original was
/// moved aside and defaults were restored and saved, or (when it could not be moved) this launch uses defaults
/// read-only and leaves the original untouched. Shown once per launch; never blocks the launch.
@MainActor public enum SettingsRecoveryNotice {
    public struct Message: Equatable, Sendable {
        public let title: String, body: String, ok: String
        /// The file "Show in Finder" selects: the backup, or the untouched original; nil hides the button.
        public let reveal: URL?
        public let revealTitle: String
    }

    public static func message(_ recovery: FoundationPreferenceRecovery, original: URL, language: SettingsLanguage) -> Message {
        let chinese = language == .chinese
        let ok = chinese ? "好" : "OK", reveal = chinese ? "在访达中显示" : "Show in Finder"
        if let backup = recovery.backup {
            let name = backup.lastPathComponent, folder = backup.deletingLastPathComponent().path
            return .init(title: chinese ? "设置已恢复为默认" : "Settings were reset to defaults",
                         body: chinese ? "ModelPlan 读不出保存的设置文件，已改用默认设置并保存。原文件已保留为“\(name)”，在 \(folder) 文件夹里。"
                            : "ModelPlan could not read its saved settings file, so it is using the defaults and has saved them. The original file is kept as “\(name)” in the folder \(folder).",
                         ok: ok, reveal: backup, revealTitle: reveal)
        }
        return .init(title: chinese ? "设置暂时无法保存" : "Settings can’t be saved right now",
                     body: chinese ? "ModelPlan 读不出设置文件，这次使用默认设置，改动不会保存。原文件没有改动：\(original.path)。"
                        : "ModelPlan could not read its settings file. It is using the defaults for now, and changes won’t be saved. The original file is unchanged: \(original.path).",
                     ok: ok, reveal: original, revealTitle: reveal)
    }

    /// The live presenter: an informational alert after the current launch step, so neither the launch nor the app's work is held by it.
    public static func present(_ message: Message) {
        Task { @MainActor in
            let alert = NSAlert()
            alert.messageText = message.title
            alert.informativeText = message.body
            alert.alertStyle = .informational
            alert.addButton(withTitle: message.ok)
            if message.reveal != nil { alert.addButton(withTitle: message.revealTitle) }
            if await AppDialog.response(to: alert, for: nil) == .alertSecondButtonReturn, let url = message.reveal {
                NSWorkspace.shared.activateFileViewerSelecting([url])
            }
        }
    }
}
