// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanDock
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanCredentialAgent
import ModelPlanResources

/// The exact construction route called by the community executable and synthetic-profile checks.
@MainActor public enum EngineRowsEntry {
	/// The first released CLI containing the v1 app-server feature set.
	public static let minimumAppServerVersion = "0.5.52"
    #if MODELPLAN_DOCK_NATIVE_JOURNEY
    static var nativeJourneyProfile: URL?
    #endif

    /// One foundation document backs the normal Settings and Core entry.
    public static func makeSettingsStore(applicationSupport: URL, rowIDMap: [String: String] = [:],
                                         preferredLanguages: [String] = Locale.preferredLanguages,
                                         defaultOpenAtLogin: Bool? = nil,
                                         edition: ProductionEdition = .current) throws -> SettingsStore {
        let language = SettingsLanguage.resolve(preferredLanguages: preferredLanguages)
        return try SettingsStore(foundationAt: applicationSupport,
                                 product: edition == .official ? .official : .community,
                                 rowIDMap: rowIDMap, defaultLanguage: language, preferredLanguages: preferredLanguages,
                                 defaultOpenAtLogin: defaultOpenAtLogin)
    }
    public static func make(configuration: EngineClientConfiguration, settingsStore: SettingsStore,
                            createsNativePanels: Bool = true, bundleURL: URL = Bundle.main.bundleURL,
                            cockpitEntryEnabled: Bool? = nil,
                            dockEnvironment: (@MainActor () -> DockEdgeEnvironment)? = nil, edition: ProductionEdition = .current,
                            deadlineNow: @escaping @MainActor () -> Date = { Date() },
                            deadlineElapsed: (() -> TimeInterval)? = nil, deadlineScheduling: (any DockEdgeScheduling)? = nil,
                            makeClient: (@MainActor (EngineClientConfiguration, EngineStore) -> any EngineClient)? = nil,
                            makeSettingsSurface: (@MainActor (SettingsEditor) -> any SettingsWindowSurface)? = nil,
                            makeConsole: (@MainActor (EngineDockMenuComposition) -> any EngineRowsConsoleSurface)? = nil,
                            isolatedResetNotificationLedger: URL? = nil,
                            installsResourcePlugin: Bool = false,
                            readerKeyVault: ReaderKeyVault? = nil,
                            resourceReader: (() -> ResourceReader)? = nil,
                            credentialReader: (any FixedItemReading)? = nil,
                            activateSettings: @escaping @MainActor () -> Void = {
                                // Like the Deck, an explicit open must work even when Finder is frontmost.
                                let app = NSApplication.shared
                                if !app.isActive { app.activate(ignoringOtherApps: true) }
                            }) -> EngineDockMenuApplication {
        let app=CommunityCockpitApplicationFactory.make(configuration: configuration, settingsStore: settingsStore, createsNativePanels: createsNativePanels, bundleURL: bundleURL, cockpitEntryEnabled: cockpitEntryEnabled, dockEnvironment: dockEnvironment, edition: edition, deadlineNow: deadlineNow, deadlineElapsed: deadlineElapsed, deadlineScheduling: deadlineScheduling, makeClient: makeClient, makeSettingsSurface: makeSettingsSurface, makeConsole: makeConsole, installsResourcePlugin: installsResourcePlugin, readerKeyVault: readerKeyVault, resourceReader: resourceReader, credentialReader: credentialReader, activateSettings: activateSettings)
        #if MODELPLAN_DOCK_NATIVE_JOURNEY
        let ledger = isolatedResetNotificationLedger ?? nativeJourneyProfile?.appendingPathComponent("reset-notifications.json")
        #else
        let ledger = isolatedResetNotificationLedger
        #endif
        app.composition.installResetEvents(settings: settingsStore, live: createsNativePanels, isolatedLedger: ledger) { [weak app] form, ref, locator in
            app?.openDesktopNotice(form, subscription: ref, locator: locator)
        }
        return app
    }
    #if DEBUG
    /// Install before prepare. Quota freshness and visibility use separate schedulers.
    static func installDockVisibilityTimingForChecks(on app: EngineDockMenuApplication,
        clock: @escaping () -> TimeInterval, scheduler: any DockEdgeScheduling) {
        app.composition.installDockVisibilityTimingForChecks(clock: clock, scheduler: scheduler)
    }
    #endif

}
