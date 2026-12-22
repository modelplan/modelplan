// SPDX-License-Identifier: MIT
import Foundation

/// Provisional identifiers retained for callers of the original eight-page draft.
/// The injected structure, not this enum or its declaration order, determines navigation/grouping.
public enum SettingsPane: String, CaseIterable, Sendable {
    case appearance, rings, position, general, notifications, subscriptions, privacy, diagnostics, about, dock, cockpit, plugins
    public var title: SettingsText {
        SettingsStructure.task65.panes.first { $0.id == rawValue }?.title ?? SettingsStructure.provisional.panes.first { $0.id == rawValue }?.title ?? .init(rawValue, rawValue)
    }
}
public struct SettingsGroupDefinition: Equatable, Sendable {
    public let id: String
    public let title: SettingsText?
    public let keys: [SettingKey]
    public init(id: String, title: SettingsText? = nil, keys: [SettingKey]) {
        self.id = id; self.title = title; self.keys = keys
    }
}
/// A pane with no groups draws only its own content (D376: Plugins shows the cockpit plugin rows, no catalogue rows).
public struct SettingsPaneDefinition: Equatable, Sendable {
    public let id: String
    public let title: SettingsText
    public let groups: [SettingsGroupDefinition]
    public init(id: String, title: SettingsText, groups: [SettingsGroupDefinition]) {
        self.id = id; self.title = title; self.groups = groups
    }
}
func validSettingsIdentifier(_ value: String) -> Bool {
    !value.isEmpty && value.utf8.count <= 64 && !value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
}
public struct SettingsStructure: Equatable, Sendable {
    public let panes: [SettingsPaneDefinition]
    public init(panes: [SettingsPaneDefinition]) throws {
        let keys = panes.flatMap { $0.groups.flatMap(\.keys) }
        // D709 retains the legacy preference on disk without requiring a settings control.
        let requiredKeys = Set(SettingKey.allCases).subtracting([.skin, .teRunLamp])
        guard !panes.isEmpty, panes.count <= 32, Set(panes.map(\.id)).count == panes.count,
              panes.allSatisfy({ pane in
                  validSettingsIdentifier(pane.id) && !pane.title.english.isEmpty && !pane.title.chinese.isEmpty &&
                  Set(pane.groups.map(\.id)).count == pane.groups.count &&
                  pane.groups.allSatisfy { validSettingsIdentifier($0.id) && !$0.keys.isEmpty }
              }), keys.count == Set(keys).count, requiredKeys.isSubset(of: Set(keys)) else { throw SettingsError.invalidCatalogue }
        self.panes = panes
    }
    private init(provisional panes: [SettingsPaneDefinition]) { self.panes = panes }
    private static let teAppearance = SettingsGroupDefinition(id: "te", keys: [.teAppearance,.teContrast,.teKeySounds,.teHaptics,.teSelfTest])
    /// Confirmed task65 data table; this is not an artwork or native-window release.
    public static let task65 = SettingsStructure(provisional: [
        .init(id: "general", title: .init("General", "通用"), groups: [Settings65Homes.general]),
        .init(id: "dock", title: .init("Quota Bar", "额度条"), groups: Settings65Homes.dock),
        .init(id: "cockpit", title: .init("Full Panel", "完整面板"), groups: [Settings65Homes.cockpit]),
        .init(id: "appearance", title: .init("Appearance", "外观"), groups: [Settings65Homes.appearance, teAppearance]),
        .init(id: "subscriptions", title: .init("Subscriptions", "订阅"), groups: [Settings65Homes.subscriptionOrder, Settings65Homes.subscriptions]),
        // D376: the cockpit plugins have their own pane right after Subscriptions; its rows are SettingsCockpitPluginsView.
        .init(id: "plugins", title: .init("Plugins", "插件"), groups: []),
        .init(id: "notifications", title: .init("Notifications", "通知"), groups: [.init(id: "main", keys: [.notificationConsent,.notificationSystemSettings,.forecast,.reset,.official,.expiring,.stale])]),
        .init(id: "privacy", title: .init("Data & Privacy", "数据与隐私"), groups: [.init(id: "main", keys: [.projectNames,.retention,.clearCLI,.clearAppCache,.privacyStatement])]),
        .init(id: "diagnostics", title: .init("Diagnostics", "诊断"), groups: [.init(id: "main", keys: [.source,.readerDetails,.refreshHistory,.diagnostics,.diskAccessHelp,.keychainHelp,.consentHelp,.exportDiagnostics])]),
        .init(id: "about", title: .init("About", "关于"), groups: [.init(id: "main", keys: [.appVersion,.updateStatus,.updateChannelSummary,.cliStatus,.architecture,.websiteLink,.methodologyLink,.privacyLink,.repositoryLink,.feedback,.exportDiagnosticsAbout,.licenses])]),
    ])
    // Retained in the preference decoder for existing profiles and the legacy surface.
    static let teRetiredKeys: Set<SettingKey> = [
        .source, .diagnostics,
        .theme, .transparency, .skin, .percentageMode, .showPercentages, .percentagePin,
        .redBelow, .yellowBelow, .sliverAlert, .magnification, .captureHiding, .dockPosition,
        .opening, .countdown, .menuDisplay, .cockpitSize, .clearCLI,
        // #2608: no key sound sample ships yet; the stored choice stays, the switch returns with the samples.
        .teKeySounds,
    ]
    public static let te = SettingsStructure(provisional: [
        .init(id: "general", title: .init("General", "通用"), groups: [.init(id: "general", keys: [.login, .loginSystemSettings, .language, .openShortcut, .dockShortcut, .automaticUpdates, .updateChannel, .resetHints])]),
        .init(id: "appearance", title: .init("Appearance", "外观"), groups: [.init(id: "te", keys: [.teAppearance, .teContrast, .teHaptics, .teSelfTest, .motion, .teRunLamp])]),
        .init(id: "dock", title: .init("Quota Bar", "额度条"), groups: [
            .init(id: "display", keys: [.showDock, .size, .dockEdge, .autoHide, .reveal, .fullscreen, .dockDisplay, .activeDisplay]),
            .init(id: "sequence", title: .init("Order", "顺序"), keys: [.order]),
        ]),
        .init(id: "notifications", title: .init("Notifications", "通知"), groups: [.init(id: "main", keys: [.notificationConsent, .notificationSystemSettings, .reset, .official, .forecast, .expiring, .stale])]),
        .init(id: "subscriptions", title: .init("Subscriptions", "订阅"), groups: [.init(id: "subscriptions", keys: [.visible, .alias, .detectedReaders, .optionalReaders])]),
        .init(id: "models", title: .init("Models", "模型"), groups: [.init(id: "main", keys: [.showAllModels])]),
        .init(id: "privacy", title: .init("Data & Privacy", "数据与隐私"), groups: [.init(id: "main", keys: [.projectNames, .retention, .clearAppCache, .privacyStatement])]),
        .init(id: "diagnostics", title: .init("Diagnostics", "诊断"), groups: [.init(id: "main", keys: [.readerDetails, .refreshHistory, .diskAccessHelp, .keychainHelp, .consentHelp, .exportDiagnostics])]),
        .init(id: "about", title: .init("About", "关于"), groups: [.init(id: "main", keys: [.appVersion, .updateStatus, .updateChannelSummary, .cliStatus, .architecture, .websiteLink, .methodologyLink, .privacyLink, .repositoryLink, .feedback, .exportDiagnosticsAbout, .licenses])]),
        .init(id: "plugins", title: .init("Plugins", "插件"), groups: []),
    ])
    /// Historical input only; not the default. Retained for generic compatibility/regression tests.
    /// Current content only, not a final page/visual freeze. Regrouping changes this input table alone.
    public static let provisional = SettingsStructure(provisional: [
        .init(id: "appearance", title: .init("Appearance", "外观"), groups: [.init(id: "main", keys: [.theme,.size,.motion,.transparency]), teAppearance]),
        .init(id: "rings", title: .init("Rings and numbers", "圈和数字"), groups: [.init(id: "main", keys: [.percentageMode,.showPercentages,.percentagePin,.redBelow,.yellowBelow,.sliverAlert,.showAllModels])]),
        .init(id: "position", title: .init("Position and behavior", "位置和行为"), groups: [.init(id: "main", keys: [.showDock,.autoHide,.reveal,.magnification,.fullscreen,.captureHiding,.activeDisplay,.dockDisplay,.dockEdge,.dockPosition,.order])]),
        .init(id: "general", title: .init("General", "通用"), groups: [.init(id: "main", keys: [.login,.automaticUpdates,.updateChannel,.menuDisplay,.openShortcut,.dockShortcut,.language,.cockpitSize,.opening,.countdown,.resetHints,.loginSystemSettings])]),
        .init(id: "notifications", title: .init("Notifications", "通知"), groups: [.init(id: "main", keys: [.notificationConsent,.notificationSystemSettings,.forecast,.reset,.official,.expiring,.stale])]),
        .init(id: "subscriptions", title: .init("Subscriptions", "每个订阅"), groups: [.init(id: "main", keys: [.visible,.alias,.detectedReaders,.optionalReaders])]),
        .init(id: "privacy", title: .init("Data and privacy", "数据与隐私"), groups: [.init(id: "main", keys: [.projectNames,.retention,.clearCLI,.clearAppCache,.privacyStatement])]),
        .init(id: "diagnostics", title: .init("Diagnostics", "诊断"), groups: [.init(id: "main", keys: [.source,.readerDetails,.refreshHistory,.diagnostics,.diskAccessHelp,.keychainHelp,.consentHelp,.exportDiagnostics])]),
        .init(id: "about", title: .init("About", "关于"), groups: [.init(id: "main", keys: [.appVersion,.updateStatus,.updateChannelSummary,.cliStatus,.architecture,.websiteLink,.methodologyLink,.privacyLink,.repositoryLink,.feedback,.exportDiagnosticsAbout,.licenses])]),
    ])
}
