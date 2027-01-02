// SPDX-License-Identifier: MIT
import ModelPlanDock
import ModelPlanSettings

extension EngineDockMenuApplication {
    /// G3-28: the same stored setting as Settings' auto-collapse switch, through the same bounded
    /// path as Show, so a hint-ledger write cannot drop the choice. A failure shows in the status menu.
    func setAutoCollapse(_ on: Bool, commit: (@MainActor (SettingsEditor) async throws -> SettingsSnapshot)? = nil) async {
        let outcome = await ShowQuotaWidgetRequest.setAutoCollapse(on, editor: settings.editor, commit: commit)
        guard !terminating else { return }
        autoCollapseFailed = outcome != .ready
        renderMenu()
    }
    /// The status menu's checkable Show Quota Gauges item (G3-18): unchecking turns the widget
    /// off, checking turns it on and reveals it. The app keeps running either way.
    func setDockShown(_ shown: Bool, commit: (@MainActor (SettingsEditor) async throws -> SettingsSnapshot)? = nil) async {
        guard ShowQuotaWidgetRequest.availability(paused: terminating,
                loaded: settings.editor.snapshot != nil, saving: settings.editor.isSaving || showRequestInFlight) == .ready else { return }
        showRequestInFlight = true; showFeedback = nil; hideFeedback = nil; renderMenu()
        let outcome = await ShowQuotaWidgetRequest.setVisible(shown, editor: settings.editor, commit: commit)
        showRequestInFlight = false
        guard !terminating else { return }
        let currentOutcome: ShowQuotaWidgetOutcome = outcome == .ready && settings.editor.snapshot?.preferences.showDock != shown ? .changed : outcome
        // A Hide that did not take effect leaves the widget on screen, so it is reported too.
        if shown { showFeedback = currentOutcome == .ready ? nil : currentOutcome }
        else { hideFeedback = currentOutcome == .ready ? nil : currentOutcome }
        if currentOutcome == .ready && shown { composition.dock.revealForUser() }
        renderMenu()
    }
    /// The widget menu's size choice uses the same stored setting as Settings.
    func setWidgetSize(_ size: SettingsSize) async {
        guard !terminating, !lifecyclePaused else { return }
        await commitBounded(size)
    }
    private func commitBounded(_ size: SettingsSize) async {
        for _ in 0..<ShowQuotaWidgetRequest.attemptLimit {
            guard !terminating, settings.editor.snapshot != nil else { return }
            do { _ = try await settings.editor.commit(SettingsB20Edit.size(size)); return }
            catch { await settings.editor.reload() }
        }
    }
}
