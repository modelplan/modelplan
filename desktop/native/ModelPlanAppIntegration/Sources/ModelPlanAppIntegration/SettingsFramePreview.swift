// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanShell
import ModelPlanTEShell
import ModelPlanTEWindowLayout

/// P2-39 previews the chassis. Existing pane links still route through SettingsWindowHost.
@MainActor final class SettingsFramePreview {
    private let window: NSWindow
    private let presence: PulseDockPresence
    private let frame: TEWindowFrame
    private let editor: SettingsEditor
    private let titleHeight: CGFloat
    private var section: TESettingsSection?
    private var closeObserver: NSObjectProtocol?

    init(editor: SettingsEditor, presence: PulseDockPresence) throws {
        guard let url = TEWindowLayoutResource.url,
              let surface = try TELayout.decode(Data(contentsOf: url)).surfaces.first(where: { $0.id == "settings" }) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let preferences = editor.snapshot?.preferences ?? SettingsPreferences()
        let dark = preferences.te.appearance == .night || (preferences.te.appearance == .system && editor.environment.darkAppearance)
        let english = preferences.language == .english
        let sections = ["section-general": "general", "section-appearance": "appearance", "section-widget": "dock",
                        "section-notify": "notifications", "section-subs": "subscriptions", "section-models": "models",
                        "section-privacy": "privacy", "section-diag": "diagnostics", "section-about": "about"]
        let names = sections.compactMapValues { id -> String? in
            guard let title = SettingsStructure.te.panes.first(where: { $0.id == id })?.title else { return nil }
            return english ? title.english : title.chinese
        }
        let frame = try TEWindowFrame(surface: surface, finish: dark ? .black : .silver, navigationTitles: names)
        window = frame.makeWindow(title: english ? "Settings" : "设置", above: CockpitWindowController.widgetLevel)
        titleHeight = surface.parts.first { $0.id == "titlebar" }?.rect.h ?? 0
        self.frame = frame
        self.editor = editor
        frame.setBodyHeight(475 - titleHeight, reduceMotion: true)
        window.center()
        self.presence = presence
        frame.onSelectSection = { [weak self] id in self?.select(id) }
        select("section-general")
        closeObserver = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification,
                                                               object: window, queue: .main) { [weak self, weak window] _ in
            MainActor.assumeIsolated { self?.presence.apply(closing: window) }
        }
    }

    /// P2-40 builds the pages one by one; a section without a page yet stays empty.
    private func select(_ id: String) {
        section = nil
        for view in frame.bodyView.subviews { view.removeFromSuperview() }
        guard id == "section-general" else { return }
        let general = TEGeneralSection(editor: editor, finish: frame.finish,
                                       openSystemSettings: { [weak self] pane in try? self?.editor.request(.openSystemSettings(pane)) })
        let page = general.page
        page.frame = frame.bodyView.bounds
        page.autoresizingMask = [.width, .height]
        frame.bodyView.addSubview(page)
        page.onContentHeightChange = { [weak self] height in
            guard let self else { return }
            self.frame.setBodyHeight(max(height, 475 - self.titleHeight), reduceMotion: self.editor.environment.reduceMotion)
        }
        page.linkKeyViews(after: frame.navigationKeys.last, before: frame.navigationKeys.first)
        section = general
    }

    deinit {
        if let closeObserver { NotificationCenter.default.removeObserver(closeObserver) }
    }

    func show() {
        window.orderFront(nil)
        presence.track(window)
        presence.apply()
        window.makeKeyAndOrderFront(nil)
    }

    func hide() {
        guard window.isVisible || window.isMiniaturized else { return }
        window.orderOut(nil)
        presence.apply(closing: window)
    }
}
