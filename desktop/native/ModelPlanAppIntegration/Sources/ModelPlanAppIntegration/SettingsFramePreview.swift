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
    private var closeObserver: NSObjectProtocol?
    /// The preferences this window was built from. Language and finish are fixed at build time, so the host rebuilds a
    /// preview whose inputs no longer match the saved preferences and the system appearance.
    private let inputs: Inputs
    struct Inputs: Equatable { let dark: Bool, english: Bool }

    static func inputs(for editor: SettingsEditor) -> Inputs {
        let preferences = editor.snapshot?.preferences ?? SettingsPreferences()
        let dark = preferences.te.appearance == .night || (preferences.te.appearance == .system && editor.environment.darkAppearance)
        return Inputs(dark: dark, english: preferences.language == .english)
    }

    func isCurrent(for editor: SettingsEditor) -> Bool { inputs == Self.inputs(for: editor) }

    init(editor: SettingsEditor, presence: PulseDockPresence) throws {
        guard let url = TEWindowLayoutResource.url,
              let surface = try TELayout.decode(Data(contentsOf: url)).surfaces.first(where: { $0.id == "settings" }) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let inputs = Self.inputs(for: editor)
        self.inputs = inputs
        let dark = inputs.dark, english = inputs.english
        let sections = ["section-general": "general", "section-appearance": "appearance", "section-widget": "dock",
                        "section-notify": "notifications", "section-subs": "subscriptions", "section-models": "models",
                        "section-privacy": "privacy", "section-diag": "diagnostics", "section-about": "about"]
        let names = sections.compactMapValues { id -> String? in
            guard let title = SettingsStructure.te.panes.first(where: { $0.id == id })?.title else { return nil }
            return english ? title.english : title.chinese
        }
        let frame = try TEWindowFrame(surface: surface, finish: dark ? .black : .silver, navigationTitles: names)
        window = frame.makeWindow(title: english ? "Settings" : "设置", above: CockpitWindowController.widgetLevel)
        let titleHeight = surface.parts.first { $0.id == "titlebar" }?.rect.h ?? 0
        frame.setBodyHeight(475 - titleHeight, reduceMotion: true)
        window.center()
        self.presence = presence
        closeObserver = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification,
                                                               object: window, queue: .main) { [weak self, weak window] _ in
            MainActor.assumeIsolated { self?.presence.apply(closing: window) }
        }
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
