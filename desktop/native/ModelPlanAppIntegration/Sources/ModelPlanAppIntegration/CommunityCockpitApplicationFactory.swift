// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanCredentialAgent
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
import ModelPlanDock
import ModelPlanShell
import ModelPlanResources
import ModelPlanTEShell
import ModelPlanTEWindowLayout

/// Keep #332's single showConsole route and one protocol client/store.
/// Clear the existing synchronous sinks first, then await WK clear/disposal,
/// before the shared client's event is acknowledged. No DTO Task/cache exists.
@MainActor final class CockpitStoreFanout: EngineClientEventConsumer {
    let store: EngineStore
    let cockpit: EngineCockpitCoordinator
    init(store: EngineStore, cockpit: EngineCockpitCoordinator) {
        self.store = store
        self.cockpit = cockpit
        cockpit.deliveryTrace = store.deliveryTrace
    }
    func consume(_ event: EngineClientEvent) async {
        await store.consume(event)
        // A readers-off query may be refused before it supplies a display. Use the accepted rows summary.
        let summary = store.snapshot.rows?.projection.rowsSummary
        let text = summary?.state == .readersOff ? summary?.text : nil
        cockpit.readersOffText = text.map { ["en": $0.en, "zh": $0.zh] }
        await cockpit.consume(event)
    }
}

@MainActor public enum CommunityCockpitApplicationFactory {
    /// The Deck and Glance owner of the app made last (for checks: their intents open Settings through it).
    static weak var ownerForChecks: CockpitConsoleOwner?
    public static let webSource = "f25e1e821411bdd58cb09d9a388b9064505e856c"
    /// The manifest SHA-256 of each canonical cockpit edition. Never committed: whoever compiles the App first builds
    /// the editions and runs check-bundle-pins.py, which writes CockpitBundlePins.generated.swift from those exact
    /// bytes. Without that file the App has no pins and admits no cockpit page.
    public static let manifestPins = CockpitBuildPins.manifest
    /// The widget's "Turn Off <plugin>…" confirmation, answered without the modal alert (true = Turn Off).
    static var verificationClosePresenter: ((CockpitPluginClosePrompt) -> Bool)?
    #if MODELPLAN_TEST_ONLY_SPI
    public static var verificationPage: ((CockpitWindowController) -> Void)?
    /// F01: each Glance page the factory makes, for the entry journeys that read its web view.
    static var verificationGlancePage: ((TEGlancePage) -> Void)?
    static var verificationPageFactory: EngineCockpitCoordinator.PageFactory?
    static var verificationConsoleNotice: (@MainActor (CockpitUnavailableNotice) -> Void)?
    static var verificationNoticeGrace: Duration?
    /// Recovery contract seams for the console the factory makes: its scheduler and its monotonic clock.
    static var verificationConsoleSchedule: CockpitArm?
    static var verificationConsoleNow: (@MainActor () -> UInt64)?
    /// The coordinator's prewarm and open steps, for timing tests.
    public static var verificationCockpitTrace: ((String) -> Void)?
    /// False measures the open without a prewarmed page, as before CKP-SHELL-20.
    static var verificationPrewarm = true
    /// D709 report fixtures use the archived Rocket page in the pinned official bundle.
    static var verificationFrozenRocket = false
    /// SPI test apps can ask for the resource plugin (with a synthetic reader); every other test app leaves it out.
    static var verificationResourcePlugin = false
    /// The resource journey's synthetic reader (the installed app reads this Mac with SystemResourceReader).
    static var verificationResourceReader: (() -> ResourceReader)?
    #endif
    public static func make(configuration: EngineClientConfiguration, settingsStore: SettingsStore,
                            createsNativePanels: Bool = true, bundleURL: URL = Bundle.main.bundleURL,
                            cockpitEntryEnabled: Bool? = nil,
                            dockEnvironment: (@MainActor () -> DockEdgeEnvironment)? = nil, edition: ProductionEdition = .current,
                            deadlineNow: @escaping @MainActor () -> Date = { Date() },
                            deadlineElapsed: (() -> TimeInterval)? = nil, deadlineScheduling: (any DockEdgeScheduling)? = nil,
                            makeClient: (@MainActor (EngineClientConfiguration, EngineStore) -> any EngineClient)? = nil,
                            makeSettingsSurface: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)? = nil,
                            makeConsole: (@MainActor (EngineDockMenuComposition) -> any EngineRowsConsoleSurface)? = nil,
                            installsResourcePlugin: Bool = false,
                            readerKeyVault: ReaderKeyVault? = nil,
                            resourceReader: (() -> ResourceReader)? = nil,
                            credentialReader: (any FixedItemReading)? = nil,
                            activateSettings: @escaping @MainActor () -> Void = { NSApplication.shared.activate() }) -> EngineDockMenuApplication {
        // Preserve the existing injected-client/console seam used by its callers.
        if let makeClient {
            return EngineDockMenuApplication(configuration:configuration,settingsStore:settingsStore,
                createsNativePanels:createsNativePanels,bundleURL:bundleURL,cockpitEntryEnabled:cockpitEntryEnabled,dockEnvironment:dockEnvironment,edition:edition,deadlineNow:deadlineNow,deadlineElapsed:deadlineElapsed,deadlineScheduling:deadlineScheduling,makeClient:makeClient,
                makeSettingsSurface:makeSettingsSurface,makeConsole:makeConsole,activateSettings:activateSettings)
        }
        #if MODELPLAN_TEST_ONLY_SPI
        let verificationFactory = verificationPageFactory
        let verificationNotice = verificationConsoleNotice
        #endif
        let owner = CockpitConsoleOwner(bundle:bundleURL,settingsStore:settingsStore)
        let application = EngineDockMenuApplication(configuration:configuration,settingsStore:settingsStore,
            createsNativePanels:createsNativePanels,bundleURL:bundleURL,cockpitEntryEnabled:cockpitEntryEnabled,dockEnvironment:dockEnvironment,edition:edition,deadlineNow:deadlineNow,deadlineElapsed:deadlineElapsed,deadlineScheduling:deadlineScheduling,
            makeClient: { configuration, store in
                let coordinator = EngineCockpitCoordinator { [weak owner] context in
                    #if MODELPLAN_TEST_ONLY_SPI
                    if let verificationFactory { return try verificationFactory(context) }
                    #endif
                    guard let owner else { throw CockpitBridgeError.unavailable }
                    return try owner.makePage(context:context,executable:configuration.executableURL)
                }
                owner.coordinator=coordinator
                #if MODELPLAN_TEST_ONLY_SPI
                coordinator.verificationTrace = { CommunityCockpitApplicationFactory.verificationCockpitTrace?($0) }
                #endif
                let client = ProcessEngineClient(configuration: configuration, makeCredentialAgent: { isCurrent in
                    credentialReader.map { NativeCredentialAgent(reader: $0, isCurrent: isCurrent) }
                }, makeReaderKeyAgent: { isCurrent in readerKeyVault?.agent(isCurrent: isCurrent) }, consumer: CockpitStoreFanout(store: store, cockpit: coordinator))
                coordinator.bind(client:client) // borrowed; hiding cockpit must not stop Dock/Settings.
                coordinator.currentDate = deadlineNow
                coordinator.scopeMemory = FileCockpitScopeMemory(url: settingsStore.directory.appendingPathComponent("cockpit-scope.json"))
                coordinator.cautionMemory = FileCockpitCautionMemory(url: settingsStore.directory.appendingPathComponent("cockpit-cautions.json"))
                coordinator.pinMemory = FileCockpitPinMemory(url: settingsStore.directory.appendingPathComponent("cockpit-pins.json"))
                return client
            },makeSettingsSurface:makeSettingsSurface,
            makeConsole: { composition in
                if let makeConsole { return makeConsole(composition) }
                #if MODELPLAN_TEST_ONLY_SPI
                if let verificationNotice {
                    return SharedEngineCockpitConsole(owner:owner,composition:composition,isForeground:{ true },activate:{},requestNotice:verificationNotice,
                                                     noticeGrace:CommunityCockpitApplicationFactory.verificationNoticeGrace ?? CockpitConsoleRecovery.defaultNoticeGrace,
                                                     slowDeadline:CommunityCockpitApplicationFactory.verificationNoticeGrace ?? CockpitConsoleRecovery.defaultSlowDeadline,
                                                     now:CommunityCockpitApplicationFactory.verificationConsoleNow ?? { CockpitMonotonicClock.nowMs() },
                                                     schedule:CommunityCockpitApplicationFactory.verificationConsoleSchedule ?? { CockpitScheduling.task($0, $1) })
                }
                if verificationFactory != nil {
                    return SharedEngineCockpitConsole(owner:owner,composition:composition,activate:{})
                }
                #endif
                return SharedEngineCockpitConsole(owner:owner,composition:composition)
            },activateSettings:activateSettings)
        application.readerKeyVault = readerKeyVault
        ownerForChecks = owner
        // The package selects the Deck independently of the old Settings skin. Its mark uses the same decision.
        application.usesPackagedTEDeck = owner.usesTE
        // CKP-SHELL-50 / MENU-52: the page reads and requests the same app-owned range as the menu bar, before its load.
        owner.coordinator?.rangeState = application.cockpitRange
        application.selectTEDeckScope = { [weak owner] scope in
            switch scope {
            case .all: owner?.coordinator?.selectScope("all")
            case .subscription(let key): owner?.coordinator?.selectScope(key)
            }
        }
        application.teDeckScope = { [weak owner] in
            guard let scope = owner?.coordinator?.selectedScope, scope != "all" else { return .all }
            return .subscription(scope)
        }
        owner.coordinator?.onScopeChange = { [weak application] in application?.refreshTEDeckMarks() }
        owner.closesDeck = { [weak application] in application?.teDeckAsksToClose() ?? false }
        // D466: the cockpit page follows the app's shared news clock (and its first looks go back into it).
        if let coordinator = owner.coordinator {
            application.teHelpPageReady = { [weak coordinator] in coordinator?.presentedPageRendered == true }
            application.cockpitRecovery = { [weak coordinator] in coordinator?.recover() }
            let onRenderVerified = coordinator.onRenderVerified
            coordinator.onRenderVerified = { [weak application] in
                onRenderVerified?()
                application?.presentPendingTEHelp()
            }
            let composition = application.composition
            application.cockpitNews = CockpitNewsBridge(coordinator: coordinator, provider: composition.contentProvider,
                events: { if case .available(let events) = composition.rowEvents { return events } else { return [] } },
                now: { composition.currentDate() })
            application.cockpitNews?.onLooked = { [weak composition] in composition?.dock.newsLooksChanged() }
            // b8-owner-55 (D549): the empty cockpit names what the engine detected, even before any subscription exists.
            application.cockpitDetection = CockpitDetectionBridge(coordinator: coordinator, controller: application.scopeConsentEntry.controller)
            // Sol G1 (D695): a Deck that finishes opening late closes a Glance on its display.
            owner.bindGlance(coordinator)
            application.mountNativeGlance(reviewConsent: { [weak coordinator] in coordinator?.requestConsentReview($0) },
                                          addSubscription: { [weak owner] in owner?.settingsSubscriptions?() })
            let openedForGlance = coordinator.onOpened
            coordinator.onOpened = { [weak application] in
                openedForGlance?()
                application?.teDeckBecameVisible()
            }
        }
        owner.systemSignals = { [weak application] in application?.cockpitSystemSignals }
        owner.presence = application.dockPresence
        application.currentCockpitPage = { [weak owner] in owner?.currentPage }
        owner.deckTape = { [weak application] date in application?.composition.dock.setTETapePreview(date) }
        owner.anchor = { [weak application] in application?.cockpitAnchor }
        owner.statusScreen = { [weak application] in application?.cockpitStatusScreen }
        owner.takesDisplay = { [weak application] in application?.deckTookDisplay($0) }
        owner.openPoint = { [weak application] in application?.cockpitOpenPoint }
        owner.ignitionFrame = { [weak application] in application?.composition.dock.ignitionScreenFrame }
        owner.widgetFrame = { [weak application] in application?.composition.dock.widgetScreenFrame }
        if application.cockpitEntryEnabled {
            owner.prepare()
            // CKP-SHELL-20: a synthetic page from a test factory is made only by a click.
            #if MODELPLAN_TEST_ONLY_SPI
            let prewarms = verificationFactory == nil && verificationPrewarm
            #else
            let prewarms = true
            #endif
            if prewarms {
                application.releaseCockpitPrewarm = { [weak owner] in owner?.releasePrewarm() }
                owner.startPrewarm(applied: { [weak application] in application?.composition.latestSettings })
            }
        }
        if owner.usesTE && makeSettingsSurface == nil {
            application.settingsHost.makeTEWindow = { [weak owner] in
                guard let owner else { return nil }
                owner.prepare()
                await owner.awaitPreparedBundle()
                guard let bundle = owner.verifiedBundle, bundle.edition == "official",
                      let url = TEWindowLayoutResource.url, let data = try? Data(contentsOf: url),
                      let surface = (try? TELayout.decode(data))?.surfaces.first(where: { $0.id == "subscriptions" }) else {
                    return nil
                }
                SettingsFramePreview.configureTypography()
                return TEAuxiliaryPanel(bundle: bundle, surface: surface)
            }
        }
        owner.checkTEUpdates = { [weak application] in application?.updateService?.checkNow() }
        owner.canCheckTEUpdates = { [weak application] in application?.updateService != nil }
        owner.hasSubscriptions = { [weak application] in
            guard let application else { return false }
            if application.hasReadings { return true }
            let consent = application.scopeConsentEntry.controller
            return consent.settingsTools.contains { consent.isToolReading($0.tool) }
        }
        application.settingsHost.checkTEUpdates = owner.checkTEUpdates
        owner.settings = { [weak application] in application?.settingsHost.action() }
        owner.settingsSubscriptions = { [weak application] in
            Task { await application?.settingsHost.present(paneID: "subscriptions", origin: .userInitiated) }
        }
        owner.coordinator?.onTEUpdateAcknowledged = { [weak application] id in application?.acknowledgeTEUpdate(id) }
        owner.teUpdateAlert = { [weak application] in application?.teUpdateAlert }
        application.onTEReminderChange = { [weak owner, weak application] in
            owner?.publishTEUpdateReminder()
            (application?.teGlanceContent as? TEGlanceNativeContent)?.refresh()
        }
        owner.settingsUpdate = { [weak application] in Task { await application?.presentSettings(paneID: "about") } }
        owner.settingsRow = { [weak application] key in Task { await application?.presentSettingsRow(key) } }
        owner.deckConsent = { [weak application, weak owner] tool, sources in
            guard let application, let owner, let page = owner.currentPage, let window = page.window,
                  page.isInFront, window.attachedSheet == nil else { return }
            let controller = application.scopeConsentEntry.controller
            guard let confirmation = controller.requestDeckQuota(forTool: tool, disclosedSources: sources) else { return }
            let english = owner.appearance.locale == .en
            let name = SettingsConnectionTool(rawValue: tool)?.title ?? tool
            let paths = sources.sorted().map { source in
                source == "runtime"
                    ? (english ? "Local runtime interface" : "本机运行时接口")
                    : (english ? "The tool’s status-line readings" : "该工具的状态栏读数")
            }
            let locations = paths.joined(separator: " · ")
            let alert = NSAlert()
            alert.icon = NSApplication.shared.applicationIconImage
            alert.messageText = english ? "Allow ModelPlan to read \(name) quota?" : "允许读取 \(name) 的额度？"
            alert.informativeText = english
                ? "ModelPlan found \(name) sign-in on this Mac.\n\nReads: \(locations)\nKeeps: quota windows, remaining amounts and reset times with identifying details removed\nNever: uploads data or changes \(name) settings"
                : "刚在这台 Mac 上找到 \(name) 的登录。\n\n要读：\(locations)\n保存：窗口、余量、重置时间，去掉身份信息\n不做：不上传，不改 \(name) 的设置"
            alert.addButton(withTitle: english ? "Allow Reading" : "允许读取").keyEquivalent = ""
            alert.addButton(withTitle: english ? "Later" : "以后再说").keyEquivalent = "\u{1b}"
            alert.window.defaultButtonCell = nil
            Task { @MainActor [weak owner, weak page, weak window] in
                guard let page, let window, owner?.currentPage === page, page.isInFront,
                      window.attachedSheet == nil else {
                    controller.cancelConfirmation(id: confirmation.id)
                    return
                }
                let reply = await alert.beginSheetModal(for: window)
                guard reply == .alertFirstButtonReturn, owner?.currentPage === page, window.isVisible,
                      page.stillDisclosesDeckQuota(forTool: tool, sources: sources) else {
                    controller.cancelConfirmation(id: confirmation.id)
                    return
                }
                await controller.confirm(confirmation.id)
            }
        }
        owner.historyConsent = { [weak application, weak owner] tool in
            guard let application, let owner, let page = owner.currentPage, let window = page.window,
                  page.isInFront, window.attachedSheet == nil, tool == "antigravity" else { return }
            let controller = application.scopeConsentEntry.controller
            guard case .idle = controller.phase, let confirmation = controller.requestAllowHistory(forTool: tool) else { return }
            let english = owner.appearance.locale == .en
            let alert = NSAlert()
            alert.messageText = english ? "Allow Antigravity local history?" : "允许读取 Antigravity 本机历史？"
            alert.informativeText = english
                ? "Read local conversation usage and model totals. Permission applies only to Antigravity local history."
                : "读取本机对话用量和模型总数。此权限仅适用于 Antigravity 本机历史。"
            alert.addButton(withTitle: english ? "Allow Reading" : "允许读取")
            alert.addButton(withTitle: english ? "Later" : "以后再说").keyEquivalent = "\u{1b}"
            Task { @MainActor [weak owner, weak page, weak window] in
                defer { controller.cancelConfirmation(id: confirmation.id) }
                guard let page, let window, owner?.currentPage === page, page.isInFront, window.attachedSheet == nil else { return }
                let reply = await alert.beginSheetModal(for: window)
                guard reply == .alertFirstButtonReturn, owner?.currentPage === page, window.isVisible else { return }
                await controller.confirm(confirmation.id)
            }
        }
        owner.finishTETour = { [weak application] in
            Task { @MainActor in
                _ = try? await application?.settingsHost.application.editor.commit(TESurfaceEdit.tourSeen(true))
            }
        }
        owner.retryReadings = { [weak application] in application?.refreshRows() }
        owner.feedback = { [weak application, weak owner] in application?.openFeedback(from: owner?.currentPage?.window) }
        owner.refreshMember = { [weak application] key in application?.refreshFromCockpit(key) }
        owner.currentSize = { [weak application] in application?.composition.latestSettings?.snapshot.preferences.size }
        owner.setSize = { [weak application] size in Task { await application?.setWidgetSize(size) } }
        application.resetCockpitPosition = { [weak owner] in owner?.currentPage?.resetPosition() }
        // macrevb-1096-9 (D324/D327): only the installed app samples this Mac. It asks for the resource plugin
        // (`installsResourcePlugin`, ModelPlanCommunityApp); every test or fixture app, with or without the SPI flag and
        // with or without native panels, leaves it out (no SystemResourceReader, no ring in the Dock), unless an SPI test
        // asks for the synthetic resource journey.
        #if MODELPLAN_TEST_ONLY_SPI
        let installsResources = installsResourcePlugin || verificationResourcePlugin
        #else
        let installsResources = installsResourcePlugin
        #endif
        installCockpitPlugins(application: application, owner: owner, settingsStore: settingsStore,
                              installsResources: installsResources, resourceReader: resourceReader)
        return application
    }
    /// macrevc-844-1: the saved plugin choices reach every cockpit page, page edits are saved, and the page's running
    /// plugins drive the sampler. Until the file is read, pages wait without plugin state (plugin-host.ts keeps the
    /// default-on plugins off and posts nothing until it arrives).
    /// D324: with `installsResources`, one ResourceSampler for the app. Its cadence follows the plugin choices (Settings
    /// or a page edit), the cockpit page's running plugins and the widget's visibility; its samples feed the widget ring
    /// and the page. It observes the one bridge (the bridge owns the coordinator's plugin callbacks), never replaces them.
    static func installCockpitPlugins(application: EngineDockMenuApplication, owner: CockpitConsoleOwner, settingsStore: SettingsStore,
                                      installsResources: Bool = false, resourceReader: (() -> ResourceReader)? = nil) {
        let directory = settingsStore.directory
        Task { @MainActor [weak application, weak owner] in
            let bridge = await CockpitPluginBridge.load(directory: directory, coordinator: owner?.coordinator)
            bridge.showCockpit = { [weak application] in application?.showConsole() }
            guard let application else { return }
            // D376: the cockpit key's right-click Remove asks through the same closer (same NSAlert) as the widget ring, for every
            // plugin and whether or not resource sampling is installed. The widget ring's "Turn Off <plugin>…" below uses it too.
            let closer = CockpitPluginCloser(model: bridge.model, language: { [weak application] in
                application?.composition.latestSettings?.snapshot.preferences.language ?? .fallback
            })
            if let presenter = verificationClosePresenter { closer.presenter = { prompt, _ in presenter(prompt) } }
            bridge.closer = closer
            bridge.pageWindow = { [weak owner] in owner?.currentPage?.window }
            application.cockpitPlugins = bridge
            // D371 B4e: a subscription card's footer row ("在完整面板查看 <name> ›") opens the cockpit on that subscription:
            // select its scope, then show the cockpit (an already open one only switches).
            application.composition.dock.subscriptionCockpitRequested = { [weak owner, weak application] dockID in
                owner?.coordinator?.selectScope(dockID)
                application?.showConsole()
            }
            if installsResources {
                #if MODELPLAN_TEST_ONLY_SPI
                let reader: ResourceReader = resourceReader?() ?? verificationResourceReader?() ?? SystemResourceReader()
                #else
                let reader: ResourceReader = resourceReader?() ?? SystemResourceReader()
                #endif
                let sampler = ResourceSampler(reader: reader,
                                              reduceMotion: { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion })
                let language: () -> ResourceLanguage = { [weak application] in
                    application?.composition.latestSettings?.snapshot.preferences.language == .english ? .english : .chinese
                }
                let widget = application.composition.installResourceWidget(sampler: sampler, language: language)
                let host = ResourcePluginHost(sampler: sampler, widget: widget)
                host.sendData = { [weak owner] id, data in owner?.coordinator?.sendPluginData(id: id, data: data) }
                bridge.observeRunning { [weak host] ids in host?.pageRunning(ids) }
                bridge.observeChoices { [weak host] preferences in host?.apply(preferences) }
                let dock = application.composition.dock
                // Sample S17 (macrevb-1096-6): the card sends its ring's Dock ID ("plugin:resources"); the cockpit takes the
                // plugin ID. Every route to the card action (pointer click, keyboard, VoiceOver press) passes here.
                dock.pluginScreenRequested = { [weak bridge, weak application] dockID in
                    guard let id = ResourceDockBridge.pluginID(dockID: dockID) else { application?.showConsole(); return }
                    bridge?.openScreen(id)
                }
                dock.pluginCloseTitle = { dockID in ResourceDockBridge.pluginID(dockID: dockID).flatMap { closer.prompt($0)?.menuTitle } }
                dock.pluginCloseRequested = { dockID in
                    guard let id = ResourceDockBridge.pluginID(dockID: dockID) else { return }
                    Task { @MainActor in await closer.requestClose(id) }
                }
                dock.widgetShownChanged = { [weak host] shown in host?.setWidgetShown(shown) }
                // macrevb-1096-3: the expanded widget, not the ordered-in auto-hide sliver.
                host.setWidgetShown(dock.isWidgetShown)
                application.settingsHost.attachCockpitPlugins(bridge)
                application.resourcePlugin = host; application.cockpitPluginModel = bridge.model
            }
            application.cockpitPluginsReady?(bridge)
        }
    }
}

/// Build-time cockpit pins. The gitignored CockpitBundlePins.generated.swift declares `manifest` on
/// CockpitBuildPins itself, which takes precedence over this empty default; without it nothing is admitted.
protocol CockpitBuildPinSource {}
extension CockpitBuildPinSource { static var manifest: [String: String] { [:] } }
enum CockpitBuildPins: CockpitBuildPinSource {}

@MainActor final class CockpitConsoleOwner {
    let bundle: URL
    let settingsStore: SettingsStore
    var coordinator: EngineCockpitCoordinator?
    var settings: (() -> Void)?
    /// CKP-SHELL-39: Settings on its Subscriptions pane, for the empty engine screen's button.
    var settingsSubscriptions: (() -> Void)?
    /// D532 option B: the gear's update lamp opens Settings on About, where the update card lives.
    var settingsUpdate: (() -> Void)?
    /// b8-owner-55 (D549): Settings › Subscriptions at a row or section (`supported`, `detected` or a detected tool).
    var settingsRow: ((String) -> Void)?
    /// Owner D277 (CKP-ENG-27): the engine table's Refresh; a member key, or `all`.
    var retryReadings: (() -> Void)?
    var refreshMember: ((String) -> Void)?
    var teUpdateAlert: (() -> TEUpdateAlert?)?
    private weak var currentGlancePage: TEGlancePage?

    func publishTEUpdateReminder() {
        let alert = teUpdateAlert?()
        currentPage?.bridge.teUpdateAlert = alert
        currentGlancePage?.bridge.teUpdateAlert = alert
        coordinator?.updateAppearance(appearance)
    }

    var checkTEUpdates: (() -> Void)?
    var canCheckTEUpdates: (() -> Bool)?
    var hasSubscriptions: () -> Bool = { false }
    var finishTETour: (() -> Void)?
    var historyConsent: ((String) -> Void)?
    var deckConsent: ((String, Set<String>) -> Void)?
    /// #2624: the app's entry decision for a close the Deck's page asks for (`teDeckAsksToClose`).
    var closesDeck: (() -> Bool)?
    var feedback: (() -> Void)?
    var deckTape: ((Date?) -> Void)?
    /// Right-click menu hooks, set by the factory beside `settings`.
    var setSize: ((SettingsSize) -> Void)?
    var currentSize: (() -> SettingsSize?)?
    weak var currentPage: CockpitWindowController?
    private var contextMenu: CockpitContextMenu?
    /// Spec item 2: the app's single system-signal source, read when a page is made (nil keeps the page's own).
    var systemSignals: (() -> CockpitSystemSignalSource?)?
    /// Spec item 4: the app's one Dock/Cmd-Tab presence, shared with Settings.
    weak var presence: PulseDockPresence?
    /// The presence tracks windows weakly; the owner keeps the current page's adapter alive.
    private var presenceWindow: DetachedCockpitPresence?
    /// The cockpit's own right-click menu: Settings…, Reset Position, Quota Gauges Size, Help.
    func makeContextMenu(page: CockpitWindowController?) -> NSMenu {
        let menu = CockpitContextMenu(language: appearance.locale == .en ? .english : .chinese, size: currentSize?(),
            actions: .init(settings: { [weak self, weak page] in if page?.deckInputOwned != true { self?.settings?() } },
                           resetPosition: { [weak page] in page?.resetPosition() },
                           help: { [weak page] in page?.showHelpMap() },
                           setSize: { [weak self, weak page] in if page?.deckInputOwned != true { self?.setSize?($0) } }))
        contextMenu = menu
        return menu.menu
    }
    /// The one way a cockpit website link leaves the app; tests read the URL instead of a browser.
    var openWebsite: @MainActor (URL) -> Void = { NSWorkspace.shared.open($0) }
    var pageFailure: ((CockpitWindowFailure) -> Void)?
    var anchor: (() -> CGRect?)?
    var statusScreen: (() -> CGRect?)?
    /// #2624: the TE Deck was dragged onto, or is put back on, this display.
    var takesDisplay: ((CGRect) -> Void)?
    /// Build 14c (G3-79): where the latest open was clicked; only a detached open uses it (D627: attached goes to
    /// the menu bar icon's display).
    var openPoint: (() -> CGPoint?)?
    /// D204 (G3-94): the widget ignition's frame on screen; its press is not an outside click.
    var ignitionFrame: (() -> CGRect?)?
    var widgetFrame: (() -> CGRect?)?
    var verifiedBundle: VerifiedCockpitBundle?
    let shell = CockpitShellSession()
    var appearance: CockpitAppearance
    private let ownerDeckSkin: CockpitAppearance.Skin?
    private(set) var teFeel = TESurfacePreferences()
    var usesTE: Bool { ownerDeckSkin != nil }
    private let teStartup = Date()
    private var teStartupWindow: Bool { usesTE && teFeel.selfTest && (0..<5).contains(Date().timeIntervalSince(teStartup)) }

    func deckSkin(_ preferences: SettingsPreferences) -> CockpitAppearance.Skin {
        guard usesTE else { return .graphite }
        return TEAppearanceRule.deckSkin(preferences.te.appearance)
    }
    init(bundle: URL, settingsStore: SettingsStore) {
        self.bundle = bundle; self.settingsStore = settingsStore
        let app = Bundle(url: bundle)
        let ownerTest = app?.object(forInfoDictionaryKey: CommunityConsentBundleIdentity.ownerTestKey) as? Bool == true
        // D770: the official beta channel package (package-neutral.sh --beta-cockpit) opens the entry with the same TE
        // deck as the owner test build. A stable package keeps the entry closed, so it never reaches this page.
        let betaCockpit = app?.object(forInfoDictionaryKey: "ModelPlanCockpitEntryEnabled") as? Bool == true
            && app?.object(forInfoDictionaryKey: "ModelPlanUpdateChannel") as? String == "beta"
        let hasDeck = (ownerTest || betaCockpit) && Self.supportsDeck(in: bundle)
        var skin: CockpitAppearance.Skin? = hasDeck ? .teSystem : nil
        #if MODELPLAN_TEST_ONLY_SPI
        if CommunityCockpitApplicationFactory.verificationFrozenRocket { skin = nil }
        #endif
        ownerDeckSkin = skin
        appearance = .init(theme: .night, locale: .en, profile: .full, skin: skin ?? .graphite)
    }
    /// G3-42: hashing the helper and every bundle file took the main thread on each click. The app's identity and
    /// bundle are checked once per launch, away from the click; every served file is still checked again as it loads.
    /// WP-17 (CKP-SHELL-54): a click or the prewarm before this finishes waits for it (`awaitPreparedBundle`) instead of
    /// checking again on the main thread; only a failed check is repeated by the click, which then reports it.
    func prepare() {
        guard verifiedBundle == nil, preparation == nil else { return }
        let bundle=self.bundle,pins=CommunityCockpitApplicationFactory.manifestPins
        let work=Task.detached(priority:.utility) { try? Self.admit(bundle:bundle,pins:pins) }
        preparation=work
        Task { @MainActor [weak self] in
            let verified=await work.value
            guard let self else { return }
            preparation=nil
            if verifiedBundle == nil { verifiedBundle=verified }
        }
    }
    private var preparation: Task<VerifiedCockpitBundle?,Never>?
    /// WP-17: waits for the launch check if it is still running, so the page that follows is made from its result.
    func awaitPreparedBundle() async {
        guard verifiedBundle == nil, let preparation else { return }
        let verified = await preparation.value
        if verifiedBundle == nil { verifiedBundle = verified }
    }
    /// Until #3335, the community page lacks the reserved TE stylesheet and artwork.
    /// Keep the entry closed even for an owner-test package that requests it.
    nonisolated static func supportsDeck(in bundle: URL) -> Bool {
        guard Bundle(url: bundle)?.object(forInfoDictionaryKey: "ModelPlanEdition") as? String != "neutral" else { return false }
        let marker = bundle.appendingPathComponent("Contents/Resources/build-edition.json")
        // An injected console can run without a packaged page.
        guard FileManager.default.fileExists(atPath: marker.path) else { return true }
        return hasOfficialPage(at: marker)
    }

    nonisolated private static func hasOfficialPage(at marker: URL) -> Bool {
        guard let data = try? Data(contentsOf: marker), data.count <= 1024,
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return value["edition"] as? String == "official"
    }

    nonisolated private static func admit(bundle: URL,pins: [String:String]) throws -> VerifiedCockpitBundle {
        guard CommunityConsentBundleIdentity.matches(bundle:bundle) || CommunityConsentBundleIdentity.matchesOwnerTest(bundle:bundle)
        else { throw CockpitBridgeError.unavailable }
        let editionURL=bundle.appendingPathComponent("Contents/Resources/build-edition.json")
        guard hasOfficialPage(at: editionURL), let pin = pins["official"] else { throw CockpitBridgeError.unavailable }
        let page = try VerifiedCockpitBundle(root: bundle.appendingPathComponent("Contents/Resources/Cockpit"),
                                             manifestSHA256: pin, allowOfficial: true)
        guard page.edition == "official" else { throw CockpitBridgeError.unavailable }
        return page
    }
    /// CKP-SHELL-20 (owner D50): the hidden page starts with the saved appearance, so the first frame
    /// shown is already in the user's language and settings.
    /// Owner 11-12 (E4): on a first launch (setup not finished) the prewarm waits so it does not compete with the reader
    /// for the first seconds; the app releases it when the scan ends or the guide window is closed.
    private(set) var prewarmHeld = false
    private var prewarmReleaseRequested = false
    private var prewarmApplied: (@MainActor () -> SettingsApplication?)?
    func startPrewarm(applied: @escaping @MainActor () -> SettingsApplication?) {
        prewarmApplied = applied
        Task { @MainActor [weak self] in
            guard let self else { return }
            let snapshot = await settingsStore.snapshot()
            if snapshot.preferences.onboarding.completed == false, !prewarmReleaseRequested { prewarmHeld = true; return }
            beginPrewarm(snapshot)
        }
    }
    func releasePrewarm() {
        guard prewarmHeld else { prewarmReleaseRequested = true; return }
        prewarmHeld = false
        Task { @MainActor [weak self] in
            guard let self else { return }
            beginPrewarm(await settingsStore.snapshot())
        }
    }
    private func beginPrewarm(_ snapshot: SettingsSnapshot) {
        if coordinator?.presented != true { adoptAppearance(snapshot, applied: prewarmApplied?()) }
        // WP-17: the prewarm no longer waits 0.5 s; it waits for the launch check of the bundle instead, so the hidden page
        // never hashes the bundle on the main thread.
        Task { @MainActor [weak self] in
            await self?.awaitPreparedBundle()
            self?.coordinator?.prewarmEnabled = true
            // A click waits for the same bundle check and may have made its page first. That page is kept after a close
            // like every later one (D397); without this its first close threw the Deck away.
            self?.currentPage?.keepClearedPageAfterClose = true
            self?.coordinator?.prewarmGlance()
        }
    }
    /// What the page treats as hidden: Settings visibility and, in a TE build, what the Subscriptions window's Hide
    /// recorded, which that window already lists as hidden.
    private func hiddenEntries(_ preferences: SettingsPreferences) -> [String] {
        Set(preferences.subscriptions.hiddenIDs).union(usesTE ? preferences.te.dismissedSubscriptions ?? [] : []).sorted()
    }
    func adoptAppearance(_ snapshot: SettingsSnapshot, applied: SettingsApplication?) {
        let theme:CockpitAppearance.Theme
        switch snapshot.preferences.theme {
        case .day:theme = .day
        case .night:theme = .night
        case .system:theme=NSApplication.shared.effectiveAppearance.bestMatch(from:[.aqua,.darkAqua]) == .darkAqua ? .night:.day
        }
        teFeel = snapshot.preferences.te
        appearance = .init(theme:CockpitDayPolicy.resolve(theme),locale:snapshot.preferences.language == .english ? .en:.zhCN,profile:.full,
            redBelow:snapshot.preferences.redBelow,yellowBelow:snapshot.preferences.effectiveYellowBelow,showProjectNames:snapshot.preferences.showProjectNames,showUsedPercent:snapshot.preferences.percentageMode == .used,showAllModels:snapshot.preferences.showAllModels,
            size:CockpitSize(snapshot.preferences.cockpitSize),memberOrder:snapshot.preferences.subscriptions.order,hiddenMembers:hiddenEntries(snapshot.preferences),skin:deckSkin(snapshot.preferences),teContrast:teFeel.contrast,teKeySounds:teFeel.keySounds,teSelfTest:teStartupWindow,teMotionOff:snapshot.preferences.motion == .off,teTour:usesTE && snapshot.preferences.onboarding.completed && teFeel.tourSeen != true,teCanUpdate:canCheckTEUpdates?() == true,teSteadyLamp:teFeel.runLamp == .steady)
        if let applied { appearance=cockpitAppearance(applied) }
    }
    func applySettingsAppearance(_ value: SettingsApplication) {
        appearance = cockpitAppearance(value)
        coordinator?.updateAppearance(appearance)
    }
    func cockpitAppearance(_ value: SettingsApplication) -> CockpitAppearance {
        let e=value.effective
        teFeel = value.snapshot.preferences.te
        return .init(theme:appearance.theme,locale:e.language == .english ? .en:.zhCN,profile:.full,
            reduceMotion:e.reduceMotion,reduceTransparency:e.reduceTransparency,redBelow:e.redBelow,yellowBelow:e.yellowBelow,showProjectNames:e.showProjectNames,showUsedPercent:e.showUsedPercent,showAllModels:e.showAllModels,
            size:CockpitSize(e.cockpitSize),memberOrder:value.snapshot.preferences.subscriptions.order,hiddenMembers:hiddenEntries(value.snapshot.preferences),skin:deckSkin(value.snapshot.preferences),teContrast:teFeel.contrast,teKeySounds:teFeel.keySounds,teSelfTest:teStartupWindow,teMotionOff:value.snapshot.preferences.motion == .off,teTour:usesTE && value.snapshot.preferences.onboarding.completed && teFeel.tourSeen != true,teCanUpdate:canCheckTEUpdates?() == true,teSteadyLamp:teFeel.runLamp == .steady)
    }
    func makePage(context: CockpitEngineContext, executable: URL) throws -> CockpitWindowController {
        guard executable.standardizedFileURL == bundle.appendingPathComponent("Contents/Helpers/modelplan").standardizedFileURL
        else { throw CockpitBridgeError.unavailable }
        #if MODELPLAN_TEST_ONLY_SPI
        guard usesTE || CommunityCockpitApplicationFactory.verificationFrozenRocket else { throw CockpitBridgeError.unavailable }
        #else
        guard usesTE else { throw CockpitBridgeError.unavailable }
        #endif
        let verified=try verifiedBundle ?? Self.admit(bundle:bundle,pins:CommunityCockpitApplicationFactory.manifestPins)
        verifiedBundle=verified
        return makePage(context:context,verified:verified)
    }
    /// Reads macOS light or dark; tests replace it.
    var systemIsDark: @MainActor () -> Bool = { TEAppearanceRule.systemIsDark(NSApplication.shared.effectiveAppearance) }
    /// The theme of the Glance page: its plate's finish, by the one rule (`TEAppearanceRule`) from the TE appearance setting.
    func glanceTheme() -> CockpitAppearance.Theme {
        TEAppearanceRule.glanceTheme(teFeel.appearance, systemIsDark: systemIsDark())
    }
    /// The coordinator builds the Glance page here and asks for its theme at every send.
    func bindGlance(_ coordinator: EngineCockpitCoordinator) {
        coordinator.makeGlancePage = { [weak self] context in
            guard let self else { throw CockpitBridgeError.unavailable }
            return try self.makeGlancePage(context: context)
        }
        coordinator.glanceTheme = { [weak self] in self?.glanceTheme() ?? .night }
    }
    /// D695 (F01): the Glance form of the same verified page for the native Glance panel.
    func makeGlancePage(context: CockpitEngineContext) throws -> TEGlancePage {
        guard let verified = verifiedBundle else { throw CockpitBridgeError.unavailable }
        let page = TEGlancePage(bundle: verified, context: context, appearance: appearance.withTheme(glanceTheme()))
        page.bridge.teUpdateAlert = teUpdateAlert?()
        currentGlancePage = page
        #if MODELPLAN_TEST_ONLY_SPI
        CommunityCockpitApplicationFactory.verificationGlancePage?(page)
        #endif
        return page
    }
    /// #2083 (experimental): the light on the Deck follows its window. Absent means off.
    nonisolated static let deckLightFollowsKey = "experimentalDeckLightFollows"
    /// The shell of a TE page (P2-26): no preference or launch argument chooses it. Where the deck cannot be drawn the
    /// window keeps the web shell, and the log says why, once per reason.
    private func nativeDeck(_ appearance: CockpitAppearance, bundle: VerifiedCockpitBundle) -> NativeDeckMount? {
        do {
            let deck = try makeDeck(appearance, bundle)
            deck.input.hapticsEnabled = { [weak self] in self?.teFeel.haptics == true }
            return deck
        } catch {
            let reason = CockpitFailureLog.errorName(error)
            if nativeDeckRefusals.insert(reason).inserted {
                recordDeckRefusal("native-deck unavailable reason=\(reason) shell=web")
            }
            return nil
        }
    }
    private(set) var nativeDeckRefusals = Set<String>()
    /// Tests replace these to take a part away and to read the log.
    var recordDeckRefusal: @MainActor (String) -> Void = { CockpitFailureLog.record($0) }
    var makeDeck: @MainActor (CockpitAppearance, VerifiedCockpitBundle) throws -> NativeDeckMount = {
        guard StaticDockPreviewHost.hasTEFont else { throw NativeDeckResources.Failure.font }
        return try NativeDeckMount(appearance: $0, bundle: $1)
    }
    func makePage(context: CockpitEngineContext, verified: VerifiedCockpitBundle) -> CockpitWindowController {
        let page=CockpitWindowController(bundle:verified,context:context,appearance:appearance,
            shellSession:shell,anchor:{ [weak self] in self?.anchor?() },
            statusScreen:{ [weak self] in self?.statusScreen?() },openPoint:{ [weak self] in self?.openPoint?() },
            systemSignals:systemSignals?())
        page.bridge.teUpdateAlert = teUpdateAlert?()
        page.hasSubscriptions = hasSubscriptions
        page.makeNativeDeck = { [weak self] in self?.nativeDeck($0, bundle: verified) }
        page.deckLightFollows = { UserDefaults.standard.bool(forKey: Self.deckLightFollowsKey) }
        page.keepClearedPageAfterClose = coordinator?.prewarmEnabled == true
        page.ignitionFrame = { [weak self] in self?.ignitionFrame?() }
        page.widgetFrame = { [weak self] in self?.widgetFrame?() }
        page.onDisplayTaken = { [weak self] in self?.takesDisplay?($0) }
        page.closesThroughEntry = { [weak self] in self?.closesDeck?() ?? false }
        // Spec item 4: a detached cockpit gives the app its Dock icon and Cmd-Tab entry, through the one presence.
        if let presence {
            let adapter = DetachedCockpitPresence(page: page)
            presenceWindow = adapter; presence.track(adapter)
            page.onPresenceChanged = { [weak presence] userInitiated in presence?.apply(activateIfRegular: userInitiated) }
        }
        page.onFailure = { [weak self] failure in self?.pageFailure?(failure) }
        currentPage = page
        page.contextMenuProvider = { [weak self, weak page] in self?.makeContextMenu(page: page) }
        #if MODELPLAN_TEST_ONLY_SPI
        CommunityCockpitApplicationFactory.verificationPage?(page)
        #endif
        return page
    }
}

/// D695 / F01: the cockpit page's Glance form (`TEGlancePage`) as content of the Glance panel, fed by the Deck's
/// coordinator. The app shows `TEGlanceNativeContent` instead (#2972); the journeys of the page still use this one. Its entry
/// actions go to the entry state machine; its Alerts keys reach the same app actions as the Deck's.
@MainActor final class TEGlancePageContent: TEGlanceContent {
    private weak var owner: CockpitConsoleOwner?
    private weak var coordinator: EngineCockpitCoordinator?
    var route: ((TEEntry) -> Void)?
    var onViewChanged: (() -> Void)?
    func finishDidChange() { coordinator?.refreshGlanceTheme() }
    init(owner: CockpitConsoleOwner, coordinator: EngineCockpitCoordinator) {
        self.owner = owner
        self.coordinator = coordinator
        coordinator.onGlancePageChanged = { [weak self] _ in self?.onViewChanged?() }
        coordinator.onGlanceIntent = { [weak self] intent in self?.handle(intent) }
    }
    var enabled: Bool {
        get { coordinator?.glanceEnabled ?? false }
        set { coordinator?.glanceEnabled = newValue }
    }
    var view: NSView? { coordinator?.glancePage?.view }
    var takesEscape: Bool { coordinator?.glancePage?.takesEscape == true }
    /// Counts shows and hides, so a show that waited for the bundle check never presents a Glance closed meanwhile.
    private var shows = 0
    func willShow(offersDeck: Bool, ready: @escaping @MainActor () -> Void) {
        guard let coordinator else { ready(); return }
        shows += 1
        // WP-17: a Glance opened during the launch check of the bundle waits for it, off the main thread.
        if coordinator.glancePage == nil, let owner, owner.verifiedBundle == nil {
            let show = shows
            Task { @MainActor [weak self, weak owner] in
                await owner?.awaitPreparedBundle()
                guard let self, self.shows == show else { return }
                self.coordinator?.showGlance(offersDeck: offersDeck, drawn: ready)
            }
            return
        }
        coordinator.showGlance(offersDeck: offersDeck, drawn: ready)
    }
    func didHide() { shows += 1; coordinator?.hideGlance() }
    func applySettings(_ value: SettingsApplication) { owner?.applySettingsAppearance(value) }
    func handle(_ intent: CockpitIntent) {
        switch intent {
        case .glanceToDeck: route?(.glanceToDeck)
        case .glanceOpenMember(let key): route?(.glanceOpenMember(key))
        case .glanceEscape: route?(.glanceEscape)
        case .glanceDismiss: route?(.glanceDismiss)
        // macrevb-1756-1: the Deck opens on this tool's consent disclosure, whatever it showed before, where the grant works.
        case .glanceConsent(let tool):
            coordinator?.requestConsentReview(tool)
            route?(.menuOpenDeck)
        case .retryReadings: owner?.retryReadings?()
        case .openSettingsSubscriptions: owner?.settingsSubscriptions?()
        case .openSettingsRow(let key): owner?.settingsRow?(key)
        case .chooseSetup, .openSettings: owner?.settings?()
        // Glance draws none of the Deck's other controls; anything else is ignored.
        default: break
        }
    }
}

/// CKP-SHELL-50: the cockpit scope in one small file beside the settings, kept across restarts whatever the day (an
/// older file's "day" is ignored). A consent or store change removes it.
@MainActor final class FileCockpitScopeMemory: CockpitScopeMemory {
    let url: URL
    init(url: URL) { self.url = url }
    func load() -> String? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 1024,
              let data = try? Data(contentsOf: url),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let key = value["scope"] as? String else { return nil }
        return key
    }
    func save(_ key: String?) {
        guard let key else { try? FileManager.default.removeItem(at: url); return }
        guard let data = try? JSONSerialization.data(withJSONObject: ["scope": key], options: [.sortedKeys]) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

/// CKP-SHELL-50: the app's range (Today / 7d / 30d) in one small file beside the settings. A preference, not private
/// data, so a consent or store change keeps it.
@MainActor final class FileCockpitRangeMemory: CockpitRangeMemory {
    let url: URL
    init(url: URL) { self.url = url }
    func load() -> CockpitRange? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 1024,
              let data = try? Data(contentsOf: url),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let raw = value["range"] as? String else { return nil }
        return CockpitRange(rawValue: raw)
    }
    func save(_ value: CockpitRange) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["range": value.rawValue], options: [.sortedKeys]) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

/// G3-56: the acknowledged caution identities in one small file beside the settings. Opaque ids only, no readings.
@MainActor final class FileCockpitCautionMemory: CockpitCautionMemory {
    let url: URL
    init(url: URL) { self.url = url }
    func load() -> [String] {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 16 * 1024,
              let data = try? Data(contentsOf: url),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let ids = value["acked"] as? [String], CockpitCautionIdentities.valid(ids) else { return [] }
        return ids
    }
    func save(_ ids: [String]) {
        guard !ids.isEmpty else { try? FileManager.default.removeItem(at: url); return }
        guard let data = try? JSONSerialization.data(withJSONObject: ["acked": ids], options: [.sortedKeys]) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

/// D136: the favourite (long-press pinned) model ids in one small file beside the settings. Public model ids only.
@MainActor final class FileCockpitPinMemory: CockpitPinMemory {
    let url: URL
    init(url: URL) { self.url = url }
    func load() -> [String] {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 16 * 1024,
              let data = try? Data(contentsOf: url),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let ids = value["pinned"] as? [String], CockpitCautionIdentities.valid(ids), Set(ids).count == ids.count else { return [] }
        return ids
    }
    func save(_ ids: [String]) {
        guard !ids.isEmpty else { try? FileManager.default.removeItem(at: url); return }
        guard let data = try? JSONSerialization.data(withJSONObject: ["pinned": ids], options: [.sortedKeys]) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

/// Both menu and Dock actions are retained by EngineDockMenuApplication.showConsole.
/// Rendering comes only from the same client's ordered typed response, never
/// from retagging the Store's cached cockpit DTO with a newer context.
@MainActor final class SharedEngineCockpitConsole: EngineRowsConsoleSurface {
    let owner: CockpitConsoleOwner
    let composition: EngineDockMenuComposition
    var showTask: Task<Void,Never>?
    var wantsVisible=false
    private var pageOpened = false
    /// P2-50: the Glance the next open comes from (see growFromGlance).
    private var glanceEntry: CockpitDeckPlacement.Entry?
    var fallback: EngineRowsConsole?
    private var appliedSettings: SettingsApplication?
    private let isForeground: @MainActor () -> Bool
    private let activate: @MainActor () -> Void
    private let requestNotice: (@MainActor (CockpitUnavailableNotice) -> Void)?
    private let noticeGrace: Duration
    private let slowDeadline: Duration
    private let now: @MainActor () -> UInt64
    private let schedule: CockpitArm
    private lazy var recovery = CockpitConsoleRecovery(
        host: .init(
            wantsVisible: { [weak self] in self?.wantsVisible == true },
            pageOpened: { [weak self] in self?.pageOpened == true },
            isForeground: isForeground,
            engineState: { [weak self] in self?.owner.coordinator?.diagnosticState ?? "no-coordinator" },
            reopen: { [weak self] in self?.owner.coordinator?.open() },
            invalidateBundle: { [weak self] in self?.owner.verifiedBundle = nil },
            presentNotice: { [weak self] notice, foreground in self?.presentNotice(notice, initiatedInForeground: foreground) }
        ), noticeGrace: noticeGrace, slowDeadline: slowDeadline, now: now, schedule: schedule)
    var budget: CockpitRebuildBudget { recovery.budget }

    init(owner:CockpitConsoleOwner,composition:EngineDockMenuComposition,
         isForeground: @escaping @MainActor () -> Bool = { NSApp.isActive },
         activate: @escaping @MainActor () -> Void = { if !NSApp.isActive { NSApplication.shared.activate(ignoringOtherApps: true) } },
         requestNotice: (@MainActor (CockpitUnavailableNotice) -> Void)? = nil,
         noticeGrace: Duration = CockpitConsoleRecovery.defaultNoticeGrace,
         slowDeadline: Duration = CockpitConsoleRecovery.defaultSlowDeadline,
         now: @escaping @MainActor () -> UInt64 = { CockpitMonotonicClock.nowMs() },
         schedule: @escaping CockpitArm = { CockpitScheduling.task($0, $1) }) {
        self.owner=owner;self.composition=composition;self.noticeGrace=noticeGrace;self.slowDeadline=slowDeadline
        self.isForeground=isForeground;self.activate=activate;self.requestNotice=requestNotice
        self.now=now;self.schedule=schedule
        owner.coordinator?.onUnavailable = { [weak self] reason in self?.recovery.unavailable(path: reason.path) }
        owner.pageFailure = { [weak self] failure in self?.recovery.pageFailed(failure) }
        let onOpened = owner.coordinator?.onOpened
        owner.coordinator?.onOpened = { [weak self] in
            self?.pageOpened = true
            self?.recovery.didOpenPage()
            onOpened?()
        }
        let onRenderVerified = owner.coordinator?.onRenderVerified
        owner.coordinator?.onRenderVerified = { [weak self] in
            self?.recovery.didVerifyRender()
            onRenderVerified?()
        }
        owner.coordinator?.onNothingAllowed = { [weak self] in self?.recovery.didAnswerNothingAllowed() }
        // D88: a detach, a put back or the settled open refreshes the icon highlight and the hints.
        owner.coordinator?.onShellChanged = { [weak self] in self?.onShowingChanged?() }
        owner.coordinator?.onClosed = { [weak self] in
            guard let self else { return }
            self.owner.deckTape?(nil)
            if self.recovery.didClosePage() {
                self.pageOpened = false
                return
            }
            self.wantsVisible = false
            self.onShowingChanged?()
            self.fieldPanel?.close()
            self.pageOpened = false
        }
    }
    /// Public model data only: the launch field never receives personal readings. The official page is
    /// the only one that asks; a community bundle has no field page, so the panel is not offered.
    /// WP-22 (D298): `mine` is the published models the connected tools can run (CockpitFieldFleet), `asOf` the
    /// publication's date for the menu header.
    private struct FieldPayload:Encodable {
        let language:String,reduceMotion:Bool,lowPower:Bool,models:[WireCockpitPublicationModel],mine:[String],onlyMine:Bool,focus:String?,asOf:String?
    }
    private(set) var fieldPanel:CockpitFieldPanel? // read by tests (WP-22 site keys)
    /// G3-80 seams: where the pointer is, the cockpit's frame and the displays the field is placed on.
    var pointerLocation: @MainActor () -> CGPoint = { NSEvent.mouseLocation }
    var cockpitFrameForField: (@MainActor () -> CGRect?)?
    var fieldScreens: (@MainActor () -> [CockpitScreen])?
    var fieldWindowFrame: CGRect? { fieldPanel?.isOpen == true ? fieldPanel?.windowFrame : nil }
    var fieldIsOpen:Bool { fieldPanel?.isOpen == true }
    /// `focusName`: the published display name of a rocket clicked in the porthole still (D63); an unknown name
    /// focuses nothing. Only the matching public model ID crosses.
    /// `lowPower` is the Low Power Mode state at open (D63): the scene mounts quiet and on demand when it is on.
    func fieldPayload(focusName:String?=nil,lowPower:Bool=ProcessInfo.processInfo.isLowPowerModeEnabled) -> String? {
        guard let data=composition.store.snapshot.cockpit,let details=data.details,let models=details.publishedModels,!models.isEmpty else { return nil }
        let hidden=Set(owner.appearance.hiddenMembers)
        let onlyMine=CockpitFieldFleet.hasHiddenMembers(data,hiddenMembers:hidden)
        let mine=CockpitFieldFleet.runnable(data,hiddenMembers:hidden)
        let focus=focusName.flatMap { name in models.first { $0.name == name }?.id }
        let asOf=details.publication.map { String($0.publishedAt.rawValue.prefix(10)) }
        let value=FieldPayload(language:owner.appearance.locale == .en ? "en":"zh",reduceMotion:owner.appearance.reduceMotion,lowPower:lowPower,models:models,mine:mine,onlyMine:onlyMine,focus:focus,asOf:asOf)
        return (try? JSONEncoder().encode(value)).flatMap { String(data:$0,encoding:.utf8) }
    }
    /// Designer ruling (#1706 open item): knob detents reach the approved haptic below at most every 40 ms; the resting
    /// detent always does (`TEDetentGate`).
    private var detentGate = TEDetentGate()
    private var detentSettle: CockpitConsoleTimer?
    func handle(_ intent:CockpitIntent) {
        guard wantsVisible else { return }
        if case .deckDetent = intent, !admitDetent() { return }
        dispatch(intent)
    }
    private func admitDetent() -> Bool {
        detentSettle?.cancel(); detentSettle = nil
        if detentGate.detent(atMs: now()) { return true }
        detentSettle = CockpitConsoleTimer(cancel: schedule(TEDetentGate.minimumMs) { [weak self] in
            guard let self else { return }
            self.detentSettle = nil
            if self.wantsVisible, self.detentGate.settle(atMs: self.now()) { self.dispatch(.deckDetent) }
        })
        return false
    }
    private func dispatch(_ intent:CockpitIntent) {
        switch intent {
        case .chooseSetup,.openSettings:owner.settings?()
        case .openSettingsSubscriptions:owner.settingsSubscriptions?()
        case .openSettingsUpdate:owner.settingsUpdate?()
        case .openHistory:recovery.unavailable(path:"intent.openHistory",history:true)
        case .openField:openField()
        case .openFieldAt(let name):openField(focusName:name)
        case .openWebsite(let link):owner.openWebsite(link.url)
        case .retryReadings:owner.retryReadings?()
        case .refreshMember(let key):owner.refreshMember?(key)
        case .historyConsent(let tool): owner.historyConsent?(tool)
        case .deckConsent(let tool, let sources):
            owner.deckConsent?(tool, sources)
        // A native drag already performed its feedback locally, including any late web settle.
        case .deckDetent:
            if owner.currentPage?.hasNativeDeck != true && !owner.appearance.reduceMotion && owner.teFeel.haptics {
                NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
            }
        case .deckTape(let date):
            if [.teSystem, .teSilver, .teBlack].contains(owner.appearance.skin) { owner.deckTape?(date) }
        case .teCheckUpdates:
            if owner.usesTE, owner.canCheckTEUpdates?() == true { owner.checkTEUpdates?() }
        case .teTourDone:
            if owner.usesTE, owner.appearance.teTour { owner.finishTETour?() }
        case .openReaderPermissions:
            if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles") {
                NSWorkspace.shared.open(url)
            }
        case .openSettingsRow(let key):owner.settingsRow?(key)
        case .close:owner.coordinator?.requestClose()
        case .detach,.putBack,.scopeSelect,.rangeSelect,.cautionAck,.unreadAck,.teAcknowledgeUpdate,.pinnedModels,.pluginsRunning,.pluginsEdit,.pluginClose,.newsLook,
             .glanceToDeck,.glanceOpenMember,.glanceEscape,.glanceDismiss,.glanceConsent:
            // The page owns shell controls; the coordinator validates and
            // consumes scope selection. An unexpected escape fails closed.
            hide()
        }
    }
    private func openField(focusName:String?=nil) {
        guard let bundle=owner.verifiedBundle else { return }
        let panel=fieldPanel ?? CockpitFieldPanel(bundle:bundle)
        guard let payload=fieldPayload(focusName:focusName,lowPower:panel.isLowPower) else { return }
        if let fieldScreens { panel.screens=fieldScreens }
        // WP-22: the field's site keys open the allowlisted modelplan.ai pages in the default browser (CockpitFieldPanel.siteURL).
        panel.openURL={ [weak self] url in self?.owner.openWebsite(url) }
        // macrevb-1062-3: the field's selection is the cockpit's (HUD, faders, porthole); only a published model id passes.
        panel.onSelect={ [weak self] id in self?.fieldSelected(id) }
        // Owner 11-19 (#1062): every close path (Esc, ×, outside click, losing key, idle, failure, the cockpit's hide) runs
        // the panel's one close funnel; the page then ignores a porthole click bouncing off it.
        panel.onClosed={ [weak self] in self?.owner.coordinator?.fieldClosed() }
        // Build 14c (G3-80): on the cockpit's display. The intent does not say whether a click or a key opened it, so
        // the pointer counts only while it is over the cockpit (macrev2-845-2).
        let cockpit=cockpitFrameForField?() ?? owner.coordinator?.cockpitFrame
        fieldPanel=panel;panel.open(payload:payload,cockpit:cockpit,pointer:pointerLocation(),fallback:owner.anchor?())
    }
    /// WP-22 (macrevb-1062-3): a published model id from the field, or nil for a clear, selects on the cockpit page. An id
    /// the publication does not list is ignored.
    func fieldSelected(_ id:String?) {
        if let id {
            guard composition.store.snapshot.cockpit?.details?.publishedModels?.contains(where: { $0.id == id }) == true else { return }
        }
        owner.coordinator?.selectModel(id)
    }
    /// The page follows the committed settings live; a cockpit opened later starts from them.
    func applySettings(_ value: SettingsApplication) {
        appliedSettings=value
        owner.applySettingsAppearance(value)
    }
    var isDetached: Bool { owner.shell.detached }
    var isAwayFromMark: Bool { owner.shell.detached || owner.shell.glanceGrown != nil }
    var isInFront: Bool { owner.coordinator?.isInFront ?? true }
    var isVisibleToUser: Bool { wantsVisible && owner.coordinator?.isVisibleToUser == true }
    var isClosing: Bool { wantsVisible && owner.coordinator?.isClosing == true }
    var deckFrame: CGRect? { wantsVisible ? owner.coordinator?.cockpitFrame : nil }
    var isOverlapped: Bool { wantsVisible && owner.coordinator?.isOverlapped == true }
    func goHome() {
        guard wantsVisible else { return }
        // Not shown yet: the open that is under way decides its place itself, on the display that is the target now.
        guard owner.coordinator?.presented == true else { return }
        owner.shell.nextGlance = glanceEntry; glanceEntry = nil
        owner.coordinator?.goHome()
        owner.shell.nextGlance = nil
    }
    func growFromGlance(_ glance: CockpitDeckPlacement.Entry?) { glanceEntry = glance }
    func setAttached(_ attached: Bool) { owner.coordinator?.setAttached(attached) }
    func centerCockpit(onDisplay displayFrame: CGRect?) { owner.coordinator?.centerCockpit(onDisplay: displayFrame) }
    func bringCockpitBack() { owner.coordinator?.bringCockpitBack() }
    func ownsWindow(_ window: NSWindow?) -> Bool { CockpitWindowController.owns(window) }
    var attachmentHintAnchor: CockpitAttachmentHintAnchor? { wantsVisible ? owner.coordinator?.attachmentHintAnchor : nil }
    var tourAnchorFrames: [String: CGRect] { wantsVisible ? owner.coordinator?.tourAnchorFrames ?? [:] : [:] }
    func refreshTourAnchors() { if wantsVisible { owner.coordinator?.refreshTourAnchors() } }
    func show() { show(fromStatusItem: false) }
    func show(fromStatusItem: Bool) {
        wantsVisible=true
        recovery.beginOpen()
        DiagnosticsLog.shared.info("cockpit", "open requested source=\(fromStatusItem ? "status-item" : "other") pending=\(showTask != nil)")
        // D695: the click that asks for the Deck may have started its close as an outside press. Take that close back in
        // this same turn: after the hops below it could have finished, and its end also cancels the open.
        if owner.coordinator?.closeCanBeUndone == true {
            showTask?.cancel(); showTask = nil
            CockpitTimingLog.markClick()
            composition.dock.prepareForCockpit()
            activate()
            owner.shell.nextGlance = glanceEntry; glanceEntry = nil
            owner.coordinator?.open()
            owner.shell.nextGlance = nil
            return
        }
        guard showTask == nil else { return }
        // G3-42: open stages in the timing log are measured from here, before the settings hop.
        CockpitTimingLog.markClick()
        composition.dock.prepareForCockpit()
        showTask=Task { @MainActor [weak self] in
            guard let self else { return }
            let snapshot=await owner.settingsStore.snapshot()
            guard !Task.isCancelled else { return }
            guard wantsVisible else { showTask = nil; return }
            owner.adoptAppearance(snapshot,applied:appliedSettings)
            // WP-17 (CKP-SHELL-54): a click during the launch check of the bundle waits for it, off the main thread.
            await owner.awaitPreparedBundle()
            guard !Task.isCancelled else { return }
            guard wantsVisible else { showTask = nil; return }
            // A prewarmed page was made before this open; it shows with the settings of this moment.
            if owner.coordinator?.presented == false { owner.coordinator?.updateAppearance(owner.appearance) }
            owner.coordinator?.onIntent = { [weak self] intent in self?.handle(intent) }
            activate()
            owner.shell.nextGlance = glanceEntry; glanceEntry = nil
            owner.coordinator?.open()
            owner.shell.nextGlance = nil
            showTask = nil
        }
    }
    var isShowing: Bool { wantsVisible }
    var onShowingChanged: (() -> Void)?
    /// The page closes through its normal transition; an open still waiting for its page is just cancelled.
    func requestClose() {
        DiagnosticsLog.shared.info("cockpit", "close requested pageOpened=\(pageOpened)")
        recovery.cancelPresentation()
        showTask?.cancel(); showTask = nil; glanceEntry = nil
        if pageOpened { owner.coordinator?.requestClose() } else { hide() }
    }
    func render() { fallback?.render() } // typed event delivery itself owns WK display.
    func hide() {
        if wantsVisible || pageOpened { DiagnosticsLog.shared.info("cockpit", "closed pageOpened=\(pageOpened) rebuilding=\(recovery.rebuilding)") }
        wantsVisible = false; glanceEntry = nil
        owner.deckTape?(nil)
        recovery.cancelPresentation()
        onShowingChanged?()
        showTask?.cancel()
        showTask = nil
        fieldPanel?.close()
        owner.coordinator?.close()
        pageOpened = false
        fallback?.hide()
    }
    private func presentNotice(_ notice: CockpitUnavailableNotice, initiatedInForeground: Bool) {
        // An injected notice sink (tests, verification) gets it at once, so its order against the recovery timers is exact.
        if let requestNotice { if initiatedInForeground { requestNotice(notice) }; return }
        Task { @MainActor [weak self] in
            guard let self,initiatedInForeground else { return }
            let english=await owner.settingsStore.snapshot().preferences.language == .english
            let alert = NSAlert()
            alert.icon = NSApplication.shared.applicationIconImage
            if !notice.history {
                alert.messageText = english ? "The Deck can’t open right now" : "完整面板暂时打不开"
                alert.informativeText = notice.fullPanelMessage(english: english)
                alert.addButton(withTitle: english ? "OK" : "好")
                if let feedback = owner.feedback {
                    alert.addButton(withTitle: FeedbackCopy.menuItem.value(english ? .english : .chinese))
                    if AppDialog.run(alert) == .alertSecondButtonReturn { feedback() }
                } else {
                    AppDialog.run(alert)
                }
                return
            }
            alert.messageText = english ? "History unavailable" : "历史暂不可用"
            alert.informativeText = english
                ? "History is unavailable in this candidate. Open Settings to check connected tools."
                : "这个版本还没有历史窗口，请打开设置查看已连接的工具。"
            for action in notice.actions {
                switch action {
                case .settings:alert.addButton(withTitle:english ? "Open Settings" : "打开设置")
                case .dockReadings:alert.addButton(withTitle:english ? "Readings" : "读数")
                case .cancel:alert.addButton(withTitle:english ? "Cancel" : "取消")
                }
            }
            switch AppDialog.run(alert) {
            case .alertFirstButtonReturn:owner.settings?()
            case .alertSecondButtonReturn:
                if fallback == nil { fallback=EngineRowsConsole(composition:composition) };fallback?.show()
            default:
                // Cancel also cancels the open still waiting for the engine context, so the cockpit cannot appear uninvited later.
                hide()
            }
        }
    }
}

/// Settings "Cockpit size" (CKP-SHELL-07) to the cockpit window's size: the same five choices.
extension CockpitSize {
    init(_ value: SettingsCockpitSize) {
        switch value {
        case .automatic: self = .automatic
        case .percent80: self = .percent80
        case .percent85: self = .percent85
        case .percent90: self = .percent90
        case .percent100: self = .percent100
        }
    }
}

/// Spec item 4: the detached cockpit as a presence window. An attached cockpit never counts (it is a popover).
@MainActor final class DetachedCockpitPresence: PulsePresenceWindow {
    private weak var page: CockpitWindowController?
    init(page: CockpitWindowController) { self.page = page }
    var isVisible: Bool { page?.detachedPresence.visible ?? false }
    var isMiniaturized: Bool { page?.detachedPresence.miniaturized ?? false }
    func close() { page?.requestClose() }
}
