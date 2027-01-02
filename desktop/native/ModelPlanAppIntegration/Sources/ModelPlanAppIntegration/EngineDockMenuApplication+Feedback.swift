// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanSettings

extension EngineDockMenuApplication {
    func openFeedback(afterUnexpectedQuit: Bool = false, from window: NSWindow? = nil) {
        let language = settings.editor.snapshot?.preferences.language ?? .english
        let draft = SettingsFeedbackIssue.draft(about: settings.editor.context.about, language: language, afterUnexpectedQuit: afterUnexpectedQuit)
        confirmFeedback(SettingsFeedbackIssue.confirmation(draft, language: language), window) { [weak self] confirmed in
            if confirmed { self?.openPublicURL(draft.url) }
        }
    }

    /// One launch's check; separate from the real-launch guard so tests drive it with a synthetic marker.
    func runCrashFeedbackCheck(marker: UncleanQuitMarker, bootTime: Date?, delay: Duration) async {
        guard marker.beginRun(bootTime: bootTime) else { return }
        DiagnosticsLog.shared.notice("lifecycle", "previous run ended unexpectedly")
        try? await Task.sleep(for: delay)
        guard !terminating else { return }
        let language = settings.editor.snapshot?.preferences.language ?? .english
        switch await crashPrompt(language) {
        case _ where terminating: break // the app began to quit while the question was open
        case .send: openFeedback(afterUnexpectedQuit: true)
        case .exportDiagnostics: exportDiagnostics?(language, settings.editor.context.about, nil)
        case .dismiss: break
        }
    }
}
