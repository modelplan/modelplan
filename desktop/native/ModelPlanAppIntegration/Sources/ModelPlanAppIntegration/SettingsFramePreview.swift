// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanShell
import ModelPlanTEShell
import ModelPlanTEWindowLayout

/// The native Settings window. Existing pane links route through SettingsWindowHost.
@MainActor final class SettingsFramePreview {
    private let window: NSWindow
    /// The calling window of what its pages start.
    var hostWindow: NSWindow { window }
    private let presence: PulseDockPresence
    private var frame: TEWindowFrame
    private let surface: TELayout.Surface
    private let editor: SettingsEditor
    private let titleHeight: CGFloat
    private let consentEntry: ScopeConsentEntry?
    /// macOS changed its appearance or accessibility display options: the host reads the environment again, so a
    /// window that follows the system changes finish while it is open.
    var onSystemChange: (() -> Void)?
    var onDeckLightChange: (() -> Void)?
    private var appearanceObservation: NSKeyValueObservation?
    private var displayObserver: NSObjectProtocol?
    /// Kept for the window's life: the consent view's rows hold this pane's alias fields.
    private var subscriptionsPane: SettingsSubscriptionsPane?
    var management: TEManagedSubscriptions?
    var checkForUpdates: (() -> Void)?
    var aboutReader = TEAboutSection.liveReader
    private var selectedPage: String?
    private var cockpitPlugins: CockpitPluginSettingsModel?
    /// The hosted views' faces, one per finish.
    private var hostedLook: TEHostedLook?
    /// A "plugins" link is waiting for its rows to be where the user sees them; the page's height can still change.
    private var revealsPlugins = false
    private var scrollObserver: NSObjectProtocol?
    private(set) var section: TESettingsSection?
    private let measureCache: @Sendable () -> Int64?
    private var restoreObserver: NSObjectProtocol?
    private var closeObserver: NSObjectProtocol?
    private var editorObserver: UUID?
    /// Why the last change was not saved; it outlives the page and the chassis it happened on.
    private let status = TESettingsStatus()
    private var english: Bool
    /// The Diagnostics page came on screen; the host asks for its session counts again.
    var onDiagnosticsShown: (() -> Void)?

    private static let sections = ["section-general": "general", "section-appearance": "appearance", "section-widget": "dock",
                                   "section-notify": "notifications", "section-subs": "subscriptions",
                                   "section-privacy": "privacy", "section-diag": "diagnostics", "section-about": "about"]

    /// The section a pane link lands on. Plugins had a pane of its own in the former window; its rows are on
    /// Subscriptions here.
    static func section(for paneID: String) -> String? {
        switch paneID {
        case "plugins", "order": return "section-subs"
        case "models": return "section-appearance"
        case "updates", "update", "updateStatus", "updateChannel", "updateChannelSummary": return "section-general"
        case "exportDiagnostics", "exportDiagnosticsAbout", "feedback": return "section-diag"
        default: return sections.first(where: { $0.value == paneID })?.key
        }
    }

    /// The silver or black finish follows the saved appearance, and the system appearance when that is "follow system".
    private static func finish(_ editor: SettingsEditor) -> TEWindowFrame.Finish {
        let preferences = editor.snapshot?.preferences ?? SettingsPreferences()
        let dark = preferences.te.appearance == .night || (preferences.te.appearance == .system && editor.environment.darkAppearance)
        return dark ? .black : .silver
    }

    /// The saved Reduce Motion choice, which follows the system only when it says so.
    static func reducesMotion(_ editor: SettingsEditor) -> Bool {
        editor.effective?.reduceMotion ?? editor.environment.reduceMotion
    }

    private static func names(english: Bool) -> [String: String] {
        sections.compactMapValues { id -> String? in
            guard let title = SettingsStructure.te.panes.first(where: { $0.id == id })?.title else { return nil }
            return english ? title.english : title.chinese
        }
    }

    func isCurrent(for editor: SettingsEditor) -> Bool {
        let english = (editor.snapshot?.preferences ?? SettingsPreferences()).language == .english
        return Self.finish(editor) == frame.finish && english == self.english
    }

    /// Where the window is now; a rebuilt preview takes over this place.
    var windowFrame: CGRect { window.frame }
    var selectedSection: String? { frame.selectedSection }

    init(editor: SettingsEditor, presence: PulseDockPresence, consentEntry: ScopeConsentEntry? = nil,
         cockpitPlugins: CockpitPluginSettingsModel? = nil,
         replacing previousFrame: CGRect? = nil, restoring previousSection: String? = nil,
         windowForChecks: NSWindow? = nil,
         measureCache: @escaping @Sendable () -> Int64? = { EngineAppCache.currentAppSize() }) throws {
        guard let url = TEWindowLayoutResource.url,
              let surface = try TELayout.decode(Data(contentsOf: url)).surfaces.first(where: { $0.id == "settings" }) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let english = (editor.snapshot?.preferences ?? SettingsPreferences()).language == .english
        let frame = TEWindowFrame(surface: surface, finish: Self.finish(editor), navigationTitles: Self.names(english: english))
        if let windowForChecks {
            frame.install(in: windowForChecks, title: english ? "Settings" : "设置")
            window = windowForChecks
        } else {
            window = frame.makeWindow(title: english ? "Settings" : "设置", above: CockpitWindowController.widgetLevel)
        }
        titleHeight = surface.parts.first { $0.id == "titlebar" }?.rect.h ?? 0
        self.frame = frame
        self.surface = surface
        self.editor = editor
        self.english = english
        self.presence = presence
        self.consentEntry = consentEntry
        self.cockpitPlugins = cockpitPlugins
        self.measureCache = measureCache
        frame.onSelectSection = { [weak self] id in self?.select(id) }
        status.onChange = { [weak self] in self?.showStatus() }
        if let previousSection { frame.selectSection(previousSection) }
        select(frame.selectedSection ?? "section-general")
        window.center()
        // Restore the previous place only when its title bar can still be reached.
        let titleBar = CGRect(x: 0, y: window.frame.height - titleHeight, width: window.frame.width, height: titleHeight)
        if let previousFrame, let placed = CockpitScreenSelection.replayFrame(origin: previousFrame.origin, size: window.frame.size,
                                                                              screens: CockpitScreenSelection.system(), handle: titleBar) {
            window.setFrameOrigin(placed.origin)
        }
        restoreObserver = NotificationCenter.default.addObserver(forName: NSWindow.didDeminiaturizeNotification,
                                                                 object: window, queue: .main) { [weak self] _ in
            // A change made while the window was in the Dock was not applied then.
            MainActor.assumeIsolated { self?.reskinIfNeeded(); self?.section?.shown() }
        }
        editorObserver = editor.observeChanges { [weak self] in
            self?.reskinIfNeeded()
            self?.showStatus()
        }
        appearanceObservation = NSApplication.shared.observe(\.effectiveAppearance) { [weak self] _, _ in
            Task { @MainActor in self?.onSystemChange?() }
        }
        displayObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.onSystemChange?() }
        }
        scrollObserver = NotificationCenter.default.addObserver(forName: NSScrollView.willStartLiveScrollNotification,
                                                                object: nil, queue: .main) { [weak self] _ in
            // The user scrolled: the page stays where they put it.
            MainActor.assumeIsolated { self?.revealsPlugins = false }
        }
        closeObserver = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification,
                                                               object: window, queue: .main) { [weak self, weak window] _ in
            MainActor.assumeIsolated { self?.presence.apply(closing: window) }
        }
    }

    /// Appearance and language apply at once in the same window.
    private func reskinIfNeeded() {
        let finish = Self.finish(editor)
        let nowEnglish = (editor.snapshot?.preferences ?? SettingsPreferences()).language == .english
        guard window.isVisible, finish != frame.finish || nowEnglish != english else { return }
        let next = TEWindowFrame(surface: surface, finish: finish, navigationTitles: Self.names(english: nowEnglish))
        let selected = frame.selectedSection ?? "section-general"
        let origin = frame.bodyView.enclosingScrollView?.contentView.bounds.origin
        english = nowEnglish
        frame = next
        next.install(in: window, title: nowEnglish ? "Settings" : "设置")
        next.onSelectSection = { [weak self] id in self?.select(id) }
        next.selectSection(selected)
        selectedPage = nil
        select(selected)
        if let origin, let scroll = next.bodyView.enclosingScrollView {
            next.layoutSubtreeIfNeeded()
            scroll.contentView.scroll(to: origin)
            scroll.reflectScrolledClipView(scroll.contentView)
        }
    }

    /// P2-40 builds the pages one by one; a section without a page yet stays empty.
    func select(_ id: String) {
        guard selectedPage != id else { return }
        selectedPage = id
        window.title = Self.names(english: english)[id] ?? window.title
        frame.layoutSubtreeIfNeeded()
        section = nil
        revealsPlugins = false
        for view in frame.bodyView.subviews { view.removeFromSuperview() }
        frame.scrollBodyToTop()
        showStatus()
        let page: TESettingsSection
        switch id {
        case "section-general":
            page = TEGeneralSection(editor: editor, finish: frame.finish,
                                    openSystemSettings: { [weak self] pane in try? self?.editor.request(.openSystemSettings(pane)) })
        case "section-appearance":
            page = TEAppearanceSection(editor: editor, finish: frame.finish) { [weak self] in
                self?.onDeckLightChange?()
            }
        case "section-widget":
            page = TEQuotaBarSection(editor: editor, finish: frame.finish)
        case "section-notify":
            page = TENotificationsSection(editor: editor, finish: frame.finish,
                                          openSystemSettings: { [weak self] pane in try? self?.editor.request(.openSystemSettings(pane)) })
        case "section-subs":
            page = TESubscriptionsSection(editor: editor, finish: frame.finish, consent: consentEntry?.controller,
                                          content: subscriptionsContent(),
                                          manage: { [weak self] focus in
                                              if let focus { self?.reveal(focus) }
                                              else { self?.subscriptionsPane?.toggleAvailableTools() }
                                          })
        case "section-diag":
            page = TEDiagnosticsSection(editor: editor, finish: frame.finish,
                                        onShown: { [weak self] in self?.onDiagnosticsShown?() })
        case "section-about":
            page = TEAboutSection(editor: editor, finish: frame.finish, readPath: aboutReader)
        case "section-privacy":
            page = TEPrivacySection(editor: editor, finish: frame.finish, measureCache: measureCache,
                                    historyImport: consentEntry?.historyImport)
        default:
            return
        }
        (page as? TESettingsSavingSection)?.status = status
        let view = page.page
        view.frame = frame.bodyView.bounds
        view.autoresizingMask = [.width, .height]
        frame.bodyView.addSubview(view)
        // Draw the new page in this event. Later content changes follow the saved motion preference.
        var opening = true
        view.onContentHeightChange = { [weak self] height in
            guard let self else { return }
            self.frame.setBodyHeight(height, reduceMotion: opening || Self.reducesMotion(self.editor))
            self.showPluginRows()
        }
        view.linkKeyViews(after: frame.navigationTable, before: frame.navigationTable)
        section = page
        view.layoutSubtreeIfNeeded()
        opening = false
        // Chosen in a window on screen; `show` tells a window that comes on screen.
        if id == "section-diag", window.isVisible { page.shown() }
    }

    private func showStatus() { frame.setStatus(status.text(for: editor)) }

    /// Keep the hosted pane in the same appearance as the window.
    private func dressed(_ pane: SettingsSubscriptionsPane) -> SettingsSubscriptionsPane {
        pane.appearance = nil
        pane.onKeyViewsChanged = { [weak self] in self?.section?.page.relinkKeyViews() }
        pane.listPane.onKeyViewsChanged = pane.onKeyViewsChanged
        pane.onStatus = { [weak self] message in self?.status.report(message) }
        if hostedLook?.finish != frame.finish { hostedLook = TEHostedLook(finish: frame.finish) }
        pane.look = hostedLook
        return pane
    }

    private func subscriptionsContent() -> SettingsSubscriptionsPane? {
        guard let consentEntry else { return nil }
        let pane = subscriptionsPane ?? SettingsSubscriptionsPane(editor: editor, entry: consentEntry)
        subscriptionsPane = pane
        if management == nil {
            let manager = TEManagedSubscriptions(entry: consentEntry, editor: editor, focus: nil)
            management = manager
        }
        management?.checkForUpdates = checkForUpdates
        management?.attachToSettings()
        _ = dressed(pane)
        if let cockpitPlugins { pane.attachCockpitPlugins(cockpitPlugins) }
        pane.refresh()
        return pane
    }

    /// The "Plugins" heading and its first row are on screen, without scrolling by hand.
    private func showPluginRows() {
        guard revealsPlugins else { return }
        frame.layoutSubtreeIfNeeded()
        guard let plugins = subscriptionsPane?.plugins, plugins.window === window, plugins.bounds.height > 0 else { return }
        let rows = min(plugins.bounds.height, Self.pluginsHead)
        let top = plugins.isFlipped ? plugins.bounds.minY : plugins.bounds.maxY - rows
        plugins.scrollToVisible(NSRect(x: 0, y: top, width: plugins.bounds.width, height: rows))
    }

    /// The group line, the heading, its note and the first plugin row.
    static let pluginsHead: CGFloat = 150

    /// A link to one tool or list on the Subscriptions page.
    func reveal(_ key: String) {
        guard selectedPage == "section-subs" else { return }
        frame.layoutSubtreeIfNeeded()
        subscriptionsPane?.reveal(key)
        section?.page.invalidateRowSizes()
        section?.page.layoutSubtreeIfNeeded()
        frame.layoutSubtreeIfNeeded()
    }

    /// The plugin choices changed, or the app attached its plugin store after the window was built.
    func refreshPlugins(_ model: CockpitPluginSettingsModel?) {
        cockpitPlugins = model
        guard let pane = subscriptionsPane else { return }
        if let model { pane.attachCockpitPlugins(model) }
        pane.refreshPlugins()
    }

    deinit {
        MainActor.assumeIsolated {
            if let displayObserver { NSWorkspace.shared.notificationCenter.removeObserver(displayObserver) }
            if let closeObserver { NotificationCenter.default.removeObserver(closeObserver) }
            if let scrollObserver { NotificationCenter.default.removeObserver(scrollObserver) }
            if let restoreObserver { NotificationCenter.default.removeObserver(restoreObserver) }
            if let editorObserver { editor.removeChangeObserver(editorObserver) }
        }
    }

    func show(paneID: String? = nil) {
        if window.isMiniaturized { window.deminiaturize(nil) }
        if let paneID, let key = Self.section(for: paneID) {
            frame.selectSection(key)
            select(key)
            revealsPlugins = paneID == "plugins"
        }
        window.orderFront(nil)
        presence.track(window)
        presence.apply()
        window.makeKeyAndOrderFront(nil)
        section?.shown()
        if let paneID, ["updates", "update", "updateStatus", "updateChannel", "updateChannelSummary"].contains(paneID) {
            frame.layoutSubtreeIfNeeded()
            section?.page.revealGroup("updates")
        }
        if let paneID, ["exportDiagnostics", "exportDiagnosticsAbout", "feedback"].contains(paneID) {
            frame.layoutSubtreeIfNeeded()
            section?.page.revealGroup("feedback")
        }
        showPluginRows()
        // The hosted rows settle their heights after this turn.
        DispatchQueue.main.async { [weak self] in self?.showPluginRows() }
    }

    func hide() {
        guard window.isVisible || window.isMiniaturized else { return }
        window.orderOut(nil)
        presence.apply(closing: window)
    }
}
