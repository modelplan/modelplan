// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock

extension StaticDockPreviewHost {
    func teStrip(view: DockInstrumentView, alerts: Bool, dark: Bool, edge: DockEdge) -> DockTEStrip {
        DockTEStrip(dark: dark, edge: edge, marks: alerts ? view.teStripMarks() : [],
                    unread: alerts ? teUnreadCount : 0, cells: alerts ? view.teStripCells() : [:])
    }
}

extension DockSliverView {
    /// A visible panel can hold either the expanded widget or the strip.
    func widgetShown(visible: Bool, expanded: Bool, panel: NSPanel?) -> Bool {
        let onScreen = visible && panel?.occlusionState.contains(.visible) == true
        if !onScreen || expanded { clearStripRefills() }
        return onScreen && expanded
    }

    func refillTarget(_ panel: NSPanel?, _ state: DockSurfaceState?) -> DockSliverView? {
        guard state == .sliver, let panel, panel.contentView === self, panel.isVisible,
              panel.occlusionState.contains(.visible) else { return nil }
        return self
    }
}
