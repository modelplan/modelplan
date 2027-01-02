// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanSettings

extension EngineDockMenuApplication {
    var statusHelpButtonFocused: Bool {
        guard let button = status?.button else { return false }
        return button.window?.firstResponder === button
    }
    func statusHelpDidDismiss(_ requestID: UUID) {
        guard statusHelpRequestID == requestID else { return }
        statusHelpRequestID = nil
        guard !terminating, !lifecyclePaused, let item = status, item.isVisible,
              let button = item.button, let window = button.window, window.isVisible,
              !button.isHiddenOrHasHiddenAncestor else { return }
        _ = window.makeFirstResponder(button)
        button.setAccessibilityFocused(true)
    }

    func showMenuHelp(fromStatusMenu: Bool) {
        if usesTEMenuBar {
            showTEHelp(fromStatusMenu: fromStatusMenu)
        } else {
            showHelp(fromStatusMenu: fromStatusMenu)
        }
    }

    func showTEHelp(fromStatusMenu: Bool = true) {
        guard teStatusInputOwner == nil else { return }
        let display = fromStatusMenu ? teStatusDisplay : teDisplay(at: widgetActedPoint())
        teHelpPending = true
        teEntry.handle(.menuOpenDeck, display: display)
        presentPendingTEHelp()
    }

    func presentPendingTEHelp() {
        guard teHelpPending, teHelpPageReady?() == true, console?.isShowing == true,
              let page = currentCockpitPage?() else { return }
        teHelpPending = false
        page.showHelpMap()
    }

    private func showHelp(fromStatusMenu: Bool) {
        guard !terminating, !lifecyclePaused else { return }
        spotlight.finish(.cancelled)
        helpRevealTask?.cancel(); helpRevealTask = nil
        let requestID = fromStatusMenu ? UUID() : nil
        statusHelpRequestID = requestID
        if requestHelpMap?() == true { helpMapUnavailable = false; renderMenu(); return }
        // G3-12: the map is drawn over the visible widget. When the widget is hidden or
        // collapsed and presentation is allowed, show it as Show Quota Gauges does, then retry.
        guard composition.dock.canPresentForHelp, settings.editor.snapshot != nil else {
            helpMapUnavailable = true; statusHelpRequestID = nil; renderMenu(); return
        }
        helpMapUnavailable = false; renderMenu()
        helpRevealTask = Task { @MainActor [weak self] in
            guard let self else { return }
            var presented = false
            if await self.showDockForHelp() {
                let deadline = ContinuousClock.now + .seconds(2)
                repeat {
                    if self.requestHelpMap?() == true { presented = true; break }
                    try? await Task.sleep(for: .milliseconds(50))
                } while ContinuousClock.now < deadline && !Task.isCancelled && !self.terminating
            }
            guard !Task.isCancelled, !self.terminating else { return }
            self.helpRevealTask = nil
            if !presented, self.statusHelpRequestID == requestID { self.statusHelpRequestID = nil }
            self.helpMapUnavailable = !presented
            self.renderMenu()
        }
    }
    /// Makes the widget visible for a Help request: saves Show when it was hidden, then
    /// reveals it from the strip. Returns false when Show cannot be saved.
    private func showDockForHelp(highlight: Bool = true) async -> Bool {
        if settings.editor.snapshot?.preferences.showDock != true {
            guard ShowQuotaWidgetRequest.availability(paused: terminating, loaded: settings.editor.snapshot != nil,
                    saving: settings.editor.isSaving || showRequestInFlight) == .ready else { return false }
            showRequestInFlight = true
            let outcome = await ShowQuotaWidgetRequest.perform(editor: settings.editor)
            showRequestInFlight = false
            guard !terminating, outcome == .ready, settings.editor.snapshot?.preferences.showDock == true else { return false }
        }
        composition.dock.revealForUser(highlight: highlight)
        return true
    }
    /// The status menu's Find line, which runs whenever the Quota Bar is switched on, paused readings too.
    func addingStatusFind(to actions: [SurfaceMenu.Key: () -> Void], offered: Bool) -> [SurfaceMenu.Key: () -> Void] {
        guard offered else { return actions }
        var actions = actions
        actions[.findQuotaBar] = { [weak self] in
            guard let self, self.teStatusInputOwner == nil else { return }
            self.findQuotaWidget()
        }
        return actions
    }
    /// D56 Find Quota Gauges, from the status menu, the shortcut or the end of first run. The
    /// widget is turned on if it is off (as Help does), slides out if collapsed, and the rest of its
    /// display dims. Afterwards the normal auto-collapse rules apply again. It runs while readings are
    /// paused too (#4671): a bar that the pause took off screen comes back, stating the pause.
    func findQuotaWidget() {
        // Before the first run is done there is no bar to find, paused or not.
        guard !terminating, !setupActive, !onboardingUnresolved, lifecyclePaused || composition.dock.canPresentForHelp,
              settings.editor.snapshot != nil else { return }
        spotlight.run(reduceMotion: { [weak self] in
            // The effective setting already folds in the system's Reduce Motion.
            self?.composition.latestSettings?.effective.reduceMotion ?? true
        }, prepare: { [weak self] in
            guard let self, !self.terminating else { return false }
            if self.lifecyclePaused, !self.composition.dock.canPresentForHelp { self.allowDockPresentation(forFind: true) }
            return await self.showDockForHelp(highlight: false)
        }, target: { [weak self] in
            guard let self, !self.terminating else { return nil }
            return self.composition.dock.spotlightTarget
        }, silhouette: { [weak self] target in
            self?.composition.dock.spotlightSilhouette(for: target)
        })
    }
}
