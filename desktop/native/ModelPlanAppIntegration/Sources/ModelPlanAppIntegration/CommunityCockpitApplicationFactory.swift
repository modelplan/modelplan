// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import ModelPlanCockpitWeb
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
import ModelPlanDock
import ModelPlanShell
import ModelPlanResources

/// Keep #332's single showConsole route and one protocol client/store.
/// Clear the existing synchronous sinks first, then await WK clear/disposal,
/// before the shared client's event is acknowledged. No DTO Task/cache exists.
@MainActor final class CockpitStoreFanout: EngineClientEventConsumer {
    let store: EngineStore
    let cockpit: EngineCockpitCoordinator
    init(store: EngineStore, cockpit: EngineCockpitCoordinator) { self.store=store; self.cockpit=cockpit }
    func consume(_ event: EngineClientEvent) async {
        await store.consume(event)
        await cockpit.consume(event)
    }
}

@MainActor public enum CommunityCockpitApplicationFactory {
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
                            resourceReader: (() -> ResourceReader)? = nil,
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
                let client=ProcessEngineClient(configuration:configuration,consumer:CockpitStoreFanout(store:store,cockpit:coordinator))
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
                                                     noticeGrace:CommunityCockpitApplicationFactory.verificationNoticeGrace ?? SharedEngineCockpitConsole.defaultNoticeGrace,
                                                     slowDeadline:CommunityCockpitApplicationFactory.verificationNoticeGrace ?? SharedEngineCockpitConsole.defaultSlowDeadline,
                                                     now:CommunityCockpitApplicationFactory.verificationConsoleNow ?? { CockpitMonotonicClock.nowMs() },
                                                     schedule:CommunityCockpitApplicationFactory.verificationConsoleSchedule ?? { CockpitScheduling.task($0, $1) })
                }
                if verificationFactory != nil {
                    return SharedEngineCockpitConsole(owner:owner,composition:composition,activate:{})
                }
                #endif
                return SharedEngineCockpitConsole(owner:owner,composition:composition)
            },activateSettings:activateSettings)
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
        // D466: the cockpit page follows the app's shared news clock (and its first looks go back into it).
        if let coordinator = owner.coordinator {
            let composition = application.composition
            application.cockpitNews = CockpitNewsBridge(coordinator: coordinator, provider: composition.contentProvider,
                events: { if case .available(let events) = composition.rowEvents { return events } else { return [] } },
                now: { composition.currentDate() })
            application.cockpitNews?.onLooked = { [weak composition] in composition?.dock.newsLooksChanged() }
            // b8-owner-55 (D549): the empty cockpit names what the engine detected, even before any subscription exists.
            application.cockpitDetection = CockpitDetectionBridge(coordinator: coordinator, controller: application.scopeConsentEntry.controller)
            // Sol G1 (D695): a Deck that finishes opening late closes a Glance on its display.
            // D695 (F01): the Glance panel's content host shows the page's Glance form, fed by this coordinator.
            coordinator.makeGlancePage = { [weak owner] context in
                guard let owner else { throw CockpitBridgeError.unavailable }
                return try owner.makeGlancePage(context: context)
            }
            application.teGlanceContent = TEGlancePageContent(owner: owner, coordinator: coordinator)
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
                guard let bundle = owner.verifiedBundle, bundle.edition == "official" else { return nil }
                return TEAuxiliaryPanel(bundle: bundle)
            }
            application.settingsHost.openTEPublicLink = { [weak application] in application?.openPublicURL($0) }
        }
        owner.checkTEUpdates = { [weak application] in application?.updateService?.checkNow() }
        owner.canCheckTEUpdates = { [weak application] in application?.updateService != nil }
        application.settingsHost.checkTEUpdates = owner.checkTEUpdates
        owner.settings = { [weak application] in application?.settingsHost.action() }
        owner.settingsSubscriptions = { [weak application] in
            Task { await application?.settingsHost.present(paneID: "subscriptions", origin: .userInitiated) }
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
        owner.finishTETour = { [weak application] in
            Task { @MainActor in
                _ = try? await application?.settingsHost.application.editor.commit(TESurfaceEdit.tourSeen(true))
            }
        }
        owner.retryReadings = { [weak application] in application?.refreshRows() }
        owner.feedback = { [weak application] in application?.openFeedback() }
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
            if let presenter = verificationClosePresenter { closer.presenter = presenter }
            bridge.closer = closer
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
    var checkTEUpdates: (() -> Void)?
    var canCheckTEUpdates: (() -> Bool)?
    var finishTETour: (() -> Void)?
    var deckConsent: ((String, Set<String>) -> Void)?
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
            actions: .init(settings: { [weak self] in self?.settings?() },
                           resetPosition: { [weak page] in page?.resetPosition() },
                           help: { [weak page] in page?.showHelpMap() },
                           setSize: { [weak self] in self?.setSize?($0) }))
        contextMenu = menu
        return menu.menu
    }
    /// The one way a cockpit website link leaves the app; tests read the URL instead of a browser.
    var openWebsite: @MainActor (URL) -> Void = { NSWorkspace.shared.open($0) }
    var pageFailure: ((CockpitWindowFailure) -> Void)?
    var anchor: (() -> CGRect?)?
    var statusScreen: (() -> CGRect?)?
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
        guard usesTE else { return preferences.skin == .grey ? .grey : .graphite }
        switch preferences.te.appearance {
        case .day: return .teSilver
        case .night: return .teBlack
        case .system: return .teSystem
        }
    }
    init(bundle: URL, settingsStore: SettingsStore) {
        self.bundle = bundle; self.settingsStore = settingsStore
        let app = Bundle(url: bundle)
        let ownerTest = app?.object(forInfoDictionaryKey: CommunityConsentBundleIdentity.ownerTestKey) as? Bool == true
        // D770: the official beta channel package (package-neutral.sh --beta-cockpit) opens the entry with the same TE
        // deck as the owner test build. A stable package keeps the entry closed, so it never reaches this page.
        let betaCockpit = app?.object(forInfoDictionaryKey: "ModelPlanCockpitEntryEnabled") as? Bool == true
            && app?.object(forInfoDictionaryKey: "ModelPlanUpdateChannel") as? String == "beta"
        var skin: CockpitAppearance.Skin? = ownerTest || betaCockpit ? .teSystem : nil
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
    nonisolated private static func admit(bundle: URL,pins: [String:String]) throws -> VerifiedCockpitBundle {
        guard CommunityConsentBundleIdentity.matches(bundle:bundle) || CommunityConsentBundleIdentity.matchesOwnerTest(bundle:bundle)
        else { throw CockpitBridgeError.unavailable }
        let editionURL=bundle.appendingPathComponent("Contents/Resources/build-edition.json")
        var edition="community"
        if let data=try? Data(contentsOf:editionURL),data.count<=1024,
           let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],value["edition"] as? String == "official" { edition="official" }
        guard let pin=pins[edition] else { throw CockpitBridgeError.unavailable }
        return try VerifiedCockpitBundle(root:bundle.appendingPathComponent("Contents/Resources/Cockpit"),
            manifestSHA256:pin,allowOfficial:edition == "official")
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
            self?.coordinator?.prewarmGlance()
        }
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
            size:CockpitSize(snapshot.preferences.cockpitSize),memberOrder:snapshot.preferences.subscriptions.order,hiddenMembers:snapshot.preferences.subscriptions.hiddenIDs.sorted(),skin:deckSkin(snapshot.preferences),teContrast:teFeel.contrast,teKeySounds:teFeel.keySounds,teSelfTest:teStartupWindow,teMotionOff:snapshot.preferences.motion == .off,teTour:usesTE && snapshot.preferences.onboarding.completed && teFeel.tourSeen != true,teCanUpdate:canCheckTEUpdates?() == true)
        if let applied { appearance=cockpitAppearance(applied) }
    }
    func cockpitAppearance(_ value: SettingsApplication) -> CockpitAppearance {
        let e=value.effective
        teFeel = value.snapshot.preferences.te
        return .init(theme:appearance.theme,locale:e.language == .english ? .en:.zhCN,profile:.full,
            reduceMotion:e.reduceMotion,reduceTransparency:e.reduceTransparency,redBelow:e.redBelow,yellowBelow:e.yellowBelow,showProjectNames:e.showProjectNames,showUsedPercent:e.showUsedPercent,showAllModels:e.showAllModels,
            size:CockpitSize(e.cockpitSize),memberOrder:value.snapshot.preferences.subscriptions.order,hiddenMembers:value.snapshot.preferences.subscriptions.hiddenIDs.sorted(),skin:deckSkin(value.snapshot.preferences),teContrast:teFeel.contrast,teKeySounds:teFeel.keySounds,teSelfTest:teStartupWindow,teMotionOff:value.snapshot.preferences.motion == .off,teTour:usesTE && value.snapshot.preferences.onboarding.completed && teFeel.tourSeen != true,teCanUpdate:canCheckTEUpdates?() == true)
    }
    func makePage(context: CockpitEngineContext, executable: URL) throws -> CockpitWindowController {
        guard executable.standardizedFileURL == bundle.appendingPathComponent("Contents/Helpers/modelplan").standardizedFileURL
        else { throw CockpitBridgeError.unavailable }
        let verified=try verifiedBundle ?? Self.admit(bundle:bundle,pins:CommunityCockpitApplicationFactory.manifestPins)
        verifiedBundle=verified
        return makePage(context:context,verified:verified)
    }
    /// D695 (F01): the Glance form of the same verified page for the native Glance panel.
    func makeGlancePage(context: CockpitEngineContext) throws -> TEGlancePage {
        guard let verified = verifiedBundle else { throw CockpitBridgeError.unavailable }
        let page = TEGlancePage(bundle: verified, context: context, appearance: appearance)
        #if MODELPLAN_TEST_ONLY_SPI
        CommunityCockpitApplicationFactory.verificationGlancePage?(page)
        #endif
        return page
    }
    func makePage(context: CockpitEngineContext, verified: VerifiedCockpitBundle) -> CockpitWindowController {
        let page=CockpitWindowController(bundle:verified,context:context,appearance:appearance,
            shellSession:shell,anchor:{ [weak self] in self?.anchor?() },
            statusScreen:{ [weak self] in self?.statusScreen?() },openPoint:{ [weak self] in self?.openPoint?() },
            systemSignals:systemSignals?())
        page.keepClearedPageAfterClose = coordinator?.prewarmEnabled == true
        page.ignitionFrame = { [weak self] in self?.ignitionFrame?() }
        page.widgetFrame = { [weak self] in self?.widgetFrame?() }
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

/// D695 / F01: the native Glance panel's content: the cockpit page's Glance form (`TEGlancePage`), fed by the Deck's
/// coordinator. Its entry actions go to the entry state machine; its Alerts keys reach the same app actions as the Deck's.
@MainActor final class TEGlancePageContent: TEGlanceContent {
    private weak var owner: CockpitConsoleOwner?
    private weak var coordinator: EngineCockpitCoordinator?
    var route: ((TEEntry) -> Void)?
    var onViewChanged: (() -> Void)?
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
enum CockpitRecoveryAction: Equatable { case settings, dockReadings, cancel }
struct CockpitUnavailableNotice {
    let history: Bool
    /// G3-95: only a bundle that cannot be admitted or read is a reinstall problem. Every other cause is a state
    /// that can pass (engine, page, query), so the copy asks for a retry and the settings check instead.
    let bundleProblem: Bool
    /// b8-owner-63: the engine did not answer within the long deadline (a busy Mac, an engine still starting or
    /// restarting). The copy names that cause and never sends the user to tool authorization.
    let slow: Bool
    let actions: [CockpitRecoveryAction] = [.settings, .dockReadings, .cancel]
    init(history: Bool, bundleProblem: Bool = false, slow: Bool = false) { self.history = history; self.bundleProblem = bundleProblem; self.slow = slow && !bundleProblem }
    func fullPanelMessage(english: Bool) -> String {
        if bundleProblem {
            return english
                ? "ModelPlan could not load the interface files used by the Full Panel and Glance. You can still use the Quota Bar. Reinstall ModelPlan and send feedback if the problem continues."
                : "ModelPlan 无法加载完整面板和速览所用的界面文件。额度条仍可使用。请重新安装 ModelPlan；如果问题仍然存在，请发送反馈。"
        }
        return english
            ? "The interface did not load. Glance and the Quota Bar still work.\nReopening ModelPlan usually helps. If it still won’t open, please send feedback."
            : "界面没有加载成功。速览和额度条照常工作。\n重新打开 ModelPlan 通常能解决；还不行请发送反馈。"
    }
    /// b8-owner-63: causes that mean the engine is slow, starting or restarting, not that the cockpit failed: an open that
    /// waits for the engine's first context, and a read that timed out or lost its connection. They wait the long
    /// deadline (the page stays open and says it is busy; the read is retried) before any notice.
    static func isSlow(path: String) -> Bool {
        ["open.noDelivery", "engine.stopped", "query.deadlineExceeded", "query.interrupted", "query.notReady", "query.localBusy"].contains(path)
    }
    private static let bundleErrors: Set<String> = ["unavailable", "invalidManifest", "unsafePath", "unsafeRoot", "unsafeInventory", "unsafeOpen", "unsafeRegular", "integrity", "limit"]
    /// True when a page could not be created because the bundle or its pins failed (the path ends in the error's case name).
    static func isBundleProblem(path: String) -> Bool {
        // An admitted bundle that later could not serve a file, or a page that speaks another contract than this host:
        // both are an install problem (recovery contract: the repair state).
        if path == "page.bundleResource" || path == "page.unsupportedPageContract" { return true }
        guard path.hasPrefix("open.pageCreation.") else { return false }
        return bundleErrors.contains(String(path.dropFirst("open.pageCreation.".count)))
    }
}

/// One pending console callback; `cancel()` drops it.
struct CockpitConsoleTimer { let cancel: () -> Void }

@MainActor final class SharedEngineCockpitConsole: EngineRowsConsoleSurface {
    let owner: CockpitConsoleOwner
    let composition: EngineDockMenuComposition
    var showTask: Task<Void,Never>?
    var wantsVisible=false
    private var pageOpened = false
    private var entrance: CockpitEntrance = .fade
    var fallback: EngineRowsConsole?
    private var appliedSettings: SettingsApplication?
    private let isForeground: @MainActor () -> Bool
    private let activate: @MainActor () -> Void
    private let requestNotice: (@MainActor (CockpitUnavailableNotice) -> Void)?
    /// G3-66: how long a failed open may still recover before the notice appears.
    static let defaultNoticeGrace: Duration = .seconds(4)
    private let noticeGrace: Duration
    /// b8-owner-63: how long a slow engine (see `CockpitUnavailableNotice.isSlow`) may take before the notice. Under a
    /// busy Mac the engine's first context or the first read can take tens of seconds; the page stays open meanwhile.
    static let defaultSlowDeadline: Duration = .seconds(60)
    private let slowDeadline: Duration
    /// Counts successful page opens; a notice is dropped when one happened after the failure it was raised for.
    private var openCount = 0
    /// True when the latest thing that happened was a page open, false when it was a failure. A grace period only ends
    /// as a recovery if the page opened and nothing failed after it: a rebuild that opens and then fails, or whose
    /// next page cannot be created, is not a recovery (macrevc-786-1).
    private var lastEventWasOpen = false
    /// The notice grace period of a failed open (G3-66); while it runs, the open may still recover.
    private var noticeTimer: CockpitConsoleTimer?
    /// The engine reported the cockpit feature failed: the close the coordinator makes next is that failure's, and its
    /// notice outlives it. Any other close of a presented cockpit is the user's and retires the notice (audit A-5).
    private var failureClosesPage = false
    /// A dead page is being rebuilt: the coordinator's close that follows keeps the presentation.
    private var rebuilding = false
    /// Recovery contract: rebuilds of dead pages, two per rolling 10 minutes, then a 60 s cooldown and a probe. Kept
    /// across clicks; only sustained verified health resets it.
    private(set) var budget = CockpitRebuildBudget()
    /// The rebuild (or cooldown probe) waiting to run.
    private var rebuildTimer: CockpitConsoleTimer?
    /// A repair notice (damaged bundle, other page contract) ended this click: later failures of it rebuild nothing.
    private var repairNoticed = false
    /// G3-95: the path that started the current grace period (named in the notice's log line) and whether the one
    /// silent retry of a non-page failure has been spent.
    private var noticePath = ""
    private var retriedOpen = false
    /// The quiet retry waiting to run, and the click it belongs to. A retry never outlives its click (hide, close, a new
    /// click), so a reopen cannot be retried by the attempt before it.
    private var retryTimer: CockpitConsoleTimer?
    private var attempt = 0
    static let openRetryDelay: Duration = .milliseconds(700)
    /// Every console timer runs on this injected scheduler and every recovery time on this monotonic clock, so the
    /// tests drive them without sleeping.
    private let now: @MainActor () -> UInt64
    private let schedule: CockpitArm
    init(owner:CockpitConsoleOwner,composition:EngineDockMenuComposition,
         isForeground: @escaping @MainActor () -> Bool = { NSApp.isActive },
         activate: @escaping @MainActor () -> Void = { if !NSApp.isActive { NSApplication.shared.activate(ignoringOtherApps: true) } },
         requestNotice: (@MainActor (CockpitUnavailableNotice) -> Void)? = nil,
         noticeGrace: Duration = SharedEngineCockpitConsole.defaultNoticeGrace,
         slowDeadline: Duration = SharedEngineCockpitConsole.defaultSlowDeadline,
         now: @escaping @MainActor () -> UInt64 = { CockpitMonotonicClock.nowMs() },
         schedule: @escaping CockpitArm = { CockpitScheduling.task($0, $1) }) {
        self.owner=owner;self.composition=composition;self.noticeGrace=noticeGrace;self.slowDeadline=max(slowDeadline,noticeGrace)
        self.isForeground=isForeground;self.activate=activate;self.requestNotice=requestNotice
        self.now=now;self.schedule=schedule
        owner.coordinator?.onUnavailable = { [weak self] reason in self?.unavailable(path:reason.path) }
        owner.pageFailure = { [weak self] failure in self?.pageFailed(failure) }
        let onOpened = owner.coordinator?.onOpened
        owner.coordinator?.onOpened = { [weak self] in
            self?.pageOpened = true
            self?.openCount += 1
            self?.lastEventWasOpen = true
            // A successful open after a failure is the recovery: the grace period and the rebuild state end here, so a
            // later user close (page button, outside click) is an ordinary close, not another failure to rebuild from.
            self?.cancelRecoveryTimers(); self?.rebuilding=false
            self?.noticePath="" // the episode is over: a later failure names its own cause
            onOpened?()
        }
        // Audit A-5 / recovery step 4: verified data on the presented page (a rendered receipt, not a reply merely
        // handed to it) is the recovery: a query that failed and then rendered must not announce an unavailable cockpit.
        // It also starts sustained health for the rebuild budget (macrevb-981-2).
        let onRenderVerified = owner.coordinator?.onRenderVerified
        owner.coordinator?.onRenderVerified = { [weak self] in
            if let self, self.pageOpened {
                self.budget.rendered(at: self.now())
                if self.noticeTimer != nil, !self.rebuilding {
                    self.lastEventWasOpen = true
                    self.noticeTimer?.cancel(); self.noticeTimer=nil; self.retryTimer?.cancel(); self.retryTimer=nil; self.noticePath=""
                }
            }
            onRenderVerified?()
        }
        // D88: a detach, a put back or the settled open refreshes the icon highlight and the hints.
        owner.coordinator?.onShellChanged = { [weak self] in self?.onShowingChanged?() }
        owner.coordinator?.onClosed = { [weak self] in
            guard let self else { return }
            self.owner.deckTape?(nil)
            // #981 sampling P2: the closed page's health ends with it; the next page earns its own.
            self.budget.pageRetired(at: self.now())
            if self.rebuilding, self.wantsVisible {
                // A dead page: keep the presentation; the scheduled rebuild builds the page again.
                self.pageOpened=false
                return
            }
            // Audit A-5: a user close (the page's close key, an outside click) retires a notice still in its grace
            // period; the close that follows an engine feature failure keeps it.
            if self.failureClosesPage { self.failureClosesPage = false }
            else { self.cancelRecoveryTimers(); self.rebuilding=false }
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
        case .openHistory:unavailable(path:"intent.openHistory",history:true)
        case .openField:openField()
        case .openFieldAt(let name):openField(focusName:name)
        case .openWebsite(let link):owner.openWebsite(link.url)
        case .retryReadings:owner.retryReadings?()
        case .refreshMember(let key):owner.refreshMember?(key)
        case .deckConsent(let tool, let sources):
            owner.deckConsent?(tool, sources)
        case .deckDetent:
            if !owner.appearance.reduceMotion && owner.teFeel.haptics {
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
        case .detach,.putBack,.shutterToggle,.scopeSelect,.rangeSelect,.cautionAck,.pinnedModels,.pluginsRunning,.pluginsEdit,.pluginClose,.newsLook,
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
        owner.appearance=owner.cockpitAppearance(value)
        owner.coordinator?.updateAppearance(owner.appearance)
    }
    var isDetached: Bool { owner.shell.detached }
    var isInFront: Bool { owner.coordinator?.isInFront ?? true }
    var isVisibleToUser: Bool { wantsVisible && owner.coordinator?.isVisibleToUser == true }
    var deckFrame: CGRect? { wantsVisible ? owner.coordinator?.cockpitFrame : nil }
    func flashEdge() { if wantsVisible { owner.coordinator?.flashEdge() } }
    func setAttached(_ attached: Bool) { owner.coordinator?.setAttached(attached) }
    func centerCockpit(onDisplay displayFrame: CGRect?) { owner.coordinator?.centerCockpit(onDisplay: displayFrame) }
    func bringCockpitBack() { owner.coordinator?.bringCockpitBack() }
    func ownsWindow(_ window: NSWindow?) -> Bool { CockpitWindowController.owns(window) }
    var attachmentHintAnchor: CockpitAttachmentHintAnchor? { wantsVisible ? owner.coordinator?.attachmentHintAnchor : nil }
    var tourAnchorFrames: [String: CGRect] { wantsVisible ? owner.coordinator?.tourAnchorFrames ?? [:] : [:] }
    func refreshTourAnchors() { if wantsVisible { owner.coordinator?.refreshTourAnchors() } }
    func show() { show(fromStatusItem: false) }
    func show(fromStatusItem: Bool) {
        // CKP-SHELL-33 (D186): an attached status-item or ignition open starts with the launch rack.
        entrance = fromStatusItem && !owner.shell.detached ? .fromIcon : .fade
        wantsVisible=true
        attempt += 1
        // A new click starts its own grace period and opens at once. Recovery contract: it does not reset the rebuild
        // budget; only sustained verified health does.
        cancelRecoveryTimers(); rebuilding=false; retriedOpen=false; repairNoticed=false; noticePath=""; failureClosesPage=false
        DiagnosticsLog.shared.info("cockpit", "open requested source=\(fromStatusItem ? "status-item" : "other") pending=\(showTask != nil)")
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
            owner.shell.nextEntrance = entrance
            owner.coordinator?.open()
            owner.shell.nextEntrance = .fade
            showTask = nil
        }
    }
    var isShowing: Bool { wantsVisible }
    var onShowingChanged: (() -> Void)?
    /// The page closes through its normal transition; an open still waiting for its page is just cancelled.
    func requestClose() {
        DiagnosticsLog.shared.info("cockpit", "close requested pageOpened=\(pageOpened)")
        cancelRecoveryTimers(); rebuilding=false
        if pageOpened { owner.coordinator?.requestClose() } else { hide() }
    }
    func render() { fallback?.render() } // typed event delivery itself owns WK display.
    func hide() {
        if wantsVisible || pageOpened { DiagnosticsLog.shared.info("cockpit", "closed pageOpened=\(pageOpened) rebuilding=\(rebuilding)") }
        wantsVisible = false
        owner.deckTape?(nil)
        cancelRecoveryTimers(); rebuilding=false
        onShowingChanged?()
        showTask?.cancel()
        showTask = nil
        fieldPanel?.close()
        owner.coordinator?.close()
        pageOpened = false
        fallback?.hide()
    }
    private func cancelRecoveryTimers() {
        noticeTimer?.cancel(); noticeTimer=nil; retryTimer?.cancel(); retryTimer=nil; rebuildTimer?.cancel(); rebuildTimer=nil
    }
    /// Recovery contract: a page that ended. Only a dead page is rebuilt, within the budget; a privacy disposal builds a
    /// fresh page at once and says nothing; a damaged bundle or another page contract asks for repair. The generic
    /// notice is only for a dead page whose budget is spent, which has nothing left to show.
    private func pageFailed(_ failure: CockpitWindowFailure) {
        let path="page."+failure.rawValue,recovery=failure.recovery
        let initiatedInForeground=isForeground()
        lastEventWasOpen = false
        CockpitFailureLog.record("unavailable path=\(path) wantsVisible=\(wantsVisible) foreground=\(initiatedInForeground) pageOpened=\(pageOpened) "
            + "sinceLaunchMs=\(CockpitFailureLog.msSinceLaunch) engine=[\(owner.coordinator?.diagnosticState ?? "no-coordinator")] "
            + "recovery=\(recovery.rawValue) attempts=\(budget.attempts.count)")
        guard wantsVisible, !repairNoticed else { return }
        switch recovery {
        case .repair:
            // A rebuild cannot mend the bundle: say so now, and admit the bundle afresh at the next open.
            cancelRecoveryTimers(); rebuilding=false; repairNoticed=true
            noticePath=path
            owner.verifiedBundle=nil
            presentNotice(history:false,initiatedInForeground:initiatedInForeground)
        case .privacy:
            CockpitFailureLog.record("page-rebuild privacy delayMs=0 after=\(path)")
            scheduleRebuild(afterMs:0,path:path)
        case .rebuild:
            switch budget.pageFailed(at:now()) {
            case .rebuild(let delay,let number):
                CockpitFailureLog.record("page-rebuild attempt=\(number) delayMs=\(delay) after=\(path)")
                DiagnosticsLog.shared.notice("cockpit", "rebuild n=\(number) delayMs=\(delay) cause=\(path)")
                scheduleRebuild(afterMs:delay,path:path)
            case .cooldown(let probe):
                // The budget is spent and the dead page left nothing on screen: the one case for the generic notice.
                // The cooldown probe still runs while the cockpit is wanted (Cancel in the notice retires it).
                noticeTimer?.cancel(); noticeTimer=nil; retryTimer?.cancel(); retryTimer=nil
                if !CockpitUnavailableNotice.isBundleProblem(path:noticePath) { noticePath=path }
                CockpitFailureLog.record("page-rebuild cooldown probeAfterMs=\(probe) after=\(path)")
                scheduleRebuild(afterMs:probe,path:path)
                presentNotice(history:false,initiatedInForeground:initiatedInForeground)
            }
        }
    }
    private func scheduleRebuild(afterMs delay:UInt64,path:String) {
        rebuilding=true
        rebuildTimer?.cancel()
        let scheduledFor=attempt
        rebuildTimer=CockpitConsoleTimer(cancel:schedule(delay) { [weak self] in
            guard let self,self.attempt == scheduledFor else { return }
            self.rebuildTimer=nil
            guard self.wantsVisible,self.rebuilding,!self.pageOpened else { return }
            self.rebuilding=false // the dead page has closed by now; what the new open reports is its own
            CockpitFailureLog.record("page-rebuild open after=\(path)")
            self.owner.coordinator?.open()
        })
    }
    /// G3-66: a failed open (no page could be shown yet) is only worth a notice when it lasts. The log line is written for
    /// every failure, with the path, the time since launch and the engine's state. An open that finds no engine context
    /// yet is completed by the first context (the coordinator keeps it pending). A later successful open drops the
    /// notice; a failure that outlasts the grace period is announced. Page failures go through `pageFailed`.
    private func unavailable(path:String,history:Bool=false) {
        // The open already being waited on reports again (a late open step): that says nothing new and must not
        // undo a recovery already seen. Decided before any state changes, so it cannot race the open event.
        // The coordinator closes the page right after a feature failure; that close is the failure's, not the user's.
        if wantsVisible, path == CockpitUnavailableReason.featureFailure.path { failureClosesPage = true }
        if noticeTimer != nil, !history {
            // macrevc-887-2: a failure that follows a pending open (open.noDelivery, then the bundle error when the first
            // context delivers it) is the more meaningful cause. It is named in the log and in the notice, without
            // restarting the grace period. A bundle problem is never replaced by a milder cause.
            // b8-owner-63: a slow cause (an engine still starting, a read that timed out) never replaces a real one; a real
            // failure that follows a slow one replaces it and gets the short grace, not what is left of the long deadline.
            let milder = CockpitUnavailableNotice.isSlow(path: path) && !CockpitUnavailableNotice.isSlow(path: noticePath)
            if wantsVisible, path != noticePath, !CockpitUnavailableNotice.isBundleProblem(path: noticePath), !milder {
                CockpitFailureLog.record("unavailable path=\(path) wantsVisible=\(wantsVisible) foreground=\(isForeground()) pageOpened=\(pageOpened) "
                    + "sinceLaunchMs=\(CockpitFailureLog.msSinceLaunch) engine=[\(owner.coordinator?.diagnosticState ?? "no-coordinator")] attempts=\(budget.attempts.count) during-grace=true")
                let escalates = CockpitUnavailableNotice.isSlow(path: noticePath) && !CockpitUnavailableNotice.isSlow(path: path)
                noticePath = path
                if escalates { armNotice(grace: noticeGrace, initiatedInForeground: isForeground()) }
            }
            // G3-95: a pending open that started this grace period spent no retry; a retryable failure that follows it
            // (a context the bridge could not use, a page that could not be made) gets the one quiet retry.
            scheduleOpenRetry(path:path)
            return
        }
        lastEventWasOpen = false
        let initiatedInForeground=isForeground()
        // A failure in the background or after a close shows nothing, so the log is all there is.
        CockpitFailureLog.record("unavailable path=\(path) wantsVisible=\(wantsVisible) foreground=\(initiatedInForeground) pageOpened=\(pageOpened) "
            + "sinceLaunchMs=\(CockpitFailureLog.msSinceLaunch) engine=[\(owner.coordinator?.diagnosticState ?? "no-coordinator")] attempts=\(budget.attempts.count)")
        guard wantsVisible else { return }
        if !history, !CockpitUnavailableNotice.isBundleProblem(path:noticePath) { noticePath=path } // a bundle cause is never replaced by a milder one; the cause that starts the grace period; a later non-page cause replaces it above
        if history { presentNotice(history:true,initiatedInForeground:initiatedInForeground); return }
        scheduleOpenRetry(path:path)
        // b8-owner-63: a slow engine gets the long deadline; the page stays open, says it is busy, and the read is retried.
        armNotice(grace: CockpitUnavailableNotice.isSlow(path: path) ? slowDeadline : noticeGrace, initiatedInForeground: initiatedInForeground)
    }
    /// The notice grace timer of the current failure episode; a later arm replaces it.
    private func armNotice(grace: Duration, initiatedInForeground: Bool) {
        noticeTimer?.cancel()
        let epoch=openCount
        noticeTimer=CockpitConsoleTimer(cancel:schedule(CockpitScheduling.milliseconds(grace)) { [weak self] in
            guard let self else { return }
            self.noticeTimer=nil; self.retryTimer?.cancel(); self.retryTimer=nil
            guard !(self.openCount != epoch && self.lastEventWasOpen) else { return } // a page opened and nothing failed after it: recovered
            self.presentNotice(history:false,initiatedInForeground:initiatedInForeground)
        })
    }
    /// G3-95: a failed open that nothing else retries (no client yet, a context the bridge could not use, a page that
    /// could not be made) gets one more open after a short wait, inside the grace period. A bundle problem will not
    /// change in 700 ms, and a no-context open is already completed by the first context.
    private func scheduleOpenRetry(path:String) {
        guard !retriedOpen,path.hasPrefix("open.") || path.hasPrefix("adopt."),path != CockpitUnavailableReason.noDelivery.path,
              !CockpitUnavailableNotice.isBundleProblem(path:path) else { return }
        retriedOpen=true
        let scheduledFor=attempt
        retryTimer=CockpitConsoleTimer(cancel:schedule(CockpitScheduling.milliseconds(Self.openRetryDelay)) { [weak self] in
            guard let self,self.attempt == scheduledFor,self.wantsVisible,self.noticeTimer != nil,!self.pageOpened else { return }
            self.retryTimer=nil
            CockpitFailureLog.record("open-retry after=\(path)")
            self.owner.coordinator?.open()
        })
    }
    private func presentNotice(history:Bool,initiatedInForeground:Bool) {
        let bundleProblem=CockpitUnavailableNotice.isBundleProblem(path:noticePath)
        let slow = !history && CockpitUnavailableNotice.isSlow(path:noticePath)
        CockpitFailureLog.record("notice-shown cause=\(history ? "history" : noticePath.isEmpty ? "unknown" : noticePath) bundleProblem=\(bundleProblem) foreground=\(initiatedInForeground) attempts=\(budget.attempts.count) retriedOpen=\(retriedOpen) slow=\(slow)")
        let notice=CockpitUnavailableNotice(history:history,bundleProblem:bundleProblem,slow:slow)
        // An injected notice sink (tests, verification) gets it at once, so its order against the recovery timers is exact.
        if let requestNotice { if initiatedInForeground { requestNotice(notice) }; return }
        Task { @MainActor [weak self] in
            guard let self,initiatedInForeground else { return }
            let english=await owner.settingsStore.snapshot().preferences.language == .english
            let alert = NSAlert()
            alert.icon = NSApplication.shared.applicationIconImage
            if !history {
                alert.messageText = english ? "The Full Panel can’t open right now" : "完整面板暂时打不开"
                alert.informativeText = notice.fullPanelMessage(english: english)
                alert.addButton(withTitle: english ? "OK" : "好")
                if let feedback = owner.feedback {
                    alert.addButton(withTitle: FeedbackCopy.menuItem.value(english ? .english : .chinese))
                    if alert.runModal() == .alertSecondButtonReturn { feedback() }
                } else {
                    alert.runModal()
                }
                return
            }
            alert.messageText = english ? "History unavailable" : "历史暂不可用"
            alert.informativeText = english
                ? "History is unavailable in this candidate. Open Settings to check connected tools."
                : "当前候选版尚无历史窗口，请打开设置查看已连接工具。"
            for action in notice.actions {
                switch action {
                case .settings:alert.addButton(withTitle:english ? "Open Settings" : "打开设置")
                case .dockReadings:alert.addButton(withTitle:english ? "Readings" : "读数")
                case .cancel:alert.addButton(withTitle:english ? "Cancel" : "取消")
                }
            }
            switch alert.runModal() {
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
