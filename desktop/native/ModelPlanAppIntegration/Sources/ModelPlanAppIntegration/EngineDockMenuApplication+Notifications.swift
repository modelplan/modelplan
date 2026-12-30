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

    func applyNotificationConsent(_ request: SettingsHostRequest, current: SettingsSnapshot) {
        let effect = notificationConsumer.committedConsent(request, snapshot: current)
        if case .requestAuthorization(let token) = effect, let service = notificationAuthorizationService {
            notificationObservation += 1
            Task { [weak self] in
                let observed = await service.requestAuthorization()
                guard let self, !self.terminating else { return }
                self.notificationConsumer.receivedAuthorization(observed, request: token)
                self.notificationObservation += 1
                var context = self.settings.editor.context
                context.notificationAuthorization = self.notificationConsumer.policy.authorization
                self.settings.update(context: context)
            }
        }
    }
}
