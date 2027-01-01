// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings

/// Notification authorization: read again when the app becomes active, asked for when consent changes.
extension EngineDockMenuApplication {
    @objc public func applicationDidBecomeActive(_ notification: Notification) {
        guard !terminating, let service = notificationAuthorizationService else { return }
        notificationObservation += 1
        let revision = notificationObservation
        Task { [weak self] in
            let observed = await service.authorization()
            guard let self, !self.terminating, self.notificationObservation == revision,
                  observed != self.notificationConsumer.policy.authorization else { return }
            self.notificationConsumer.observeAuthorization(observed)
            var context = self.settings.editor.context
            context.notificationAuthorization = observed
            self.settings.update(context: context)
        }
    }
}
