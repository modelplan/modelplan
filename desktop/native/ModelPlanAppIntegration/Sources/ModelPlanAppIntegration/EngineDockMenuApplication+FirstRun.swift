// SPDX-License-Identifier: MIT

extension EngineDockMenuApplication {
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
