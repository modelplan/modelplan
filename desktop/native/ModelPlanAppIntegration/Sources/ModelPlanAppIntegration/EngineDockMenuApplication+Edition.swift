// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

/// #4054: the Community build ships no Deck. What a click that asks for it does instead.
extension EngineDockMenuApplication {
    var editionHasDeck: Bool { edition == .official }

    /// Without a Deck there is no account page to select, so a notice that asks for one waits for no reading, only for
    /// the launch to know whether the first run is due.
    func noticeNeedsNoReading(_ form: WireDesktopNoticeForm) -> Bool {
        form == .deck && !editionHasDeck && !onboardingUnresolved
    }

    /// The entry router's performers, with the target that stands in for the Deck: Settings at Subscriptions.
    func editionPerformers() -> TEEntryCoordinator.Performers {
        var performers = placePerformers()
        performers.openSubscriptionSettings = { [weak self] in
            guard let host = self?.settingsHost else { return }
            Task { await host.present(paneID: "subscriptions", origin: .userInitiated) }
        }
        return performers
    }
}
