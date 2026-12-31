// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanCockpitWeb
import ModelPlanShell

public enum SettingsPresentationOrigin: Sendable { case userInitiated, restoration, programmatic }

/// The app host checks lifecycle eligibility after asynchronous preparation and before ordering a window.
@MainActor public protocol SettingsWindowSurface: AnyObject {
    func prepare() async
    func show(paneID: String?)
    func hide()
}

/// A Settings surface whose Plugins pane can be redrawn when the plugin choices change outside it.
@MainActor public protocol SettingsPluginsRefreshing: AnyObject { func refreshPlugins() }

/// While Settings is open the app is a regular app (Dock icon, standard main menu, so Command-comma, -W and -Q
/// work). Native-shell spec item 4: the app's one `PulseDockPresence` decides, so closing Settings while a detached
/// cockpit is open keeps the Dock icon (the old Settings-only presence dropped it).
@MainActor final class NativeSettingsWindowSurface: SettingsWindowSurface, SettingsPluginsRefreshing {
    private let presence: PulseDockPresence
    private var closeObserver: NSObjectProtocol?
    let controller: SettingsWindowController
    init(editor: SettingsEditor, environment: @escaping @MainActor () -> SettingsEnvironment, scopeConsentEntry: ScopeConsentEntry?,
         presence: PulseDockPresence) {
        controller = SettingsWindowController(editor: editor, environmentProvider: environment, scopeConsentEntry: scopeConsentEntry)
        self.presence = presence
        // G3-161: an engine update does not rebuild Settings while its window is closed; showing it refreshes once.
        controller.defersContextRefreshWhileHidden = true
    }
    func prepare() async { await controller.prepare() }
    func show(paneID: String?) {
        if let paneID { controller.selectPane(paneID) }
        controller.showWindow(nil)
        if let window = controller.window {
            presence.track(window)
            if closeObserver == nil {
                closeObserver = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self, weak window] _ in
                    MainActor.assumeIsolated { self?.presence.apply(closing: window) }
                }
            }
        }
        // The host activates for user entry; a restoration or programmatic open never steals focus.
        presence.apply()
        controller.window?.makeKeyAndOrderFront(nil)
    }
    func hide() { controller.window?.orderOut(nil); presence.apply(closing: controller.window) }
    func refreshPlugins() { controller.refreshCockpitPlugins() }
    func attachCockpitPlugins(_ model: CockpitPluginSettingsModel) { controller.attachCockpitPlugins(model) }
    /// The Plugins pane's rows as installed (for checks).
    var cockpitPluginsViewForChecks: SettingsCockpitPluginsView? { controller.cockpitPluginsView }
}

/// Retain one per app. All Settings entry points share the existing application editor and one lazy window.
/// Activates only for explicit user entry; restoration/programmatic presentation never steals focus.
/// The native lifecycle owner supplies canPresent; no service permission is granted.
@MainActor public final class SettingsWindowHost: NSObject {
    public let application: SettingsApplicationCoordinator
    let scopeConsentEntry: ScopeConsentEntry?
    private let canPresent: @MainActor () -> Bool
    private let activate: @MainActor () -> Void
    private let environment: @MainActor () -> SettingsEnvironment
    private let makeSurface: @MainActor (SettingsEditor) -> any SettingsWindowSurface
    var surface: (any SettingsWindowSurface)? {
        didSet { attachPlugins() }
    }
    /// Settings › Plugins (switch, interval, pin to page 1) edits this model.
    public var cockpitPlugins: CockpitPluginSettingsModel? { didSet { attachPlugins() } }
    private func attachPlugins() {
        framePreview?.refreshPlugins(cockpitPlugins)
        guard let cockpitPlugins, let native = surface as? NativeSettingsWindowSurface else { return }
        native.attachCockpitPlugins(cockpitPlugins)
    }
    /// D376: a plugin turned off from the widget (or any edit that does not go through the Settings window) leaves an open
    /// Plugins pane stale. Observes the bridge's choices (the model has one onChange, owned by the bridge) and redraws the
    /// pane on the main actor.
    public func attachCockpitPlugins(_ bridge: CockpitPluginBridge) {
        cockpitPlugins = bridge.model
        bridge.observeChoices { [weak self] _ in Task { @MainActor [weak self] in self?.refreshPlugins() } }
    }
    func refreshPlugins() {
        framePreview?.refreshPlugins(cockpitPlugins)
        (surface as? SettingsPluginsRefreshing)?.refreshPlugins()
    }
    private let presence: PulseDockPresence
    /// The Settings window on screen: the calling window of what its buttons start.
    var window: NSWindow? {
        if let frame = framePreview?.hostWindow, frame.isVisible { return frame }
        return (surface as? NativeSettingsWindowSurface)?.controller.window
    }
    var makeTEWindow: (@MainActor () async -> TEAuxiliaryPanel?)?
    /// #2976: the window of the one-page first run; a build without the page sets none.
    var makeFirstRunWindow: (@MainActor () async -> TEAuxiliaryPanel?)?
    var checkTEUpdates: (() -> Void)?
    var onDeckLightChange: (() -> Void)?
    /// The Diagnostics page came on screen.
    var onDiagnosticsShown: (() -> Void)?
    private var teWindow: TEAuxiliaryPanel?
    private var framePreview: SettingsFramePreview?
    /// #3274: both editions open the new window from every entry. An app that supplies its own surface keeps it. The
    /// former window stays in the tree until a later change removes it; its journeys turn this off.
    var opensNewWindow: Bool
    private var teObserver: UUID?
    private var teConsentObserver: UUID?
    private var teSubscriptions: TEManagedSubscriptions?
    /// #2976: the one-page first run, beside Subscriptions over the same accepted facts.
    private var firstRunPanel: TEAuxiliaryPanel?
    private var firstRunSubscriptions: TEManagedSubscriptions?
    var firstRunWindow: NSWindow? { firstRunPanel?.window }
    var onFirstRunClosed: (@MainActor () -> Void)?
    /// Whether the page has its list, and if not, why. `ready` with an empty list means that no tool was found.
    enum FirstRunEngine: String { case ready, looking, failed, stopped }
    var firstRunEngine: (@MainActor () -> FirstRunEngine)?
    /// "Try again" on the page after a failed start: starts the engine again.
    var onFirstRunRetry: (@MainActor () -> Void)?

    private func teSnapshot(_ subscriptions: TEManagedSubscriptions?) -> [String: Any]? {
        let editor = application.editor
        guard let snapshot = editor.snapshot else { return nil }
        let p = snapshot.preferences
        let current = environment()
        let dark = p.te.appearance == .night || (p.te.appearance == .system && current.darkAppearance)
        var result: [String: Any] = ["version": 1, "locale": p.language.rawValue, "theme": dark ? "night" : "day",
                "reduceMotion": p.motion == .on || (p.motion == .system && current.reduceMotion),
                "appearance": p.te.appearance.rawValue, "motion": p.motion.rawValue, "contrast": p.te.contrast || current.increaseContrast,
                "channel": p.updateChannel.rawValue, "canUpdate": editor.context.capabilities.updateServiceAvailable,
                "keySounds": p.te.keySounds, "haptics": p.te.haptics, "selfTest": p.te.selfTest,
                "appVersion": editor.context.about.version]
        if let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
           build.count <= 32, build.range(of: #"^\d+(?:\.\d+){0,2}$"#, options: .regularExpression) != nil {
            result["appBuild"] = build
        }
        if let subscriptions { result.merge(subscriptions.snapshot()) { _, value in value } }
        return result
    }

    /// What the first-run page is told, over the same accepted facts and engine state that the menu bar has.
    func firstRunSnapshot(_ subscriptions: TEManagedSubscriptions?) -> [String: Any]? {
        guard var state = teSnapshot(subscriptions) else { return nil }
        if let engine = firstRunEngine?() { state["firstRunEngine"] = engine.rawValue }
        return state
    }

    /// The engine's state changed: an open first-run page says so.
    func refreshFirstRun() {
        if let firstRunPanel, firstRunPanel.window != nil, let state = firstRunSnapshot(firstRunSubscriptions) { firstRunPanel.update(state) }
    }

    private func refreshTE() {
        if let teWindow, let state = teSnapshot(teSubscriptions) { teWindow.update(state) }
        refreshFirstRun()
    }

    private func observeTE(_ entry: ScopeConsentEntry) {
        if teConsentObserver == nil {
            teConsentObserver = entry.controller.observe { [weak self] in
                self?.teSubscriptions?.factsChanged()
                self?.firstRunSubscriptions?.factsChanged()
            }
        }
        if teObserver == nil {
            teObserver = application.editor.observeChanges { [weak self] in self?.refreshTE() }
        }
    }

    private func updateTE(_ intent: TEAuxiliaryPanel.Intent, panel: TEAuxiliaryPanel?, subscriptions: TEManagedSubscriptions?) {
        guard canPresent(), let window = panel?.window else { return }
        switch intent {
        case .move(let tool, let target): subscriptions?.move(tool: tool, to: target, window: window)
        case .manage(let tool, let action): subscriptions?.perform(tool: tool, action: action, window: window)
        case .subscriptions: Task { await present(paneID: "subscriptions", origin: .userInitiated) }
        case .retryEngine: onFirstRunRetry?()
        }
    }

    /// Makes the page's window ready before the flow checks once more whether it may be shown.
    func prepareFirstRun() async {
        guard firstRunPanel == nil, scopeConsentEntry != nil, let makeFirstRunWindow else { return }
        firstRunPanel = await makeFirstRunWindow()
    }

    /// False where this build has no first-run page; the caller then opens the per-tool switches in Settings.
    func showFirstRun(focus: String?) -> Bool {
        guard canPresent(), let entry = scopeConsentEntry, let panel = firstRunPanel else { return false }
        application.update(environment: environment())
        panel.onIntent = { [weak self] in self?.updateTE($0, panel: self?.firstRunPanel, subscriptions: self?.firstRunSubscriptions) }
        panel.onClose = { [weak self] window in
            guard let self else { return }
            self.firstRunSubscriptions = nil
            self.presence.apply(closing: window)
            self.onFirstRunClosed?()
        }
        let management = TEManagedSubscriptions(entry: entry, editor: application.editor, focus: focus, firstRun: true)
        management.refresh = { [weak self] in self?.refreshTE() }
        management.checkForUpdates = { [weak self] in self?.checkTEUpdates?() }
        firstRunSubscriptions = management
        observeTE(entry)
        guard let state = firstRunSnapshot(management), panel.show(state: state), let window = panel.window else {
            firstRunSubscriptions = nil
            firstRunPanel = nil
            return false
        }
        presence.track(window)
        presence.apply()
        return true
    }

    func closeFirstRun() { firstRunPanel?.close() }

    private var request: UInt64 = 0
    /// The native window's Plugins pane, when the native surface is in use (for checks).
    var cockpitPluginsViewForChecks: SettingsCockpitPluginsView? { (surface as? NativeSettingsWindowSurface)?.cockpitPluginsViewForChecks }

    public init(application: SettingsApplicationCoordinator,
                canPresent: @escaping @MainActor () -> Bool,
                environment: (@MainActor () -> SettingsEnvironment)? = nil,
                activate: @escaping @MainActor () -> Void = { NSApplication.shared.activate() },
                scopeConsentEntry: ScopeConsentEntry? = nil,
                presence: PulseDockPresence? = nil,
                makeSurface: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)? = nil) {
        let presence = presence ?? PulseDockPresence(currentPolicy: { NSApplication.shared.activationPolicy() },
            setPolicy: { _ = NSApplication.shared.setActivationPolicy($0) }, activate: { NSApplication.shared.activate() })
        let resolveEnvironment: @MainActor () -> SettingsEnvironment = environment ?? {
            // OS UI observations cannot replace app-owned fullscreen or entrance acceptance.
            var current = application.editor.environment
            let observed = SettingsWindowController.systemEnvironment()
            current.darkAppearance = observed.darkAppearance
            current.reduceMotion = observed.reduceMotion
            current.reduceTransparency = observed.reduceTransparency
            current.increaseContrast = observed.increaseContrast
            current.macOSMajor = observed.macOSMajor
            return current
        }
        self.application = application; self.scopeConsentEntry = scopeConsentEntry; self.canPresent = canPresent; self.environment = resolveEnvironment
        self.activate = activate
        self.presence = presence
        opensNewWindow = makeSurface == nil
        self.makeSurface = makeSurface ?? { NativeSettingsWindowSurface(editor: $0, environment: resolveEnvironment, scopeConsentEntry: scopeConsentEntry, presence: presence) }
        super.init()
    }

    /// Gear and other app-owned buttons may call this; the returned action retains no window or host.
    public var action: @MainActor () -> Void { { [weak self] in self?.showSettings(nil) } }

    /// Reuse this action for the tray item and the Settings menu's reserved Command-comma shortcut.
    public func menuItem(title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: #selector(showSettings(_:)), keyEquivalent: ",")
        item.keyEquivalentModifierMask = .command; item.target = self
        return item
    }
    @objc private func showSettings(_ sender: Any?) {
        request &+= 1
        let current = request
        Task { [weak self] in
            guard let self, self.request == current else { return }
            await self.present(origin: .userInitiated)
        }
    }

    public func present(paneID: String? = nil, origin: SettingsPresentationOrigin = .programmatic,
                        teSubscriptionsAllowed: Bool = false, subscriptionFocus: String? = nil) async {
        request &+= 1
        let current = request
        guard canPresent() else { return }
        application.update(environment: environment())
        await application.reload()
        guard current == request, canPresent() else { return }
        if paneID == "subscriptions", teSubscriptionsAllowed, let entry = scopeConsentEntry, let makeTEWindow {
            let panel: TEAuxiliaryPanel?
            if let teWindow { panel = teWindow } else { panel = await makeTEWindow() }
            guard current == request, canPresent() else { return }
            if let panel {
                teWindow = panel
                panel.onIntent = { [weak self] in self?.updateTE($0, panel: self?.teWindow, subscriptions: self?.teSubscriptions) }
                panel.onClose = { [weak self] window in
                    self?.teSubscriptions?.cancel()
                    self?.teSubscriptions = nil
                    self?.presence.apply(closing: window)
                }
                teSubscriptions?.cancel()
                let management = TEManagedSubscriptions(entry: entry, editor: application.editor, focus: subscriptionFocus)
                management.refresh = { [weak self] in self?.refreshTE() }
                management.openOriginal = { [weak self] tool in
                    Task { await self?.present(paneID: "subscriptions", origin: .userInitiated,
                                               teSubscriptionsAllowed: false, subscriptionFocus: tool)
                        self?.scopeConsentEntry?.view.setPathDetailsExpanded(true) }
                }
                management.checkForUpdates = { [weak self] in self?.checkTEUpdates?() }
                teSubscriptions = management
                observeTE(entry)
                framePreview?.hide()
                surface?.hide()
                if case .userInitiated = origin { activate() }
                if let state = teSnapshot(teSubscriptions), panel.show(state: state), let window = panel.window {
                    presence.track(window)
                    presence.apply()
                    return
                }
                teSubscriptions?.cancel()
                teSubscriptions = nil
                teWindow = nil
            }
        }
        teWindow?.close()
        if opensNewWindow {
            var previousFrame: CGRect?
            if let existing = framePreview, !existing.isCurrent(for: application.editor) {
                previousFrame = existing.windowFrame
                existing.hide() // The language or finish changed since it was built: show a fresh one.
                framePreview = nil
            }
            if framePreview == nil {
                framePreview = try? SettingsFramePreview(editor: application.editor, presence: presence,
                                                         consentEntry: scopeConsentEntry, cockpitPlugins: cockpitPlugins,
                                                         replacing: previousFrame)
                framePreview?.onDeckLightChange = { [weak self] in self?.onDeckLightChange?() }
                framePreview?.onSystemChange = { [weak self] in
                    guard let self else { return }
                    self.application.update(environment: self.environment())
                }
                framePreview?.onDiagnosticsShown = { [weak self] in self?.onDiagnosticsShown?() }
                framePreview?.checkForUpdates = checkTEUpdates
                framePreview?.onManageSubscriptions = { [weak self] focus in
                    Task { await self?.present(paneID: "subscriptions", origin: .userInitiated, subscriptionFocus: focus) }
                }
            }
            // A missing layout cannot bring back the former window.
            guard let framePreview else { return }
            if case .userInitiated = origin { activate() }
            guard current == request, canPresent() else { return }
            framePreview.show(paneID: paneID)
            if let subscriptionFocus { framePreview.reveal(subscriptionFocus) }
            if case .userInitiated = origin { await Task.yield(); guard current == request else { return }; activate() }
            return
        }
        framePreview?.hide()
        if surface == nil { surface = makeSurface(application.editor) }
        guard let surface else { return }
        if let native = surface as? NativeSettingsWindowSurface {
            native.controller.showsTESurfaceControls = makeTEWindow != nil
            native.controller.usesTESettingsContent = makeTEWindow != nil
            if makeTEWindow != nil, scopeConsentEntry != nil {
                native.controller.openSubscriptionManager = { [weak self] in
                    Task { await self?.present(paneID: "subscriptions", origin: .userInitiated) }
                }
            }
        }
        await surface.prepare()
        guard current == request, canPresent() else { return }
        // The surface may reload its shared editor while preparing; forward that committed truth too.
        await application.reload()
        guard current == request, canPresent() else { return }
        if case .userInitiated = origin { activate() }
        guard current == request, canPresent() else { return }
        surface.show(paneID: paneID)
        if let subscriptionFocus {
            scopeConsentEntry?.view.revealConnectTarget(subscriptionFocus)
        }
        // The first activation ran while the app was still an accessory; once Settings has made it a regular app
        // (menu bar, Dock icon) activate again on the next turn so the menu bar and window really come forward.
        if case .userInitiated = origin { await Task.yield(); guard current == request else { return }; activate() }
    }

    /// Lifecycle loss retires pending requests; resumption never opens Settings without a new user action.
    public func suspend() {
        request &+= 1
        framePreview?.hide()
        surface?.hide()
        teWindow?.close()
    }
}
