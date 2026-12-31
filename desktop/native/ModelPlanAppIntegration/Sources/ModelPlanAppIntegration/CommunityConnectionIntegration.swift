// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCore
import ModelPlanSettings
import ModelPlanCommunityHost

/// The first-run window becomes key after the host has applied its Dock presence and activated the app.
@MainActor protocol FirstRunFrontRaising: AnyObject { func raiseToFront() }
/// A surface that says when the user closed it.
@MainActor protocol FirstRunClosing: AnyObject { var onClosed: (@MainActor () -> Void)? { get set } }
/// A surface that can open on one tool's own consent.
@MainActor protocol FirstRunFocusing: AnyObject { var focus: String? { get set } }

/// #2976: the one-page first run in its native window. A build without that page opens Settings › Subscriptions, where
/// each tool has its own confirmed switch.
@MainActor final class FirstRunWindowSurface: SettingsWindowSurface, FirstRunFrontRaising, FirstRunClosing, FirstRunFocusing {
    private weak var host: SettingsWindowHost?
    var onClosed: (@MainActor () -> Void)? { didSet { host?.onFirstRunClosed = onClosed } }
    var focus: String?
    init(host: SettingsWindowHost) { self.host = host }
    func prepare() async { await host?.prepareFirstRun() }
    func show(paneID: String?) {
        guard let host, !host.showFirstRun(focus: focus) else { return }
        let focus = focus
        // Nothing of the page is on screen: the flow must not count Settings as an open first run.
        Task { await host.present(paneID: "subscriptions", origin: .userInitiated, teSubscriptionsAllowed: false, subscriptionFocus: focus) }
        onClosed?()
    }
    func hide() { host?.closeFirstRun() }
    func raiseToFront() { host?.firstRunWindow?.makeKeyAndOrderFront(nil) }
}
/// The per-tool Settings pane, for a composition that names no first-run surface.
@MainActor private final class SettingsPaneSurface: SettingsWindowSurface {
    private let showSettings: @MainActor (String?) async -> Void
    init(_ showSettings: @escaping @MainActor (String?) async -> Void) { self.showSettings = showSettings }
    func prepare() async {}
    func show(paneID: String?) { Task { await showSettings("subscriptions") } }
    func hide() {}
}

/// App composition retains this module over its existing editor. Construction has no backend/UI effects.
@MainActor public final class CommunityConnectionFlow {
    public let application: SettingsApplicationCoordinator
    private let canPresent: @MainActor () -> Bool
    private let showSettings: @MainActor (String?) async -> Void
    private let activate: @MainActor () -> Void
    private let makeFirstRun: @MainActor (SettingsEditor) -> any SettingsWindowSurface
    private var surface: (any SettingsWindowSurface)?
    private var generation: UInt64 = 0
    /// The user's own open of the page that is on its way. A suspend, a newer request or the user closing the page ends
    /// it by changing `generation`.
    private var opening: UInt64?
    private var navigation: UUID?
    private var disposed = false
    /// FR-9-09: the launch's first presentation comes to the front. Later restores follow a wake
    /// or an engine restart and must not take focus from another app.
    private var presentedThisLaunch = false
    /// The page is up now.
    public private(set) var isPresentingSetup = false
    /// An interrupted page still awaits the user's close after it returns.
    var awaitingSetupClose: Bool { (isPresentingSetup || interrupted) && surface is FirstRunClosing }
    /// Sleep or a lock took an open page away; the user did not close it, so it comes back.
    private(set) var interrupted = false
    /// Called when the user closes the page.
    public var onSetupClosed: (@MainActor () -> Void)?
    /// #2976: awaited before the page is shown and before it counts as shown. False keeps it away.
    var admit: @MainActor () async -> Bool = { true }

    public init(application: SettingsApplicationCoordinator, backend: (any SettingsConnectionAllowing)? = nil,
                canPresent: @escaping @MainActor () -> Bool,
                showSettings: @escaping @MainActor (String?) async -> Void,
                activate: @escaping @MainActor () -> Void = {},
                makeFirstRun: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)? = nil) throws {
        self.application = application; self.canPresent = canPresent; self.showSettings = showSettings
        self.activate = activate
        self.makeFirstRun = makeFirstRun ?? { _ in SettingsPaneSurface(showSettings) }
        let editor = application.editor
        navigation = editor.bindFirstRunPresentation({ [weak self] in Task { await self?.openFirstRun() } },
            about: { [weak self] in Task { await self?.perform(.about) } })
        guard let navigation else { throw SettingsConnectionFailure.unavailable }
        if let backend, !editor.connections.bind(service: backend) {
            editor.unbindFirstRunPresentation(navigation); self.navigation = nil
            throw SettingsConnectionFailure.unavailable
        }
        var context = editor.context; context.capabilities.firstRunPreviewAvailable = true
        application.update(context: context)
    }
    deinit {
        let editor = application.editor, navigation = navigation
        Task { @MainActor in
            if let navigation { editor.unbindFirstRunPresentation(navigation) }
        }
    }
    /// Read-only facts and safe bundled About input come from the same existing runtime.
    public func apply(_ facts: CommunityConnectionFacts) {
        guard !disposed else { return }
        application.editor.connections.receive(facts.connections)
        guard !disposed, application.editor.connections.snapshot == facts.connections else { return }
        application.update(context: facts.updating(application.editor.context))
    }
    // Canonical consent observers update the connection controller, not subscription membership.
    // The retained Dock catalogue callback owns that context; full runtime facts use apply(...) explicitly.
    /// Brings the page back when sleep or a lock took it away, and shows it when this profile never had it. A page that
    /// the user closed stays closed.
    public func restoreFirstRunIfNeeded() async {
        // The engine became ready while the user's press opens the page: that press wins, or it would be lost.
        if isPresentingSetup || opening == generation { await application.editor.connections.refresh(); return }
        generation &+= 1; let token = generation
        guard !disposed, !Task.isCancelled else { return }
        await application.reload()
        guard !disposed, generation == token, !Task.isCancelled else { return }
        // Restore canonical admission even when onboarding is complete or no window may be shown.
        await application.editor.connections.refresh()
        guard !disposed, generation == token, !Task.isCancelled else { return }
        if presentedThisLaunch { await recordShown() }
        guard interrupted || (!presentedThisLaunch && !wasShown), generation == token else { return }
        await showFirstRun(token: token, activating: !presentedThisLaunch, inspect: false)
    }
    /// The invitation of the first launch. A profile that has seen it does not get it again.
    public func presentSetupAtLaunch() async {
        guard !disposed, !isPresentingSetup else { return }
        generation &+= 1; let token = generation
        guard eligible(token) else { return }
        await application.reload()
        guard eligible(token), !wasShown else { return }
        await showFirstRun(token: token, activating: true, inspect: false)
    }
    /// The menu bar icon and a second launch bring the page to the front.
    public func reopenSetup() async { await openFirstRun() }
    /// The consent page on the user's own press: from an empty Deck, Glance or widget, or from Settings. With a tool it
    /// opens on that tool's own consent.
    public func openFirstRun(tool: String? = nil) async { await route(.allowUsage, forceFirstRun: true, tool: tool) }
    private var wasShown: Bool { application.editor.snapshot?.preferences.onboarding.completed != false }
    public func openSettings() async { await route(nil) }
    public func perform(_ destination: CommunityConnectionDestination) async { await route(destination) }
    public func action(for step: CommunityConnectionNextStep) -> @MainActor () -> Void {
        { [weak self] in Task { await self?.perform(step.destination) } }
    }
    private func route(_ destination: CommunityConnectionDestination?, forceFirstRun: Bool = false,
                       tool: String? = nil) async {
        generation &+= 1; let token = generation
        if forceFirstRun { opening = token }
        defer { if opening == token { opening = nil } }
        guard eligible(token) else { return }
        await application.reload()
        guard eligible(token), let saved = application.editor.snapshot else { return }
        let incomplete = !saved.preferences.onboarding.completed
        let firstRun = forceFirstRun || (incomplete && destination != .about)
        if !firstRun {
            guard eligible(token) else { return }
            await showSettings(destination == .about ? "about" : destination == nil ? nil : "subscriptions")
            return
        }
        await showFirstRun(token: token, activating: true, inspect: true, tool: tool)
    }
    private func showFirstRun(token: UInt64, activating: Bool, inspect: Bool, tool: String? = nil) async {
        guard await admit(), eligible(token) else { return }
        // Presence/preview only; the injected backend owns canonical gate restoration.
        if inspect { await application.editor.connections.refresh() }
        guard eligible(token) else { return }
        if surface == nil { surface = makeFirstRun(application.editor) }
        guard let surface, eligible(token) else { return }
        (surface as? FirstRunClosing)?.onClosed = { [weak self] in
            guard let self, self.isPresentingSetup else { return }
            // The user's close is later than an open that is still on its way, so that open ends too.
            if self.opening == self.generation { self.generation &+= 1 }
            self.isPresentingSetup = false; self.onSetupClosed?()
        }
        (surface as? FirstRunFocusing)?.focus = tool
        await surface.prepare()
        guard eligible(token) else { return }
        presentedThisLaunch = true; isPresentingSetup = true; interrupted = false
        surface.show(paneID: nil)
        if activating {
            // #4080: showing the page changes the app from accessory to regular. Let AppKit
            // finish that transition before the one activation request and normal key ordering.
            await Task.yield()
            if eligible(token), isPresentingSetup {
                activate()
                if eligible(token), isPresentingSetup { (surface as? FirstRunFrontRaising)?.raiseToFront() }
            }
        }
        await recordShown()
    }
    /// Saved while the page is up, so that quitting without closing it does not bring the invitation back. A save that
    /// failed is tried again on the next restore; the page itself is not shown twice in one launch.
    private func recordShown() async {
        guard !disposed, !wasShown else { return }
        if (try? await application.editor.recordFirstRunShown()) != nil { return }
        await application.reload()
        guard !disposed, !wasShown else { return }
        _ = try? await application.editor.recordFirstRunShown()
    }
    private func eligible(_ token: UInt64) -> Bool { !disposed && generation == token && canPresent() && !disposed && generation == token }
    public func requireBackend() throws {
        guard application.editor.connections.hasAllowanceBackend else { throw CommunityConnectionWiringError.backendMissing }
    }
    public func suspend() {
        if isPresentingSetup { interrupted = true }
        generation &+= 1; isPresentingSetup = false; application.editor.connections.suspend(); surface?.hide()
    }
    public func dispose() {
        guard !disposed else { return }; disposed = true; suspend()
        let editor = application.editor
        if let navigation { editor.unbindFirstRunPresentation(navigation); self.navigation = nil }
    }
}

/// Wrap the existing session in the private entry; no root-host protocol or second editor is needed.
@MainActor public final class CommunityConnectionIntegration: NSObject, CommunityUsageRemediation, CommunitySubscriptionsSettingsPresenting, CommunityLanguageReporting {
    public var prefersChinese: Bool { (flow.application.editor.snapshot?.preferences.language ?? .fallback) == .chinese }
    public let flow: CommunityConnectionFlow
    private let base: any CommunitySettingsIntegration
    private var restoration: Task<Void, Never>?
    private var restorationGeneration: UInt64 = 0
    private var restored = false
    public private(set) var currentUsageNextStep: CommunityConnectionNextStep? = .forReason(.notLoaded)
    public private(set) var currentUsageMessage = SettingsText("Personal readings have not loaded.", "个人读数尚未加载。")
    public private(set) lazy var usageAccessMenuItem: NSMenuItem = {
        let item = NSMenuItem(title: SettingsText("Usage access…", "用量授权…").value(flow.application.editor.snapshot?.preferences.language ?? .fallback), action: #selector(openUsageAccess), keyEquivalent: "")
        item.target = self; return item
    }()
    public private(set) lazy var settingsMenuItem: NSMenuItem = {
        // Retain the session's item: its live language updates must not be lost
        // in a title copied once by this consent-routing wrapper.
        let item = base.settingsMenuItem
        item.action = #selector(openSettings);item.keyEquivalent = ","
        item.keyEquivalentModifierMask = .command; item.target = self; return item
    }()
    public init(base: any CommunitySettingsIntegration, flow: CommunityConnectionFlow) throws {
        try flow.requireBackend()
        self.base = base; self.flow = flow
    }
    public func presentSubscriptionsSettings() async { await flow.perform(.connections) }
    @objc private func openSettings() { Task { await flow.openSettings() } }
    @objc private func openUsageAccess() {
        let step = currentUsageNextStep
        Task { await flow.perform(step?.destination ?? .connections) }
    }
    public func updateUsageState(snapshot: JoinedSnapshot?, diagnostics: StoreDiagnostics, now: Date) {
        let editor = flow.application.editor
        if let unavailable = SettingsConnectionPresentation.availability(editor.connections.availability) {
            currentUsageMessage = unavailable
            currentUsageNextStep = .init(title: .init("Check component in About", "在关于中检查组件"), destination: .about)
        } else {
            let projection = CommunityReaderReason.project(snapshot: snapshot, diagnostics: diagnostics, now: now)
            if let reason = projection.empty ?? projection.readers.first(where: { $0.category != .fresh }) {
                currentUsageMessage = .init(reason.english, reason.chinese)
                currentUsageNextStep = .forReason(reason.category)
            } else {
                currentUsageMessage = .init("Current readings are available.", "已读到当前用量。")
                currentUsageNextStep = nil
            }
        }
        let language = editor.snapshot?.preferences.language ?? .fallback
        usageAccessMenuItem.title = currentUsageMessage.value(language)
            + (currentUsageNextStep.map { " — " + $0.title.value(language) } ?? "")
    }
    public func restorePreferences() async {
        guard !restored else { return }
        if let restoration { await restoration.value; return }
        let token = restorationGeneration
        let task = Task { @MainActor [weak self, base, flow] in
            await base.restorePreferences()
            guard let self, self.restorationGeneration == token, !Task.isCancelled else { return }
            await flow.restoreFirstRunIfNeeded()
            guard self.restorationGeneration == token, !Task.isCancelled else { return }
            self.restored = true
        }
        restoration = task
        await task.value
        if restorationGeneration == token { restoration = nil }
    }
    public func suspend() {
        restorationGeneration &+= 1; restoration?.cancel(); restoration = nil
        flow.suspend(); base.suspend()
    }
}

public enum CommunityConnectionWiringError: Error, Equatable { case entryMissing, backendMissing, differentApplication, differentBackend }
/// The actual entry's construction test must call this on its returned integration, not a parallel fixture.
@MainActor public enum CommunityConnectionWiring {
    public static func requireInstalled(_ entry: any CommunitySettingsIntegration,
                                        application: SettingsApplicationCoordinator,
                                        backend: any SettingsConnectionAllowing) throws {
        guard let entry = entry as? CommunityConnectionIntegration else { throw CommunityConnectionWiringError.entryMissing }
        guard entry.flow.application === application else { throw CommunityConnectionWiringError.differentApplication }
        try entry.flow.requireBackend()
        guard application.editor.connections.isBound(to: backend) else { throw CommunityConnectionWiringError.differentBackend }
    }
}
