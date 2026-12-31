// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock

extension EngineDockMenuApplication {
    public func application(_ application: NSApplication, open urls: [URL]) {
        guard SystemWidgetStore.enabled, !terminating, let url = urls.last(where: { SystemWidgetLink.isValid($0) }) else { return }
        pendingSystemWidgetURL = url
        revealSystemWidgetIfReady()
    }

    /// Launch Services can deliver a click before the engine has supplied any rows.
    /// Only the current visible projection can provide a Deck member ID.
    func revealSystemWidgetIfReady() {
        guard let url = pendingSystemWidgetURL, usesTEMenuBar, cockpitEntryEnabled,
              lifecycleCoordinator != nil, settingsAvailable, !lifecyclePaused, !setupActive,
              composition.teSurfaces.systemWidgetReady else { return }
        pendingSystemWidgetURL = nil
        let rows = composition.teSurfaces.systemWidgetRows
        guard let index = SystemWidgetLink.index(for: url, rows: rows.map({ $0.row })) else { return }
        let id = rows[index].memberID
        guard isVisibleForRefresh(id) else { return }
        teEntry.handle(.systemWidgetMember(id), display: teDisplay(at: NSEvent.mouseLocation))
    }
}
