// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanCore
import ModelPlanShell
import ModelPlanEngineClient
import ModelPlanDock
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
import os
#if MODELPLAN_U6_DRIVE
import ModelPlanMenuVerification
#endif

struct StatusNoticePresentation {
    let frameInButton: CGRect
    let buttonBounds: CGRect
    let buttonIsFlipped: Bool
    let tone: DockNotice.Tone?
    let shape: DockNotice.Shape?
    let isVisible: Bool
}

/// The rows-backed normal Dock/menu lifecycle. Legacy probe entry remains separate.
@MainActor public final class EngineDockMenuApplication: NSObject, NSApplicationDelegate, NSMenuDelegate, NSMenuItemValidation {
    public let composition: EngineDockMenuComposition
    private let scopeBinding: EngineScopeConsentBinding
    public var scopeConsentEntry: ScopeConsentEntry { scopeBinding.entry }
    private let settings: SettingsApplicationCoordinator
    private var interactionBinding: EngineDockInteractionBinding?
    public let foundationStore: SettingsStore
    private let contextSource: EngineSettingsContext
    private let appBundleURL: URL
    private let edition: ProductionEdition
    private var lastAboutConnectionReady = false
    private var forecastCheckedSession: String?
    private var status: NSStatusItem?
    private var statusClickMonitor: Any?
    private var statusPressPending = false
    private lazy var teStatusImage = CommunityMenuBarResources.teTemplateImage(
        in: appBundleURL.appendingPathComponent("Contents/Resources/TE", isDirectory: true))
    /// The package selects the Deck and its menu together. A saved finish only controls appearance.
    var usesPackagedTEDeck = false
    private var usesTEMenuBar: Bool { edition == .official && usesPackagedTEDeck }
    /// D695: the one TE entry state machine. The mark's click and menu, the widget's tiles and top key and the Deck and
    /// Glance keys all go through it, so a press made while a surface still animates sees where it is going.
    private(set) lazy var teEntry: TEEntryCoordinator = makeTEEntry()
    /// The Glance surface (TE phase 3, part 2). Until one is attached the mark's left click is consumed and Open Glance
    /// is disabled.
    var teGlance: TEGlanceSurface? {
        didSet {
            teEntry.glanceAvailable = teGlance != nil
            teGlance?.onClosed = { [weak self] in self?.teEntry.glanceDidClose(); self?.refreshStatusTooltip() }
            if !syncingTEGlance { renderMenu() }
        }
    }
    private var syncingTEGlance = false
    /// F01 (D695): what stands in the Glance panel's content host (the community factory's `TEGlanceNativeContent`).
    var teGlanceContent: TEGlanceContent? {
        didSet {
            if let oldValue, oldValue !== teGlanceContent { oldValue.enabled = false }
            wireTEGlanceContent()
        }
    }
    /// The Glance window shows the content, and the content's own entry actions reach the state machine as the
    /// window's keys do.
    private func wireTEGlanceContent() {
        guard let content = teGlanceContent else { return }
        guard let glance = teGlance as? TEGlanceWindow else { content.enabled = false; return }
        content.route = { [weak glance] entry in glance?.environment.route(entry) }
        content.enabled = true
        glance.content = content
    }
    /// The mark as the last click on it saw it (Glance opens under that copy).
    private var teMarkRect: CGRect?
    /// D695: the Deck selection a widget tile or the widget's top key asks for, attached with the TE Deck's scope channel.
    var selectTEDeckScope: ((TEDeckScope) -> Void)?
    /// #2624: what the Deck shows now, so a second press of the same widget cell closes it.
    var teDeckScope: (() -> TEDeckScope)?
    private(set) var liveStatusMenu: NSMenu?
    /// CKP-SHELL-50 / MENU-52 (WP-09): the app's one range, kept across restarts. The status menu's selector, the
    /// cockpit's title bar and its big-screen keys show it and ask to change it; the cockpit factory hands it to the page.
    public let cockpitRange: CockpitRangeState
    /// The selector row in the menu now on screen (its segmented control targets it).
    private(set) var statusRangeSelector: StatusMenuRangeSelector?
    private lazy var applicationSettingsItem: NSMenuItem = {
        let item = settingsHost.menuItem(title: "Settings…")
        item.isEnabled = false
        item.keyEquivalent = ""
        return item
    }()
    private let applicationCloseItem = NSMenuItem(title: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    /// D510: Command-M hides the cockpit like the close control (the cockpit panel answers performMiniaturize).
    private let applicationMinimizeItem = NSMenuItem(title: "Close Deck", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    private let applicationQuitItem = NSMenuItem(title: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    /// D635: the standard Window menu (Minimize, Zoom, Fill, Center, Move to <display>, Bring All to Front). The menu bar shows
    /// it only while this app is frontmost. Titles and the per-display items are refreshed each time it opens.
    private static let moveItemTag = 0x635
    /// D635: the displays the Move to items list (name, frame); a seam for tests.
    var displayList: @MainActor () -> [(name: String, frame: CGRect)] = { NSScreen.screens.map { ($0.localizedName, $0.frame) } }
    private lazy var windowMinimizeItem = NSMenuItem(title: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "")
    private lazy var windowZoomItem = NSMenuItem(title: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    private lazy var windowFillItem: NSMenuItem = { let item = NSMenuItem(title: "Fill", action: #selector(windowFill(_:)), keyEquivalent: ""); item.target = self; return item }()
    private lazy var windowCenterItem: NSMenuItem = { let item = NSMenuItem(title: "Center", action: #selector(windowCenter(_:)), keyEquivalent: ""); item.target = self; return item }()
    private lazy var windowBringAllItem: NSMenuItem = { let item = NSMenuItem(title: "Bring All to Front", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: ""); item.target = NSApplication.shared; return item }()
    private(set) lazy var applicationWindowMenu: NSMenu = {
        let menu = NSMenu(title: "Window")
        menu.delegate = self
        for item in [windowMinimizeItem, windowZoomItem, windowFillItem, .separator(), windowCenterItem, .separator(), windowBringAllItem] { menu.addItem(item) }
        refreshWindowMenu(menu)
        return menu
    }()
    /// Titles in the app's language, and one Move to item per display when there are several (placed before Bring All to Front).
    func refreshWindowMenu(_ menu: NSMenu) {
        let english = (composition.latestSettings?.effective.language ?? .fallback) == .english
        menu.title = CockpitPlacementText.windowMenu(english)
        windowMinimizeItem.title = CockpitPlacementText.minimize(english)
        windowZoomItem.title = CockpitPlacementText.zoom(english)
        windowFillItem.title = CockpitPlacementText.fill(english)
        windowCenterItem.title = CockpitPlacementText.center(english)
        windowBringAllItem.title = CockpitPlacementText.bringAllToFront(english)
        for item in menu.items where item.tag == Self.moveItemTag { menu.removeItem(item) }
        let displays = displayList()
        guard displays.count > 1 else { return }
        var at = menu.index(of: windowCenterItem) + 1
        for display in displays {
            let item = NSMenuItem(title: CockpitPlacementText.moveTo(english, display.name), action: #selector(windowMoveToDisplay(_:)), keyEquivalent: "")
            item.target = self; item.tag = Self.moveItemTag; item.representedObject = NSValue(rect: display.frame)
            menu.insertItem(item, at: at); at += 1
        }
    }
    public func menuNeedsUpdate(_ menu: NSMenu) { if menu === applicationWindowMenu { refreshWindowMenu(menu) } }
    /// The window a Window menu command acts on, and whether that is the cockpit (an open cockpit with no other key window).
    var windowCommandTargetProvider: @MainActor () -> NSWindow? = { NSApp.keyWindow ?? NSApp.mainWindow }
    private var windowCommandTarget: NSWindow? { windowCommandTargetProvider() }
    private var windowCommandActsOnCockpit: Bool {
        guard let console, console.isShowing else { return false }
        return windowCommandTarget == nil || console.ownsWindow(windowCommandTarget)
    }
    @objc func windowCenter(_ sender: Any?) {
        if windowCommandActsOnCockpit { console?.centerCockpit(onDisplay: nil) } else { windowCommandTarget?.center() }
    }
    @objc func windowFill(_ sender: Any?) {
        guard !windowCommandActsOnCockpit, let window = windowCommandTarget, window.styleMask.contains(.resizable),
              let area = (window.screen ?? NSScreen.main)?.visibleFrame else { return }
        window.setFrame(area, display: true, animate: true)
    }
    @objc func windowMoveToDisplay(_ sender: NSMenuItem) {
        guard let frame = (sender.representedObject as? NSValue)?.rectValue else { return }
        moveWindowCommandTarget(toDisplay: frame)
    }
    /// Move to <display>: the cockpit (attached or detached) is centred there; any other window keeps its size and is centred there too.
    func moveWindowCommandTarget(toDisplay frame: CGRect) {
        if windowCommandActsOnCockpit { console?.centerCockpit(onDisplay: frame); return }
        guard let window = windowCommandTarget, let screen = NSScreen.screens.first(where: { $0.frame == frame }) else { return }
        let area = screen.visibleFrame
        window.setFrameOrigin(CGPoint(x: (area.midX - window.frame.width / 2).rounded(), y: (area.midY - window.frame.height / 2).rounded()))
    }
    public func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(windowCenter(_:)), #selector(windowMoveToDisplay(_:)): return windowCommandActsOnCockpit || windowCommandTarget != nil
        case #selector(windowFill(_:)): return !windowCommandActsOnCockpit && windowCommandTarget?.styleMask.contains(.resizable) == true
        default: return true
        }
    }
    /// D635: the menu bar icon menu's cockpit placement items, attached or detached. Center and Move to need an open cockpit
    /// (like the Attach item); Bring Cockpit Back opens a closed one.
    func cockpitPlacementMenuItems(english: Bool, available: Bool) -> [DockMenuPresentationItem] {
        let live = available && cockpitEntryEnabled
        let showing = live && console?.isShowing == true
        var items: [DockMenuPresentationItem] = [
            .init(title: CockpitPlacementText.bringBack(english), accessibilityID: "status.bringCockpitBack",
                  action: live ? { [weak self] in self?.bringCockpitBack() } : nil),
            .init(title: CockpitPlacementText.center(english), accessibilityID: "status.centerCockpit",
                  action: showing ? { [weak self] in self?.console?.centerCockpit(onDisplay: nil) } : nil),
        ]
        let displays = displayList()
        if displays.count > 1 {
            for (index, display) in displays.enumerated() {
                items.append(.init(title: CockpitPlacementText.moveTo(english, display.name), accessibilityID: "status.moveCockpit.\(index)",
                                   action: showing ? { [weak self] in self?.console?.centerCockpit(onDisplay: display.frame) } : nil))
            }
        }
        return items
    }
    /// 找回完整面板: an open cockpit comes to the front (a mostly off-screen detached one is pulled back); a closed one opens.
    func bringCockpitBack() {
        guard !terminating, !lifecyclePaused else { return }
        if let console, console.isShowing { console.bringCockpitBack() } else { showConsole() }
    }
    private(set) lazy var applicationMenu: NSMenu = {
        let root = NSMenu()
        let application = NSMenuItem(title: "ModelPlan", action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        submenu.autoenablesItems = false
        submenu.addItem(applicationSettingsItem)
        submenu.addItem(applicationCloseItem)
        submenu.addItem(applicationMinimizeItem)
        submenu.addItem(.separator())
        submenu.addItem(applicationQuitItem)
        application.submenu = submenu
        root.addItem(application)
        let window = NSMenuItem(title: "Window", action: nil, keyEquivalent: "")
        window.submenu = applicationWindowMenu
        root.addItem(window)
        return root
    }()
    private var statusMenuComponent: DockStatusMenu?
    let noticeIndicator = DockNoticeIndicatorView(frame: .zero)
    public let cockpitEntryEnabled: Bool
    private var terminating = false
    /// D534: set on a real launch; removed on a normal quit so the next launch can tell an unexpected one.
    private var uncleanQuitMarker: UncleanQuitMarker?
    private var lifecycleCoordinator: AppLifecycleCoordinator?
    // One foreground request covers all the rows pressed while this delivery is becoming ready.
    private var waitingRetries: Set<String> = []
    /// Times the OS gate has closed: a press sent before one of them is dropped.
    private var gateClosures = 0
    /// Recovery step 6: the engine stopped on its own and the supervisor has not brought it back yet.
    var lifecycleEngineStopped: Bool {
        guard case .stopped(let reason) = lifecycleState?.connection else { return false }
        return reason != .requested
    }
    var lifecycleState: AppLifecycleState? { lifecycleCoordinator?.state }
    private var activityPaused = false
    var lifecyclePaused: Bool { lifecycleState.map { $0.presentation != .ready } ?? false }
    /// WP-17: the lifecycle has reported ready at least once. Before that, its pause is the launch (the engine
    /// starting), not sleep or a locked screen.
    private(set) var lifecycleEverReady = false
    /// WP-17: a cockpit open asked for during launch. The launch pause dropped every early click (4 to 6 attempts per
    /// launch on the owner's Mac); now the click is kept, the icon shows it pressed, and the cockpit opens the moment
    /// the lifecycle is ready. Its page still shows data only from an admitted delivery (the consent fence).
    private(set) var launchOpen: (rackEntrance: Bool, openPoint: CGPoint?)?
    /// WP-17: the launch pause (lifecycle started, never ready yet), as opposed to an OS pause. Every cockpit open
    /// entry (icon click, menu item, shortcut, ignition, reopen) keeps its open during it through `showConsole`.
    var inLaunchPause: Bool { lifecyclePaused && lifecycleCoordinator != nil && !lifecycleEverReady && dockPresentationGateOpen }
    /// v1 full review 11-24 #10: local Settings, About and diagnostics follow the OS gate, not engine readiness. A
    /// completed profile whose helper is missing or cannot start keeps the gate open while no fresh rows arrive; Settings
    /// must still open then. Account data stays withdrawn (the paused store shows none) and reader actions stay gated.
    var settingsAvailable: Bool { !terminating && dockPresentationGateOpen }
    private var accessibilityObserver: NSObjectProtocol?
    private var showSettingsObserver: UUID?
    private var showRequestInFlight = false
    private var helpRevealTask: Task<Void, Never>?
    /// D56 Find Quota Gauges: one spotlight for the status menu, the shortcut and the end of first run.
    let spotlight = QuotaWidgetSpotlight()
    private var showFeedback: ShowQuotaWidgetOutcome?, hideFeedback: ShowQuotaWidgetOutcome?
    private var autoCollapseFailed = false
    /// True only for a sealed owner-test package; a release package never offers or applies these.
    private var memberRefreshInFlight = Set<String>()
    private var unavailableMemberRefreshes = Set<String>()
    private var providerReadHistory = ProviderReadHistory()
    public var memberRefreshAdapter: (any DockMemberRefreshAdapting)? {
        didSet {
            composition.dock.ringRefreshAvailable = memberRefreshAdapter != nil
            if dockHelp?.isInstalled == true {
                var context = settings.editor.context
                context.capabilities.helpMapAvailable = true
                settings.update(context: context)
            }
            dockHelp?.refresh()
        }
    }
    private var dockHelp: DockHelpCoordinator?
    var dockHelpInstalled: Bool { dockHelp?.isInstalled == true }
    /// The explanation card currently shown next to a widget element (checks only).
    var shownDockExplanationForChecks: String? { dockHelp?.shownExplanationForChecks?.accessibleDescription }
    var shownDockExplanationFrameForChecks: CGRect? { dockHelp?.shownExplanationFrameForChecks }
    private var helpMapUnavailable = false
    /// The presentation boundary remains replaceable for synthetic, window-free tests.
    var requestHelpMap: (() -> Bool)?
    private(set) var statusHelpRequestID: UUID?
    var statusHelpButtonFocused: Bool {
        guard let button = status?.button else { return false }
        return button.window?.firstResponder === button
    }
    func statusHelpDidDismiss(_ requestID: UUID) {
        guard statusHelpRequestID == requestID else { return }
        statusHelpRequestID = nil
        guard !terminating, !lifecyclePaused, let item = status, item.isVisible,
              let button = item.button, let window = button.window, window.isVisible,
              !button.isHiddenOrHasHiddenAncestor else { return }
        _ = window.makeFirstResponder(button)
        button.setAccessibilityFocused(true)
    }
    private var dockHelpSetupInProgress = false
    #if MODELPLAN_U6_DRIVE
    private var driveGuard: U6DriveGuard?
    #endif
    private let makeSettingsSurface: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)?
    private let makeConsole: (@MainActor (EngineDockMenuComposition) -> any EngineRowsConsoleSurface)?
    private var console: (any EngineRowsConsoleSurface)?
    private var firstRunFlow: CommunityConnectionFlow?
    /// #2976: setup is "active" from launch until the first-run page has been shown once. Normally that is the same moment;
    /// while the consent gate does not pass, no page is shown, the engine does not start, the menu bar icon says "setting
    /// up", and the Quota Gauges and the cockpit prewarm wait.
    /// It starts at the real launch (`beginSetupAtLaunch`), so compositions that never launch the page are unchanged.
    var setupActive: Bool { setupLaunched && settings.editor.snapshot?.preferences.onboarding.completed == false }
    /// Nothing else opens by itself while the first run is due or on screen.
    private var firstRunHoldsLaunch: Bool { setupActive || firstRunFlow?.isPresentingSetup == true }
    /// Set by the app entry with the real engine. Without it (a fake client in a test) there is no store to ask for.
    var firstRunConsentGate: FirstRunConsentGate?
    private var consentGateTask: Task<Bool, Never>?
    private var consentGatePassed = false
    /// The last attempt to confirm the permission store ended without one. The menu says so until the next attempt.
    private var consentGateFailed = false { didSet { if oldValue != consentGateFailed { renderMenu() } } }
    /// #2976: nothing is read before a tool's own consent. A profile that has not seen the first run may show it, and may
    /// start the engine, only after the engine's permission store waits for each tool. Seen is saved only after that, so a
    /// profile that has seen it needs no second look.
    func passFirstRunConsentGate() async -> Bool {
        if consentGatePassed { return true }
        if let consentGateTask { return await consentGateTask.value }
        guard let gate = firstRunConsentGate else { return true }
        let store = foundationStore
        let task = Task { @MainActor in
            if await store.snapshot().preferences.onboarding.completed { return true }
            do { try await gate.requireConsent(); return true } catch {
                DiagnosticsLog.shared.notice("consent", "first run gate failed error=\(DiagnosticsLog.errorName(error))")
                return false
            }
        }
        consentGateTask = task
        consentGateFailed = false
        let passed = await task.value
        consentGateTask = nil
        if passed { consentGatePassed = true } else { consentGateFailed = true }
        return passed
    }
    private(set) var setupLaunched = false
    /// The launch opens the OS gate before the saved setup mark is read. Until it is, `setupActive` cannot tell a first
    /// run from a set-up profile, so the Quota Gauges wait.
    private var onboardingUnresolved = false
    /// The launch's setup: if the saved mark says the first run was not shown, its page starts here, before the engine.
    func beginSetupAtLaunch() async {
        guard !terminating, settings.editor.snapshot?.preferences.onboarding.completed == false else { return }
        setupLaunched = true; renderMenu()
        await firstRunFlow?.presentSetupAtLaunch()
    }
    /// SWIFT-03: shows the settings recovery notice; tests replace it.
    var presentSettingsRecoveryNotice: @MainActor (SettingsRecoveryNotice.Message) -> Void = SettingsRecoveryNotice.present
    private var settingsRecoveryNoticeShown = false
    /// SWIFT-03: the store could not read the settings document at launch (it restored defaults, or runs read-only).
    /// The store already marked onboarding finished, so first run stays closed; this tells the person once.
    private func noticeSettingsRecoveryOnce() async {
        guard !settingsRecoveryNoticeShown, let status = await settings.editor.store.foundationStatus(),
              let recovery = status.recovery else { return }
        settingsRecoveryNoticeShown = true
        DiagnosticsLog.shared.notice("settings", "settings document unreadable failure=\(recovery.failure) restored=\(recovery.backup != nil)")
        let language = settings.editor.snapshot?.preferences.language ?? .fallback
        presentSettingsRecoveryNotice(SettingsRecoveryNotice.message(recovery, original: status.path, language: language))
    }
    /// Set by the cockpit factory: starts the cockpit prewarm that the first launch held back (E4).
    public var releaseCockpitPrewarm: (@MainActor () -> Void)?
    /// macrevc-844-1: the cockpit plugin choices and sampler, once the saved file is read (CockpitPluginBridge).
    public internal(set) var cockpitPlugins: CockpitPluginBridge?
    /// Called once `cockpitPlugins` is set; a plugin that samples registers its reader here.
    public var cockpitPluginsReady: (@MainActor (CockpitPluginBridge) -> Void)?
    /// D324: the resource plugin's sampler host and the plugin choices it follows (kept for the app's lifetime).
    var resourcePlugin: ResourcePluginHost?
    var cockpitPluginModel: CockpitPluginSettingsModel?
    var cockpitNews: CockpitNewsBridge?
    /// b8-owner-55: feeds the cockpit the engine's detection list.
    var cockpitDetection: CockpitDetectionBridge?
    private var prewarmReleased = false
    /// Done with nothing read yet: the widget appears when the first tool is read, then Find Quota Gauges runs once.
    private(set) var pendingFirstWidget = false
    /// Injection point for the OS login service; the normal entry supplies the live adapter.
    public var loginServiceAdapter: CommunityLoginServiceAdapter?
    public var notificationAuthorizationService: (any SettingsNotificationAuthorizationServing)?
    /// Injection point for opening System Settings; the normal entry uses NSWorkspace.
    public var openSystemSettings: (URL) -> Void = {
        if $0 == SettingsSystemPane.loginItems.url { openLoginItemsSettings() } else { NSWorkspace.shared.open($0) }
    }
    /// Every public link from a menu or Settings leaves through here; tests read the URL instead of a browser.
    public var openPublicURL: (URL) -> Void = { NSWorkspace.shared.open($0) }
    /// Injection point for the cache action; the normal entry clears the app's own folder.
    public var clearAppCache: () -> Void = { EngineAppCache.clearCurrentApp() }
    var confirmClearAppCache: @MainActor (SettingsLanguage, NSWindow?, @escaping @MainActor (Bool) -> Void) -> Void = { language, window, reply in
        let english = language == .english
        let alert = NSAlert()
        alert.icon = NSApplication.shared.applicationIconImage
        alert.messageText = english ? "Clear app cache?" : "清除应用缓存？"
        alert.informativeText = english
            ? "Cached readings and icons will be deleted and rebuilt the next time ModelPlan reads them. Subscriptions, permissions, settings and CLI data are kept."
            : "删掉读数缓存和图标，下次读取时重建。订阅、同意、设置和 CLI 的数据都不动。"
        alert.addButton(withTitle: english ? "Clear" : "清除")
        alert.addButton(withTitle: english ? "Cancel" : "取消").keyEquivalent = "\u{1b}"
        AppDialog.show(alert, for: window) { reply($0 == .alertFirstButtonReturn) }
    }

    /// Settings → Diagnostics → Export diagnostics…. The normal entry (a real .app) shows what is included, a save
    /// panel, and writes the zip; nil hides the row (v1 shows no dead control). Tests inject a recorder.
    /// The window is the one the export was started from (nil: none).
    public var exportDiagnostics: (@MainActor (SettingsLanguage, SettingsAbout, NSWindow?) -> Void)?
    /// "Show in Finder" for a saved diagnostics file; tests read the URL instead.
    var revealInFinder: @MainActor (URL) -> Void = { NSWorkspace.shared.activateFileViewerSelecting([$0]) }
    /// D531: the app updater. nil (the default build, D5) hides every update row; the normal entry supplies Sparkle
    /// only when the build compiled it in and the bundle carries a valid feed and key. Tests inject a recorder.
    public var updateService: (any AppUpdateServing)?
    private let engineConfiguration: EngineClientConfiguration
    /// Injection point for global shortcuts; the normal entry supplies the system registrar.
    var shortcutRegistrar: (any EngineShortcutRegistering)?
    private let notificationConsumer = SettingsNotificationConsumer()
    /// The default is the one-page first run in its native window. Synthetic composition tests
    /// may supply an in-memory surface before preparation; no system service runs.
    public var makeFirstRunSurface: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)?
    private let activateSettings: @MainActor () -> Void
    public private(set) lazy var settingsHost = SettingsWindowHost(application: settings, canPresent: { [weak self] in self?.settingsAvailable == true }, activate: activateSettings, scopeConsentEntry: scopeConsentEntry, presence: dockPresence, makeSurface: makeSettingsSurface)
    /// Native-shell spec item 4 (CodexBar `DockIconController`, Pulse `PulseDockPresence`): one owner of the Dock icon and
    /// Cmd-Tab entry. The app is regular while Settings or a detached cockpit is open or minimised, accessory otherwise.
    /// A flip posts resign/become active on its own, so the attached cockpit is told to ignore that for 250 ms; no flip
    /// after terminate begins.
    public private(set) lazy var dockPresence = PulseDockPresence(
        currentPolicy: { NSApplication.shared.activationPolicy() },
        setPolicy: { [weak self] policy in
            guard let self, !self.terminating else { return }
            self.currentCockpitPage?()?.suppressDismissal(.policyChange, forMilliseconds: EngineDockMenuApplication.policyChangeHoldMilliseconds)
            _ = NSApplication.shared.setActivationPolicy(policy)
        },
        activate: { NSApplication.shared.activate() })
    static let policyChangeHoldMilliseconds: UInt64 = 250
    /// Set by the cockpit factory: the page currently made, attached or not.
    var currentCockpitPage: (() -> CockpitWindowController?)?
    /// D532 option B: the update service sets this when a newer version waits; the cockpit gear shows a small blue lamp.
    private var updateReminder = AppUpdateReminder()
    private var updateReadMemory: AppUpdateReadMemory?
    private var updateOfferMemory: AppUpdateOfferMemory?
    private var updateOfferChannel: UpdateChannel?
    private let installedVersion: String
    /// The unread offer (lamps and menu-bar dot); `teUpdateAlert` is the listed row, read or not.
    var teUpdateReminder: UUID? { updateReminder.unreadID }
    var teUpdateAlert: TEUpdateAlert? { updateReminder.alert }
    var onTEReminderChange: (() -> Void)?

    func acknowledgeTEUpdate(_ id: UUID) {
        guard updateReminder.acknowledge(id) else { return }
        if let build = updateReminder.acknowledgedBuild { updateReadMemory?.save(build) }
        onTEReminderChange?()
        if usesTEMenuBar { renderMenu() }
    }

    private func recordRefresh(_ result: SettingsText) {
        guard !terminating else { return }
        var context = settings.editor.context
        // The page formats the time and result in its current language.
        let attempt = SettingsRefreshAttempt(at: composition.currentDate(), result: result)
        context.refreshHistory = Array(((context.refreshHistory ?? []) + [attempt]).suffix(20))
        settings.update(context: context)
    }

    private static func startedRefreshes(_ count: Int) -> SettingsText {
        .init("Refresh started: \(count)", "开始刷新 \(count) 项")
    }

    static func refreshResult(_ scheduled: [WireRefreshScheduled]) -> SettingsText {
        guard !scheduled.isEmpty else { return .init("Nothing to refresh", "没有可刷新的项目") }
        var english: [String] = [], chinese: [String] = []
        let started = scheduled.filter { $0.disabledReason == nil }.count
        if started > 0 {
            let result = startedRefreshes(started)
            english.append(result.english)
            chinese.append(result.chinese)
        }
        let skipped = Dictionary(grouping: scheduled.compactMap(\.disabledReason), by: \.rawValue)
        for key in skipped.keys.sorted() {
            guard let reasons = skipped[key], let reason = reasons.first else { continue }
            let why: (String, String)
            switch reason {
            case .cooldown: why = ("just refreshed", "刚刷新过")
            case .readOnly: why = ("read-only mode", "只读模式")
            case .offline: why = ("offline", "离线")
            case .policyPending: why = ("waiting for update rules", "暂时还不能刷新")
            case .withheld: why = ("hidden", "已隐藏")
            case .budgetUnknown: why = ("read limits unavailable", "查不到读取限额")
            case .unknown: why = ("not available", "暂不可用")
            }
            english.append("Skipped (\(why.0)): \(reasons.count)"); chinese.append("\(why.1)，跳过 \(reasons.count) 项")
        }
        return .init(english.joined(separator: "; "), chinese.joined(separator: "；"))
    }

    public private(set) var appUpdateAvailable = false
    public func setAppUpdateAvailable(_ value: Bool) {
        appUpdateAvailable = value
        currentCockpitPage?()?.setUpdateAvailable(value)
    }
    public init(configuration: EngineClientConfiguration, settingsStore: SettingsStore,
                createsNativePanels: Bool = true, bundleURL: URL = Bundle.main.bundleURL,
                cockpitEntryEnabled: Bool? = nil,
                dockEnvironment: (@MainActor () -> DockEdgeEnvironment)? = nil, edition: ProductionEdition = .current,
                deadlineNow: @escaping @MainActor () -> Date = { Date() },
                deadlineElapsed: (() -> TimeInterval)? = nil, deadlineScheduling: (any DockEdgeScheduling)? = nil,
                makeClient: (@MainActor (EngineClientConfiguration, ModelPlanEngineStore.EngineStore) -> any EngineClient)? = nil,
                makeSettingsSurface: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)? = nil,
                makeConsole: (@MainActor (EngineDockMenuComposition) -> any EngineRowsConsoleSurface)? = nil,
                activateSettings: @escaping @MainActor () -> Void = { NSApplication.shared.activate() }) {
        let composition = EngineDockMenuComposition(configuration: configuration, createsNativePanels: createsNativePanels, dockEnvironment: dockEnvironment, edition: edition, deadlineNow: deadlineNow, deadlineElapsed: deadlineElapsed, deadlineScheduling: deadlineScheduling, makeClient: makeClient)
        self.composition = composition
        self.engineConfiguration = configuration
        self.scopeBinding = EngineScopeConsentBinding(composition: composition)
        self.foundationStore = settingsStore
        self.cockpitRange = CockpitRangeState(memory: FileCockpitRangeMemory(url: settingsStore.directory.appendingPathComponent("cockpit-range.json")))
        self.appBundleURL = bundleURL
        self.installedVersion = configuration.applicationVersion
        self.edition = edition
        let requested = cockpitEntryEnabled ?? (Bundle(url: bundleURL)?.object(forInfoDictionaryKey: "ModelPlanCockpitEntryEnabled") as? Bool ?? false)
        self.cockpitEntryEnabled = requested && edition == .official && CockpitConsoleOwner.supportsDeck(in: bundleURL)
        self.makeSettingsSurface = makeSettingsSurface; self.makeConsole = makeConsole; self.activateSettings = activateSettings
        let contextSource = EngineSettingsContext(bundle: bundleURL, executable: configuration.executableURL)
        self.contextSource = contextSource
        var environment = SettingsEnvironment(); environment.v1NormalEntry = true
        settings = SettingsApplicationCoordinator(store: settingsStore, context: contextSource.make(engineReady: false), environment: environment) { composition.applySettings($0) }
        super.init()
        let readMemory = AppUpdateReadMemory(url: settingsStore.directory.appendingPathComponent("app-update-read.json"))
        updateReadMemory = readMemory
        updateReminder.acknowledgedBuild = readMemory.load()
        let installedBuild = Bundle(url: appBundleURL)?.infoDictionary?["CFBundleVersion"] as? String ?? ""
        updateOfferMemory = AppUpdateOfferMemory(url: settingsStore.directory.appendingPathComponent("app-update-offer.json"),
                                                 installed: installedVersion + "/" + installedBuild)
        showSettingsObserver = settings.editor.observeChanges { [weak self] in
            guard let self, !self.terminating, self.liveStatusMenu != nil else { return }
            self.renderMenu()
        }
        _ = composition.store.observeRefreshReplies { [weak self] _, scheduled in
            self?.recordRefresh(Self.refreshResult(scheduled))
        }
        CommunityPlacementBinding.install(on: composition.dock, application: settings)
        // MENU-52: a range chosen anywhere (menu, title bar, big-screen key, T) shows in the next menu. An open menu is
        // never rebuilt (G3-122); its selector already shows the choice and the total line follows in place.
        cockpitRange.observe { [weak self] value in
            guard let self, !self.terminating, self.liveStatusMenu != nil else { return }
            self.updateOpenRangeTotals(value)
            self.renderMenu()
        }
        // M0's host opts in only when the native interaction port exists.
        if let host = (composition.dock as AnyObject) as? any DockInteractionHostPort {
            let clock = deadlineElapsed ?? { ProcessInfo.processInfo.systemUptime }
            interactionBinding = EngineDockInteractionBinding(host: host, application: settings,
                scheduler: DockCommonModeScheduler(clock: clock), clock: clock)
            interactionBinding?.onActivate = { [weak self] id in self?.activateMember(id) }
        }
        composition.settingsDidChange = { [weak self] value in
            guard let self, !self.terminating else { return }
            self.applyUpdatePreferences(value.snapshot.preferences)
            self.updateSettingsContext()
            if self.liveStatusMenu != nil { self.renderMenu() }
            if let console = self.console { console.applySettings(value) }
            else if self.usesTEMenuBar { self.teGlanceContent?.applySettings(value) }
            self.dockHelp?.refresh()
        }
        composition.dock.requestAutoCollapse = { [weak self] on in
            Task { @MainActor [weak self] in await self?.setAutoCollapse(on) }
        }
        if !createsNativePanels {
            spotlight.makeSurface = { DetachedQuotaWidgetSpotlightSurface() }
            spotlight.makeInput = { DetachedQuotaWidgetSpotlightInput() }
        }
        spotlight.onActiveChange = { [weak self] active in
            guard let self else { return }
            self.composition.dock.spotlightHold = active
            self.dockHelp?.refresh()
        }
        #if MODELPLAN_U6_DRIVE
        composition.provider.verificationWillClear = { [weak self] invalidation in
            self?.driveGuard?.recordClearInitiated(invalidation)
        }
        #endif
        composition.menuDidChange = { [weak self] in
            guard let self else { return }
            if self.composition.provider.dockContent.status == .cleared {
                self.unavailableMemberRefreshes.removeAll(); self.providerReadHistory.reset()
                if self.settings.editor.context.refreshHistory?.isEmpty == false {
                    var context = self.settings.editor.context
                    context.refreshHistory = []
                    self.settings.update(context: context)
                }
            }
            let delivered = self.composition.provider.dockContent
            self.providerReadHistory.observe(delivered.menuRows + delivered.dockRows)
            self.updateMemberRefreshCapability()
            self.updateForecastProducerCapability()
            self.updateReaderKeyCapability()
            self.updateSettingsContext(); self.renderMenu(); self.console?.render()
            self.revealPendingWidgetIfReadable()
            self.revealDesktopNoticeIfReady()
            #if MODELPLAN_U6_DRIVE
            if self.composition.provider.dockContent.status == .cleared { self.driveGuard?.recordClear() }
            #endif
        }
        composition.dock.cockpitEntryEnabled = self.cockpitEntryEnabled
        composition.dock.menuNoticeDidChange = { [weak self] notice, first in self?.applyMenuNotice(notice, first: first) }
        composition.dock.showSettings = settingsHost.action
        composition.dock.showConsent = { [weak self] in self?.openEmptyWidgetTarget() }
        composition.dock.suspensionReason = { [weak self] in
            self?.lifecycleState.map { EngineRowsText.suspended($0.reason) }
        }
        composition.dock.resetPosition = { [weak self] in self?.resetPositions() }
        composition.dock.showConsole = { [weak self] in
            let point = NSEvent.mouseLocation
            self?.openDeckEntry(display: self?.teDisplay(at: point), point: point)
        }
        composition.dock.teCardAllowed = { [weak self] id in self?.teEntry.opensCard(id) ?? false }
        composition.dock.teWidgetEntryRequested = { [weak self] id, point in
            self?.teWidgetEntry(subscriptionID: id, at: point) ?? false
        }
        // D204 (G3-94): the ignition itself toggles an attached cockpit and brings a detached one to the front.
        composition.dock.pressIgnition = { [weak self] point in self?.pressIgnition(at: point) }
    }
    private func updateMemberRefreshCapability() {
        guard let delivery = composition.store.snapshot.delivery, composition.client.isCurrent(delivery) else {
            if memberRefreshAdapter is AppServerMemberRefreshAdapter { memberRefreshAdapter = nil }
            return
        }
        guard memberRefreshAdapter == nil else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            let supported = await self.composition.client.supportsCapability("memberRefreshV1")
            guard !self.terminating, self.composition.client.isCurrent(delivery), self.memberRefreshAdapter == nil else { return }
            guard supported else { return }
            let adapter = AppServerMemberRefreshAdapter(client: self.composition.client, store: self.composition.store)
            adapter.onStarted = { [weak self] in self?.recordRefresh(Self.startedRefreshes(1)) }
            adapter.isHidden = { [weak self] id in self?.composition.isHidden(id) ?? true }
            self.memberRefreshAdapter = adapter
        }
    }
    /// D90: the manual key area shows only while the connected engine negotiated `reader_key`.
    private var readerKeyBackend: AppServerReaderKeyBackend?
    /// P2-54: set by the factory for the installed app; nil keeps pasted keys in the engine's file.
    var readerKeyVault: ReaderKeyVault?
    private func updateReaderKeyCapability() {
        guard let delivery = composition.store.snapshot.delivery, composition.client.isCurrent(delivery) else {
            if readerKeyBackend != nil { readerKeyBackend = nil; scopeBinding.entry.readerKeys = nil }
            return
        }
        guard readerKeyBackend == nil else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            let supported = await self.composition.client.supportsCapability("reader_key")
            let keepsInVault = await self.composition.client.supportsCapability("readerKeyVaultV1")
            guard supported, !self.terminating, self.composition.client.isCurrent(delivery), self.readerKeyBackend == nil else { return }
            let binding = self.scopeBinding
            let backend = AppServerReaderKeyBackend(client: self.composition.client, store: self.composition.store,
                                                    vault: keepsInVault ? self.readerKeyVault : nil, allow: { scope in await binding.allow(scope: scope) })
            self.readerKeyBackend = backend
            binding.entry.readerKeys = backend
            await backend.settleAtLaunch()
        }
    }
    /// SET-9-29: capabilities are fixed per engine session, so each session asks once. The
    /// forecast producer (F1) reports `forecastProducerV1`; until then the kind stays hidden.
    private func updateForecastProducerCapability() {
        guard let delivery = composition.store.snapshot.delivery, composition.client.isCurrent(delivery),
              forecastCheckedSession != delivery.sessionID else { return }
        forecastCheckedSession = delivery.sessionID
        Task { @MainActor [weak self] in
            guard let self else { return }
            let supported = await self.composition.client.supportsCapability("forecastProducerV1")
            guard !self.terminating, self.composition.client.isCurrent(delivery),
                  supported != self.settings.editor.context.capabilities.forecastProducerAvailable else { return }
            var context = self.settings.editor.context
            context.observeForecastProducer(supported)
            self.settings.update(context: context)
        }
    }
    private var engineServerVersion: String?
    /// The accepted server version is asked once per change; a different answer refreshes About.
    private func refreshEngineServerVersion() {
        Task { @MainActor [weak self] in
            guard let self, !self.terminating else { return }
            let version = await self.composition.client.acceptedServerVersion()
            guard version != self.engineServerVersion, version != nil else { return }
            self.engineServerVersion = version
            self.updateSettingsContext()
        }
    }
    private func updateSettingsContext() {
        let ready: Bool
        if case .ready = composition.store.snapshot.connection { ready = true } else { ready = false }
        let admitted = composition.presentedContent.snapshot.presentationRows
        let hidden = settings.editor.snapshot?.preferences.subscriptions.hiddenIDs ?? []
        let readers: [SettingsReaderDiagnostic] = composition.accountMembers.members.compactMap { member in
            let name = SettingsText(member.name(english: true), member.name(english: false))
            if hidden.contains(member.id) {
                return .init(name: name, source: nil, lastRead: nil, nextRefresh: nil,
                             state: .init("Hidden · reading paused", "已隐藏 · 不读取"))
            }
            guard let row = admitted[member.id] else { return nil }
            let state: SettingsText
            switch row.cardReadingState {
            case .ok: state = .init("OK", "正常")
            case .loading: state = .init("Reading", "读取中")
            case .stale: state = .init("Old reading", "旧读数")
            case .errorLastGood, .error: state = .init("Can't read", "读不到")
            }
            return .init(name: name,
                         source: row.sourceName.isEmpty ? nil : .init(EngineDockContentProvider.sourceName(member.account, tool: member.rowID, english: true), EngineDockContentProvider.sourceName(member.account, tool: member.rowID, english: false)),
                         lastRead: row.originalObservedAt, nextRefresh: nil, state: state)
        }
        let presentIDs = Set(composition.accountMembers.members.map(\.id))
        let hiddenReaders: [SettingsReaderDiagnostic] = settings.editor.context.subscriptions
            .filter { hidden.contains($0.id) && !presentIDs.contains($0.id) }
            .map { .init(name: $0.name, source: nil, lastRead: nil, nextRefresh: nil, state: .init("Hidden · reading paused", "已隐藏 · 不读取")) }
        let allReaders = readers + hiddenReaders
        // G3-67: About's copied diagnostics come from the running engine: the server version of the accepted hello, the
        // tools whose consent is allowed, and the coarse classes of the accepted row reasons.
        let snapshot = composition.store.snapshot
        var about = settings.editor.context.about
        about.cliState = contextSource.make(engineReady: ready).about.cliState
        about.applyEngineFacts(cliVersion: ready ? engineServerVersion : nil,
                               allowedTools: (snapshot.consent?.scopes ?? []).filter { $0.state == .allowed && !$0.retired }.map(\.tool),
                               reasonCodes: (snapshot.rows?.projection.rows ?? []).map(\.reason.code))
        if ready { refreshEngineServerVersion() } else { engineServerVersion = nil }
        guard ready != lastAboutConnectionReady || allReaders != settings.editor.context.readerDiagnostics
                || about.diagnosticText != settings.editor.context.about.diagnosticText else { return }
        lastAboutConnectionReady = ready
        // Preserve Dock-owned catalogue, display and placement facts when the
        // engine connection changes; only About's CLI readiness comes from here.
        var context = settings.editor.context
        context.about = about
        context.readerDiagnostics = allReaders
        settings.update(context: context)
        composition.traceProjectionInstalled(.settings)
    }
    /// One Deck press owns its count, even if a second press overlaps it.
    private final class MemberRefreshBatch {
        var pending = 0
        var started = 0
    }
    /// Owner D277 (CKP-ENG-27): the cockpit's Refresh is the widget ring's per-member re-read; `all` asks for every
    /// stable member. Unknown keys and unstable members change nothing (activateMember guards both).
    func refreshFromCockpit(_ key: String) {
        guard key == "all" else { activateMember(key); return }
        let batch = MemberRefreshBatch()
        for member in composition.accountMembers.members where member.isStable {
            activateMember(member.id, batch: batch)
        }
    }
    private func isVisibleForRefresh(_ id: String) -> Bool {
        // The admitted engine snapshot retains hidden members. Visibility belongs to Settings.
        let snapshot = composition.presentedContent.snapshot
        guard let preferences = settings.editor.snapshot?.preferences else { return false }
        let visible = try? preferences.withoutUnstableMemberChoices(snapshot.subscriptions)
            .presentedSubscriptionIDs(snapshot.inputs.map(\.id))
        return visible?.contains(id) == true
    }
    private func activateMember(_ id: String, batch: MemberRefreshBatch? = nil) {
        guard !terminating, !lifecyclePaused,
              isVisibleForRefresh(id) else { return }
        guard !memberRefreshInFlight.contains(id) else { return }
        _ = composition.dock.sweepRefresh(id)
        var handedOff = false
        defer { if !handedOff { composition.dock.resolveRefreshReadout(id) } }
        guard let member = composition.accountMembers.members.first(where: { $0.id == id && $0.isStable }),
              let delivery = composition.store.snapshot.delivery, composition.client.isCurrent(delivery) else { return }
        guard let adapter = memberRefreshAdapter else { unavailableMemberRefreshes.insert(id); renderMenu(); return }
        let admission = adapter.admission(for: member, delivery: delivery, now: Date())
        guard admission == .ready else {
            if admission == .unavailable { unavailableMemberRefreshes.insert(id) }
            else { unavailableMemberRefreshes.remove(id) }
            renderMenu(); return
        }
        unavailableMemberRefreshes.remove(id)
        memberRefreshInFlight.insert(id)
        currentCockpitPage?()?.updateMemberRefreshInFlight(true)
        handedOff = true
        batch?.pending += 1
        Task { @MainActor [weak self, weak adapter] in
            guard let self else { return }
            var landed = true
            defer {
                self.memberRefreshInFlight.remove(id)
                self.currentCockpitPage?()?.updateMemberRefreshInFlight(!self.memberRefreshInFlight.isEmpty)
                if !landed { self.composition.dock.resolveRefreshReadout(id) }
                if let batch {
                    batch.pending -= 1
                    if batch.pending == 0, batch.started > 0, self.composition.store.snapshot.delivery == delivery,
                       self.composition.client.isCurrent(delivery) {
                        self.recordRefresh(Self.startedRefreshes(batch.started))
                    }
                }
            }
            guard let adapter, !self.terminating, !self.lifecyclePaused,
                  self.composition.client.isCurrent(delivery),
                  self.isVisibleForRefresh(id),
                  self.composition.accountMembers.members.contains(where: {
                      $0.id == id && $0.isStable && $0.rowID == member.rowID && $0.source == member.source &&
                      $0.account.subscriptionRef == member.account.subscriptionRef && $0.account.accountLocator == member.account.accountLocator
                  }),
                  adapter.admission(for: member, delivery: delivery, now: Date()) == .ready else { landed = false; return }
            do {
                if let batch, let adapter = adapter as? AppServerMemberRefreshAdapter {
                    try await adapter.request(member: member, delivery: delivery) { batch.started += 1 }
                } else {
                    try await adapter.request(member: member, delivery: delivery)
                }
            }
            catch {
                landed = false
                guard !self.terminating, self.composition.client.isCurrent(delivery),
                      self.isVisibleForRefresh(id) else { return }
                self.unavailableMemberRefreshes.insert(id); self.renderMenu()
            }
        }
    }
    /// Core preferences share the exact foundation store used by Settings.
    public func coreSnapshot() async -> FoundationCorePreferences? { await foundationStore.coreSnapshot() }
    @discardableResult public func updateCore(_ value: FoundationCorePreferences, expectedRevision: UInt64? = nil) async throws -> SettingsSnapshot {
        try await foundationStore.updateCore(value, expectedRevision: expectedRevision)
    }
    var currentSettingsContext: SettingsPageContext { settings.editor.context }
    /// Checks drive the app's own Settings coordinator (the one the Dock catalogue reports to).
    func updateHistoryDiagnostics(_ bindings: [WireCockpitUsageBinding]) {
        let counts = TEDiagnosticsSection.sessionCounts(bindings)
        var context = settings.editor.context
        guard context.unconfirmedSessions != counts else { return }
        context.unconfirmedSessions = counts
        settings.update(context: context)
    }

    var settingsCoordinatorForChecks: SettingsApplicationCoordinator { settings }
    private var pendingDesktopNotice: (WireDesktopNoticeForm, String, String?)?

    func openDesktopNotice(_ form: WireDesktopNoticeForm, subscription: String, locator: String? = nil) {
        pendingDesktopNotice = (form, subscription, locator)
        revealDesktopNoticeIfReady()
    }

    private func noticeScope(subscription: String, locator: String?) -> TEDeckScope {
        guard let member = composition.accountMembers.members.first(where: { $0.id == subscription }),
              member.isStable, member.subscriptionRef != nil || locator != nil,
              locator == nil || (member.account.accountLocator ?? "") == locator,
              member.account.lastFailure?.code != .notSignedIn,
              !composition.isHidden(member.id), !composition.isHidden(member.rowID),
              !member.row.invalid, member.row.state != .needsConsent, member.row.state != .needsKeychain,
              member.row.consent == .allowed || member.row.consent == .implicit || member.row.consent == .notRequired
        else { return .all }
        return .subscription(member.id)
    }

    private func revealDesktopNoticeIfReady() {
        guard let (form, subscription, locator) = pendingDesktopNotice, !terminating, !firstRunHoldsLaunch,
              let lifecycle = lifecycleState, settingsAvailable else { return }
        if lifecyclePaused, form != .diagnostics {
            // Only an overview can open without readings. Keep a named click until the
            // current delivery arrives or the engine reports that it cannot read.
            guard form == .deck, cockpitEntryEnabled, !onboardingUnresolved else { return }
            switch lifecycle.presentation {
            case .unavailable: break
            case .recovering where subscription.isEmpty: break
            default: return
            }
            pendingDesktopNotice = nil
            presentConsole(rackEntrance: false, openPoint: nil, acted: actedNow(openPoint: nil), fromMenu: false)
            selectTEDeckScope?(.all)
            return
        }
        if form == .deck, !subscription.isEmpty {
            let snapshot = composition.store.snapshot
            guard let delivery = snapshot.delivery, snapshot.acceptedRows?.delivery == delivery,
                  composition.client.isCurrent(delivery) else { return }
        }
        pendingDesktopNotice = nil
        switch form {
        case .deck:
            let scope = subscription.isEmpty ? TEDeckScope.all : noticeScope(subscription: subscription, locator: locator)
            teEntry.handle(.noticeDeck(scope), display: teStatusDisplay)
        case .glance:
            teEntry.handle(.menuOpenGlance, display: teStatusDisplay)
        case .diagnostics:
            Task { await presentSettings(paneID: "diagnostics") }
        case .unknown:
            break
        }
    }

    public func presentSettings(paneID: String? = nil) async { await settingsHost.present(paneID: paneID) }
    /// b8-owner-55 (D549): the cockpit's empty state: Settings › Subscriptions, then the row or section the page named
    /// (`supported`, `detected` or a detected tool's id), highlighted.
    /// #2976: a tool whose quota waits for consent opens its own consent on the first-run page instead.
    public func presentSettingsRow(_ key: String) async {
        if waitsForQuotaConsent(key), let firstRunFlow { await firstRunFlow.openFirstRun(tool: key); return }
        await settingsHost.present(paneID: "subscriptions", origin: .userInitiated,
                                   teSubscriptionsAllowed: key != "supported" && key != "detected", subscriptionFocus: key)
    }
    private func waitsForQuotaConsent(_ tool: String) -> Bool {
        let consent = scopeConsentEntry.controller
        return consent.quotaConsentScope(forTool: tool) != nil && !consent.isQuotaReading(tool)
    }
    /// The widget shows its empty station while no tool is read. That is the first run's page as long as a tool waits for
    /// consent or none was found; with a tool already allowed, the reason is in Settings.
    func openEmptyWidgetTarget() {
        if !openConsentFromEmptySurface() { settingsHost.action() }
    }
    /// The one row of an empty Glance, by the same rule; otherwise it adds a subscription in Settings.
    func openEmptyGlanceTarget() {
        if !openConsentFromEmptySurface() { Task { await settingsHost.present(paneID: "subscriptions", origin: .userInitiated) } }
    }
    private func openConsentFromEmptySurface() -> Bool {
        let consent = scopeConsentEntry.controller
        let tools = consent.settingsTools.map(\.tool)
        guard let firstRunFlow, consent.facts != nil,
              tools.contains(where: waitsForQuotaConsent) || !tools.contains(where: consent.isQuotaReading) else { return false }
        Task { await firstRunFlow.openFirstRun() }
        return true
    }
    /// G3-46: a squeezed status item has no visible icon anchor. The cockpit uses the notch edge
    /// on the status item's display for that fallback (D378).
    /// Build 5 (owner 11-25): resolved by `StatusItemAnchor` from the button window's rect, accepted only once the menu
    /// bar has placed it, and the click that opened the cockpit, so a parking frame or another display's copy of the
    /// item never becomes the anchor.
    /// Build 6 (owner 11-27): the copy on the display the user acted on (`StatusItemAnchor.placement`); a copy behind
    /// the notch never anchors, so the red button no longer opens the cockpit just left of the notch.
    var cockpitAnchor: CGRect? {
        // macrev2-1362-3: a hidden item (every copy hidden) still gets the per-display fallback from `placement`.
        guard let status, status.isVisible, status.button != nil else { return nil }
        return cockpitPlacement?.anchor
    }
    /// D627 (owner 12-08): the display the attached cockpit uses: the clicked copy's display while that click is
    /// current, else the display of the trigger (`cockpitActedDisplayPoint`: the widget's for every open that is not a
    /// click on the icon). Never the status item window's own display, which follows the last active menu bar.
    var cockpitStatusScreen: CGRect? {
        if let display = cockpitPlacement?.display { return display.frame }
        return cockpitActedDisplayPoint().flatMap { StatusItemAnchor.display(at: $0, in: statusDisplays()) }?.frame
    }
    private var cockpitPlacement: StatusItemAnchor.Placement? {
        guard let button = status?.button else { return nil }
        // macrevc-1283-1: every reported copy carries whether it is drawn, so an occluded one never anchors.
        let hidden = statusItemHidden
        let (window, copies, hosted) = statusCopiesNow()
        return StatusItemAnchor.placement(window: window, copies: copies,
                                          // macrev2-1362-3 round 2: hidden on every display, the click's old rect is no evidence of a copy now; the acted-on
                                          // display (the click's) takes the per-display fallback instead.
                                          click: hidden ? nil : statusClickAnchor, actedAt: cockpitActedDisplayPoint(),
                                          itemWidth: button.bounds.width, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness,
                                          menuBarItems: { self.statusMenuBarItems() }, sightings: hidden ? liveSightings(hosted) : statusSightings)
    }
    /// D518: where the icon was last seen fully shown, per display (`StatusItemAnchor.Sightings`).
    private(set) var statusSightings = StatusItemAnchor.Sightings()
    private var lastStatusDiagnostic = ""
    /// D518: every reported copy updates the sightings; a change is logged for the diagnostics export (build 8 proves
    /// whether the one status window moves between menu bars: frame, screen number, drawn, occlusion, the table).
    private func observeStatusCopies(window: StatusItemAnchor.Known?, copies: [StatusItemAnchor.Known]) {
        let displays = statusDisplays(), menuHeight = NSStatusBar.system.thickness
        // Undrawn reports first: when AppKit and the window server disagree about one display, a drawn report wins.
        let all = (window.map { [$0] } ?? []) + copies
        for copy in all.filter({ !$0.drawn }) + all.filter(\.drawn) { statusSightings.observe(copy, displays: displays, menuHeight: menuHeight) }
        let real = status?.button?.window
        let frame = window?.rect ?? .zero
        let screen = (real?.screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
        let line = "display statusFrame=\(Int(frame.minX)),\(Int(frame.minY)),\(Int(frame.width)),\(Int(frame.height)) screen=\(screen)"
            + " drawn=\(window?.drawn == true ? 1 : 0) occlusion=\(real?.occlusionState.rawValue ?? 0) copies=\(copies.count)"
            + " sightings=\(statusSightings.summary.isEmpty ? "none" : statusSightings.summary)"
        guard line != lastStatusDiagnostic else { return }
        lastStatusDiagnostic = line
        DiagnosticsLog.shared.info("cockpit", line)
    }
    /// D627 (owner 12-08, supersedes D518's "a display that shows the icon"): the target of an open is its own acted-on
    /// display, never another display that shows the icon, the display last attached to or the active menu bar's. A
    /// click on the icon is remembered as a sighting on its display (the icon there, `placement`).
    private func chooseTarget(_ raw: StatusItemAnchor.Acted) -> StatusItemAnchor.Acted {
        if let click = statusClickAnchor {
            statusSightings.observe(click: click, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness)
        }
        return raw
    }
    /// macrev2-1362-4: while AppKit's own check says the item is hidden everywhere, the remembered table is not trusted,
    /// but the window server's live hosted copies are (they carry their own on-screen state).
    private func liveSightings(_ hosted: [StatusItemAnchor.Known]) -> StatusItemAnchor.Sightings {
        var live = StatusItemAnchor.Sightings()
        for copy in hosted { live.observe(copy, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness) }
        return live
    }
    /// Test seam: the button window's rect and drawn state (nil reads the real button window).
    var statusWindowOverride: (@MainActor () -> StatusItemAnchor.Known?)?
    /// Test seam: the window server's status-layer windows (production: `StatusItemAnchor.systemHostedItems`).
    var statusHostedItems: @MainActor () -> [StatusItemAnchor.HostedItem] = { StatusItemAnchor.systemHostedItems() }
    /// Every copy of the item known now, each with whether it is drawn: AppKit's button window, AppKit's other status
    /// windows, and (D518, probe v2) our copy on each menu bar among the hosted status windows, found from the button
    /// window's rect, drawn or not (macrev2-1362-4). While the item is hidden on every display (`statusItemHidden`, from
    /// AppKit's windows) no AppKit copy counts as drawn; a hosted copy keeps the window server's own on-screen state.
    /// Every call updates the sightings.
    private func statusCopiesNow() -> (window: StatusItemAnchor.Known?, copies: [StatusItemAnchor.Known], hosted: [StatusItemAnchor.Known]) {
        guard let button = status?.button else { return (nil, [], []) }
        let hidden = statusItemHidden
        let reported = statusWindowOverride?() ?? button.window.map { window in
            StatusItemAnchor.Known(window.convertToScreen(button.convert(button.bounds, to: nil)), drawn: Self.drawn(window))
        }
        let window = reported.map { StatusItemAnchor.Known($0.rect, drawn: !hidden && $0.drawn) }
        let appKit = (statusCopyFrames?() ?? otherStatusWindowFrames(button: button)).map { StatusItemAnchor.Known($0.rect, drawn: !hidden && $0.drawn) }
        var hosted = [StatusItemAnchor.Known]()
        if let own = reported {
            hosted = StatusItemAnchor.hostedCopies(of: own.rect, items: statusHostedItems(), displays: statusDisplays(),
                                                   menuHeight: NSStatusBar.system.thickness)
        }
        let copies = appKit + hosted
        observeStatusCopies(window: window, copies: copies)
        return (window, copies, hosted)
    }
    /// Test seam: other apps' status items on screen (production: the window server's list).
    var statusMenuBarItems: @MainActor () -> [CGRect] = { StatusItemAnchor.systemMenuBarItems() }
    /// The frames of the item's other status-bar windows (one per menu bar with separate Spaces), when AppKit lists them.
    private func otherStatusWindowFrames(button: NSStatusBarButton) -> [StatusItemAnchor.Known] {
        statusItemWindows().filter { $0 !== button.window && abs($0.frame.width - button.bounds.width) < 1 }
            .map { StatusItemAnchor.Known($0.frame, drawn: Self.drawn($0)) }
    }
    private static func drawn(_ window: NSWindow) -> Bool { window.isVisible && window.occlusionState.contains(.visible) }
    /// Test seam: the other copies' frames and drawn state (nil reads the real status-bar windows).
    var statusCopyFrames: (@MainActor () -> [StatusItemAnchor.Known])?
    /// b8-owner-20: where the latest open acted: the red button's press, the status-item press, else the pointer at the
    /// open (shortcut, menu item, reopen; a kept launch open keeps the one taken when it was kept). Recorded with the
    /// display's identity (macrev2-1362-1), so a relayout (display change, swap, wake) stays on that display while it
    /// is connected; a bring-forward of a shown cockpit keeps it (macrev2-1362-2).
    private(set) var cockpitActed: StatusItemAnchor.Acted?
    /// The acted-on point of a launch open kept through the pause, replayed with it at ready (macrev2-1362-2).
    private var launchActed: StatusItemAnchor.Acted?
    /// Test seam for the pointer (production: the window server's cursor position).
    var statusPointerLocation: @MainActor () -> CGPoint = { NSEvent.mouseLocation }
    private func cockpitActedDisplayPoint() -> CGPoint? {
        let displays = statusDisplays()
        // D518 scenario 9: the display the cockpit is on was unplugged: placed again, on the widget's display (D627).
        if let acted = cockpitActed, !Self.connected(acted, displays) {
            cockpitActed = .at(widgetActedPoint(), displays: displays)
        }
        // D627: no recorded open (a put back, a detached cockpit's home): the widget's display.
        return StatusItemAnchor.actedPoint(cockpitActed, displays: displays, pointer: widgetActedPoint())
    }
    /// Test seam for the widget's frame on screen (production: the widget panel's, nil while it is hidden).
    var statusWidgetFrame: (@MainActor () -> CGRect?)?
    /// D627 (owner 12-08): where an open that is neither a click on the icon nor the widget's red button acts (shortcut,
    /// auto open, reopen, put back; a menu names its own display, `showConsole(menuDisplay:)`): the widget's display, at the widget's centre. Only with no widget on any
    /// display (turned off or hidden) the pointer's display. Never the key window's or the active menu bar's display.
    private func widgetActedPoint() -> CGPoint {
        let frame: CGRect?
        if let seam = statusWidgetFrame { frame = seam() } else { frame = composition.dock.widgetScreenFrame }
        if let frame, frame.width > 0, frame.height > 0 {
            let centre = CGPoint(x: frame.midX, y: frame.midY)
            if StatusItemAnchor.display(at: centre, in: statusDisplays()) != nil { return centre }
        }
        return statusPointerLocation()
    }
    private static func connected(_ acted: StatusItemAnchor.Acted, _ displays: [StatusItemAnchor.Display]) -> Bool {
        if let id = acted.display { return displays.contains { $0.id == id } }
        return StatusItemAnchor.display(at: acted.point, in: displays) != nil
    }
    private func actedNow(openPoint: CGPoint?) -> StatusItemAnchor.Acted {
        .at(openPoint ?? statusClickAnchor?.point ?? widgetActedPoint(), displays: statusDisplays())
    }
    /// Test seam for the press point; production reads the window server (`StatusItemAnchor.eventScreenPoint`).
    var statusPressLocation: @MainActor (NSEvent) -> CGPoint? = { StatusItemAnchor.eventScreenPoint($0) }
    /// The press on the status item that opened the cockpit; nil for every other entry and after the cockpit closes.
    /// A press becomes this only on its release over the item (`statusPress` holds it until then, so an aborted press
    /// never moves the anchor).
    private(set) var statusClickAnchor: StatusItemAnchor?
    private(set) var statusPress: StatusItemAnchor?
    var statusDisplays: @MainActor () -> [StatusItemAnchor.Display] = { StatusItemAnchor.Display.system() }

    /// Build 14c (G3-79): the screen point the latest open came from (the widget's ignition click). Nil for the menu
    /// bar icon, the status menu and shortcuts. A detached open goes to its display; attached (D627) the cockpit opens
    /// on that display, under the icon there, else from the notch, else left of the leftmost status item; it never
    /// moves to another display.
    var cockpitOpenPoint: CGPoint?
    /// P2-50: the Glance while it becomes the Deck (`growFromGlance`).
    private var pendingGlance: CockpitDeckPlacement.Entry?
    private var releasedGlance: CockpitDeckPlacement.Entry? {
        guard let frame = (teGlance as? TEGlanceWindow)?.releasedFrame else { return nil }
        return .glanceReleased(frame)
    }
    /// #2624: the TE Deck's own display is the target of its put back and of the place its drag snaps to (D627's widget
    /// display stays the web cockpit's).
    func deckTookDisplay(_ display: CGRect) {
        guard usesTEMenuBar else { return }
        statusClickAnchor = nil
        cockpitActed = chooseTarget(.at(CGPoint(x: display.midX, y: display.midY), displays: statusDisplays()))
    }
    /// D88: `fromStatusItem` is the menu bar icon's own click: the attached cockpit grows out of the icon.
    /// `openPoint` is the click that opened it elsewhere (the widget's ignition): a detached cockpit with no remembered
    /// place opens on that display, and so does an attached one (D627).
    public func showConsole(fromStatusItem: Bool = false, openPoint: CGPoint? = nil) {
        // Only the status item's own click knows which copy of the item was pressed.
        if !fromStatusItem { statusClickAnchor = nil }
        openConsole(rackEntrance: fromStatusItem, openPoint: fromStatusItem ? nil : openPoint)
    }

    /// D881: an open from a menu (or from the mark with no Glance) acts on the display where it was used, whether the
    /// Deck was left attached or detached: that display's last place, else under the mark there. Nil: the D627 display.
    func showConsole(menuDisplay: CGRect?) {
        statusClickAnchor = nil
        let acted = menuDisplay.map { StatusItemAnchor.Acted.at(CGPoint(x: $0.midX, y: $0.midY), displays: statusDisplays()) }
        openConsole(rackEntrance: false, openPoint: nil, kept: acted)
    }

    private func openConsole(rackEntrance: Bool, openPoint: CGPoint?, kept: StatusItemAnchor.Acted? = nil) {
        guard cockpitEntryEnabled, !terminating else { return }
        if lifecyclePaused {
            // An OS pause (sleep, lock, displays off) keeps refusing; only the launch keeps the click.
            guard inLaunchPause else { return }
            launchOpen = (rackEntrance, openPoint); launchActed = kept ?? actedNow(openPoint: openPoint)
            refreshStatusTooltip()
            return
        }
        let acted = kept ?? actedNow(openPoint: openPoint)
        // Opened before the lifecycle started: its launch pause hides the console, so the ready reopens it.
        if !lifecycleEverReady { launchOpen = (rackEntrance, openPoint); launchActed = acted }
        presentConsole(rackEntrance: rackEntrance, openPoint: openPoint, acted: acted, fromMenu: kept != nil)
    }

    private func presentConsole(rackEntrance: Bool, openPoint: CGPoint?, acted: StatusItemAnchor.Acted, fromMenu: Bool) {
        cockpitOpenPoint = openPoint
        // A Deck whose close still runs is closed, as the entry rule counts it: this open aims at its own display.
        let showing = console?.isShowing == true && console?.isClosing != true
        if console?.isDetached == true, !usesTEMenuBar, !fromMenu || showing {
            // D627: a detached cockpit's attached home (put back, catch zone, rack) is the widget's display, whatever
            // opened it. The TE Deck has a place on every display, so it opens on the display of the press (#2624).
            cockpitActed = nil
        } else if !showing || cockpitActed == nil {
            // macrev2-1362-2: bringing a shown cockpit forward (shortcut, menu, reopen) keeps the display it was opened on.
            // D627: the trigger's display (a click: the clicked one; the red button: the widget's; else the widget's).
            cockpitActed = chooseTarget(acted)
        }
        composition.dock.acknowledgeCockpitOpening()
        if console == nil {
            console = makeConsole?(composition) ?? EngineRowsConsole(composition: composition)
            console?.onShowingChanged = { [weak self] in self?.cockpitPresentationChanged() }
        }
        if let value = composition.latestSettings { console?.applySettings(value) }
        console?.growFromGlance(pendingGlance)
        console?.show(fromStatusItem: rackEntrance && console?.isDetached != true)
        currentCockpitPage?()?.updateMemberRefreshInFlight(!memberRefreshInFlight.isEmpty)
        currentCockpitPage?()?.setUpdateAvailable(appUpdateAvailable)
        refreshStatusTooltip()
    }
    /// D88: the cockpit opened, closed, detached or was put back: the icon highlight and the one-time
    /// detach / put-back hints follow.
    /// Sol G1 (D695): the Deck became visible without a press (a slow open completing, a Space change); a Glance on its
    /// display closes. Called from the page's open and every presentation change.
    func teDeckBecameVisible() {
        // isShowing, not isVisibleToUser: at the page's open the window server may not have reported it yet.
        guard usesTEMenuBar, let console, console.isShowing else { return }
        teEntry.deckBecameVisible(display: teDisplay(at: console.deckFrame.map { CGPoint(x: $0.midX, y: $0.midY) }))
    }
    private func cockpitPresentationChanged() {
        teDeckBecameVisible()
        // The user closed a cockpit opened before the lifecycle started: the ready does not bring it back. A hide by
        // the launch pause itself runs while paused and keeps the open.
        if console?.isShowing != true, !lifecyclePaused {
            launchOpen = nil
            teHelpPending = false
        }
        // D627: detached, the cockpit forgets the display and the click it was opened with; its put back goes to the
        // widget's display. The TE Deck keeps the display it stands on (`deckTookDisplay`).
        if console?.isDetached == true {
            if !usesTEMenuBar { cockpitActed = nil }
            statusClickAnchor = nil
        }
        // A closed cockpit forgets the click; the next open reads the item again.
        if console?.isShowing != true, launchOpen == nil { statusClickAnchor = nil }
        currentCockpitPage?()?.updateMemberRefreshInFlight(!memberRefreshInFlight.isEmpty)
        refreshStatusTooltip()
        dockHelp?.refresh()
        // b8-owner-27: the attach item's checkmark follows a detach or put back made anywhere else.
        renderMenu()
    }
    /// D204 v3 (G3-94): the ignition toggles the attached cockpit when it is already in front (D627: it opens on
    /// the widget's display, under the icon there, else from that menu bar's right edge). Detached, it always brings
    /// the cockpit to the front like a Dock icon (another Space: moved here; minimised: restored; closed: opened at its last
    /// position) and never closes it; the detached cockpit closes from its own title-strip close key.
    /// G3-94 was the attached case: the ignition's mouse-down closed the cockpit as an outside click, then its action
    /// (open-only) opened it again.
    func pressIgnition(at point: CGPoint) {
        guard cockpitEntryEnabled, !terminating, !lifecyclePaused || inLaunchPause else { return }
        if let console, console.isShowing, !console.isDetached, console.isInFront {
            console.requestClose(); refreshStatusTooltip(); return
        }
        statusClickAnchor = nil
        openConsole(rackEntrance: true, openPoint: point)
    }
    /// b8-owner-27: the menu bar menu's attach item; the same switch as the cockpit's own detach / put-back key.
    func toggleCockpitAttachment() {
        guard let console, console.isShowing else { return }
        console.setAttached(console.isAwayFromMark)
    }
    /// G3-40: the status icon toggles the cockpit where it is, attached or detached. Every other
    /// entry (menu item, shortcut, reopening the app) only ever opens; the ignition follows D204 (`pressIgnition`).
    func toggleConsole() {
        // A second click during launch takes the kept open back, like closing an open cockpit.
        if launchOpen != nil, lifecyclePaused { launchOpen = nil; statusClickAnchor = nil; refreshStatusTooltip(); return }
        // b9-owner-81: a detached cockpit that is open but not in front (covered, another app active) comes to the front
        // like the widget's red ignition does; only a click on one already in front closes it.
        let clearing = currentCockpitPage?()?.isClearingAfterClose == true
        if let console, console.isShowing {
            let reveal = clearing ? console.isClosing : console.isDetached && !console.isInFront
            if reveal {
                showConsole(fromStatusItem: true)
            } else {
                console.requestClose()
                refreshStatusTooltip()
            }
        } else { showConsole(fromStatusItem: true) }
    }
    /// OS accessibility changes are presentation facts, never saved user choices.
    func updateSystemAccessibility(_ observed: SettingsEnvironment) {
        guard !terminating else { return }
        var current = settings.editor.environment
        current.reduceMotion = observed.reduceMotion
        current.reduceTransparency = observed.reduceTransparency
        current.increaseContrast = observed.increaseContrast
        current.macOSMajor = observed.macOSMajor
        settings.update(environment: current)
    }
    public func prepare() async {
        if loginServiceAdapter == nil, let bundle = Bundle(url: appBundleURL),
           bundle.bundleURL.standardizedFileURL == appBundleURL.standardizedFileURL,
           bundle.bundleURL.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL {
            // D164: a fresh profile shows the login item as unavailable and never touches the real one.
            loginServiceAdapter = CommunityLoginServiceAdapter(item: ProfileRoot.current.allowsLoginItem
                ? PulseLoginItem(bundle: bundle) : ProfileRoot.unavailableLoginItem())
        }
        if notificationAuthorizationService == nil, let bundle = Bundle(url: appBundleURL),
           bundle.bundleURL.standardizedFileURL == appBundleURL.standardizedFileURL,
           bundle.bundleURL.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL,
           bundle.bundleIdentifier != nil, bundle.bundleURL.pathExtension == "app" {
            notificationAuthorizationService = SystemNotificationAuthorizationService()
        }
        if shortcutRegistrar == nil, let bundle = Bundle(url: appBundleURL),
           bundle.bundleURL.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL, bundle.bundleURL.pathExtension == "app" {
            shortcutRegistrar = CarbonShortcutRegistrar()
        }
        if exportDiagnostics == nil, let bundle = Bundle(url: appBundleURL),
           bundle.bundleURL.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL, bundle.bundleURL.pathExtension == "app" {
            let helper = engineConfiguration.executableURL, environment = engineConfiguration.allowedEnvironment
            exportDiagnostics = { [weak self] language, about, window in
                let summary = about.diagnosticText
                let size = CockpitSize(self?.settings.editor.snapshot?.preferences.cockpitSize ?? .automatic)
                let cockpitLine = CockpitShellLayout.diagnosticLine(size: size, screens: CockpitScreenSelection.system()) ?? ""
                DiagnosticsExportFlow.present(language: language, window: window, inputs: {
                    DiagnosticsBundleInputs.live(helper: helper, helperEnvironment: environment, summary: summary, cockpitLine: cockpitLine)
                }, saved: { [weak self] file in self?.diagnosticsExportSaved(file, from: window) })
            }
        }
        if updateService == nil, let bundle = Bundle(url: appBundleURL),
           bundle.bundleURL.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL, bundle.bundleURL.pathExtension == "app" {
            updateService = AppUpdateServiceFactory.make(bundle: bundle)
        }
        let observedAuthorization = await notificationAuthorizationService?.authorization() ?? .unavailable
        guard !terminating else { return }
        notificationConsumer.observeAuthorization(observedAuthorization)
        var context = settings.editor.context
        context.capabilities.login = loginServiceAdapter?.observedState ?? .unavailable
        settings.editor.observeLogin = { [weak self] in self?.loginServiceAdapter?.observedState ?? .unavailable }
        context.capabilities.loginNotInApplications = loginServiceAdapter?.observedNotInApplications ?? false
        context.capabilities.loginTranslocated = loginServiceAdapter?.observedTranslocated ?? false
        context.notificationAuthorization = observedAuthorization
        context.observeWidgetConsumers(StaticDockPreviewHost.consumedSettingKeys)
        // D41: the Keychain card still asks for Keychain access. DOCK-3.8-53 (WP-15): any other unreadable card's button is
        // "重新读取", one foreground refresh, the same request as the menu's Refresh and a Settings row's Retry.
        composition.dock.cardActionRequested = { [weak self] id in
            guard let self else { return }
            let vendor = self.settings.editor.context.subscriptions.first { $0.id == id }?.vendor
            if self.scopeConsentEntry.controller.needsKeychainAccess, vendor == nil || vendor == "claude" {
                Task { await self.scopeConsentEntry.controller.allowKeychain() }
            } else if let vendor, self.scopeConsentEntry.controller.needsKeychainAccess(tool: vendor), vendor != "claude" {
                // D380: ZCode's Keychain card asks for its own Keychain choice the same way.
                Task { await self.scopeConsentEntry.controller.allowKeychain(tool: vendor) }
            } else if let tool = self.composition.accountMembers.members.first(where: { $0.id == id })?.rowID ?? vendor {
                self.retryReading(tool)
            } else {
                Task { await self.composition.refresh() }
            }
        }
        composition.dock.retryAnswer = { [weak self] id in
            guard let self, let tool = self.composition.accountMembers.members.first(where: { $0.id == id })?.rowID else { return nil }
            return self.retryAnswer(tool: tool, member: id)?.text
        }
        scopeConsentEntry.controller.onRetryNoticesChanged = { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, !self.terminating, self.liveStatusMenu != nil else { return }
                self.composition.dock.refreshOpenCard()
                self.renderMenu()
            }
        }
        // D87 slice 6: a row's "Retry" asks the engine for one foreground refresh, the same request as the menu's.
        scopeConsentEntry.view.rowActions.retry = { [weak self] tool in self?.retryReading(tool) }
        context.loginServiceObserved = true
        context.notificationServiceObserved = true
        context.capabilities.diagnosticsExportAvailable = exportDiagnostics != nil
        if context.refreshHistory == nil { context.refreshHistory = [] }
        context.capabilities.updateServiceAvailable = updateService != nil
        if updateService != nil {
            for key in [SettingKey.automaticUpdates, .updateStatus, .updateChannel] { context.unavailableControls.removeValue(forKey: key) }
            context.updateState = .notChecked
        }
        // The choice stays visible; a service macOS refuses gets an honest reason and the fallback row.
        if context.capabilities.login != .unavailable { context.unavailableControls.removeValue(forKey: .login) }
        else if context.capabilities.loginTranslocated { context.unavailableControls[.login] = .init("macOS is running ModelPlan from a temporary copy. Move it to Applications, then reopen it from there.", "macOS 正从临时副本运行 ModelPlan。请把它移到“应用程序”文件夹，再从那里重新打开。") }
        else if context.capabilities.loginNotInApplications { context.unavailableControls[.login] = .init("ModelPlan isn't in the Applications folder (for example opened from Downloads), so it can't be a login item.", "ModelPlan 不在“应用程序”文件夹里（例如从“下载”直接打开），所以不能设为登录项。") }
        else { context.unavailableControls[.login] = .init("Not available in this copy. Use Login Items in System Settings", "此副本不支持，请用系统设置里的登录项") }
        if notificationAuthorizationService != nil && observedAuthorization != .unavailable {
            context.unavailableControls.removeValue(forKey: .notificationConsent)
        } else { context.unavailableControls[.notificationConsent] = .init("Not available in this copy. Use Notifications in System Settings", "此副本不支持，请用系统设置里的通知") }
        for key in [SettingKey.websiteLink, .methodologyLink, .privacyLink, .repositoryLink, .feedback] {
            context.unavailableControls.removeValue(forKey: key)
        }
        // SET-9-18: the reset and official kinds are usable once delivery is wired.
        if composition.notificationDeliveryAvailable { context.observeNotificationDelivery(true) }
        // Dock, card and menu bar all read these through `applying(to:)` and `presentedSubscriptionIDs`.
        for key in [SettingKey.percentagePin, .order, .visible, .alias] {
            context.unavailableControls.removeValue(forKey: key)
        }
        // Language reaches every surface through `applySettings`; the menu bar reads its own display.
        for key in [SettingKey.language, .menuDisplay] { context.unavailableControls.removeValue(forKey: key) }
        context.capabilities.appCacheClearAvailable = true
        for key in [SettingKey.clearAppCache, .resetHints] { context.unavailableControls.removeValue(forKey: key) }
        if shortcutRegistrar != nil {
            context.unavailableControls.removeValue(forKey: .dockShortcut)
            // A build without the cockpit entry has nothing for this shortcut to open.
            if cockpitEntryEnabled { context.unavailableControls.removeValue(forKey: .openShortcut) }
            else { context.unavailableControls[.openShortcut] = .init("Unavailable until this build can open the Deck.", "这个版本还打不开完整面板。") }
        }
        // Project names reach the cockpit through `applySettings`, so the row is a real control.
        context.unavailableControls.removeValue(forKey: .projectNames)
        settings.update(context: context)
        shortcutRegistrar?.onPress = { [weak self] action in self?.performShortcut(action) }
        settings.editor.onHostRequest = { [weak self] request in self?.dispatchHostRequest(request) }
        if firstRunFlow == nil {
            firstRunFlow = try? CommunityConnectionFlow(application: settings,
                // The page may be up while the engine starts, fails or starts again; a lock or sleep takes it away.
                canPresent: { [weak self] in self?.settingsAvailable == true },
                showSettings: { [weak self] pane in await self?.settingsHost.present(paneID: pane) },
                activate: activateSettings,
                makeFirstRun: makeFirstRunSurface ?? { [settingsHost] _ in FirstRunWindowSurface(host: settingsHost) })
            firstRunFlow?.admit = { [weak self] in await self?.passFirstRunConsentGate() ?? false }
            firstRunFlow?.onSetupClosed = { [weak self] in self?.releasePrewarmOnce(); self?.renderMenu() }
            settingsHost.firstRunEngine = { [weak self] in self?.firstRunEngine ?? .looking }
            settingsHost.onFirstRunRetry = { [weak self] in self?.lifecycleCoordinator?.retryPending() }
            scopeConsentEntry.controller.onRetryTool = { [weak self] tool in self?.retryReading(tool) }
        }
        updateSystemAccessibility(SettingsWindowController.systemEnvironment())
        await settings.reload()
        guard !terminating else { return }
        await noticeSettingsRecoveryOnce()
        // Saved chords exist only after the store has loaded.
        if let preferences = settings.editor.snapshot?.preferences {
            registerShortcuts(openCockpit: preferences.openShortcut, toggleDock: preferences.dockShortcut)
        }
        // macrev2-1393-2 / ghglm-1393-1: the updater starts after the store has loaded, so a cold launch (no snapshot
        // before the reload) still starts it, once, with the saved choices. If the store could not be read, it starts
        // without scheduled checks on the packaged channel, so "Check for updates" still works.
        if let updateService {
            updateService.onStateChange = { [weak self] state, offer in self?.observeUpdate(state, offer: offer) }
            if let preferences = settings.editor.snapshot?.preferences {
                updateReminder.automaticChecks = preferences.automaticUpdates
                updateOfferChannel = preferences.updateChannel
                updateService.start(automaticChecks: preferences.automaticUpdates, channel: preferences.updateChannel)
                restorePendingUpdate(channel: preferences.updateChannel)
            } else {
                updateService.start(automaticChecks: false, channel: UpdateChannel.installed)
            }
        }
        if dockHelp == nil, !dockHelpSetupInProgress {
            dockHelpSetupInProgress = true
            let help = await DockHelpCoordinator.restored(dock: composition.dock, application: settings, statusAnchor: { [weak self] in
                guard let self, let status = self.status, status.isVisible,
                      let button = status.button, !button.isHiddenOrHasHiddenAncestor,
                      let window = button.window, window.isVisible, !window.isMiniaturized,
                      window.alphaValue > 0, window.occlusionState.contains(.visible) else { return nil }
                let frame = window.convertToScreen(button.convert(button.bounds, to: nil))
                guard !frame.isNull, !frame.isInfinite, frame.width > 0, frame.height > 0,
                      [frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite) else { return nil }
                return DockStatusHelpAnchor(frame: frame, sharing: window.sharingType, collection: window.collectionBehavior)
            }, cockpitAnchor: { [weak self] in self?.console?.attachmentHintAnchor },
               statusRequestID: { [weak self] in self?.statusHelpRequestID },
               statusDidDismiss: { [weak self] id in self?.statusHelpDidDismiss(id) })
            dockHelpSetupInProgress = false
            if terminating { await help?.dispose(); return }
            if dockHelp == nil { dockHelp = help }
            else { await help?.dispose() }
            if dockHelp?.isInstalled == true {
                if requestHelpMap == nil { requestHelpMap = { [weak self] in self?.dockHelp?.presentRequestedMap() == true } }
                var context = settings.editor.context
                context.capabilities.helpMapAvailable = true
                context.capabilities.helpMapUsesDock = true
                settings.update(context: context)
            }
        }
        renderMenu()
        interactionBinding?.install()
    }
    private var dockPresentationGateOpen: Bool {
        lifecycleState?.osGateOpen ?? true
    }

    func allowDockPresentation() {
        // No Quota Gauges before the first run was shown.
        guard settingsAvailable, !onboardingUnresolved, !setupActive,
              !lifecycleEverReady || !lifecyclePaused || composition.holdsReading else { return }
        composition.dock.setPresentationAllowed(true)
        interactionBinding?.start()
    }
    /// The saved mark is known: a set-up profile gets its widget, a first run keeps it away through `setupActive`.
    private func resolveOnboarding() {
        guard onboardingUnresolved else { return }
        onboardingUnresolved = false
        allowDockPresentation()
    }
    func startLifecycle(workspace: NotificationCenter = NSWorkspace.shared.notificationCenter,
                        local: NotificationCenter = .default,
                        lockEvents: NotificationCenter = DistributedNotificationCenter.default(),
                        displayIDs: @escaping @MainActor () -> Set<UInt32> = { SystemEvents.currentDisplayIDs() },
                        onConsole: @escaping @MainActor () -> Bool? = { SystemEvents.currentConsoleState() },
                        displaysAsleep: @escaping @MainActor (Set<UInt32>) -> Bool = { SystemEvents.allDisplaysAsleep($0) },
                        screenLocked: (@MainActor () -> Bool?)? = nil,
                        preparing: Bool = false) {
        guard !terminating else { return }
        if let lifecycleCoordinator {
            // `beginSetupAtLaunch` has run: `setupActive` now speaks for an unfinished setup.
            if !preparing { resolveOnboarding(); lifecycleCoordinator.finishPreparation() }
            return
        }
        let coordinator = AppLifecycleCoordinator(store: composition.store, client: composition.client)
        lifecycleCoordinator = coordinator
        onboardingUnresolved = preparing
        coordinator.onStateChange = { [weak self] previous, current in
            self?.applyLifecycle(previous: previous, current: current)
        }
        coordinator.onClockChange = { [weak self] in
            guard let self, !self.lifecyclePaused else { return }
            self.composition.resumeDeadlines()
        }
        coordinator.beforeStart = { [weak self] in
            guard let self, await self.passFirstRunConsentGate() else { return false }
            await self.announceReadExclusions()
            // The gate failed at launch and passed now, on a retry: the page that waited for it is due.
            if self.setupActive { Task { [weak self] in await self?.restoreFirstRunIfNeeded() } }
            return true
        }
        composition.heldReadingDidChange = { [weak self] in self?.heldReadingChanged() }
        coordinator.setActivityPaused(activityPaused)
        coordinator.observeSystem(workspace: workspace, local: local, lockEvents: lockEvents, displayIDs: displayIDs,
                                  onConsole: onConsole, displaysAsleep: displaysAsleep, screenLocked: screenLocked) {
            [weak self] signal in self?.cockpitSignalRelay.deliver(signal)
        }
        withdrawForLifecycle()
        if !preparing { coordinator.finishPreparation() }
    }

    /// The engine may start while preparation still runs, before Settings has loaded: read the saved choice then.
    private func announceReadExclusions() async {
        if !composition.hasReadExclusions {
            let saved = await foundationStore.snapshot().preferences.subscriptions.hiddenIDs
            if !composition.hasReadExclusions { composition.updateReadExclusions(saved) }
        }
        await composition.sendReadExclusions()
    }

    /// The first-run page has a list once the engine's facts are in. Before that it says what the engine does.
    private var firstRunEngine: SettingsWindowHost.FirstRunEngine {
        guard scopeConsentEntry.controller.facts == nil else { return .ready }
        guard case .unavailable(let reason) = lifecycleState?.presentation else { return .looking }
        // "Nothing was read" is only said of an engine that has not answered once since the launch.
        return reason == .engine && !engineAnswered ? .failed : .stopped
    }
    private var engineAnswered = false

    private func applyLifecycle(previous: AppLifecycleState, current: AppLifecycleState) {
        guard !terminating else { return }
        if current.delivery != nil { engineAnswered = true }
        defer { settingsHost.refreshFirstRun() }
        if previous.osGateOpen, !current.osGateOpen { gateClosures += 1 }
        if !waitingRetries.isEmpty {
            if current.presentation == .ready {
                let tools = waitingRetries
                waitingRetries.removeAll()
                refreshRetries(tools)
            } else {
                // What a press waits for changes with the state.
                holdRetries(waitingRetries, current)
            }
        }
        if current.presentation == .ready, previous.presentation != .ready {
            lifecycleEverReady = true
            composition.dock.resumeFromLifecycle()
            composition.resumeDeadlines()
            allowDockPresentation()
            cockpitRecovery?()
            dockHelp?.resume()
            revealPendingWidgetIfReadable()
            renderMenu()
            revealDesktopNoticeIfReady()
            if let open = launchOpen {
                launchOpen = nil
                let kept = launchActed; launchActed = nil
                if console?.isShowing != true, !firstRunHoldsLaunch {
                    openConsole(rackEntrance: open.rackEntrance, openPoint: open.openPoint, kept: kept)
                }
                refreshStatusTooltip()
            }
            Task { [weak self] in await self?.restoreFirstRunIfNeeded() }
        } else if (previous.presentation == .ready && current.presentation != .ready)
                    || (previous.osGateOpen && !current.osGateOpen) {
            withdrawForLifecycle()
        } else if !previous.osGateOpen && current.osGateOpen {
            allowDockPresentation()
            renderMenu()
            if setupActive || firstRunFlow?.interrupted == true { Task { [weak self] in await self?.restoreFirstRunIfNeeded() } }
        } else if previous.presentation != current.presentation, current.osGateOpen {
            // A failure or another attempt can change the message while presentation stays paused.
            renderMenu()
        }
        if case .unavailable = current.presentation, previous.presentation != current.presentation {
            revealDesktopNoticeIfReady()
        } else if current.presentation == .recovering, previous.presentation != .recovering {
            revealDesktopNoticeIfReady()
        }
    }

    /// Prewarmed pages subscribe here before the app begins observing OS conditions.
    let cockpitSignalRelay = CockpitSignalRelay()
    var cockpitSystemSignals: CockpitSystemSignalSource? {
        { [weak self] handler in self?.cockpitSignalRelay.subscribe(handler) ?? {} }
    }
    /// M4's activity observer sets an independent pause reason.
    public func setActivityPaused(_ paused: Bool) {
        activityPaused = paused; lifecycleCoordinator?.setActivityPaused(paused)
    }
    func stopLifecycle() async {
        guard let coordinator = lifecycleCoordinator else { return }
        await coordinator.stop()
    }
    private func withdrawForLifecycle() {
        guard !terminating else { return }
        if !dockPresentationGateOpen { launchOpen = nil }
        // Scrub before Dock suspension: its callbacks may synchronously rebuild the status menu.
        if let liveStatusMenu { LivePrivateMenus.scrub(liveStatusMenu) }
        statusHelpRequestID = nil
        spotlight.finish(.withdrawn)
        dockHelp?.suspend()
        // #2157 L4: a closed OS gate withdraws everything at once, a held reading too (a revoke can happen meanwhile).
        // With the gate open, the widget keeps its place for a reading held across the engine restart.
        if !dockPresentationGateOpen { composition.endHeldReading(privacy: true) }
        composition.suspendDeadlines()
        if !composition.holdsReading { composition.dock.pauseForLifecycle() }
        // Store sinks clear cockpit data at the delivery barrier. Keep the window through engine recovery.
        if !dockPresentationGateOpen {
            console?.hide()
            settingsHost.suspend()
            firstRunFlow?.suspend()
            // #3054: sleep, lock and no display close the Glance as they do the Deck. An engine restart leaves it open.
            // After the other windows, so that a keyboard none of them needs goes back.
            if let teGlance { teGlance.closeAtOnce(); teEntry.glanceDidClose() }
        } else {
            // The page can stay open through reader startup, failure and retry.
            if firstRunFlow?.isPresentingSetup != true { firstRunFlow?.suspend() }
            allowDockPresentation()
        }
        renderMenu()
    }
    /// A held reading started, or ended, while presentation is recovering.
    private func heldReadingChanged() {
        guard !terminating, lifecyclePaused, dockPresentationGateOpen else { return }
        if composition.holdsReading {
            composition.dock.resumeFromLifecycle()
            allowDockPresentation()
        } else {
            composition.dock.pauseForLifecycle()
        }
    }
    /// Presentation is ready again: the factory asks the cockpit to query once more.
    var cockpitRecovery: (@MainActor () -> Void)?
    /// D37: an unassigned chord registers nothing. Each outcome is recorded for that exact chord.
    private func registerShortcuts(openCockpit: ShortcutChord, toggleDock: ShortcutChord) {
        guard let shortcutRegistrar else { return }
        shortcutRegistrar.unregisterAll()
        var observations: [SettingsShortcutObservation] = []
        for (action, chord) in [(ShortcutAction.openCockpit, openCockpit), (.toggleDock, toggleDock)]
        where !chord.isUnassigned && (action != .openCockpit || cockpitEntryEnabled) {
            let outcome = chord.isValid ? shortcutRegistrar.register(chord, action: action) : .unavailable
            observations.append(.init(action: action, chord: chord, registration: outcome))
        }
        var context = settings.editor.context
        context.shortcutObservations = observations
        settings.update(context: context)
    }
    func performShortcut(_ action: ShortcutAction) {
        guard teStatusInputOwner == nil, NSApp?.keyWindow?.sheetParent == nil, NSApp?.modalWindow == nil else { return }
        // WP-17: the open-cockpit shortcut keeps its open during the launch pause like every other open entry.
        guard !terminating, !lifecyclePaused || (action == .openCockpit && inLaunchPause) else { return }
        switch action {
        case .openCockpit: openDeckEntry()
        // D56: the SET-9-05 widget slot is the Find Quota Gauges shortcut.
        case .toggleDock: findQuotaWidget()
        }
    }
    /// #2997: "Saved" is a line in Settings with "Show in Finder"; there is nothing to answer. Started without a window
    /// (the question after an unexpected quit), Settings opens on Diagnostics so the line is seen.
    func diagnosticsExportSaved(_ file: URL, from window: NSWindow?) {
        guard !terminating else { return }
        var context = settings.editor.context
        context.diagnosticsExportFile = file
        settings.update(context: context)
        if window == nil { Task { await settingsHost.present(paneID: "diagnostics", origin: .userInitiated) } }
    }
    private func dispatchHostRequest(_ request: SettingsHostRequest) {
        guard !terminating, let current = settings.editor.snapshot, request.revision == current.revision else { return }
        if let adapter = loginServiceAdapter {
            let result = adapter.handle(request, current: current, mayChangeLoginItem: true)
            if result != .unhandled {
                var context = settings.editor.context
                context.capabilities.login = adapter.observedState
                context.capabilities.loginFailureReason = adapter.registrationFailureReason
                settings.update(context: context)
            }
        }
        switch request.intent {
        case .notificationConsentChanged:
            let effect = notificationConsumer.committedConsent(request, snapshot: current)
            if case .requestAuthorization(let token) = effect, let service = notificationAuthorizationService {
                Task { [weak self] in
                    let observed = await service.requestAuthorization()
                    guard let self, !self.terminating else { return }
                    self.notificationConsumer.receivedAuthorization(observed, request: token)
                    var context = self.settings.editor.context
                    context.notificationAuthorization = self.notificationConsumer.policy.authorization
                    self.settings.update(context: context)
                }
            }
        case .openPublicLink(let link): if link == .feedback { openFeedback(from: settingsHost.window) } else { openPublicURL(link.url) }
        case .openSystemSettings(let pane): openSystemSettings(pane.url)
        case .action(.clearAppCache):
            confirmClearAppCache(current.preferences.language, settingsHost.window) { [weak self] confirmed in
                guard let self, confirmed, !self.terminating else { return }
                self.clearAppCache()
            }
        case .checkForUpdates: updateService?.checkNow()
        case .exportDiagnostics:
            guard let exportDiagnostics, let preferences = settings.editor.snapshot?.preferences else { return }
            exportDiagnostics(preferences.language, settings.editor.context.about, settingsHost.window)
        case .showExportedDiagnostics:
            if let file = settings.editor.context.diagnosticsExportFile { revealInFinder(file) }
        case .shortcutPreferencesChanged(let openCockpit, let toggleDock):
            registerShortcuts(openCockpit: openCockpit, toggleDock: toggleDock)
        case .firstRunShown:
            releasePrewarmOnce()
            renderMenu()
            // D56: once, when the first tool is read, show where the widget is.
            if hasReadings { revealFirstWidget() } else { pendingFirstWidget = true }
        default:
            // Shortcut, notification delivery and help actions remain explicitly deferred
            // in this draft until their owners supply production consumers.
            break
        }
    }
    var hasReadings: Bool { composition.provider.dockContent.dockRows.contains { !$0.accounts.isEmpty } }
    /// D531: the updater's outcome reaches Settings > About and the cockpit gear's update lamp (D532 option B).
    private func observeUpdate(_ state: SettingsUpdateState, offer: AppUpdateOffer?) {
        guard !terminating else { return }
        let lit = AppUpdateLamp.lit(after: state, wasLit: appUpdateAvailable)
        if lit != appUpdateAvailable { setAppUpdateAvailable(lit) }
        var context = settings.editor.context
        let previousAlert = teUpdateAlert
        let previousOffer = updateReminder.offer
        updateReminder.observe(state, offer: offer)
        if let channel = updateOfferChannel, updateReminder.offer != previousOffer {
            updateOfferMemory?.save(updateReminder.offer, channel: channel)
        }
        let offeredVersion = updateReminder.offer?.displayVersion
        let checked = updateService?.lastUpdateCheckDate
        let settingsChanged = context.updateState != state || context.availableUpdateVersion != offeredVersion
            || context.lastUpdateCheckDate != checked
        if settingsChanged {
            context.updateState = state; context.availableUpdateVersion = offeredVersion
            context.lastUpdateCheckDate = checked
            settings.update(context: context)
        }
        let reminderChanged = previousAlert != teUpdateAlert
        if reminderChanged { onTEReminderChange?() }
        guard settingsChanged || reminderChanged else { return }
        if usesTEMenuBar { renderMenu() }
    }
    private func restorePendingUpdate(channel: UpdateChannel) {
        guard let offer = updateOfferMemory?.load(channel: channel) else { return }
        updateReminder.restore(offer)
        var context = settings.editor.context
        context.availableUpdateVersion = updateReminder.offer?.displayVersion
        settings.update(context: context)
        onTEReminderChange?()
        if usesTEMenuBar { renderMenu() }
    }
    /// A committed Settings change reaches the updater: the automatic-check toggle and the channel.
    func applyUpdatePreferences(_ preferences: SettingsPreferences) {
        let previous = teUpdateAlert
        updateReminder.automaticChecks = preferences.automaticUpdates
        if let updateOfferChannel, updateOfferChannel != preferences.updateChannel {
            updateReminder.forget()
            updateOfferMemory?.save(nil, channel: preferences.updateChannel)
        }
        updateOfferChannel = preferences.updateChannel
        updateService?.apply(automaticChecks: preferences.automaticUpdates, channel: preferences.updateChannel)
        if previous != teUpdateAlert { onTEReminderChange?(); if usesTEMenuBar { renderMenu() } }
    }
    private func revealFirstWidget() {
        pendingFirstWidget = false
        allowDockPresentation()
        findQuotaWidget()
    }
    /// The first reading arrived after the first run was shown.
    private func revealPendingWidgetIfReadable() {
        guard pendingFirstWidget, !terminating, !lifecyclePaused, hasReadings else { return }
        revealFirstWidget()
    }
    /// E4: the first launch holds the cockpit prewarm until the first-run page is up.
    func releasePrewarmOnce() {
        guard !prewarmReleased else { return }
        prewarmReleased = true; releaseCockpitPrewarm?()
    }
    /// E6: the menu bar icon, the menu and a second launch bring the guide window back to the front.
    /// After a failed consent gate it is also the retry of the engine start that the gate held back.
    func reopenSetup() async {
        let held = setupActive
        await firstRunFlow?.reopenSetup()
        if held, !setupActive { lifecycleCoordinator?.retryPending() }
    }
    /// The same restore used by the real launch; it never grants access itself.
    public func restoreFirstRunIfNeeded() async { await firstRunFlow?.restoreFirstRunIfNeeded() }
    /// Completed profiles can start the engine during preparation. First run keeps the guide ahead of the engine.
    func startEngineAlongsidePreparation() async {
        guard let coordinator = lifecycleCoordinator,
              await foundationStore.snapshot().preferences.onboarding.completed, !terminating else { return }
        resolveOnboarding()
        LaunchTimingLog.shared.mark("engine-early-start")
        coordinator.enableEarlyExecution()
    }
    public func applicationDidFinishLaunching(_ notification: Notification) {
        LaunchTimingLog.shared.mark("did-finish-launching")
        AppDialog.watchClicks() // #2997: a dialog with no window opens on the display last clicked
        // Spec 5.3 D: off unless MODELPLAN_MAIN_THREAD_HANG_WATCHDOG=1 (or the debug default); never in test runs.
        MainThreadHangWatchdog.shared.startIfEnabled()
        NSApp.setActivationPolicy(.accessory)
        NSApp.mainMenu = applicationMenu
        NSApp.windowsMenu = applicationWindowMenu // D635
        startCrashFeedbackCheck()
        if accessibilityObserver == nil {
            accessibilityObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.updateSystemAccessibility(SettingsWindowController.systemEnvironment())
                }
            }
        }
        #if MODELPLAN_U6_DRIVE
        do { driveGuard = try U6DriveGuard.attach(ownsMenu: { [weak self] menu in
            guard let self else { return false }; return menu === self.liveStatusMenu || self.composition.dock.ownsDockMenu(menu)
        }, hasPrivateContent: { [weak self] in
            guard let value = self?.composition.provider.dockContent else { return false }
            return !value.dockRows.isEmpty || !value.menuRows.isEmpty
        }, privateTitle: { [weak self] in
            self?.composition.provider.dockContent.menuRows.first(where: { !$0.accounts.isEmpty })?.name.en
        },
           dockHost: composition.dock) } catch { NSApplication.shared.terminate(nil); return }
        #endif
        #if MODELPLAN_DOCK_NATIVE_JOURNEY
        installStatusItem(autosaveName: EngineRowsEntry.nativeJourneyProfile == nil ? ProfileRoot.current.statusItemAutosaveName : nil)
        #else
        installStatusItem(autosaveName: ProfileRoot.current.statusItemAutosaveName)
        #endif
        #if MODELPLAN_U6_DRIVE
        driveGuard?.observeStatusMenu(ownsStatusMenu: { [weak self] menu in
            guard let self else { return false }; return menu === self.status?.menu
        }, currentStatusMenu: { [weak self] in self?.liveStatusMenu },
           actionForItem: { item in item.action == #selector(EngineDockMenuApplication.refreshRows) ? .refresh : nil })
        #endif
        renderMenu()
        LaunchTimingLog.shared.mark("status-item")
        watchStatusItemVisibility()
        startLifecycle(preparing: true)
        Task {
            await startEngineAlongsidePreparation()
            await prepare(); guard !terminating else { return }
            LaunchTimingLog.shared.mark("prepared")
            await beginSetupAtLaunch()
            guard !terminating else { return }
            startLifecycle(); renderMenu(); revealDesktopNoticeIfReady()
            LaunchTimingLog.shared.mark("lifecycle-started")
        }
    }
    /// G3-22: a full menu bar hides the item behind the notch (the owner's Mac: occluded at
    /// x=769..801 of 1470). Test seam: nil reads the real status-item window.
    var statusItemVisibility: (@MainActor () -> Bool?)?
    /// Test seam for several displays: one entry per status-item window, true when that window is on screen.
    var statusWindowVisibilities: (@MainActor () -> [Bool])?
    private(set) var statusItemHidden = false
    /// G3-57: the last length written, so the gate does not rely on what the item reads back, and a one-shot flag that
    /// makes the next render write title, position and length again (a display change or a window coming back on screen
    /// leaves the other display's copy of the item with stale content, which the unchanged-value gates would never fix).
    private var appliedStatusLength: CGFloat?
    private var forceStatusRewrite = false
    /// G3-122: decides the shown title; a projection gap keeps the last number.
    private var statusTitle = StatusTitleKeeper()
    /// D377 option C: the automatic display's decision, the display-change counter it retries on, and its red dot.
    private var statusAuto = StatusAutoDisplay()
    private var displayEpoch = 0
    private(set) var statusAutoMode: StatusAutoMode = .iconOnly
    /// b7-owner-11a: the colour of the automatic number now on the button, and whether it is an attributed title.
    private var statusAutoTone: StatusAutoDisplay.Tone?
    private var statusAutoAttributed = false
    var statusAutoTitleToneForTesting: StatusAutoDisplay.Tone? { statusAutoTone }
    let usedUpDot = StatusUsedUpDotView(frame: .zero)
    private var statusCompactFontApplied = false
    private var statusAutoArmedFor: Date?
    private var cancelStatusAuto: (() -> Void)?
    /// Test seam like `statusHoldSchedule`, for Automatic reading expiry and squeeze transitions.
    var statusAutoSchedule: @MainActor (_ seconds: TimeInterval, _ fire: @escaping @MainActor () -> Void) -> () -> Void = { seconds, fire in
        let task = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(Int64((max(0, seconds) * 1_000).rounded(.up)))) } catch { return }
            guard !Task.isCancelled else { return }
            fire()
        }
        return { task.cancel() }
    }
    /// At the next Automatic deadline, re-check the window and render the item.
    private func armStatusAutoRecheck(now: Date) {
        let deadline = terminating ? nil : statusAuto.pendingDeadline
        guard deadline != statusAutoArmedFor else { return }
        cancelStatusAuto?(); cancelStatusAuto = nil; statusAutoArmedFor = deadline
        guard let deadline else { return }
        cancelStatusAuto = statusAutoSchedule(max(0, deadline.timeIntervalSince(now))) { [weak self] in
            guard let self, !self.terminating else { return }
            self.cancelStatusAuto = nil; self.statusAutoArmedFor = nil
            self.checkStatusItemVisibility(); self.renderMenu()
        }
    }
    /// macrev2-976-2: arms `fire` after `seconds`; the result cancels it. Test seam with a fake clock.
    var statusHoldSchedule: @MainActor (_ seconds: TimeInterval, _ fire: @escaping @MainActor () -> Void) -> () -> Void = { seconds, fire in
        let task = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(Int64((max(0, seconds) * 1_000).rounded(.up)))) } catch { return }
            guard !Task.isCancelled else { return }
            fire()
        }
        return { task.cancel() }
    }
    private var statusHoldArmedFor: Date?
    private var cancelStatusHold: (() -> Void)?
    /// The kept number has a hard end: at the hold deadline one render runs, which drops it if the gap is still open.
    /// A new value, a definitive icon-only state or termination cancels the wake-up.
    private func armStatusHoldExpiry(now: Date) {
        let deadline = terminating ? nil : statusTitle.holdDeadline
        guard deadline != statusHoldArmedFor else { return }
        cancelStatusHold?(); cancelStatusHold = nil; statusHoldArmedFor = deadline
        guard let deadline else { return }
        cancelStatusHold = statusHoldSchedule(deadline.timeIntervalSince(now)) { [weak self] in
            guard let self, !self.terminating else { return }
            self.cancelStatusHold = nil; self.statusHoldArmedFor = nil
            self.statusHoldExpired()
        }
    }
    /// The hold deadline passed: re-render the item (and a detached test button through the same writer).
    func statusHoldExpired() {
        renderMenu()
        onStatusHoldExpired?()
    }
    /// Test seam: a caller rendering a detached button re-applies it here.
    var onStatusHoldExpired: (() -> Void)?
    private var lastStatusRewrite = Date.distantPast
    /// At most one forced rewrite every two seconds: a rewrite re-measures the item, which must not feed back into itself.
    func rewriteStatusContent(now: Date = Date()) {
        guard now.timeIntervalSince(lastStatusRewrite) >= 2 else { return }
        MainThreadActivityBreadcrumb.push("rewriteStatusContent"); defer { MainThreadActivityBreadcrumb.pop() }
        lastStatusRewrite = now; forceStatusRewrite = true; renderMenu()
    }
    /// G3-57: with more than one display macOS keeps a status-item window per display's menu bar, and the button's
    /// own window is only one of them (often the one on a display where the bar is full, or that shows no menu bar).
    /// The icon counts as visible when its window is on screen on ANY display; nil when no window is known.
    static func anyWindowVisible(_ states: [Bool]) -> Bool? { states.isEmpty ? nil : states.contains(true) }
    private func statusItemWindows() -> [NSWindow] {
        var windows = [NSWindow]()
        if let own = status?.button?.window { windows.append(own) }
        for window in NSApp.windows where String(describing: type(of: window)).contains("StatusBar") && !windows.contains(where: { $0 === window }) { windows.append(window) }
        return windows
    }
    /// Build 6 (owner 11-27): a window behind the notch is not visible even when AppKit says it is drawn, and a display
    /// without a window of its own counts through its projected copy (`StatusItemAnchor.copyVisibilities`).
    private func realStatusWindowVisibilities() -> [Bool] {
        StatusItemAnchor.copyVisibilities(windows: statusItemWindows().map { window in
            (frame: window.frame, drawn: Self.drawn(window))
        }, itemWidth: status?.button?.bounds.width, displays: statusDisplays(), menuHeight: NSStatusBar.system.thickness)
    }
    private var statusOcclusionObserver: NSObjectProtocol?
    private func watchStatusItemVisibility() {
        statusOcclusionObserver = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification,
                                                                        object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                guard let self, let window = note.object as? NSWindow, self.statusItemWindows().contains(where: { $0 === window }) else { return }
                self.checkStatusItemVisibility()
                if window.occlusionState.contains(.visible) { self.rewriteStatusContent() }
            }
        }
        statusScreenObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.displayParametersChanged() }
        }
        // Give the menu bar a few seconds to lay the item out before telling the user.
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(3))
            self?.checkStatusItemVisibility()
        }
    }
    private var statusScreenObserver: NSObjectProtocol?
    /// Spec 5.3 B: the re-verify after a display change runs on settled frames (750 ms after the last change, then once
    /// more 2 s later), not on every notification of the burst. Test seam: `displayRecheckSchedule`.
    var displayRecheckSchedule: DisplayChangeRecheck.Schedule = DisplayChangeRecheck.sleepSchedule
    private lazy var displayRecheck = DisplayChangeRecheck(schedule: { [weak self] delay, fire in
        self?.displayRecheckSchedule(delay, fire) ?? {}
    }, settled: { [weak self] in
        guard let self, !self.terminating else { return }
        self.rewriteStatusContent(); self.checkStatusItemVisibility()
        self.renderPendingDisplayRewrite()
    }, followUp: { [weak self] in
        guard let self, !self.terminating else { return }
        self.checkStatusItemVisibility()
        self.renderPendingDisplayRewrite()
    })
    /// macrevc-1184-1: a display change marks the next render as a rewrite and bumps the epoch, but the throttled
    /// rewrite and an unchanged visibility can both skip rendering. The settled display must always reach one render,
    /// or the Automatic retry deadline (the epoch-based one-minute retry) stays unarmed.
    private func renderPendingDisplayRewrite() {
        if forceStatusRewrite { renderMenu() }
    }
    /// One display-parameter notification: the next render rewrites the item's content (G3-57), the check waits.
    func displayParametersChanged() {
        guard !terminating else { return }
        forceStatusRewrite = true; displayEpoch += 1
        // The item moves with the displays; a click on the old arrangement no longer names it.
        statusClickAnchor = nil
        // D518: every remembered sighting was measured in the old arrangement.
        statusSightings.expire()
        displayRecheck.displaysChanged()
    }
    /// Shows the one-line notice in the widget menu and Settings while the item is covered; clears it when visible.
    func checkStatusItemVisibility() {
        guard !terminating else { return }
        MainThreadActivityBreadcrumb.push("checkStatusItemVisibility"); defer { MainThreadActivityBreadcrumb.pop() }
        let visible = statusItemVisibility.map { $0() } ?? Self.anyWindowVisible(statusWindowVisibilities?() ?? realStatusWindowVisibilities())
        let hidden = visible == false
        guard hidden != statusItemHidden else { return }
        statusItemHidden = hidden
        if composition.latestSettings?.snapshot.preferences.menuDisplay == .automatic { renderMenu() }
        var context = settings.editor.context
        context.statusItemNotice = hidden ? (cockpitEntryEnabled ? EngineRowsText.statusItemHidden : EngineRowsText.statusItemHiddenWithoutCockpit) : nil
        settings.update(context: context)
    }
    var statusButtonForTesting: NSStatusBarButton? { status?.button }
    var statusMenuForTesting: NSMenu? { status?.menu }
    var statusLengthForTesting: CGFloat? { status?.length }
    /// A caller supplying no autosave name owns a temporary, non-persisted item.
    func installStatusItem(autosaveName: NSStatusItem.AutosaveName? = nil) {
        guard status == nil, !terminating else { return }
        let item = Self.vendStatusItem(autosaveName: autosaveName, steps: StatusItemVendingSteps<NSStatusItem>(
            preflight: { name in
                if StatusItemPlacement.clearImplausiblePosition(autosaveName: name, screenWidths: NSScreen.screens.map { Double($0.frame.width) }) {
                    let key = StatusItemPlacement.key(autosaveName: name)
                    Logger(subsystem: "org.modelplan.community", category: "status-item").info("cleared an implausible stored menu-bar position \(key, privacy: .public)")
                }
            },
            create: { NSStatusBar.system.statusItem(withLength: $0) },
            name: { vended, name in vended.autosaveName = name },
            length: { $0.length }, setLength: { vended, length in vended.length = length }))
        item.isVisible = true
        status = item
        statusClickMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] event in
            let handled = MainActor.assumeIsolated { self?.handleStatusClick(event) ?? false }
            return handled ? nil : event
        }
    }

    /// The steps of creating the status item, injectable so the order is testable without the menu bar.
    struct StatusItemVendingSteps<Item> {
        var preflight: (String) -> Void
        var create: (CGFloat) -> Item
        var name: (Item, String) -> Void
        var length: (Item) -> CGFloat
        var setLength: (Item, CGFloat) -> Void
    }
    /// Spec 5.3 A (CodexBar `makeStatusItem` order, own code): drop an implausible stored position first, then create
    /// the item at zero length, name it (AppKit restores the saved position for that name), and only then give it its
    /// variable length, so it never registers a transient width under a stale position. A length someone already set
    /// during naming is kept.
    static func vendStatusItem<Item>(autosaveName: String?, steps: StatusItemVendingSteps<Item>) -> Item {
        if let autosaveName { steps.preflight(autosaveName) }
        let item = steps.create(0)
        if let autosaveName { steps.name(item, autosaveName) }
        if steps.length(item) == 0 { steps.setLength(item, NSStatusItem.variableLength) }
        return item
    }

    /// D44: a plain left click opens the cockpit, and closes it again while it is open (G3-40). The menu stays attached to the status item, so
    /// right-click, control-click, keyboard and accessibility presses show it natively, and so does
    /// a left click while the cockpit cannot open. Command stays free for dragging the icon.
    func handleStatusClick(_ event: NSEvent) -> Bool {
        // A handled status click is consumed here, so another monitor may never see it.
        if event.type == .leftMouseDown { AppDialog.noteClick() }
        let onStatusItem = status?.button?.window.map { $0.windowNumber == event.windowNumber } ?? false
        if event.type == .leftMouseUp {
            guard statusPressPending else { return false }
            statusPressPending = false
            let press = statusPress; statusPress = nil
            if onStatusItem {
                if setupActive { Task { await reopenSetup() } }
                else if usesTEMenuBar {
                    // Sol G3: the clicked copy anchors only this click's Glance; any later entry (the context menu,
                    // ⌘↩ in the Deck) reads AppKit's current rect, so a mark moved since then is never missed.
                    teMarkRect = press?.rect
                    teEntry.handle(.markClick, display: teDisplay(at: press?.point), point: press?.point)
                    teMarkRect = nil
                }
                else {
                    // The completed click is the one that names the item; toggleConsole forgets it again on a close.
                    if let press { statusClickAnchor = press }
                    toggleConsole()
                }
            }
            return true
        }
        guard event.type == .leftMouseDown, onStatusItem, event.modifierFlags.isDisjoint(with: [.control, .command]),
              !terminating, setupActive || (cockpitEntryEnabled && (!lifecyclePaused || inLaunchPause)) else { return false }
        statusPressPending = true
        statusPress = status?.button.flatMap { button in
            statusPressLocation(event).flatMap { point in
                StatusItemAnchor.click(pointer: point, local: button.convert(event.locationInWindow, from: nil),
                                       buttonBounds: button.bounds, flipped: button.isFlipped, displays: statusDisplays())
            }
        }
        return true
    }

    /// D695: the widget's entries; a tile names its subscription, the top key passes nil (the Deck on 全部).
    @discardableResult public func teWidgetEntry(subscriptionID: String?, at point: CGPoint) -> Bool {
        guard cockpitEntryEnabled, !terminating, !lifecyclePaused || inLaunchPause else { return false }
        teEntry.handle(subscriptionID.map(TEEntry.widgetTile) ?? .widgetTopKey, display: teDisplay(at: point), point: point)
        return true
    }
    /// #2624: the TE Deck's collapse key, ⌘W and its last Esc. False when nothing was closed.
    func teDeckAsksToClose() -> Bool {
        guard usesTEMenuBar, !terminating else { return false }
        return !teEntry.handle(.deckClose).isEmpty
    }
    private func teDisplay(at point: CGPoint?) -> CGRect? {
        point.flatMap { StatusItemAnchor.display(at: $0, in: statusDisplays())?.frame }
    }
    /// The display of the status item copy AppKit reports (the menu opened from it).
    private var teStatusDisplay: CGRect? {
        teStatusDisplayOverride ?? teDisplay(at: status?.button?.window.map { CGPoint(x: $0.frame.midX, y: $0.frame.midY) })
    }
    /// Test seam for the display a status menu was used on (production: the status item copy's).
    var teStatusDisplayOverride: CGRect?
    /// Glance follows the packaged TE Deck and closes when that entry is unavailable.
    private func syncTEGlance() {
        let wanted = usesTEMenuBar && !terminating
        // A settings change reaches here through `menuDidChange`: an open Glance takes the new finish at once.
        if wanted { (teGlance as? TEGlanceWindow)?.refreshFinish() }
        guard wanted != (teGlance != nil) else { return }
        syncingTEGlance = true
        defer { syncingTEGlance = false }
        if wanted { teGlance = makeTEGlance() }
        else { teGlance?.handOffToDeck(); teGlance = nil; teEntry.glanceDidClose() }
        wireTEGlanceContent()
    }
    private func makeTEGlance() -> TEGlanceWindow {
        var environment = TEGlanceWindow.Environment()
        environment.reduceMotion = { [weak self] in self?.composition.latestSettings?.effective.reduceMotion ?? false }
        // P2 (Glance finish): the same rule as the Deck and the widget, from `te.appearance` (the settings skin is not read).
        environment.finish = { [weak self] in
            TEAppearanceRule.glanceFinish(self?.composition.latestSettings?.snapshot.preferences,
                                          systemIsDark: TEAppearanceRule.systemIsDark(NSApp.effectiveAppearance))
        }
        environment.anchor = { [weak self] origin, display in self?.teGlanceAnchor(origin: origin, display: display) }
        environment.visibleFrame = { display in
            (NSScreen.screens.first { screen in display.map { screen.frame == $0 } ?? false } ?? NSScreen.main)?.visibleFrame
        }
        environment.isMarkPress = { [weak self] event in
            guard let number = self?.status?.button?.window?.windowNumber else { return false }
            return event.windowNumber == number
        }
        environment.route = { [weak self] entry in
            guard let self else { return }
            let glance = (self.teGlance as? TEGlanceWindow)?.placement?.frame
            self.teEntry.handle(entry, display: self.teDisplay(at: glance.map { CGPoint(x: $0.midX, y: $0.midY) }))
        }
        return TEGlanceWindow(environment: environment)
    }
    /// Glance opens under the copy of the mark on `display`: the one last clicked, else the one AppKit reports; with
    /// neither drawn there it opens at the display's right side (`TEGlanceGeometry.place`).
    private func teGlanceAnchor(origin: TEEntryOrigin, display: CGRect?) -> CGRect? {
        guard origin == .mark else { return nil }
        return Self.glanceMarkAnchor(click: teMarkRect, reported: status?.button?.window.map(\.frame), display: display)
    }
    /// The mark's rect Glance opens under on `display`: the click that is opening it (nil for every other entry, Sol G3),
    /// else the copy AppKit reports now; nil when neither is on that display.
    static func glanceMarkAnchor(click: CGRect?, reported: CGRect?, display: CGRect?) -> CGRect? {
        for rect in [click, reported].compactMap({ $0 }) {
            if let display, !display.contains(CGPoint(x: rect.midX, y: rect.midY)) { continue }
            return rect
        }
        return nil
    }
    private func makeTEEntry() -> TEEntryCoordinator {
        var performers = TEEntryCoordinator.Performers()
        let select: @MainActor (TEDeckScope?) -> Void = { [weak self] scope in if let scope { self?.selectTEDeckScope?(scope) } }
        func middle(_ display: CGRect?) -> CGPoint? { display.map { CGPoint(x: $0.midX, y: $0.midY) } }
        performers.showGlance = { [weak self] offers, display in
            self?.teGlance?.show(origin: .mark, offersDeck: offers, display: display); self?.refreshStatusTooltip() }
        performers.closeGlance = { [weak self] in self?.teGlance?.close(); self?.refreshStatusTooltip() }
        performers.surfaceFollows = { [weak self] in self?.teGlance?.surfaceFollows() }
        performers.expandGlance = { [weak self] scope, display in
            guard let self else { return }
            // Read before Glance hands off: where it was let go, or where it stands (P2-50 rules 3 and 4).
            self.pendingGlance = self.releasedGlance
                ?? (self.teGlance as? TEGlanceWindow)?.placement.map { CockpitDeckPlacement.Entry.glanceExpand($0.frame) }
            defer { self.pendingGlance = nil }
            self.teGlance?.handOffToDeck()
            self.showConsole(openPoint: middle(display))
            select(scope)
        }
        performers.openDeck = { [weak self] scope, point, display in
            // D881: an entry with a display and no press point is a menu's (its help entry too): it acts on that
            // display, a detached Deck included. A press opens where it was made; the shortcut names neither.
            if point == nil, let display { self?.showConsole(menuDisplay: display) }
            else { self?.showConsole(openPoint: point) }
            select(scope)
        }
        performers.moveDeck = { [weak self] scope, display in
            guard let self else { return }
            // Pulled down here while the Deck stands on another display: it comes to where Glance was let go.
            self.pendingGlance = self.releasedGlance
            defer { self.pendingGlance = nil }
            self.moveDeck(to: middle(display))
            select(scope)
        }
        // Minimised: restored; on another Space or behind a full-screen app: onto this one; never to another display.
        performers.raiseDeck = { [weak self] scope in self?.showConsole(); select(scope) }
        performers.selectInDeck = { select($0) }
        performers.closeDeck = { [weak self] in self?.console?.requestClose(); self?.refreshStatusTooltip() }
        return TEEntryCoordinator(glanceAvailable: teGlance != nil, performers: performers,
                                  doubleClickMs: { UInt64(NSEvent.doubleClickInterval * 1000) }, deckFacts: { [weak self] in
            guard let self, let console = self.console, console.isShowing else { return .closed }
            // An open asked for while the closed page is still being cleared: the Deck is on its way, not covered.
            let reopening = self.currentCockpitPage?()?.isClearingAfterClose == true && !console.isClosing
            return .init(showing: true, visibleToUser: reopening || console.isVisibleToUser,
                         overlapped: !reopening && console.isOverlapped,
                         display: self.teDisplay(at: console.deckFrame.map { CGPoint(x: $0.midX, y: $0.midY) }),
                         closing: console.isClosing, content: self.teDeckScope?() ?? .all)
        }, now: { DispatchTime.now().uptimeNanoseconds / 1_000_000 })
    }
    /// #2624: a cell, row or key was pressed on a display the open Deck is not on: it comes to its place there.
    private func moveDeck(to point: CGPoint?) {
        if let console, let point {
            statusClickAnchor = nil
            cockpitActed = chooseTarget(.at(point, displays: statusDisplays()))
            console.growFromGlance(pendingGlance)
            console.goHome()
        }
        showConsole()
    }
    /// The entries that only ever open the Deck: a menu, the shortcut, opening the app again.
    private func openDeckEntry(display: CGRect? = nil, point: CGPoint? = nil) {
        if usesTEMenuBar, !terminating { teEntry.handle(.menuOpenDeck, display: display, point: point) }
        else { showConsole(openPoint: point) }
    }

    /// D44: opening the running app again from Spotlight or Launchpad opens the cockpit.
    public func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        // E6: while the first run is due or on screen, opening the app again returns to it, not to the cockpit.
        if firstRunHoldsLaunch { Task { await reopenSetup() }; return false }
        openDeckEntry()
        return false
    }

    func removeStatusItem() {
        guard let status else { return }
        self.status = nil
        if let statusClickMonitor { NSEvent.removeMonitor(statusClickMonitor) }
        statusClickMonitor = nil; statusPressPending = false; statusClickAnchor = nil; statusPress = nil; cockpitActed = nil; launchActed = nil
        statusSightings.expire()
        noticeIndicator.removeFromSuperview(); usedUpDot.removeFromSuperview()
        teGlance?.handOffToDeck(); teEntry.glanceDidClose()
        status.menu = nil
        NSStatusBar.system.removeStatusItem(status)
    }

    var statusNoticePresentation: StatusNoticePresentation? {
        guard let status, let button = status.button, noticeIndicator.superview === button else { return nil }
        let windowVisible = button.window.map { $0.isVisible && $0.alphaValue > 0 && $0.occlusionState.contains(.visible) } ?? false
        return StatusNoticePresentation(frameInButton: noticeIndicator.frame, buttonBounds: button.bounds,
            buttonIsFlipped: button.isFlipped, tone: noticeIndicator.notice?.tone, shape: noticeIndicator.notice?.shape,
            isVisible: status.isVisible && windowVisible && noticeIndicator.notice != nil && !noticeIndicator.isHiddenOrHasHiddenAncestor)
    }

    /// G3-122: a render that arrived while the status menu was open.
    private(set) var statusRenderHeld = false
    private var teStatusInputOwner: CockpitWindowController? {
        guard console?.isShowing == true, let page = currentCockpitPage?(),
              page.deckInputOwned, !page.closeCanBeUndone else { return nil }
        return page
    }

    private var menuFailure: SettingsText? {
        guard let state = lifecycleState, case .unavailable = state.presentation else { return nil }
        return EngineRowsText.suspended(state.reason)
    }

    static func teStatusMenu(language: SettingsLanguage, deck: (() -> Void)?, glance: (() -> Void)?,
                             close: (() -> Void)?, quotaBarShown: Bool, toggleQuotaBar: (() -> Void)?,
                             reset: (() -> Void)?, settings: (() -> Void)?, about: @escaping () -> Void,
                             help: (() -> Void)?, feedback: @escaping () -> Void,
                             update: DockMenuPresentationItem? = nil, recovering: Bool = false,
                             failure: SettingsText? = nil, answer: SettingsText? = nil,
                             retry: (() -> Void)? = nil) -> [DockMenuPresentationItem] {
        func label(_ en: String, _ zh: String) -> String { SettingsText(en, zh).value(language) }
        var items: [DockMenuPresentationItem] = []
        if !recovering, let answer { items.append(.init(title: answer.value(language))) }
        if let update { items += [update, .init(title: nil)] }
        if recovering {
            let message = failure ?? (retry == nil ? EngineRowsText.paused : EngineRowsText.waitingForFresh)
            items += [
                .init(title: message.value(language)),
                .init(title: EngineRowsText.refresh.value(language), action: retry),
                .init(title: nil),
            ]
        }
        items += [
            .init(title: label("Open Deck", "打开完整面板"), accessibilityID: "status.openDeck", action: deck),
            .init(title: label("Open Glance", "打开速览"), accessibilityID: "status.openGlance", keyEquivalent: "\r", action: glance),
            .init(title: label("Close", "收起"), accessibilityID: "status.close", keyEquivalent: "w", action: close),
            .init(title: nil),
            .init(title: label("Show Quota Bar", "显示额度条"), accessibilityID: "status.showQuotaWidget",
                  checked: quotaBarShown, action: toggleQuotaBar),
            .init(title: label("Reset Position", "重置位置"), accessibilityID: "status.resetPosition", action: reset),
            .init(title: nil),
            .init(title: label("Settings…", "设置…"), keyEquivalent: ",", action: settings),
            .init(title: label("About ModelPlan", "关于 ModelPlan"), action: about),
            .init(title: label("Help…", "帮助…"), accessibilityID: "status.help", action: help),
            .init(title: label("Send Feedback…", "发送反馈…"), accessibilityID: "status.sendFeedback", action: feedback),
            .init(title: nil),
            .init(title: label("Quit ModelPlan", "退出 ModelPlan"), keyEquivalent: "q",
                  target: NSApplication.shared, selector: #selector(NSApplication.terminate(_:))),
        ]
        return items
    }

    private func teUpdateMenuItem(language: SettingsLanguage) -> DockMenuPresentationItem? {
        guard updateService != nil, let offeredVersion = settings.editor.context.availableUpdateVersion else { return nil }
        let version = SettingsAbout(appVersion: offeredVersion).version
        let title = SettingsText("New Version \(version) Available…", "新版本 \(version) 可安装…").value(language)
        return .init(title: title, accessibilityID: "status.installUpdate", action: { [weak self] in
            self?.updateService?.checkNow()
        })
    }

    func renderHeldStatusMenu() {
        guard statusRenderHeld, statusMenuComponent?.isActuallyOpen != true else { return }
        renderMenu()
    }
    func renderMenu() {
        guard !terminating else { return }
        syncTEGlance()
        let language = composition.latestSettings?.effective.language ?? .fallback
        let component: DockStatusMenu
        if let current = statusMenuComponent { component = current }
        else {
            component = DockStatusMenu(labels: [:], handlers: [:])
            component.onMenuActuallyOpen = { [weak self] open in
                guard let self else { return }
                // D88: menu tracking clears the icon's highlight; restore it while the attached cockpit is open.
                // G3-122: a render held back while the menu was open runs once, in the next turn (never inside
                // menuDidClose's tracking teardown).
                guard open else { Task { @MainActor [weak self] in self?.refreshStatusTooltip(); self?.renderHeldStatusMenu() }; return }
                guard let menu = self.liveStatusMenu else { return }
                self.menuWillOpen(menu)
            }
            statusMenuComponent = component
        }
        // G3-122 / spec 5.3 C (CodexBar `deferMergedIconRenderDuringMenuTrackingIfNeeded` and
        // `scheduleDeferredMenuInteractionRefreshIfNeeded`): never mutate the open menu, nor the item's title or length,
        // which re-anchors it. The open menu keeps its numbers until it closes. A privacy clear is never held back.
        if component.isActuallyOpen, !lifecyclePaused, composition.provider.dockContent.status != .cleared {
            statusRenderHeld = true
            return
        }
        statusRenderHeld = false
        MainThreadActivityBreadcrumb.push("renderMenu"); defer { MainThreadActivityBreadcrumb.pop() }
        let menu = component.menu
        let canRetry = lifecyclePaused && dockPresentationGateOpen
        let helpError = helpMapUnavailable ? SettingsText("Help is unavailable. Try again when the Quota Bar is visible.", "帮助暂时打不开，请先显示额度条再试。").value(language) : nil
        let feedback = helpError ?? showFeedbackText(language)
        let recovery = menuFailure ?? (canRetry ? EngineRowsText.waitingForFresh : EngineRowsText.paused)
        let normalDetail = feedback ?? (lifecyclePaused ? recovery.value(language) : composition.menuPresentation.detail)
        let detail = setupActive ? (consentGateFailed ? FirstRunCopy.menuFailed : FirstRunCopy.menuTip).value(language) : normalDetail
        let cleared = composition.provider.dockContent.status == .cleared
        if cleared { LivePrivateMenus.scrub(menu) }
        let settingsTitle = SettingsText("Settings…", "设置…").value(language)
        // HIG: "Quit AppName" and "About AppName" in a menu bar extra's menu.
        let quitTitle = EngineRowsText.quit.value(language)
        applicationSettingsItem.title = settingsTitle
        applicationSettingsItem.isEnabled = settingsAvailable
        applicationSettingsItem.keyEquivalent = applicationSettingsItem.isEnabled ? "," : ""
        applicationQuitItem.title = quitTitle
        applicationCloseItem.title = EngineRowsText.closeWindow.value(language)
        applicationMinimizeItem.title = EngineRowsText.closeCockpit.value(language)
        let menuItems = statusMenuItems(language: language, settingsTitle: settingsTitle, quitTitle: quitTitle,
                                        feedback: feedback, recovery: recovery, canRetry: canRetry)
        LivePrivateMenus.scrubItems(menu)
        component.replace(with: menuItems)
        liveStatusMenu = menu
        if let status { component.attach(to: status) }
        if let button = status?.button {
            let alerts = cleared ? 0 : Self.teUnreadAlerts(composition.store.snapshot.rows?.projection.unread,
                hidden: composition.latestSettings?.snapshot.preferences.subscriptions.hiddenIDs ?? [])
            let unread = teUpdateReminder != nil || alerts > 0
            composition.dock.teUnread = unread
            composition.dock.teUnreadCount = alerts
            configureStatusImage(button, te: usesTEMenuBar, unread: unread)
            button.contentTintColor = nil
        }
        if let status, let button = status.button {
            applyStatusContent(to: button, item: status, detail: detail)
            composition.traceProjectionInstalled(.menu)
            // MENU-06: place the dot after the title is set, against the icon, not the text end.
            if usesTEMenuBar { noticeIndicator.removeFromSuperview() }
            else { noticeIndicator.attach(to: button) }
        }
        dockHelp?.refresh()
        #if MODELPLAN_U6_DRIVE
        if let button = status?.button { driveGuard?.observeStatusButton(button) }
        #endif
    }

    private func statusMenuItems(language: SettingsLanguage, settingsTitle: String, quitTitle: String,
                                 feedback: String?, recovery: SettingsText, canRetry: Bool) -> [DockMenuPresentationItem] {
        let available = !lifecyclePaused
        let presented = composition.presentedContent
        let admitted = presented.snapshot.presentationRows
        unavailableMemberRefreshes.formIntersection(Set(admitted.keys))
        statusRangeSelector = nil
        if setupActive {
            // Owner 11-12 (E6): while setup is not finished the menu has only the way back, About and Quit.
            return [
                .init(title: (consentGateFailed ? FirstRunCopy.menuFailed : FirstRunCopy.menuSettingUp).value(language)),
                .init(title: (consentGateFailed ? FirstRunCopy.menuRetry : FirstRunCopy.menuContinue).value(language), accessibilityID: "status.continueSetup",
                      action: { [weak self] in Task { @MainActor [weak self] in await self?.reopenSetup() } }),
                .init(title: nil),
                .init(title: EngineRowsText.about.value(language), action: { [weak self] in self?.showAbout() }),
                .init(title: quitTitle, keyEquivalent: "q", target: NSApplication.shared, selector: #selector(NSApplication.terminate(_:))),
            ]
        }
        let showAvailability = ShowQuotaWidgetRequest.availability(paused: terminating,
            loaded: settings.editor.snapshot != nil, saving: settings.editor.isSaving || showRequestInFlight)
        // Owner HIG decision (11-06): one checkable item with a constant title. The checkmark
        // shows the stored switch (the same one as Settings); choosing it toggles show/hide.
        // While Settings load or save the item stays put and is only disabled.
        let widgetShown = settings.editor.snapshot?.preferences.showDock ?? false
        if usesTEMenuBar {
            return Self.teStatusMenu(language: language,
                deck: available && cockpitEntryEnabled ? { [weak self] in
                    guard let self, self.teStatusInputOwner == nil else { return }
                    self.teEntry.handle(.menuOpenDeck, display: self.teStatusDisplay)
                } : nil,
                // The Deck never turns into the Glance (#2624): no Open Glance where the Deck stands.
                glance: available && teGlance != nil && (teEntry.glanceOpen || teEntry.canHandle(.menuOpenGlance, display: teStatusDisplay)) ? { [weak self] in
                    guard let self, self.teStatusInputOwner == nil else { return }
                    self.teEntry.handle(.menuOpenGlance, display: self.teStatusDisplay)
                } : nil,
                close: teEntry.canHandle(.menuClose) ? { [weak self] in
                    guard let self else { return }
                    if let owner = self.teStatusInputOwner { owner.closeThroughInputOwner(); return }
                    self.teEntry.handle(.menuClose)
                    self.refreshStatusTooltip()
                } : nil,
                quotaBarShown: widgetShown,
                toggleQuotaBar: showAvailability == .ready ? { [weak self] in
                    Task { @MainActor [weak self] in await self?.setDockShown(!widgetShown) }
                } : nil,
                reset: available ? { [weak self] in if self?.teStatusInputOwner == nil { self?.resetPositions(restoreDockDefaults: true) } } : nil,
                settings: settingsAvailable ? { [weak self] in if self?.teStatusInputOwner == nil { self?.settingsHost.action() } } : nil,
                about: { [weak self] in self?.showAbout() },
                help: available && cockpitEntryEnabled ? { [weak self] in self?.showTEHelp() } : nil,
                feedback: { [weak self] in self?.openFeedback() },
                update: teUpdateMenuItem(language: language),
                recovering: lifecyclePaused,
                failure: menuFailure,
                answer: scopeConsentEntry.controller.retryNotice(tool: ScopeConsentController.everyTool)?.text,
                retry: canRetry ? { [weak self] in self?.refreshRows() } : nil)
        }

        let english = language == .english
        func label(_ en: String, _ zh: String) -> String { english ? en : zh }
        let showTitle = EngineRowsText.showQuotaWidget.value(language)
        var menuItems: [DockMenuPresentationItem] = []
        let content = composition.provider.dockContent
        // MENU-50 (WP-09), top to bottom: the range selector; a grey line with the range's total across every
        // subscription; one problem line when there is one; then the fixed items.
        let range = cockpitRange.value
        let selector = StatusMenuRangeSelector(range: range, language: language, enabled: !terminating) { [weak self] value in
            self?.cockpitRange.select(value)
        }
        statusRangeSelector = selector
        menuItems.append(.init(title: EngineRowsText.rangeSelector.value(language), accessibilityID: "status.range", view: selector.view))
        // Always present, hidden when the range has no figure, so an open menu can show or clear it (MENU-52).
        let total = rangeTotalLine(range, language: language)
        menuItems.append(.init(title: total ?? "", accessibilityID: "status.rangeTotal", hidden: total == nil))
        // Master spec S2 (D474, C30): the worst quota alert in the SHORT sentence form, under the total line.
        if !lifecyclePaused, content.status == .ready,
           let alert = MenuAlertLine.text(presented, redBelow: Double(composition.latestSettings?.effective.redBelow ?? SettingsPreferences().redBelow),
                                      yellowBelow: Double(composition.latestSettings?.effective.yellowBelow ?? SettingsPreferences().yellowBelow),
                                          now: composition.currentDate(), language: language) {
            menuItems.append(.init(title: alert, accessibilityID: "status.alert"))
        }
        // Some reader failures publish an admitted provider row without any
        // account. Such failures still need the same Diagnostics action.
        var diagnosticFacts = (content.menuRows + content.dockRows).compactMap { row -> ProviderDiagnosticFact? in
            // D636: never read on this Mac -> Settings only.
            guard row.state == .failed, row.accounts.isEmpty, providerReadHistory.hasRead(row.id),
                  !ReaderCause.notOpen(row.reason.code.rawValue, tool: row.id) else { return nil }
            return .init(providerID: row.id, name: english ? row.name.en : row.name.zh, condition: .failed)
        }
        for member in composition.accountMembers.members {
            guard let row = admitted[member.id] else { continue }
            let condition: ProviderDiagnosticCondition
            switch row.cardReadingState {
            // D943: a tool that is only not open is no problem to report; its old reading says its age itself.
            case .errorLastGood where ReaderCause.notOpen(member.account.lastFailure?.code.rawValue, tool: member.rowID): condition = .normal
            case .ok: condition = unavailableMemberRefreshes.contains(member.id) ? .refreshUnavailable : .normal
            case .loading: condition = .loading
            case .stale: condition = .stale
            case .errorLastGood: condition = .failed
            case .error:
                if member.row.consent == .denied || member.row.consent == .unset || member.row.state == .needsConsent || member.row.state == .needsKeychain {
                    condition = .permission
                } else if member.row.state == .failed {
                    condition = providerReadHistory.hasRead(member.rowID) ? .failed : .normal
                } else { condition = .normal }
            }
            let provider = english ? member.row.name.en : member.row.name.zh
            diagnosticFacts.append(.init(providerID: member.rowID, name: provider, condition: condition))
        }
        let everyTool = scopeConsentEntry.controller.retryNotice(tool: ScopeConsentController.everyTool)
        var answers = [String: String]()
        for fact in diagnosticFacts where answers[fact.providerID] == nil {
            let own = composition.accountMembers.members.filter { $0.rowID == fact.providerID }.map(\.id)
            let visible = own.first { isVisibleForRefresh($0) }
            let answer = retryAnswer(tool: fact.providerID, member: visible ?? own.first)?.short ?? visible.flatMap { _ in everyTool?.next(of: fact.providerID) }
            answers[fact.providerID] = answer?.value(language)
        }
        let diagnostics = ProviderDiagnosticSummary.lines(diagnosticFacts, answers: answers, english: english)
        let answered = ProviderDiagnosticSummary.lines(diagnosticFacts.filter { $0.condition != .permission && answers[$0.providerID] != nil },
                                                       answers: answers, english: english).first
        let general = answered == nil ? everyTool : nil
        let problems = Set(diagnosticFacts.filter { $0.condition.rawValue >= ProviderDiagnosticCondition.stale.rawValue }.map(\.providerID))
        let beside = general?.besideProblem(of: problems)?.value(language)
        // Master spec S2 / S17 (D474): the grey health line opens Settings › 订阅, where each subscription shows its fix.
        let openDiagnostics: (() -> Void)? = available ? { [weak self] in Task { await self?.settingsHost.present(paneID: "subscriptions", origin: .userInitiated) } } : nil
        // MENU-50: one problem line. Feedback and the paused state come first (paused with a retry is the retry); then
        // one subscription's own line, or a count when more than one has a problem; then a newly detected tool (D238).
        if let feedback { menuItems.append(.init(title: feedback)) }
        else if lifecyclePaused {
            menuItems.append(.init(title: recovery.value(language),
                                   target: canRetry ? self : nil, selector: canRetry ? #selector(refreshRows) : nil))
        } else if diagnostics.count == 1 {
            let title = [diagnostics[0], beside].compactMap { $0 }.joined(separator: " · ")
            menuItems.append(.init(title: title, action: openDiagnostics))
        } else if diagnostics.count > 1 {
            let count = EngineRowsText.subscriptionProblems(diagnostics.count).value(language)
            let title = [count, answered ?? beside].compactMap { $0 }.joined(separator: " · ")
            menuItems.append(.init(title: title, action: openDiagnostics))
        } else if let general {
            menuItems.append(.init(title: general.text.value(language)))
        } else if let offer = DetectedToolOffer.offers(content.menuRows, english: english).first {
            menuItems.append(.init(title: offer.title, accessibilityID: "status.detected." + offer.rowID,
                action: available ? { [weak self] in Task { await self?.settingsHost.present(paneID: "subscriptions", origin: .userInitiated) } } : nil))
        }
        menuItems += [
            .init(title: nil),
            // WP-17: the item stays enabled during the launch pause; the open is kept until the engine is ready.
            .init(title: cockpitEntryEnabled ? label("Open Deck", "打开完整面板") : EngineRowsText.comingSoon.value(language), action: (available || inLaunchPause) && cockpitEntryEnabled ? { [weak self] in self?.showConsoleMenu() } : nil),
        ]
        // b8-owner-27: while the cockpit is open, one checkable item switches it between attached and detached, like the
        // strip's detach / put-back key. A constant title; the checkmark is the state.
        if cockpitEntryEnabled, available, let console, console.isShowing {
            menuItems.append(.init(title: EngineRowsText.attachToMenuBar.value(language), accessibilityID: "status.attachToMenuBar",
                                   checked: !console.isAwayFromMark,
                                   action: { [weak self] in self?.toggleCockpitAttachment() }))
        }
        // D635: find, centre or move the cockpit, attached or detached.
        if cockpitEntryEnabled { menuItems += cockpitPlacementMenuItems(english: english, available: available) }
        menuItems += [
            .init(title: showTitle, accessibilityID: "status.showQuotaWidget", checked: widgetShown,
                  action: showAvailability == .ready ? { [weak self] in Task { @MainActor [weak self] in await self?.setDockShown(!widgetShown) } } : nil),
            // D56: shows where the widget is; it turns the widget on first when it is off.
            .init(title: EngineRowsText.findQuotaWidget.value(language), accessibilityID: "status.findQuotaWidget",
                  action: available && showAvailability == .ready ? { [weak self] in self?.findQuotaWidget() } : nil),
            // CKP-SHELL-29 (still in force; MENU-50 does not list it): the cockpit and the widget go back home from here too.
            .init(title: EngineRowsText.resetPosition.value(language), accessibilityID: "status.resetPosition",
                  action: available ? { [weak self] in self?.resetPositions() } : nil),
            .init(title: nil),
            .init(title: settingsTitle, keyEquivalent: settingsAvailable ? "," : "", action: settingsAvailable ? { [weak self] in self?.settingsHost.action() } : nil),
            .init(title: label("Help…", "帮助…"), accessibilityID: "status.help",
                  action: available ? { [weak self] in self?.showHelp(fromStatusMenu: true) } : nil),
            .init(title: FeedbackCopy.menuItem.value(language), accessibilityID: "status.sendFeedback",
                  action: { [weak self] in self?.openFeedback() }),
            .init(title: nil),
            .init(title: quitTitle, keyEquivalent: "q", target: NSApplication.shared, selector: #selector(NSApplication.terminate(_:))),
        ]
        return menuItems
    }
    /// MENU-50: "全部订阅 ≈$383 · 788M" for the range, from the last cockpit reply; nothing once a privacy clear ran.
    /// The ≈cost segment arrives with WP-06.
    func rangeTotalLine(_ range: CockpitRange, language: SettingsLanguage) -> String? {
        guard !lifecyclePaused, composition.provider.dockContent.status != .cleared else { return nil }
        let data = composition.store.snapshot.cockpit
        // Master spec §2.1 / S2 (D474): total tokens and ≈$ from `cost.daily`, the same sums as the cockpit's 总览; a reply
        // without a cost section keeps the older output-token figure.
        if let sum = CockpitCostTotals.total(data, range: range, now: composition.currentDate()), sum.tokens > 0 || sum.estimatedUSD != nil {
            return MenuRangeSummary.line(tokens: sum.tokens > 0 ? sum.tokens : nil,
                                         cost: sum.estimatedUSD.flatMap(CockpitCostTotals.text), language: language)
        }
        return MenuRangeSummary.line(tokens: CockpitRangeTotals.outputTokens(data, range: range), cost: nil, language: language)
    }
    /// The open menu keeps its rows (G3-122); only the total line's text follows a range chosen in it.
    private func updateOpenRangeTotals(_ range: CockpitRange) {
        guard statusMenuComponent?.isActuallyOpen == true, let menu = liveStatusMenu,
              let item = menu.items.first(where: { $0.accessibilityIdentifier() == "status.rangeTotal" }) else { return }
        let language = composition.latestSettings?.effective.language ?? .fallback
        MenuRangeSummary.apply(rangeTotalLine(range, language: language), to: item)
    }
    private func applyMenuNotice(_ notice: DockNotice?, first: Bool) {
        let pulse: CABasicAnimation? = first ? CABasicAnimation(keyPath: "opacity") : nil
        pulse?.fromValue = 0.25; pulse?.toValue = 1; pulse?.duration = 0.35
        noticeIndicator.apply(notice, firstAppearanceAnimation: pulse, reducedMotion: composition.latestSettings?.effective.reduceMotion ?? true)
        // Notice changes also arrive during menu tracking, when the normal status render is deferred.
        if let button = status?.button { applyUsedUpDot(button, show: statusAutoMode == .usedUp) }
    }
    static let statusFallbackTitle = "MP"
    static func statusAccessibilityLabel(title: String) -> String { title.isEmpty ? "ModelPlan" : "ModelPlan \(title)" }
    private var statusUsesTEImage = false
    private var statusTEImageHasUnread = false
    /// P2-38 / D667: the menu-bar dot reflects the engine's unread set on each rows delivery. A hidden subscription has
    /// no row in TE Alerts, so nothing could acknowledge its record (#2004): it does not light the dot.
    static func teStatusUnread(_ unread: WireUnreadState?, hidden: Set<String>) -> Bool {
        teUnreadAlerts(unread, hidden: hidden) > 0
    }
    static func teUnreadAlerts(_ unread: WireUnreadState?, hidden: Set<String>) -> Int {
        unread?.records.filter { !hidden.contains($0.subscriptionRef) }.count ?? 0
    }

    private func configureStatusImage(_ button: NSStatusBarButton, te: Bool, unread: Bool) {
        let height = NSStatusBar.system.thickness
        if te, let mark = teStatusImage ?? CommunityMenuBarResources.statusImage() {
            if !statusUsesTEImage || statusTEImageHasUnread != unread || button.image?.size.height != height {
                button.image = CommunityMenuBarResources.teStatusTemplate(mark: mark, barHeight: height, unread: unread)
                button.imageScaling = .scaleNone
                statusTEImageHasUnread = unread
            }
        } else {
            Self.configureStatusButton(button, image: CommunityMenuBarResources.statusImage(),
                                       barThickness: height, replacingImage: statusUsesTEImage)
        }
        statusUsesTEImage = te
    }

    static func configureStatusButton(_ button:NSButton,image:NSImage?,barThickness:CGFloat,replacingImage:Bool=false) {
        let side=min(16,max(0,barThickness.isFinite ? barThickness : 0))
        // Every menu render calls this; a button that already shows the image at this size is left alone, so a
        // refresh does not re-measure the item (and move the notice dot) while the pointer is on it.
        if !replacingImage,image != nil,let current=button.image,current.isTemplate,current.size == NSSize(width:side,height:side),button.imageScaling == .scaleProportionallyDown{return}
        let sized=image?.copy() as? NSImage
        sized?.size=NSSize(width:side,height:side);sized?.isTemplate=true
        button.image=sized;button.imageScaling = .scaleProportionallyDown;button.imagePosition = .imageLeading
    }
    public func menuWillOpen(_ menu: NSMenu) {
        // renderMenu keeps this menu current; never overwrite its first action with a reader diagnostic.
    }
    /// Shared by the native status item and detached presentation checks.
    /// Feedback belongs to the menu/accessibility detail; the title remains the quota value.
    /// G3-122: the one owner of the status item's title, image position and length. Every render path (engine
    /// deliveries, Settings, occlusion and display re-verify, tooltip, setup) comes through here, the title is
    /// decided by `statusTitle` from the admitted reading, and only a changed value is written (the G3-57 forced
    /// rewrite excepted). `item` is nil for a detached button (tests, the presentation checks).
    func applyStatusContent(to button: NSButton, item: NSStatusItem? = nil, detail: String) {
        // Owner 11-12 (E6): while setup is not finished the same icon is dimmed with three small dots; no number.
        let setUp = setupActive
        // Read first: reading the projection can re-render (a stale cache is replaced synchronously), which resolves
        // its own title; the keeper is only touched after that, never re-entrantly.
        let title: String
        var autoMode: StatusAutoMode?
        var autoReading: StatusAutoReading?
        if usesTEMenuBar { title = "" }
        else if setUp { title = "\u{00B7}\u{00B7}\u{00B7}" }
        else if composition.latestSettings?.snapshot.preferences.menuDisplay == .automatic {
            // D377 option C + D476: the icon alone, a compact number when red or amber (none when crowded), a red dot when used up.
            let now = composition.currentDate()
            let mode = statusAuto.resolve(lifecyclePaused ? .none : composition.menuAutoInput, squeezed: statusItemHidden, displayEpoch: displayEpoch, now: now)
            armStatusAutoRecheck(now: now)
            autoMode = mode; autoReading = statusAuto.reading; statusAutoMode = mode
            if case .number(let text) = mode { title = text } else { title = "" }
        } else {
            let reading: StatusTitleReading = lifecyclePaused ? .none : composition.menuTitleReading
            let now = composition.currentDate()
            title = statusTitle.resolve(reading, now: now)
            armStatusHoldExpiry(now: now)
        }
        if autoMode == nil { statusAutoMode = .iconOnly; cancelStatusAuto?(); cancelStatusAuto = nil; statusAutoArmedFor = nil }
        if button.alphaValue != (setUp ? 0.5 : 1) { button.alphaValue = setUp ? 0.5 : 1 }
        // Never let the item collapse to zero width when the template image is unavailable.
        // Only changed values are written: re-setting the same title or position makes the item re-measure itself.
        let shownTitle = button.image == nil && title.isEmpty ? Self.statusFallbackTitle : title
        // b7-owner-11a: the automatic number is an attributed title (danger colour, monospaced digits); a plain title
        // write clears it, so it is written only when the text or the tone changed.
        var tone: StatusAutoDisplay.Tone?
        if autoMode != nil, !title.isEmpty, let autoReading { tone = StatusAutoDisplay.tone(autoReading) }
        if autoMode != nil, !title.isEmpty {
            if forceStatusRewrite || button.title != shownTitle || statusAutoTone != tone || !statusAutoAttributed {
                button.attributedTitle = StatusAutoDisplay.attributedTitle(shownTitle, tone: tone)
            }
            statusAutoAttributed = true
        } else {
            if forceStatusRewrite || button.title != shownTitle || statusAutoAttributed { button.title = shownTitle }
            statusAutoAttributed = false
        }
        statusAutoTone = tone
        // With no image the fallback title is the whole item; image-only would hide it.
        let iconOnly = button.image != nil && title.isEmpty
        let position: NSControl.ImagePosition = iconOnly ? .imageOnly : .imageLeading
        if button.image != nil, forceStatusRewrite || button.imagePosition != position { button.imagePosition = position }
        if let item {
            // G3-22: an icon-only item takes the square menu-bar length (was 32 pt for a 16 pt image);
            // a percentage title keeps a variable length. The autosave name keeps a ⌘-dragged position.
            // D377: the automatic number is a fixed compact width (icon, a small gap, up to three characters).
            let compact = !iconOnly && autoMode != nil
            let length = usesTEMenuBar ? CommunityMenuBarResources.teStatusWidth :
                compact ? StatusAutoDisplay.length(for: title) : iconOnly ? NSStatusItem.squareLength : NSStatusItem.variableLength
            if forceStatusRewrite || appliedStatusLength != length || item.length != length { item.length = length; appliedStatusLength = length }
            forceStatusRewrite = false
        }
        // A11Y: an icon-only status item has no text, so AX clients (VoiceOver, the MacCI verification agent) found no
        // labelled button under AXExtrasMenuBar. Label it "ModelPlan" plus the remaining quota and keep the button role.
        // D377: the automatic display keeps the label complete in every state ("ModelPlan · Codex 0%").
        let label = autoMode != nil ? StatusAutoDisplay.accessibilityLabel(autoReading) : Self.statusAccessibilityLabel(title: title)
        applyStatusCompactFont(button, compact: !title.isEmpty && autoMode != nil)
        applyUsedUpDot(button, show: autoMode == .usedUp)
        if button.accessibilityLabel() != label { button.setAccessibilityLabel(label) }
        button.setAccessibilityElement(true); button.setAccessibilityRole(.button)
        button.setAccessibilityIdentifier("status.item")
        let detail = usesTEMenuBar && !setUp ? "ModelPlan" : detail
        statusTooltip = detail
        let tooltip = statusTooltipHidden ? nil : detail
        if button.toolTip != tooltip { button.toolTip = tooltip }
        // AppKit answers accessibilityHelp() from the tooltip until help is set explicitly, so comparing against the
        // getter skipped the write and the help went nil with the tooltip (G3-49). Compare with what we last set.
        if statusAccessibilityHelp != detail || button.accessibilityHelp() != detail {
            button.setAccessibilityHelp(detail); statusAccessibilityHelp = detail
        }
    }
    /// D377: monospaced digits for the compact number, so the width does not move as the value changes; the menu-bar
    /// font is restored when the number goes.
    private func applyStatusCompactFont(_ button: NSButton, compact: Bool) {
        if compact {
            button.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular); statusCompactFontApplied = true
        } else if statusCompactFontApplied {
            button.font = NSFont.menuBarFont(ofSize: 0); statusCompactFontApplied = false
        }
    }
    /// D377 / G3-166: the used-up dot sits at the icon's bottom-right corner, unless a notice dot already marks the icon.
    private func applyUsedUpDot(_ button: NSButton, show: Bool) {
        let visible = show && noticeIndicator.notice == nil
        if visible { usedUpDot.attach(to: button) }
        if usedUpDot.isHidden == visible { usedUpDot.isHidden = !visible }
        if !visible, usedUpDot.superview != nil, !show { usedUpDot.removeFromSuperview() }
    }
    /// #2645: the widget's orange line is on the subscription an open Deck shows, and that one gets no card.
    func refreshTEDeckMarks() {
        let showing = console?.isShowing == true && console?.isClosing != true
        var subscription: String?
        if showing, case .subscription(let id)? = teDeckScope?() { subscription = id }
        composition.dock.setTEDeck(showing: showing, subscriptionID: subscription)
    }
    /// What the red dot shows now, for tests.
    var usedUpDotVisibleForTesting: Bool { usedUpDot.superview != nil && !usedUpDot.isHidden }
    /// G3-49: the icon's tooltip sits above every app window and drew over the porthole when a click left the
    /// pointer on the icon. While the cockpit is showing the icon has no tooltip; the accessible help stays.
    private var statusTooltip = ""
    private var statusAccessibilityHelp: String?
    private var statusTooltipHidden: Bool { console?.isShowing == true }
    func refreshStatusTooltip() {
        // Master spec §7.4 (D473): the ignition's tooltip says what its press does now.
        composition.dock.ignitionCockpitState = console?.isShowing == true
            ? (console?.isDetached == true && !usesTEMenuBar ? .detachedOpen : .dockedOpen) : .closed
        composition.dock.teGlanceOpen = teGlance != nil && teEntry.glanceOpen
        refreshTEDeckMarks()
        // G3-62: a tip shown for the ignition key goes when the cockpit opens, and stays away while it is open.
        dockHelp?.setCockpitShowing(statusTooltipHidden)
        guard let button = status?.button else { return }
        button.toolTip = statusTooltipHidden ? nil : statusTooltip
        // D88: the icon shows its native pressed highlight while the attached cockpit is open.
        let pressed = statusItemPressed
        if button.isHighlighted != pressed { button.highlight(pressed) }
    }
    /// D88: open and attached. A detached cockpit is its own window, so the icon is not pressed.
    var statusItemPressed: Bool { (console?.isShowing == true && console?.isDetached != true) || (launchOpen != nil && lifecyclePaused) }
    var teHelpPageReady: (() -> Bool)?
    private var teHelpPending = false

    func showTEHelp() {
        guard teStatusInputOwner == nil else { return }
        teHelpPending = true
        teEntry.handle(.menuOpenDeck, display: teStatusDisplay)
        presentPendingTEHelp()
    }

    func presentPendingTEHelp() {
        guard teHelpPending, teHelpPageReady?() == true, console?.isShowing == true,
              let page = currentCockpitPage?() else { return }
        teHelpPending = false
        page.showHelpMap()
    }

    private func showHelp(fromStatusMenu: Bool = false) {
        guard !terminating, !lifecyclePaused else { return }
        spotlight.finish(.cancelled)
        helpRevealTask?.cancel(); helpRevealTask = nil
        let requestID = fromStatusMenu ? UUID() : nil
        statusHelpRequestID = requestID
        if requestHelpMap?() == true { helpMapUnavailable = false; renderMenu(); return }
        // G3-12: the map is drawn over the visible widget. When the widget is hidden or
        // collapsed and presentation is allowed, show it as Show Quota Gauges does, then retry.
        guard composition.dock.canPresentForHelp, settings.editor.snapshot != nil else {
            helpMapUnavailable = true; statusHelpRequestID = nil; renderMenu(); return
        }
        helpMapUnavailable = false; renderMenu()
        helpRevealTask = Task { @MainActor [weak self] in
            guard let self else { return }
            var presented = false
            if await self.showDockForHelp() {
                let deadline = ContinuousClock.now + .seconds(2)
                repeat {
                    if self.requestHelpMap?() == true { presented = true; break }
                    try? await Task.sleep(for: .milliseconds(50))
                } while ContinuousClock.now < deadline && !Task.isCancelled && !self.terminating
            }
            guard !Task.isCancelled, !self.terminating else { return }
            self.helpRevealTask = nil
            if !presented, self.statusHelpRequestID == requestID { self.statusHelpRequestID = nil }
            self.helpMapUnavailable = !presented
            self.renderMenu()
        }
    }
    /// Makes the widget visible for a Help request: saves Show when it was hidden, then
    /// reveals it from the strip. Returns false when Show cannot be saved.
    private func showDockForHelp(highlight: Bool = true) async -> Bool {
        if settings.editor.snapshot?.preferences.showDock != true {
            guard ShowQuotaWidgetRequest.availability(paused: terminating, loaded: settings.editor.snapshot != nil,
                    saving: settings.editor.isSaving || showRequestInFlight) == .ready else { return false }
            showRequestInFlight = true
            let outcome = await ShowQuotaWidgetRequest.perform(editor: settings.editor)
            showRequestInFlight = false
            guard !terminating, outcome == .ready, settings.editor.snapshot?.preferences.showDock == true else { return false }
        }
        composition.dock.revealForUser(highlight: highlight)
        return true
    }
    /// D56 Find Quota Gauges, from the status menu, the shortcut or the end of first run. The
    /// widget is turned on if it is off (as Help does), slides out if collapsed, and the rest of its
    /// display dims. Afterwards the normal auto-collapse rules apply again.
    func findQuotaWidget() {
        guard !terminating, !lifecyclePaused, composition.dock.canPresentForHelp, settings.editor.snapshot != nil else { return }
        spotlight.run(reduceMotion: { [weak self] in
            // The effective setting already folds in the system's Reduce Motion.
            self?.composition.latestSettings?.effective.reduceMotion ?? true
        }, prepare: { [weak self] in
            guard let self, !self.terminating, !self.lifecyclePaused else { return false }
            return await self.showDockForHelp(highlight: false)
        }, target: { [weak self] in
            guard let self, !self.terminating, !self.lifecyclePaused else { return nil }
            return self.composition.dock.spotlightTarget
        }, silhouette: { [weak self] target in
            self?.composition.dock.spotlightSilhouette(for: target)
        })
    }
    func showFeedbackText(_ language: SettingsLanguage) -> String? {
        if autoCollapseFailed { return SettingsText("Could not change Auto-Collapse. Check Settings and try again.", "无法更改自动收起，请检查设置后重试。").value(language) }
        switch hideFeedback {
        case .changed: return SettingsText("Settings changed. Hide Quota Bar again if you still want it hidden.", "设置已更改；如仍要隐藏额度条，请再次选择隐藏。").value(language)
        case .failed, .unavailable: return SettingsText("Could not hide Quota Bar. Check Settings and try again.", "无法隐藏额度条，请检查设置后重试。").value(language)
        case .ready, nil: break
        }
        switch showFeedback {
        case .changed: return SettingsText("Settings changed. Choose Show Quota Bar again.", "设置已更改，请再次选择「显示额度条」。").value(language)
        case .failed, .unavailable: return SettingsText("Could not change Show Quota Bar. Check Settings and try again.", "无法更改「显示额度条」，请检查设置后重试。").value(language)
        case .ready, nil: return nil
        }
    }
    /// G3-28: the same stored setting as Settings' auto-collapse switch, through the same bounded
    /// path as Show, so a hint-ledger write cannot drop the choice. A failure shows in the status menu.
    func setAutoCollapse(_ on: Bool, commit: (@MainActor (SettingsEditor) async throws -> SettingsSnapshot)? = nil) async {
        let outcome = await ShowQuotaWidgetRequest.setAutoCollapse(on, editor: settings.editor, commit: commit)
        guard !terminating else { return }
        autoCollapseFailed = outcome != .ready
        renderMenu()
    }
    /// The status menu's checkable Show Quota Gauges item (G3-18): unchecking turns the widget
    /// off, checking turns it on and reveals it. The app keeps running either way.
    func setDockShown(_ shown: Bool, commit: (@MainActor (SettingsEditor) async throws -> SettingsSnapshot)? = nil) async {
        guard ShowQuotaWidgetRequest.availability(paused: terminating,
                loaded: settings.editor.snapshot != nil, saving: settings.editor.isSaving || showRequestInFlight) == .ready else { return }
        showRequestInFlight = true; showFeedback = nil; hideFeedback = nil; renderMenu()
        let outcome = await ShowQuotaWidgetRequest.setVisible(shown, editor: settings.editor, commit: commit)
        showRequestInFlight = false
        guard !terminating else { return }
        let currentOutcome: ShowQuotaWidgetOutcome = outcome == .ready && settings.editor.snapshot?.preferences.showDock != shown ? .changed : outcome
        // A Hide that did not take effect leaves the widget on screen, so it is reported too.
        if shown { showFeedback = currentOutcome == .ready ? nil : currentOutcome }
        else { hideFeedback = currentOutcome == .ready ? nil : currentOutcome }
        if currentOutcome == .ready && shown { composition.dock.revealForUser() }
        renderMenu()
    }
    /// Set by the cockpit factory: returns a dragged-out cockpit under the menu bar icon.
    var resetCockpitPosition: (() -> Void)?
    /// "Reset Position" (widget and status menus): the cockpit goes back under the icon and the widget
    /// returns to the default along-edge position. The TE status menu restores its edge and display too.
    func resetPositions(restoreDockDefaults: Bool = false) {
        guard !terminating, !lifecyclePaused else { return }
        resetCockpitPosition?()
        Task { @MainActor [weak self] in
            guard let self, !self.terminating else { return }
            let defaults = SettingsPreferences()
            let edit: SettingsB21Edit = restoreDockDefaults
                ? .dockPlacement(displayID: defaults.dockDisplayID, edge: defaults.dockEdge, alongFraction: defaults.dockAlongFraction)
                : .dockPosition(defaults.dockAlongFraction)
            await self.commitBounded(edit)
        }
    }
    /// The cockpit menu's Quota Gauges Size choice: the same stored setting as Settings.
    func setWidgetSize(_ size: SettingsSize) async {
        guard !terminating, !lifecyclePaused else { return }
        await commitBounded(size)
    }
    private func commitBounded(_ edit: SettingsB21Edit) async {
        for _ in 0..<ShowQuotaWidgetRequest.attemptLimit {
            guard !terminating, settings.editor.snapshot != nil else { return }
            do { _ = try await settings.editor.commit(edit); return }
            catch { await settings.editor.reload() }
        }
    }
    private func commitBounded(_ size: SettingsSize) async {
        for _ in 0..<ShowQuotaWidgetRequest.attemptLimit {
            guard !terminating, settings.editor.snapshot != nil else { return }
            do { _ = try await settings.editor.commit(SettingsB20Edit.size(size)); return }
            catch { await settings.editor.reload() }
        }
    }
    @objc private func showConsoleMenu() { showConsole(menuDisplay: teStatusDisplay) }
    @objc private func openPublicLink(_ sender:NSMenuItem) {
        guard !terminating,let raw=sender.representedObject as? String,let link=SettingsPublicLink(rawValue:raw) else { return }
        if link == .feedback { openFeedback() } else { openPublicURL(link.url) }
    }
    /// D534 option A: the browser opens a new public issue with the Copy diagnostics fields filled in. The confirm dialog
    /// shows the exact text the link carries, in the app language; nothing reaches GitHub before Open Form.
    public var confirmFeedback: @MainActor (SettingsFeedbackIssue.Confirmation, NSWindow?, @escaping @MainActor (Bool) -> Void) -> Void = { confirmation, window, reply in
        NSApplication.shared.activate()
        let alert = NSAlert()
        alert.messageText = confirmation.message
        alert.informativeText = confirmation.detail + "\n\n" + confirmation.shownText
        for title in confirmation.buttons { alert.addButton(withTitle: title) }
        AppDialog.show(alert, for: window) { reply($0 == .alertFirstButtonReturn) }
    }
    func openFeedback(afterUnexpectedQuit: Bool = false, from window: NSWindow? = nil) {
        let language = settings.editor.snapshot?.preferences.language ?? .english
        let draft = SettingsFeedbackIssue.draft(about: settings.editor.context.about, language: language, afterUnexpectedQuit: afterUnexpectedQuit)
        confirmFeedback(SettingsFeedbackIssue.confirmation(draft, language: language), window) { [weak self] confirmed in
            if confirmed { self?.openPublicURL(draft.url) }
        }
    }
    /// D534: after an unexpected quit, ask once. Real app launches only; tests never show the alert.
    public var crashPrompt: @MainActor (SettingsLanguage) -> CrashPromptChoice = { FeedbackCopy.presentCrashPrompt(language: $0) }
    /// What one launch's restart check reads. The shipped value needs a packaged app outside XCTest; startup tests
    /// supply a synthetic marker, boot time and delay and still go through applicationDidFinishLaunching.
    struct CrashCheckLaunch { var marker: UncleanQuitMarker; var bootTime: Date?; var delay: Duration }
    var crashCheckLaunch: @MainActor () -> CrashCheckLaunch? = {
        guard Bundle.main.bundleURL.pathExtension == "app", NSClassFromString("XCTestCase") == nil else { return nil }
        return EngineDockMenuApplication.CrashCheckLaunch(marker: UncleanQuitMarker(directory: ProfileRoot.current.modelPlanSupport),
                                bootTime: UncleanQuitMarker.systemBootTime(), delay: .seconds(8))
    }
    func startCrashFeedbackCheck() {
        guard let launch = crashCheckLaunch() else { return }
        let marker = launch.marker, bootTime = launch.bootTime, delay = launch.delay
        uncleanQuitMarker = marker
        Task { @MainActor [weak self] in await self?.runCrashFeedbackCheck(marker: marker, bootTime: bootTime, delay: delay) }
    }
    /// One launch's check; separate from the real-launch guard so tests drive it with a synthetic marker.
    func runCrashFeedbackCheck(marker: UncleanQuitMarker, bootTime: Date?, delay: Duration) async {
        guard marker.beginRun(bootTime: bootTime) else { return }
        DiagnosticsLog.shared.notice("lifecycle", "previous run ended unexpectedly")
        try? await Task.sleep(for: delay)
        guard !terminating else { return }
        let language = settings.editor.snapshot?.preferences.language ?? .english
        switch crashPrompt(language) {
        case .send: openFeedback(afterUnexpectedQuit: true)
        case .exportDiagnostics:
            if let exportDiagnostics { exportDiagnostics(language, settings.editor.context.about, nil) }
        case .dismiss: break
        }
    }
    @objc private func showAbout() { Task { await settingsHost.present(paneID:"about",origin:.userInitiated) } }
    /// #3344: "Retry" on one tool's row. It starts a read, or the row says at once why not and when the engine asks again.
    func retryReading(_ tool: String) {
        let reason = lifecycleState?.reason.rawValue ?? "unmanaged"
        DiagnosticsLog.shared.info("retry", "pressed reason=\(reason)")
        sendOrHoldRetries([tool])
        // No reader, or nothing from it: start it again. The held press goes out when it is back.
        if let state = lifecycleState, state.osGateOpen, case .unavailable = state.presentation { lifecycleCoordinator?.retryPending() }
    }

    private func sendOrHoldRetries(_ tools: Set<String>) {
        if let state = lifecycleState, state.presentation != .ready { holdRetries(tools, state) }
        else { refreshRetries(tools) }
    }

    /// Keeps the presses until the app is ready and says on each row what that waits for. A closed OS gate (sleep, lock,
    /// no display) ends the wait instead: nothing is sent later, so no row still says so.
    private func holdRetries(_ tools: Set<String>, _ state: AppLifecycleState) {
        let note = state.osGateOpen ? RetryNotice.waiting(Self.retryWait(state.reason)) : nil
        if note == nil { waitingRetries.subtract(tools) } else { waitingRetries.formUnion(tools) }
        for tool in tools { scopeConsentEntry.controller.setRetryNotice(note, tool: tool) }
    }

    private static func retryWait(_ reason: AppLifecycleState.Reason) -> RetryNotice.Wait {
        switch reason {
        case .preparing, .engineStarting, .ready, .paused, .terminating: return .readerStart
        case .awaitingRows: return .readings
        case .awaitingConsent: return .permissionCheck
        case .engineUnavailable: return .reader
        case .consentUnavailable: return .failedPermissionCheck
        case .rowsUnavailable: return .failedReadings
        }
    }

    private func refreshRetries(_ tools: Set<String>) {
        let controller = scopeConsentEntry.controller
        let delivery = lifecycleState?.delivery, closures = gateClosures
        var running: [String: RetryNotice] = [:]
        for tool in tools { running[tool] = controller.beginRetry(tool: tool) }
        // Asked right before the request leaves: the hidden list goes out first, and the app can move on meanwhile.
        let proceed: @MainActor () -> Bool = { [weak self] in
            // A gate that closed since then dropped the press, also when it is open again by now.
            guard let self, !self.terminating, self.gateClosures == closures else { return false }
            // The app moved on before the request: the press waits again, or goes to the reader that is there now.
            guard !self.lifecyclePaused, self.lifecycleState?.delivery == delivery else { self.sendOrHoldRetries(tools); return false }
            DiagnosticsLog.shared.info("retry", "request")
            return true
        }
        Task { [weak self] in
            guard let self else { return }
            await self.composition.refresh(proceed: proceed, onResult: { result in
                guard !self.terminating, self.gateClosures == closures else { return }
                // The reader was replaced while it had the request, so the one that is there now has not been asked.
                guard self.lifecycleState?.delivery == delivery else { return self.sendOrHoldRetries(tools) }
                switch result {
                case .success(let reply):
                    DiagnosticsLog.shared.info("retry", "reply")
                    for tool in tools { controller.setRetryNotice(RetryNotice.reply(reply.scheduled, tool: tool), tool: tool, continuing: running[tool]) }
                case .failure:
                    DiagnosticsLog.shared.info("retry", "failed")
                    // The reader went down with the request: the press waits for it, and no row says it did not answer.
                    if self.lifecyclePaused { return self.sendOrHoldRetries(tools) }
                    for tool in tools { controller.setRetryNotice(.unanswered, tool: tool) }
                }
            })
        }
    }
    private func retryAnswer(tool: String, member: String?) -> RetryNotice? {
        guard let notice = scopeConsentEntry.controller.retryNotice(tool: tool) else { return nil }
        if notice.promisesRead, let member, !isVisibleForRefresh(member) { return nil }
        return notice
    }

    @objc func refreshRows() {
        if lifecyclePaused || lifecycleEngineStopped { lifecycleCoordinator?.retryPending(); return }
        let controller = scopeConsentEntry.controller
        let failed = composition.provider.dockContent.settingsRows.filter { row in
            row.state == .failed || row.state == .needsAction ||
                row.accounts.contains { $0.lastFailure.map { $0.code.rawValue != "ok" } ?? false }
        }.map(\.id)
        let tools = Set(failed + [ScopeConsentController.everyTool])
        controller.setRetryNotice(nil, tool: ScopeConsentController.everyTool)
        var running: [String: RetryNotice] = [:]
        for tool in tools { running[tool] = controller.beginRetry(tool: tool) }
        let answer: @MainActor (Result<EngineMenuRefreshResult, Error>) -> Void = { result in
            for tool in tools {
                switch result {
                case .success(let reply):
                    let notice = RetryNotice.reply(reply.scheduled, tool: tool == ScopeConsentController.everyTool ? nil : tool)
                    controller.setRetryNotice(notice, tool: tool, continuing: running[tool])
                case .failure:
                    controller.setRetryNotice(.unanswered, tool: tool)
                }
            }
        }
        Task {
            #if MODELPLAN_U6_DRIVE
            if let driveGuard {
                // The product handler owns the one RPC; the test hook only observes its result.
                var observer: U6DriveGuard.RefreshObservation?
                for _ in 0..<25 where observer == nil {
                    observer = driveGuard.beginProductRefresh(composition: composition)
                    if observer == nil { try? await Task.sleep(for: .milliseconds(20)) }
                }
                guard let observer else { return }
                await composition.refresh(prepared: observer.prepared, onResult: { result in observer.result(result); answer(result) })
                return
            }
            #endif
            await composition.refresh(onResult: answer)
        }
    }
    private func retireApplicationSurfaces() {
        helpRevealTask?.cancel(); helpRevealTask = nil
        spotlight.finish(.cancelled)
        settings.editor.onHostRequest = nil
        applicationSettingsItem.isEnabled = false
        applicationSettingsItem.keyEquivalent = ""
        shortcutRegistrar?.unregisterAll()
        dockHelp?.suspend()
        if let showSettingsObserver { settings.editor.removeChangeObserver(showSettingsObserver); self.showSettingsObserver = nil }
        if let accessibilityObserver { NSWorkspace.shared.notificationCenter.removeObserver(accessibilityObserver); self.accessibilityObserver = nil }
        interactionBinding?.stop(); firstRunFlow?.dispose(); settingsHost.suspend(); scopeConsentEntry.suspend(); console?.hide()
        statusMenuComponent?.dispose(); statusMenuComponent = nil; liveStatusMenu = nil
        displayRecheck.cancel()
        cancelStatusHold?(); cancelStatusHold = nil; statusHoldArmedFor = nil
        if let statusScreenObserver { NotificationCenter.default.removeObserver(statusScreenObserver); self.statusScreenObserver = nil }
        MainThreadHangWatchdog.shared.stop()
    }

    public func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !terminating else { return .terminateLater }
        terminating = true
        retireApplicationSurfaces()
        lifecycleCoordinator?.beginTermination()
        Task {
            await prepareForTermination(surfacesRetired: true)
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
    /// Everything quit does before the process may exit (checks call it directly and then reopen the same store).
    func prepareForTermination(surfacesRetired: Bool = false) async {
        terminating = true
        if !surfacesRetired { retireApplicationSurfaces() }
        if let lifecycleCoordinator { lifecycleCoordinator.beginTermination() }
        else { composition.store.deliveryTrace.intent(.terminating) }
        // A hidden station already shown as hidden on its first account stays bound to that account across quit.
        await settings.editor.finishAnonymousHideTakeover()
        if lifecycleCoordinator != nil { await stopLifecycle(); composition.dock.close() }
        else { await composition.stop() }
        await dockHelp?.dispose(); dockHelp = nil
    }
    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    var nativeJourneyStatusVisible: Bool {
        guard let status, status.isVisible, let button = status.button, button.image != nil,
              let window = button.window else { return false }
        return window.isVisible && !button.isHiddenOrHasHiddenAncestor && button.bounds.width > 0
    }

    func stopNativeDockJourney() async {
        terminating = true
        if let status { NSStatusBar.system.removeStatusItem(status); self.status = nil }
        retireApplicationSurfaces()
        await settings.editor.finishAnonymousHideTakeover()
        await stopLifecycle()
        await composition.stop()
        await dockHelp?.dispose()
        dockHelp = nil
    }
    #endif

    public func applicationWillTerminate(_ notification: Notification) {
        uncleanQuitMarker?.endRun()
        #if MODELPLAN_U6_DRIVE
        driveGuard?.recordTerminateCompleted()
        #endif
    }
}
