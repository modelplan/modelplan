// SPDX-License-Identifier: MIT

extension EngineDockMenuApplication {
    /// The keys of the first-run page that act on the app: "Try again" after a failed start, and "Open Deck" at its end.
    func connectFirstRunKeys() {
        settingsHost.onFirstRunRetry = { [weak self] in self?.lifecycleCoordinator?.retryPending() }
        settingsHost.onFirstRunOpenDeck = { [weak self] in self?.openDeckEntry() }
    }

    /// The shown mark is saved while the page is still open. Closing it gives a pending reading another chance.
    func firstRunPresentationChanged() {
        releasePrewarmOnce()
        renderMenu()
        revealPendingWidgetIfReadable()
    }

    /// D56: show the widget once, after the first reading and any visible setup page.
    func revealPendingWidgetIfReadable() {
        guard pendingFirstWidget, !terminating, !lifecyclePaused, hasReadings else { return }
        guard !setupActive, firstRunFlow?.awaitingSetupClose != true else { return }
        revealFirstWidget()
    }
}
