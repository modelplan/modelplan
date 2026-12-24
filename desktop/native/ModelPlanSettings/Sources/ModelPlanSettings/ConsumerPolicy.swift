// SPDX-License-Identifier: MIT
import Foundation

public extension SettingsPreferences {
    /// Order-derived identities may refer to a different account after any refresh.
    func withoutUnstableMemberChoices(_ members: [SettingsSubscription]) -> SettingsPreferences {
        let unstable = Set(members.filter(\.isUnstable).map(\.id))
        var result = self
        result.subscriptionSettings = result.subscriptionSettings.filter { !unstable.contains($0.key) }
        result.subscriptions = .init(order: result.subscriptions.order.filter { !unstable.contains($0) },
                                     hiddenIDs: result.subscriptions.hiddenIDs.subtracting(unstable))
        return result
    }
}
import ModelPlanDock

public struct SettingsEnvironment: Sendable {
    public var v1NormalEntry = false
    public var darkAppearance = false
    public var reduceMotion = false
    public var reduceTransparency = false
    public var increaseContrast = false
    public var fullscreen = false
    /// False until the native entrance has independently passed its gate; OS support alone is insufficient.
    public var entranceAccepted = false
    public var macOSMajor = 14
    public init() {}
}
public struct EffectiveSettings: Equatable, Sendable {
    public let darkAppearance: Bool, reduceMotion: Bool, reduceTransparency: Bool
    public let increaseContrast: Bool
    public let dockAllowed: Bool, autoHide: Bool, showPercentages: Bool, sliverAlert: Bool
    public let showDock: Bool, allowedOverFullscreen: Bool, followActiveDisplay: Bool
    public let revealSeconds: Double, magnification: HoverMagnification, size: SettingsSize
    public let menuDisplay: MenuDisplay, language: SettingsLanguage, showProjectNames: Bool
    public let opening: OpeningPreference, ignitionSeconds: Double?
    public let cockpitSize: SettingsCockpitSize
    public let redBelow: Int
    public let yellowBelow: Int
    /// SET-9-10 / CKP-ENG-23: the cockpit shows used instead of remaining.
    public let showUsedPercent: Bool
    /// D135: the cockpit shows every published model, not only the own-plan set.
    public let showAllModels: Bool
    /// D604: the cockpit's night colourway.
    public let skin: SettingsSkin
    public init(_ p: SettingsPreferences, environment e: SettingsEnvironment) {
        darkAppearance = e.v1NormalEntry || p.theme == .night || (p.theme == .system && e.darkAppearance)
        reduceMotion = p.motion == .on || (p.motion == .system && e.reduceMotion)
        reduceTransparency = p.transparency == .on || (p.transparency == .system && e.reduceTransparency)
        increaseContrast = e.increaseContrast
        showDock = p.showDock; allowedOverFullscreen = !e.fullscreen || p.showOverFullscreen
        dockAllowed = showDock && allowedOverFullscreen
        followActiveDisplay = p.followActiveDisplay
        autoHide = p.autoHide; revealSeconds = Double(p.revealMilliseconds) / 1000
        showPercentages = p.showPercentages; sliverAlert = p.sliverAlert
        size = p.size; magnification = reduceMotion ? .none : p.magnification
        menuDisplay = p.menuDisplay; language = p.language; showProjectNames = p.showProjectNames; redBelow = p.effectiveRedBelow; yellowBelow = p.effectiveYellowBelow; showUsedPercent = p.percentageMode == .used; showAllModels = p.showAllModels; skin = p.skin
        opening = e.v1NormalEntry || p.opening == .quick || reduceMotion || e.macOSMajor < 15 || !e.entranceAccepted ? .quick : .hold
        cockpitSize = p.cockpitSize
        ignitionSeconds = opening == .hold ? 0.2 + 3 * Double(p.beatMilliseconds) / 1000 : nil
    }
    public var visibilityPolicy: DockVisibilityPolicy {
        var policy = DockVisibilityPolicy(); policy.revealDwell = revealSeconds; return policy
    }
    public func applying(to input: DockPresence) -> DockPresence {
        var result = input
        result.enabled = showDock; result.autoHide = autoHide
        result.allowedOverFullscreen = allowedOverFullscreen
        return result
    }
}

public extension SettingsPreferences {
    /// One shared ordering/visibility source is used by Settings, the dock and the cockpit.
    func presentedSubscriptionIDs(_ catalogue: [String], includingHidden: Bool = false) throws -> [String] {
        try subscriptions.orderedIDs(in: catalogue, visibleOnly: !includingHidden)
    }
    func applying(to input: DockInstrumentInput) -> DockInstrumentInput {
        var result = input
        if let value = subscriptionSettings[input.id] { result.alias = AliasDisplay.shortened(value.alias).nilIfEmpty }
        result.showUsedPercent = percentageMode == .used
        let pin = subscriptionSettings[input.id]?.percentagePin ?? .auto
        // A pin selects a general window, never a model/feature-specific extra quota.
        switch pin {
        case .auto: result.selectedWindowID = nil
        case .fiveHour: result.selectedWindowID = input.windows.first { $0.isGeneral && $0.period == .fiveHour }?.id
        case .week: result.selectedWindowID = input.windows.first { $0.isGeneral && $0.period == .week }?.id
        }
        return result
    }
}
private extension String { var nilIfEmpty: String? { isEmpty ? nil : self } }

/// The prototype's display limit: about 5 Han or 9 Latin characters, then "…". Only the
/// display is shortened; the saved alias and the Settings field keep the whole text.
public enum AliasDisplay {
    private static let budget = 45, han = 9, other = 5
    public static func shortened(_ text: String) -> String {
        var used = 0, kept = ""
        for character in text {
            used += wide(character) ? han : other
            if used > budget { return kept + "…" }
            kept.append(character)
        }
        return text
    }
    private static func wide(_ character: Character) -> Bool {
        character.unicodeScalars.contains { scalar in
            switch scalar.value {
            case 0x2E80...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF, 0xFF00...0xFF60, 0x20000...0x3FFFD: return true
            default: return false
            }
        }
    }
}

/// D56 (owner 2026-11-08): the `toggleDock` slot (`dockShortcut`) is the Find Quota Gauges shortcut.
/// The stored key and case keep their names so a recorded chord keeps working.
public enum ShortcutAction: String, Sendable { case openCockpit, toggleDock }
public enum ShortcutRegistration: Equatable, Sendable { case notRequested, registered, conflict, denied, unavailable }
public struct ShortcutPolicy: Sendable {
    public var openRegistration: ShortcutRegistration = .notRequested
    public var dockRegistration: ShortcutRegistration = .notRequested
    public init() {}
    /// Local matching never depends on global registration. IME/editor/repeat events are ignored.
    public func action(for chord: ShortcutChord, preferences: SettingsPreferences, global: Bool,
                       editingText: Bool = false, composing: Bool = false, repeated: Bool = false) -> ShortcutAction? {
        guard chord.isValid, !editingText, !composing, !repeated else { return nil }
        if chord == preferences.openShortcut, !global || openRegistration == .registered { return .openCockpit }
        if chord == preferences.dockShortcut, !global || dockRegistration == .registered { return .toggleDock }
        return nil
    }
}

/// Composition is transient, never sent to storage on every keystroke or language/appearance change.
public struct AliasDraft: Equatable, Sendable {
    public let subscriptionID: String
    public private(set) var text: String
    public private(set) var composing = false
    public init(subscriptionID: String, committed: String) { self.subscriptionID = subscriptionID; text = committed }
    /// Typed or pasted text is cleaned, never refused: control characters go, and text past
    /// the stored limit is cut at a whole character.
    static func lenient(_ text: String) -> String {
        let scalars = text.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
        var result = ""
        for character in String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines) {
            guard result.count < 128, result.utf8.count + character.utf8.count <= 1024 else { break }
            result.append(character)
        }
        return result.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    public mutating func input(_ text: String, composing: Bool) { self.text = text; self.composing = composing }
    public func commit(to preferences: inout SettingsPreferences) throws {
        guard !composing else { throw SettingsError.invalidPreference }
        var candidate = preferences
        var value = candidate.subscriptionSettings[subscriptionID] ?? .init()
        value.alias = Self.lenient(text)
        candidate.subscriptionSettings[subscriptionID] = value
        try candidate.validate(); preferences = candidate
    }
}

public enum LoginServiceState: String, Sendable { case notRegistered, enabled, requiresApproval, unavailable }
/// Saved user intent and current system observation are independent facts.
public struct LoginSetting: Equatable, Sendable {
    public static let title = SettingsText("Open at login", "登录时自动打开")
    public let requestedEnabled: Bool
    public let observedState: LoginServiceState
    public init(preferences: SettingsPreferences, capabilities: SettingsCapabilities) {
        self.init(requestedEnabled: preferences.openAtLogin, observedState: capabilities.login)
    }
    init(requestedEnabled: Bool, observedState: LoginServiceState) {
        self.requestedEnabled = requestedEnabled; self.observedState = observedState
    }
}
public enum SettingsActionRequest: Equatable, Sendable {
    case setLoginEnabled(Bool), clearAppCache, resetHelpHints
}
public struct SettingsCapabilities: Sendable {
    public var login: LoginServiceState = .notRegistered
    /// G3-69: `login` is `.unavailable` because the system reported the app as not found (not in Applications).
    public var loginNotInApplications = false
    /// The bundle runs from an App Translocation path (quarantined copy), wherever it was dragged.
    public var loginTranslocated = false
    /// The system's reason when switching on did not leave the login item enabled (shown with the Login Items fallback row).
    public var loginFailureReason: String?
    public var appCacheClearAvailable = false
    /// True only when the widget host can keep the Quota Bar free of every edge: `CommunityPlacementBinding` sets it for
    /// the TE widget, and the native Position row then offers Free float. The ring dock stays on an edge.
    public var dockFloatingAvailable = false
    public var updateServiceAvailable = false
    /// True when the host can write a diagnostics file (Settings → Diagnostics → Export diagnostics…).
    public var diagnosticsExportAvailable = false
    /// True only while the engine reports its forecast producer (F1). Injected from the
    /// engine's negotiated capability, never persisted or inferred from the saved kinds.
    public var forecastProducerAvailable = false
    public var desktopNoticeProducerAvailable = false
    public var firstRunPreviewAvailable = false
    public var helpMapAvailable = false
    public var helpMapUsesDock = false
    public init() {}
    /// Returns an intent only. The caller must perform it and refresh the observed service state.
    public func loginRequest(enabled: Bool) -> SettingsActionRequest? {
        guard login != .unavailable else { return nil }
        return .setLoginEnabled(enabled)
    }
    public var clearRequest: SettingsActionRequest? { appCacheClearAvailable ? .clearAppCache : nil }
    // No capture-hiding, CLI clear/retention or reader-enabling command exists in this contract.
}
