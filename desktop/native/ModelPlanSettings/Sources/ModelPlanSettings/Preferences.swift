// SPDX-License-Identifier: MIT
import Foundation
import Darwin
import ModelPlanDock

public enum SettingsError: Error, Equatable {
    case unsupportedSchema, invalidPreference, tooLarge, invalidCatalogue, staleRevision, invalidTime
}
public enum SettingsTheme: String, Codable, CaseIterable, Sendable { case system, day, night }
/// D604 (owner 2026-12-07): the night cockpit's colourway. Deep graphite is the default; grey is the original side-frame grey.
/// Settings > Appearance; the quota widget is unchanged by it.
public enum SettingsSkin: String, Codable, CaseIterable, Sendable { case graphite, grey, teSystem, teSilver, teBlack }
public enum SettingsSize: String, Codable, CaseIterable, Sendable {
    case small = "S", medium = "M", large = "L"
    public var nozzleDiameter: CGFloat {
        let table = DockNozzleDiameters.current
        switch self { case .small: return table.small; case .medium: return table.medium; case .large: return table.large }
    }
}
public enum AccessibilityPreference: String, Codable, CaseIterable, Sendable { case system, on, off }
public enum PercentageMode: String, Codable, CaseIterable, Sendable { case remaining, used }
public enum PercentagePin: String, Codable, CaseIterable, Sendable { case auto, fiveHour = "5h", week }
public enum HoverMagnification: String, Codable, CaseIterable, Sendable { case none, subtle, strong }
public enum MenuDisplay: String, Codable, CaseIterable, Sendable { case icon, tightest, twoWindows, automatic }
public enum OpeningPreference: String, Codable, CaseIterable, Sendable { case hold, quick }
/// Cockpit size (CKP-SHELL-07, owner D51, D60, D66): Auto by default (D500: 100 %, drawn as large as the screen
/// allows); a screen too short for the choice draws it smaller.
public enum SettingsCockpitSize: String, Codable, CaseIterable, Sendable { case automatic, percent100 = "100", percent90 = "90", percent85 = "85", percent80 = "80" }
public enum SettingsLanguage: String, Codable, CaseIterable, Sendable { case chinese = "zh-CN", english = "en" }
extension SettingsLanguage {
    /// The one fallback every path uses when no supported language is known (SET-9-39).
    public static let fallback: SettingsLanguage = .english
    /// What a saved file without a `language` key meant when it was written (sampling #873). Builds before the
    /// Follow System change defaulted to Chinese, and the sparse writer (SET-9-43) left the key out when it equalled
    /// that default, so a missing key is a stored Chinese choice. Such files never carry `followsSystemLanguage`.
    /// A file that does carry `followsSystemLanguage: true` but no `language` came from a build whose default was
    /// already `fallback`, and launch re-resolves it from the macOS list anyway. Every save now writes both keys.
    static func storedWithoutKey(followsSystem: Bool) -> SettingsLanguage { followsSystem ? fallback : .chinese }
    /// The Settings choice value that means "follow the macOS list".
    public static let followSystemValue = "system"
    /// Walks the whole macOS preferred-language list: the first zh* or en* entry wins (Traditional Chinese
    /// zh-Hant, zh-TW and zh-HK map to the Chinese UI); a list with neither falls back to `fallback`.
    public static func resolve(preferredLanguages: [String]) -> SettingsLanguage {
        for raw in preferredLanguages {
            let tag = raw.lowercased().replacingOccurrences(of: "_", with: "-")
            if tag == "zh" || tag.hasPrefix("zh-") { return .chinese }
            if tag == "en" || tag.hasPrefix("en-") { return .english }
        }
        return fallback
    }
}
public enum NotificationKind: String, Codable, CaseIterable, Sendable { case forecast, reset, official, expiring, stale }
public struct NotificationPreferences: Codable, Equatable, Sendable {
    /// Per-kind choices do not grant consent. The separate opt-in defaults off.
    public var optedIn = false
    public var kinds = Set(NotificationKind.allCases).subtracting([.stale])
    public init() {}
    private enum CodingKeys: CodingKey { case optedIn, kinds, staleDefaultApplied }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        optedIn = try values.decode(Bool.self, forKey: .optedIn)
        kinds = try values.decode(Set<NotificationKind>.self, forKey: .kinds)
        // Older releases exposed no stale control. Their saved all-kinds default
        // must not turn on stale notifications when the new producer appears.
        if try values.decodeIfPresent(Bool.self, forKey: .staleDefaultApplied) != true { kinds.remove(.stale) }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(optedIn, forKey: .optedIn)
        try c.encode(kinds.sorted { $0.rawValue < $1.rawValue }, forKey: .kinds)
        try c.encode(true, forKey: .staleDefaultApplied)
    }
}
public struct SubscriptionSetting: Codable, Equatable, Sendable {
    public var alias = ""
    public var percentagePin: PercentagePin = .auto
    public init(alias: String = "", percentagePin: PercentagePin = .auto) {
        self.alias = alias; self.percentagePin = percentagePin
    }
}
public struct ShortcutChord: Codable, Equatable, Sendable {
    public enum Modifier: String, Codable, Hashable, Sendable { case command, control, option, shift }
    public var modifiers: Set<Modifier>
    public var key: String
    public init(_ key: String, modifiers: Set<Modifier>) { self.key = key; self.modifiers = modifiers }
    private enum CodingKeys: CodingKey { case modifiers, key }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(key, forKey: .key)
        try c.encode(modifiers.sorted { $0.rawValue < $1.rawValue }, forKey: .modifiers)
    }
    public static let unassigned = ShortcutChord("", modifiers: [])
    public var isUnassigned: Bool { key.isEmpty && modifiers.isEmpty }
    public var isValid: Bool {
        key.count == 1 && key.utf8.count <= 8 && key == key.uppercased() && key != "+"
            && !key.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
            && !(key == "," && modifiers == [.command]) // Command-comma belongs to Settings.
            && !modifiers.intersection([.command, .control, .option]).isEmpty
    }
}

public enum TERunLamp: String, Codable, CaseIterable, Sendable { case breathing, steady }

public struct TESurfacePreferences: Codable, Equatable, Sendable {
    public init() {}

    public var appearance: SettingsTheme = .system
    public var contrast = false
    public var keySounds = false
    public var haptics = true
    public var selfTest = true
    public var runLamp: TERunLamp?
    public var tourSeen: Bool?
    public var dismissedSubscriptions: [String]?
    /// P2-40: set once when the old `theme` choice was carried into `appearance`. It makes the saved `te` object differ from
    /// the default so the sparse writer keeps it, and the carry never runs a second time.
    public var themeCarried: Bool?
}

/// A widget left away from every edge (D26 section 14): `x` in points from the display's usable left edge, `ratio`
/// the share of the vertical travel.
public struct SettingsDockFloating: Codable, Equatable, Sendable {
    public var x: Double, ratio: Double
    public init(x: Double, ratio: Double) { self.x = x; self.ratio = ratio }
    var isValid: Bool { x.isFinite && x >= 0 && x <= 1_000_000 && ratio.isFinite && ratio >= 0 && ratio <= 1 }
}

/// App-owned choices only: no CLI snapshots, credentials, raw errors or inferred login/authorization state.
/// The file is separate from Core's CommunityPreferences (locale/favourites); neither store overwrites the other.
public struct SettingsPreferences: Codable, Sendable {
    public var theme: SettingsTheme = .system
    public var size: SettingsSize = .medium
    public var motion: AccessibilityPreference = .system
    public var transparency: AccessibilityPreference = .system
    public var percentageMode: PercentageMode = .remaining
    public var showPercentages = true
    public var redBelow = QuotaColour.defaultRed
    public var yellowBelow = QuotaColour.defaultYellow
    public static let redBelowChoices = QuotaColour.redChoices
    public var yellowBelowChoices: [Int] { QuotaColour.yellowChoices.filter { $0 > effectiveRedBelow } }
    public var effectiveRedBelow: Int { QuotaColour.red(redBelow) }
    public var effectiveYellowBelow: Int { QuotaColour.yellow(yellowBelow, above: effectiveRedBelow) }
    public var sliverAlert = true
    /// D135: the cockpit deck lifts the own-plans filter and the 12-fader cap. Off by default.
    public var showAllModels = false
    /// D604: the cockpit colourway; a missing key in a saved file means graphite.
    public var skin: SettingsSkin = .graphite
    public var te = TESurfacePreferences()
    public var showDock = true
    /// D114 (owner 2026-11-10, supersedes D56): auto-collapse is off by default. A fresh install, or a saved
    /// file without this key, shows the widget expanded. A saved value, either way, is kept as it is.
    public var autoHide = false
    public var revealMilliseconds = 150
    public var magnification: HoverMagnification = .subtle
    public var showOverFullscreen = false
    public var followActiveDisplay = false
    public var dockEdge: SettingsDockEdge = .right
    /// Durable display UUID; nil selects the primary display. Temporary recovery never overwrites it.
    public var dockDisplayID: String?
    /// Global bottom-to-top on sides, left-to-right on bottom, independent of display dimensions.
    public var dockAlongFraction: Double = 0.5
    /// P2-40 (D831 placement): the Quota Bar stands free of every edge. Nil means docked. While free, `dockEdge` and
    /// `dockAlongFraction` stay as saved, so switching back to Left or Right docks at the same height.
    public var dockFloating: Bool?
    /// #2617: where the free bar rests. Read only while `dockFloating` is true; without it the bar floats at the saved
    /// edge and height. A drop away from the edges saves the nearest edge and the drop height with it. Older builds
    /// ignore this key.
    public var dockFloatingSpot: SettingsDockFloating?
    public var readerConsent = ReaderConsent()
    public var helpHints = FirstUseHintPreferences()
    /// App-owned choice, never the observed SMAppService state. Missing v1 fields default on.
    public var openAtLogin = true
    /// Saved preference only; observing/performing update checks belongs to the application service.
    public var automaticUpdates = true
    /// D531: which update builds this copy is offered. Missing reads the channel this build was packaged for (#1393
    /// P1-1: a beta build keeps its testers on the beta feed; stable otherwise); any other stored value fails closed.
    public var updateChannel: UpdateChannel = UpdateChannel.installed
    /// D377: automatic is the default: the icon alone, a compact number below the alert line, a red dot when used up.
    public var menuDisplay: MenuDisplay = .automatic
    public var openShortcut = ShortcutChord.unassigned
    public var dockShortcut = ShortcutChord.unassigned
    public var language: SettingsLanguage = .fallback
    /// "Follow System": the app re-resolves `language` from the macOS list at each launch. A missing field in an
    /// existing document keeps that document's stored language (false).
    public var followsSystemLanguage = false
    public var opening: OpeningPreference = .hold
    public var cockpitSize: SettingsCockpitSize = .automatic
    public var beatMilliseconds = 250
    public var showProjectNames = true
    public var notifications = NotificationPreferences()
    /// Reuse the dock's single ordering/visibility contract, including missing-ID reconnect behavior.
    public var subscriptions = DockSubscriptionPreferences()
    public var subscriptionSettings: [String: SubscriptionSetting] = [:]
    public var onboarding = OnboardingState()
    public init() {}

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case theme, size, motion, transparency, percentageMode, showPercentages, redBelow, yellowBelow, sliverAlert, showAllModels, skin, te
        case showDock, autoHide, revealMilliseconds, magnification, showOverFullscreen, followActiveDisplay
        case openAtLogin, automaticUpdates, updateChannel, menuDisplay, openShortcut, dockShortcut, language, followsSystemLanguage, opening, beatMilliseconds, showProjectNames, cockpitSize
        case notifications, subscriptions, subscriptionSettings, onboarding, dockEdge, dockDisplayID, dockAlongFraction, dockFloating, dockFloatingSpot, readerConsent, helpHints
    }
    /// Missing v1 choices adopt defaults; malformed preferences fail closed. Progress recovery is flow-owned.
    public init(from decoder: Decoder) throws {
        self.init()
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func value<T: Decodable>(_ key: CodingKeys, _ fallback: T) throws -> T {
            c.contains(key) ? try c.decode(T.self, forKey: key) : fallback
        }
        theme = try value(.theme, theme); size = try value(.size, size)
        motion = try value(.motion, motion); transparency = try value(.transparency, transparency)
        percentageMode = try value(.percentageMode, percentageMode); showPercentages = try value(.showPercentages, showPercentages)
        redBelow = try value(.redBelow, redBelow); yellowBelow = try value(.yellowBelow, yellowBelow); sliverAlert = try value(.sliverAlert, sliverAlert)
        showAllModels = try value(.showAllModels, showAllModels)
        skin = try value(.skin, skin); te = try value(.te, te)
        // P2-40: Appearance replaces the old theme choice. A file that never saved TE choices carries a day or night
        // theme into the TE appearance once; `theme` itself stays stored (D817: nothing on disk is dropped).
        if !c.contains(.te), theme != .system { te.appearance = theme; te.themeCarried = true }
        showDock = try value(.showDock, showDock); autoHide = try value(.autoHide, autoHide)
        revealMilliseconds = try value(.revealMilliseconds, revealMilliseconds); magnification = try value(.magnification, magnification)
        showOverFullscreen = try value(.showOverFullscreen, showOverFullscreen); followActiveDisplay = try value(.followActiveDisplay, followActiveDisplay)
        openAtLogin = try value(.openAtLogin, openAtLogin)
        automaticUpdates = try value(.automaticUpdates, automaticUpdates)
        updateChannel = try value(.updateChannel, updateChannel)
        menuDisplay = try value(.menuDisplay, menuDisplay); openShortcut = try value(.openShortcut, openShortcut)
        dockShortcut = try value(.dockShortcut, dockShortcut)
        followsSystemLanguage = try value(.followsSystemLanguage, followsSystemLanguage)
        // Never the struct default: an upgraded Chinese user must not see English (sampling #873).
        language = try value(.language, SettingsLanguage.storedWithoutKey(followsSystem: followsSystemLanguage))
        opening = try value(.opening, opening); cockpitSize = try value(.cockpitSize, cockpitSize); beatMilliseconds = try value(.beatMilliseconds, beatMilliseconds)
        showProjectNames = try value(.showProjectNames, showProjectNames); notifications = try value(.notifications, notifications)
        subscriptions = try value(.subscriptions, subscriptions); subscriptionSettings = try value(.subscriptionSettings, subscriptionSettings)
        onboarding = try value(.onboarding, onboarding)
        dockEdge = try value(.dockEdge, dockEdge); readerConsent = try value(.readerConsent, readerConsent)
        helpHints = try value(.helpHints, helpHints)
        dockDisplayID = try c.decodeIfPresent(String.self, forKey: .dockDisplayID)
        dockAlongFraction = try value(.dockAlongFraction, dockAlongFraction)
        dockFloating = try c.decodeIfPresent(Bool.self, forKey: .dockFloating)
        dockFloatingSpot = try c.decodeIfPresent(SettingsDockFloating.self, forKey: .dockFloatingSpot)
        try validate()
    }
    public func validate() throws {
        func validID(_ id: String) -> Bool { !id.isEmpty && id.utf8.count <= 256 && !id.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) }
        let dismissed = te.dismissedSubscriptions ?? []
        guard dismissed.count <= 64, Set(dismissed).count == dismissed.count,
              dismissed.allSatisfy({ $0.range(of: "^[a-z0-9][a-z0-9#_.:-]{0,127}$", options: .regularExpression) != nil }),
              dockAlongFraction.isFinite, (0...1).contains(dockAlongFraction), dockDisplayID.map(validID) ?? true,
              dockFloatingSpot?.isValid ?? true,
              (Self.redBelowChoices + [16]).contains(redBelow), yellowBelowChoices.contains(yellowBelow), [100, 150, 300].contains(revealMilliseconds),
              [150, 200, 250].contains(beatMilliseconds),
              openShortcut.isValid || openShortcut.isUnassigned, dockShortcut.isValid || dockShortcut.isUnassigned,
              openShortcut.isUnassigned || dockShortcut.isUnassigned || openShortcut != dockShortcut,
              subscriptionSettings.count <= 1000, subscriptions.order.count <= 1000,
              subscriptions.hiddenIDs.count <= 1000, subscriptions.order.allSatisfy(validID),
              subscriptions.hiddenIDs.allSatisfy(validID), subscriptionSettings.allSatisfy({ id, value in
                  validID(id) && value.alias.count <= 128 && value.alias.utf8.count <= 1024 && !value.alias.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
              }) else { throw SettingsError.invalidPreference }
    }
}

public struct SettingsSnapshot: Sendable {
    public let revision: UInt64
    public let preferences: SettingsPreferences
}

/// SET-9-43 (D203): a settings file stores only the values that differ from the current defaults, so an untouched
/// key follows a later default change. Files written this way carry `"sparse": true`. A file without that marker was
/// written by an older build that stored EVERY key at once on the first save, so a stored value there may only be the
/// default of that day. Rule: such a file loses `menuDisplay` when it is "icon" (the default until 11-06, f49ab2cd);
/// every other key is kept as stored. A later explicit choice is written with the marker and stays.
enum SettingsSparseFile {
    static let marker = "sparse"
    /// Keys written even when they equal the default. The language default changed once (Chinese to English, #873),
    /// and a missing `language` key is read as the old default, so the choice is always stored explicitly.
    static let alwaysWritten: Set<String> = ["language", "followsSystemLanguage"]
    static let channelKey = "updateChannel"
    /// The encoded preferences without the keys that equal a default-constructed value (except `alwaysWritten`).
    /// `defaults` is this build's default-constructed value; tests pass another build's defaults.
    static func sparse(_ preferences: SettingsPreferences, defaults base: SettingsPreferences = SettingsPreferences()) throws -> [String: Any] {
        guard let values = try JSONSerialization.jsonObject(with: JSONEncoder().encode(preferences)) as? [String: Any],
              let defaults = try JSONSerialization.jsonObject(with: JSONEncoder().encode(base)) as? [String: Any]
        else { throw SettingsError.invalidPreference }
        return values.filter { key, value in
            guard !alwaysWritten.contains(key), let base = defaults[key] else { return true }
            // SWIFT-01: the update channel's default is the build's packaged channel, so a beta enrollment left out
            // on a beta build would read as stable on the next stable build. Anything but stable is always written.
            if key == channelKey, value as? String != UpdateChannel.stable.rawValue { return true }
            return !(value as AnyObject).isEqual(base)
        }
    }
    /// Applies the one-time rule to the stored values of a file that has no `sparse` marker.
    static func migrate(_ values: inout [String: Any], isSparse: Bool) {
        guard !isSparse, values["menuDisplay"] as? String == MenuDisplay.icon.rawValue else { return }
        values.removeValue(forKey: "menuDisplay")
    }
}

/// Single-writer actor. A failed validation/read/write never changes the last committed in-memory value.
/// Give this one app-scoped instance an app-owned URL; do not open concurrent stores for the same file.
public actor SettingsStore {
    public static let maximumBytes = 256 * 1024
    private let url: URL
    let onboardingDefinition: OnboardingDefinition
    private var current: SettingsPreferences
    private var revision: UInt64 = 0
    private var foundationBacking: FoundationPreferenceFile.Opened?
    /// The folder that holds this store's file; other small per-profile app state lives beside it.
    public nonisolated var directory: URL { url.deletingLastPathComponent() }
    public init(url: URL, onboardingDefinition: OnboardingDefinition = .task65) throws {
        self.url = url; self.onboardingDefinition = onboardingDefinition
        if FileManager.default.fileExists(atPath: url.path) {
            // Bound allocation before reading. A second bound detects growth during the read.
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            guard ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= Self.maximumBytes else { throw SettingsError.tooLarge }
            guard attributes[.type] as? FileAttributeType == .typeRegular else { throw SettingsError.invalidPreference }
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: Self.maximumBytes + 1) ?? Data()
            guard data.count <= Self.maximumBytes else { throw SettingsError.tooLarge }
            let header = try JSONDecoder().decode(SchemaHeader.self, from: data)
            guard header.schemaVersion == 1 else { throw SettingsError.unsupportedSchema }
            guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  var values = object["preferences"] as? [String: Any] else { throw SettingsError.invalidPreference }
            SettingsSparseFile.migrate(&values, isSparse: object[SettingsSparseFile.marker] as? Bool == true)
            current = try JSONDecoder().decode(SettingsPreferences.self, from: JSONSerialization.data(withJSONObject: values))
            try current.validate()
        } else { current = SettingsPreferences() }
        current.onboarding.reconcile(in: onboardingDefinition)
    }
    /// One canonical actor for the new settings/core document. Existing or
    /// corrupt targets never trigger legacy migration or automatic replacement.
    public init(foundationAt applicationSupport: URL, product: FoundationSettingsMigration.ProductIdentity,
                rowIDMap: [String: String] = [:], defaultLanguage: SettingsLanguage? = nil,
                preferredLanguages: [String]? = nil, defaultOpenAtLogin: Bool? = nil,
                onboardingDefinition: OnboardingDefinition = .task65) throws {
        let location = try FoundationPreferenceLocation(applicationSupport: applicationSupport, product: product)
        let opened = try FoundationPreferenceFile.open(location, rowIDMap: rowIDMap, defaultLanguage: defaultLanguage,
                                                   defaultOpenAtLogin: defaultOpenAtLogin, onboarding: onboardingDefinition)
        self.url = location.target; self.onboardingDefinition = onboardingDefinition
        self.current = opened.document.settings; self.foundationBacking = opened
        if let preferredLanguages, current.followsSystemLanguage {
            current.language = SettingsLanguage.resolve(preferredLanguages: preferredLanguages)
        }
        current.onboarding.reconcile(in: onboardingDefinition)
    }
    public func foundationStatus() -> FoundationPreferenceStatus? {
        guard let backing = foundationBacking else { return nil }
        return .init(path: backing.status.path, createdByMigration: backing.status.createdByMigration,
            readOnlyRecovery: backing.writeBlocked, selection: backing.status.selection, issues: backing.status.issues,
            recovery: backing.status.recovery)
    }
    public func coreSnapshot() -> FoundationCorePreferences? { foundationBacking?.document.core }
    @discardableResult public func updateCore(_ core: FoundationCorePreferences, expectedRevision: UInt64? = nil) throws -> SettingsSnapshot {
        if let expectedRevision, expectedRevision != revision { throw SettingsError.staleRevision }
        guard let backing = foundationBacking else { throw FoundationPreferenceError.requiresFoundationStore }
        guard !backing.writeBlocked else { throw FoundationPreferenceError.recoveryRequired }
        try persistFoundation(.init(settings: current, core: core), backing: backing)
        revision &+= 1; return snapshot()
    }
    private func persistFoundation(_ document: FoundationPreferenceFile.Document, backing: FoundationPreferenceFile.Opened) throws {
        let bytes = try document.encoded()
        do { try FoundationPreferenceFile.replace(bytes, expected: backing) }
        catch FoundationPreferenceError.durabilityUncertain {
            foundationBacking?.writeBlocked = true
            throw FoundationPreferenceError.durabilityUncertain
        }
        var committed = backing; committed.document = document; committed.bytes = bytes
        foundationBacking = committed
    }
    private struct SchemaHeader: Decodable { let schemaVersion: Int }
    public func snapshot() -> SettingsSnapshot { .init(revision: revision, preferences: current) }
    @discardableResult public func update(expectedRevision: UInt64? = nil,
        _ edit: @Sendable (inout SettingsPreferences) throws -> Void) throws -> SettingsSnapshot {
        if let expectedRevision, expectedRevision != revision { throw SettingsError.staleRevision }
        var candidate = current
        try edit(&candidate); candidate.onboarding.reconcile(in: onboardingDefinition)
        // Loading carries a day or night theme into a file without `te`, and the sparse writer drops a default `te`.
        // Mark it here, so a saved follow-system TE appearance is not replaced by the theme after a restart.
        if candidate.theme != .system, candidate.te == TESurfacePreferences() { candidate.te.themeCarried = true }
        try candidate.validate()
        if let backing = foundationBacking {
            guard !backing.writeBlocked else { throw FoundationPreferenceError.recoveryRequired }
            try persistFoundation(.init(settings: candidate, core: backing.document.core), backing: backing)
            current = candidate; revision &+= 1; return snapshot()
        }
        let data = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, SettingsSparseFile.marker: true,
            "preferences": try SettingsSparseFile.sparse(candidate)], options: [.sortedKeys])
        guard data.count <= Self.maximumBytes else { throw SettingsError.tooLarge }
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let stage = directory.appendingPathComponent(".settings-" + UUID().uuidString + ".tmp")
        defer { try? FileManager.default.removeItem(at: stage) }
        let descriptor = Darwin.open(stage.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        let writer = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        do { try writer.write(contentsOf: data); try writer.close() }
        catch { try? writer.close(); throw error }
        // All fallible preparation happens before atomic replacement; no post-commit chmod failure.
        guard Darwin.rename(stage.path, url.path) == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        current = candidate; revision &+= 1
        return snapshot()
    }
}

/// D531: the update channel. Stable is offered only builds without a Sparkle channel tag; beta also
/// gets items tagged `beta` in the same feed (Sparkle 2 `allowedChannels`).
public enum UpdateChannel: String, CaseIterable, Codable, Sendable {
    case stable, beta
    /// The Sparkle channels this choice allows, beyond the default channel every copy reads.
    public var sparkleChannels: Set<String> { self == .beta ? ["beta"] : [] }
    /// #1393 P1-1: the channel a copy reads until its user picks one: `ModelPlanUpdateChannel` in Info.plist, which
    /// package-neutral.sh writes from the release run's channel; stable for anything else (D5 builds have no updater).
    public static func packaged(info: [String: Any]?) -> UpdateChannel {
        (info?["ModelPlanUpdateChannel"] as? String).flatMap(UpdateChannel.init(rawValue:)) ?? .stable
    }
    /// This app's packaged channel.
    public static let installed = packaged(info: Bundle.main.infoDictionary)
}
