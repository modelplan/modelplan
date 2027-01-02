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
    private weak var owner: CockpitConsoleOwner?
    init(store: EngineStore, cockpit: EngineCockpitCoordinator, owner: CockpitConsoleOwner? = nil) {
        self.store = store
        self.cockpit = cockpit
        self.owner = owner
        cockpit.deliveryTrace = store.deliveryTrace
    }
    func consume(_ event: EngineClientEvent) async {
        await store.consume(event)
        // The store has finished applying the first accepted rows to the Dock, including an empty snapshot.
        if store.snapshot.rows != nil {
            owner?.rowsApplied()
            owner = nil
        }
        // A readers-off query may be refused before it supplies a display. Use the accepted rows summary.
        cockpit.readersOff = store.snapshot.rows?.projection.rowsSummary.state == .readersOff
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
                }, makeReaderKeyAgent: { isCurrent in readerKeyVault?.agent(isCurrent: isCurrent) },
                   consumer: CockpitStoreFanout(store: store, cockpit: coordinator, owner: owner))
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
        owner.coordinator?.onHistoryBindings = { [weak application] bindings in
            application?.updateHistoryDiagnostics(bindings)
        }
        application.settingsHost.onDiagnosticsShown = { [weak owner] in owner?.coordinator?.refreshHistoryDiagnostics() }
        owner.coordinator?.rangeState = application.cockpitRange
        application.selectTEDeckScope = { [weak owner] scope in
            switch scope {
            case .all: owner?.coordinator?.selectScope("all")
            case .allFromGlance(let offset): owner?.coordinator?.selectScope("all", glanceOffset: offset)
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
            application.deckLanding = { [weak owner] point, glance in
                guard let owner else { return nil }
                return owner.shell.landing(at: point, glance: glance, size: owner.appearance.size, anchor: owner.anchor?())
            }
            application.setDeckArrival = { [weak owner] in owner?.shell.nextArrival = $0 }
            application.mountNativeGlance(reviewConsent: { [weak application, weak coordinator] tool in
                if let console = application?.console as? SharedEngineCockpitConsole {
                    console.reviewGlanceConsent(tool)
                } else {
                    coordinator?.requestConsentReview(tool)
                }
            },
                                          addSubscription: { [weak application] in application?.openEmptyGlanceTarget() },
                                          deckPlace: { [weak owner] frame in
                guard let owner else { return nil }
                return owner.currentPage?.deckPlace(fromGlance: frame)
                    ?? owner.shell.deckPlace(fromGlance: frame, size: owner.appearance.size, anchor: owner.anchor?())
            })
            // Sol G1 (D695): a Deck that finishes opening late closes a Glance on its display.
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
        application.composition.teSurfaces.onPreviewFailure = { [weak owner] at in
            owner?.deckTape?(nil)
            owner?.currentPage?.endFailedPreview(at: at)
        }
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
                let dock = application.composition.dock
                owner.hasVisibleWidgetRows = { [weak dock] in
                    guard let dock else { return false }
                    return dock.isWidgetShown && dock.interactionView.hasTEWidgetRows
                }
                for view in [dock.dockView] + dock.alternateViews {
                    view.onFirstTERowsDrawn = { [weak owner, weak dock, weak view] in
                        guard let view, view.window != nil, view === dock?.interactionView else { return }
                        owner?.widgetRowsDrawn()
                    }
                }
                application.releaseCockpitPrewarm = { [weak owner] in owner?.releasePrewarm() }
                owner.startPrewarm(applied: { [weak application] in application?.composition.latestSettings })
            }
        }
        application.firstRunConsentGate = .engine(executable: configuration.executableURL, environment: configuration.allowedEnvironment)
        if owner.usesTE && makeSettingsSurface == nil {
            application.settingsHost.onDeckLightChange = { [weak owner] in
                guard let owner else { return }
                owner.coordinator?.updateAppearance(owner.appearance)
            }
            application.settingsHost.makeFirstRunWindow = { [weak owner] in
                guard let owner else { return nil }
                owner.prepare()
                await owner.awaitPreparedBundle()
                guard let bundle = owner.verifiedBundle, bundle.edition == "official",
                      let url = TEWindowLayoutResource.url, let data = try? Data(contentsOf: url),
                      let surface = (try? TELayout.decode(data))?.surfaces.first(where: { $0.id == "subscriptions" }) else {
                    return nil
                }
                return TEAuxiliaryPanel(bundle: bundle, surface: surface)
            }
        }
        owner.checkTEUpdates = { [weak application] in application?.checkForUpdates() }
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
        owner.rememberModels3D = { [weak application] in
            Task { @MainActor in
                guard let editor = application?.settingsHost.application.editor else { return }
                while editor.isSaving {
                    do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
                }
                guard editor.snapshot?.preferences.te.models3DSeen != true else { return }
                _ = try? await editor.commit(TESurfaceEdit.models3DSeen)
            }
        }
        owner.retryReadings = { [weak application] in application?.refreshRows() }
        owner.feedback = { [weak application, weak owner] in application?.openFeedback(from: owner?.currentPage?.window) }
        owner.isQuitting = { [weak application] in application?.terminating == true }
        owner.refreshMember = { [weak application] key in application?.refreshFromCockpit(key) }
        owner.canOpenGlance = { [weak application] in application?.canOpenGlanceFromDeck == true }
        owner.openGlance = { [weak application] in application?.openGlanceFromDeck() }
        // Only an entry with a resource surface opts in. The packaged entry has neither a ring nor a column.
        installCockpitPlugins(application: application, owner: owner, settingsStore: settingsStore,
                              installsResources: installsResourcePlugin, resourceReader: resourceReader)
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
            application.settingsHost.attachCockpitPlugins(bridge)
            application.cockpitPluginModel = bridge.model
            if installsResources {
                let reader: ResourceReader = resourceReader?() ?? SystemResourceReader()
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
                application.resourcePlugin = host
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

    func publishTEUpdateReminder() {
        let alert = teUpdateAlert?()
        currentPage?.bridge.teUpdateAlert = alert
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
    /// The app began to quit: an answer given after that opens nothing.
    var isQuitting: () -> Bool = { false }
    var deckTape: ((Date?) -> Void)?
    /// Right-click menu hooks, set by the factory beside `settings`.
    var canOpenGlance: () -> Bool = { false }
    var openGlance: (() -> Void)?
    weak var currentPage: CockpitWindowController?
    /// Spec item 2: the app's single system-signal source, read when a page is made (nil keeps the page's own).
    var systemSignals: (() -> CockpitSystemSignalSource?)?
    /// Spec item 4: the app's one Dock/Cmd-Tab presence, shared with Settings.
    weak var presence: PulseDockPresence?
    /// The presence tracks windows weakly; the owner keeps the current page's adapter alive.
    private var presenceWindow: DetachedCockpitPresence?
    func makeContextMenu(page: CockpitWindowController?) -> NSMenu? {
        guard let page else { return nil }
        let component = DockSliverMenu(labels: [:], handlers: [:])
        let menu = component.menu
        component.retainWithMenu()
        let surface = SurfaceMenu.deck(moved: page.isAwayFromMark)
        var actions: [SurfaceMenu.Key: () -> Void] = [
            .putBack: { [weak page] in page?.resetPosition() },
            .close: { [weak page] in page?.requestClose() },
            .settings: { [weak self, weak page] in
                if page?.deckInputOwned == false { self?.settings?() }
            },
            .help: { [weak page] in page?.showHelpMap() }
        ]
        if canOpenGlance() {
            actions[.openGlance] = { [weak self, weak page] in
                if page?.deckInputOwned == false { self?.openGlance?() }
            }
        }
        component.replace(with: surface.items(language: appearance.locale == .en ? .english : .chinese, actions: actions))
        return menu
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
    var rememberModels3D: (() -> Void)?
    private weak var modelsLampView: TEShellView?
    private(set) var teFeel = TESurfacePreferences() {
        didSet {
            if oldValue.models3DSeen != teFeel.models3DSeen {
                modelsLampView?.models3DSeen = teFeel.models3DSeen == true
            }
        }
    }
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
        let skin: CockpitAppearance.Skin? = hasDeck ? .teSystem : nil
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
    var hasVisibleWidgetRows: () -> Bool = { false }
    private var firstRowsApplied = false
    private var firstRowsDrawn = false
    private(set) var bundleReadyForPrewarm = false
    private var prewarmDeadline: Task<Void, Never>?

    func rowsApplied() {
        firstRowsApplied = true
        enablePrewarmIfReady()
    }

    func widgetRowsDrawn() {
        firstRowsDrawn = true
        enablePrewarmIfReady()
    }

    private func enablePrewarmIfReady(deadlineReached: Bool = false) {
        guard bundleReadyForPrewarm else { return }
        guard !usesTE || firstRowsDrawn || deadlineReached || (firstRowsApplied && !hasVisibleWidgetRows()) else { return }
        prewarmDeadline?.cancel()
        prewarmDeadline = nil
        coordinator?.prewarmEnabled = true
    }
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
            guard let self else { return }
            bundleReadyForPrewarm = true
            currentPage?.keepClearedPageAfterClose = true
            enablePrewarmIfReady()
            guard usesTE, coordinator?.prewarmEnabled == false else { return }
            prewarmDeadline = Task { @MainActor [weak self] in
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                self?.enablePrewarmIfReady(deadlineReached: true)
            }
        }
    }
    /// What the page treats as hidden: Settings visibility and, in a TE build, what Hide in Settings › Subscriptions
    /// recorded, which that page already lists as hidden.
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
            size:CockpitSize(snapshot.preferences.cockpitSize),memberOrder:snapshot.preferences.subscriptions.order,hiddenMembers:hiddenEntries(snapshot.preferences),skin:deckSkin(snapshot.preferences),
            teContrast:teFeel.contrast || NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast,
            teKeySounds:teFeel.keySounds,teSelfTest:teStartupWindow,teMotionOff:snapshot.preferences.motion == .off,teTour:usesTE && snapshot.preferences.onboarding.completed && teFeel.tourSeen != true,teCanUpdate:canCheckTEUpdates?() == true,teSteadyLamp:teFeel.runLamp == .steady)
        if let applied { appearance=cockpitAppearance(applied) }
    }
    func applySettingsAppearance(_ value: SettingsApplication) {
        appearance = cockpitAppearance(value)
        // The version and summary are localized by the app. Send them with the new Deck locale.
        publishTEUpdateReminder()
    }
    func cockpitAppearance(_ value: SettingsApplication) -> CockpitAppearance {
        let e=value.effective
        teFeel = value.snapshot.preferences.te
        return .init(theme:appearance.theme,locale:e.language == .english ? .en:.zhCN,profile:.full,
            reduceMotion:e.reduceMotion,reduceTransparency:e.reduceTransparency,redBelow:e.redBelow,yellowBelow:e.yellowBelow,showProjectNames:e.showProjectNames,showUsedPercent:e.showUsedPercent,showAllModels:e.showAllModels,
            size:CockpitSize(e.cockpitSize),memberOrder:value.snapshot.preferences.subscriptions.order,hiddenMembers:hiddenEntries(value.snapshot.preferences),skin:deckSkin(value.snapshot.preferences),
            teContrast:teFeel.contrast || e.increaseContrast,
            teKeySounds:teFeel.keySounds,teSelfTest:teStartupWindow,teMotionOff:value.snapshot.preferences.motion == .off,teTour:usesTE && value.snapshot.preferences.onboarding.completed && teFeel.tourSeen != true,teCanUpdate:canCheckTEUpdates?() == true,teSteadyLamp:teFeel.runLamp == .steady)
    }
    func makePage(context: CockpitEngineContext, executable: URL) throws -> CockpitWindowController {
        guard executable.standardizedFileURL == bundle.appendingPathComponent("Contents/Helpers/modelplan").standardizedFileURL
        else { throw CockpitBridgeError.unavailable }
        guard usesTE else { throw CockpitBridgeError.unavailable }
        let verified=try verifiedBundle ?? Self.admit(bundle:bundle,pins:CommunityCockpitApplicationFactory.manifestPins)
        verifiedBundle=verified
        return makePage(context:context,verified:verified)
    }
    /// #2083 (experimental): the light on the Deck follows its window. Absent means off.
    nonisolated static let deckLightFollowsKey = "experimentalDeckLightFollows"
    /// The shell of a TE page (P2-26): no preference or launch argument chooses it. Where the deck cannot be drawn the
    /// window keeps the web shell, and the log says why, once per reason.
    private func nativeDeck(_ appearance: CockpitAppearance, bundle: VerifiedCockpitBundle) -> NativeDeckMount? {
        do {
            let deck = try makeDeck(appearance, bundle)
            if bundle.edition == "official" { deck.launch.enableFlight() }
            deck.input.hapticsEnabled = { [weak self] in self?.teFeel.haptics == true }
            modelsLampView = deck.metal
            deck.metal.models3DSeen = teFeel.models3DSeen == true
            deck.metal.onFirstModels3D = { [weak self] in self?.rememberModels3D?() }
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
        page.keepClearedPageAfterClose = bundleReadyForPrewarm || coordinator?.prewarmEnabled == true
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
    private var glanceConsent: String?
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
            presentNotice: { [weak self] notice, foreground in self?.presentNotice(notice, initiatedInForeground: foreground) },
            isClosing: { [weak self] in self?.owner.coordinator?.isClosing == true },
            userClosed: { [weak self] in self?.attempt += 1 }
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
            if let self, let tool = self.glanceConsent {
                self.glanceConsent = nil
                self.owner.coordinator?.requestConsentReview(tool)
            }
            self?.recovery.didOpenPage()
            self?.deckWasShown()
            onOpened?()
        }
        let onRenderVerified = owner.coordinator?.onRenderVerified
        owner.coordinator?.onRenderVerified = { [weak self] in
            self?.recovery.didVerifyRender()
            if self?.pageOpened == true { self?.deckWasShown() }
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
            self.pageOpened = false
        }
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
        case .detach,.putBack,.scopeSelect,.rangeSelect,.cautionAck,.unreadAck,.teAcknowledgeUpdate,.pinnedModels,.pluginsRunning,.pluginsEdit,.pluginClose,.newsLook:
            // The page owns shell controls; the coordinator validates and
            // consumes scope selection. An unexpected escape fails closed.
            hide()
        }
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
    func show() { show(fromStatusItem: false) }
    /// A closing page can refuse the disclosure and a reopened page need not become ready again.
    func reviewGlanceConsent(_ tool: String) {
        guard let coordinator = owner.coordinator else { return }
        if coordinator.isClosing || !coordinator.presented {
            glanceConsent = tool
        } else {
            coordinator.requestConsentReview(tool)
        }
    }
    func show(fromStatusItem: Bool) {
        wantsVisible=true
        attempt += 1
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
        glanceConsent = nil
        DiagnosticsLog.shared.info("cockpit", "close requested pageOpened=\(pageOpened)")
        attempt += 1
        recovery.cancelPresentation()
        showTask?.cancel(); showTask = nil; glanceEntry = nil
        if pageOpened { owner.coordinator?.requestClose() } else { hide() }
    }
    func render() { fallback?.render() } // typed event delivery itself owns WK display.
    func hide() {
        glanceConsent = nil
        if wantsVisible || pageOpened { DiagnosticsLog.shared.info("cockpit", "closed pageOpened=\(pageOpened) rebuilding=\(recovery.rebuilding)") }
        wantsVisible = false; glanceEntry = nil
        attempt += 1
        owner.deckTape?(nil)
        recovery.cancelPresentation()
        onShowingChanged?()
        showTask?.cancel()
        showTask = nil
        owner.coordinator?.close()
        pageOpened = false
        fallback?.hide()
    }
    /// A notice with the moment it was raised in. It is dropped only when the Deck was closed or opened anew after that
    /// (the user, sleep, lock, quitting), or, for one about the Deck, when a page opened or was drawn after that. Not by
    /// `wantsVisible`: the close that a failure makes clears that too, and its notice is still to come.
    private struct RaisedNotice: Equatable {
        let notice: CockpitUnavailableNotice
        let attempt: Int
        let page: Int
    }
    private var attempt = 0, pagesShown = 0
    /// One notice at a time: the recovery timers go on while it is open. The same one again says nothing new; another
    /// one, such as a bundle that needs repair, follows the answer.
    private var openNotice: RaisedNotice?
    private var nextNotice: RaisedNotice?
    private var openAlert: NSAlert?
    /// A page opened or was drawn: a notice that says the Deck can't open is no longer true, on screen or still to come.
    /// The History notice is about something else and stays.
    private func deckWasShown() {
        pagesShown += 1
        if nextNotice?.notice.history == false { nextNotice = nil }
        if openNotice?.notice.history == false, let openAlert { AppDialog.withdraw(openAlert) }
    }
    private func presentNotice(_ notice: CockpitUnavailableNotice, initiatedInForeground: Bool) {
        guard initiatedInForeground else { return }
        // An injected notice sink (tests, verification) gets it at once, so its order against the recovery timers is exact.
        if let requestNotice { requestNotice(notice); return }
        present(RaisedNotice(notice: notice, attempt: attempt, page: notice.history ? 0 : pagesShown))
    }
    private func stillTrue(_ raised: RaisedNotice) -> Bool {
        !owner.isQuitting() && raised.attempt == attempt && (raised.notice.history || raised.page == pagesShown)
    }
    private func present(_ raised: RaisedNotice) {
        if let openNotice { if raised != openNotice { nextNotice = raised }; return }
        openNotice = raised
        Task { @MainActor [weak self] in
            guard let self else { return }
            await ask(raised)
            openNotice = nil
            if let next = nextNotice { nextNotice = nil; present(next) }
        }
    }
    private func ask(_ raised: RaisedNotice) async {
        let notice = raised.notice
        let english=await owner.settingsStore.snapshot().preferences.language == .english
        let alert = NSAlert()
        alert.icon = NSApplication.shared.applicationIconImage
        if notice.history {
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
        } else {
            alert.messageText = english ? "The Deck can’t open right now" : "完整面板暂时打不开"
            alert.informativeText = notice.fullPanelMessage(english: english)
            alert.addButton(withTitle: english ? "OK" : "好")
            if owner.feedback != nil { alert.addButton(withTitle: FeedbackCopy.menuItem.value(english ? .english : .chinese)) }
        }
        openAlert = alert
        let answer = await AppDialog.response(to: alert, for: nil, ifStill: { [weak self] in self?.stillTrue(raised) == true })
        openAlert = nil
        // The app began to quit while the question was open: no answer opens anything now.
        guard !owner.isQuitting() else { return }
        switch (notice.history, answer) {
        case (false, .alertSecondButtonReturn): owner.feedback?()
        case (true, .alertFirstButtonReturn): owner.settings?()
        case (true, .alertSecondButtonReturn):
            if fallback == nil { fallback=EngineRowsConsole(composition:composition) };fallback?.show()
        // Cancel also cancels the open still waiting for the engine context, so the cockpit cannot appear uninvited later.
        case (true, .alertThirdButtonReturn): hide()
        default: break // OK, or a notice that was dropped or withdrawn: nobody pressed Cancel, so the Deck stays as it is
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
