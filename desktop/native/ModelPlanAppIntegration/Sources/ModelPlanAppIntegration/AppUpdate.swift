// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanCockpitWeb
import ModelPlanSettings
#if MODELPLAN_SPARKLE && canImport(Sparkle)
import AppKit
import Sparkle
#endif

/// D531: keeping ModelPlan up to date. The app talks to this protocol only; Sparkle sits behind it and is
/// compiled in only when the package is built with `MODELPLAN_SPARKLE=1` (off by default, so a default build
/// still has no updater, no feed and no Sparkle.framework: D5).
///
/// Reference: Pulse `Sources/Pulse/App/AppUpdate.swift` and CodexBar both drive Sparkle 2 from an accessory
/// (menu-bar) app the same way: the standard updater controller, EdDSA-signed archives, scheduled checks
/// that offer and never install silently, and a Settings toggle instead of Sparkle's first-launch prompt.
@MainActor public protocol AppUpdateServing: AnyObject {
    /// An offer accompanies a find or a skip. A failed attempt leaves the remembered version alone.
    var onStateChange: ((SettingsUpdateState, AppUpdateOffer?) -> Void)? { get set }
    /// True while reporting the result of a check the person started.
    var isManualCheck: Bool { get }
    /// The updater owns this timestamp. Never substitute the time the UI received its callback.
    var lastUpdateCheckDate: Date? { get }
    /// Starts the scheduler with the saved choices. Called once, after Settings has a snapshot.
    func start(automaticChecks: Bool, channel: UpdateChannel)
    /// The saved choices changed (Settings commit). Cheap and idempotent.
    func apply(automaticChecks: Bool, channel: UpdateChannel)
    /// Retire the scheduler and any pending requests when the app quits.
    func stop()
    /// Settings > General > "Check for Updates": a user-initiated check that shows Sparkle's own window.
    func checkNow()
}

public extension AppUpdateServing {
    var isManualCheck: Bool { false }
    var lastUpdateCheckDate: Date? { nil }
    func stop() {}
}

/// What the bundle must carry before any updater starts. Read from Info.plist, never from user input.
public struct AppUpdateConfiguration: Equatable, Sendable {
    public let feedURL: URL
    public let publicKey: String

    public init?(info: [String: Any]) {
        guard let feed = info["SUFeedURL"] as? String, let key = info["SUPublicEDKey"] as? String,
              let url = URL(string: feed), url.scheme == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              let raw = Data(base64Encoded: key), raw.count == 32 else { return nil }
        // Profiling or silent installs in the bundle mean someone changed the release recipe: refuse to start.
        for forbidden in ["SUEnableSystemProfiling", "SUAutomaticallyUpdate", "SUAllowsAutomaticUpdates"]
            where info[forbidden] as? Bool == true { return nil }
        feedURL = url; publicKey = key
    }
}

/// Measure from Sparkle's last check. Spread the hourly probes over five minutes.
public enum AppUpdateSchedule {
    public static let baseInterval: TimeInterval = 3_600
    public static let maximumJitter: TimeInterval = 300

    static func overdue(lastCheck: Date?, now: Date, interval: TimeInterval, automatic: Bool, busy: Bool) -> Bool {
        guard automatic, !busy else { return false }
        guard let lastCheck else { return true }
        return now.timeIntervalSince(lastCheck) >= interval
    }

    /// Launch, wake and the timer all use this path. A successful probe gets another deadline even
    /// while its offer is still unread. A manual update window can keep Sparkle busy across a deadline.
    static func poll(lastCheck: Date?, now: Date, interval: TimeInterval, automatic: Bool, busy: Bool,
                     probe: () -> Void) -> TimeInterval? {
        guard automatic else { return nil }
        if busy { return 60 }
        if overdue(lastCheck: lastCheck, now: now, interval: interval, automatic: automatic, busy: busy) {
            probe()
            return interval
        }
        let elapsed = lastCheck.map { now.timeIntervalSince($0) } ?? 0
        return interval - max(0, elapsed)
    }
    /// R1393-7: Sparkle asks whether its own window may show a scheduled find; never, focused or not (gentle reminder).
    public static func showsScheduledWindow(immediateFocus: Bool) -> Bool { false }
    /// `unit` is a uniform random number in 0..<1; out-of-range input is clamped.
    public static func interval(unit: Double) -> TimeInterval {
        baseInterval + maximumJitter * min(max(unit.isFinite ? unit : 0, 0), 1)
    }
}

/// R1393-9: one feed per channel. A stable copy reads the configured feed (appcast.xml); a beta copy reads
/// appcast-beta.xml next to it, which also gets every stable release. Publishing a beta never touches appcast.xml, so a
/// stable copy is still offered the latest stable build while a beta is out (update_feed.py feed_files).
public enum AppUpdateFeed {
    public static func url(for channel: UpdateChannel, configured: URL) -> URL {
        guard channel == .beta, configured.lastPathComponent == "appcast.xml" else { return configured }
        return configured.deletingLastPathComponent().appendingPathComponent("appcast-beta.xml")
    }
}

public struct AppUpdateOffer: Equatable, Sendable {
    public let buildVersion: String
    public let displayVersion: String

    let summaries: [String: String]

    public init(buildVersion: String, displayVersion: String, summaries: [String: String] = [:]) {
        self.buildVersion = buildVersion
        self.displayVersion = displayVersion
        self.summaries = summaries.compactMapValues { text in
            let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return !line.isEmpty && line.count <= 120 && line.rangeOfCharacter(from: .newlines) == nil ? line : nil
        }
    }
}

/// Maps updater outcomes to the General update row. Pure so the rules can be pinned without Sparkle.
public enum AppUpdateOutcome: Equatable, Sendable {
    case found(AppUpdateOffer), skipped(AppUpdateOffer), noUpdate, unreachable, dismissed
    public var settingsState: (SettingsUpdateState, AppUpdateOffer?)? {
        switch self {
        case .found(let offer): return (.available, offer)
        case .noUpdate: return (.current, nil)
        case .skipped(let offer): return (.skipped, offer)
        case .unreachable: return (.failed, nil)
        // Closing Sparkle's window, cancelling or postponing is not a failed check: leave the row as it was.
        case .dismissed: return nil
        }
    }
}

/// The last known version is independent of the most recent attempt. Only an available build has a reminder.
enum AppUpdateRecord: Equatable {
    case available(AppUpdateOffer), skipped(AppUpdateOffer)
}

/// One logical offer, identified by its build (releases may share a display version), independent of whether its
/// reminder has been read. D831: the reminder stays listed while the update is offered; reading only marks it.
struct AppUpdateReminder {
    var automaticChecks = false
    /// The build whose reminder was last read; kept across restarts, so the same offer does not light again.
    var acknowledgedBuild: String?
    private(set) var record: AppUpdateRecord?
    var offer: AppUpdateOffer? {
        guard case .available(let offer) = record else { return nil }
        return offer
    }
    var skipped: AppUpdateOffer? {
        guard case .skipped(let offer) = record else { return nil }
        return offer
    }
    private var offerID: UUID?

    /// True while the version comes from the last launch and the updater has not answered in this one.
    private var restored = false

    /// D831: restore the version before the updater can answer, even on an overdue launch.
    mutating func restore(_ record: AppUpdateRecord) {
        self.record = record
        offerID = offer == nil ? nil : UUID()
        restored = true
    }

    /// The remembered version belonged to another feed.
    mutating func forget() { offerID = nil; record = nil; restored = false }

    func alert(language: SettingsLanguage) -> TEUpdateAlert? {
        guard automaticChecks, let offer, let offerID else { return nil }
        return .init(id: offerID, read: offer.buildVersion == acknowledgedBuild,
                     version: SettingsAbout.releaseVersion(offer.displayVersion, language: language),
                     summary: offer.summaries[language == .english ? "en" : "zh"])
    }
    var unreadID: UUID? { automaticChecks && offer?.buildVersion != acknowledgedBuild ? offerID : nil }

    @discardableResult mutating func observe(_ state: SettingsUpdateState, offer: AppUpdateOffer?,
                                             manual: Bool = false) -> SettingsUpdateState {
        switch state {
        case .available:
            guard let offer, !offer.buildVersion.isEmpty, !offer.displayVersion.isEmpty else { return state }
            if let skipped, !manual,
               offer.buildVersion.compare(skipped.buildVersion, options: .numeric) != .orderedDescending {
                return .skipped
            }
            if self.offer?.buildVersion != offer.buildVersion { offerID = UUID() }
            record = .available(offer)
            restored = false
        case .skipped:
            forget()
            if let offer { record = .skipped(offer) }
        case .checking, .failed: break
        case .notChecked where restored:
            // The updater starting up is not an answer.
            return skipped == nil ? .notChecked : .skipped
        case .current where skipped != nil && !manual:
            // Sparkle filters skipped builds from quiet probes, including after a failed attempt.
            return .skipped
        case .current, .notChecked, .unavailable:
            forget()
        }
        return state
    }

    @discardableResult mutating func acknowledge(_ id: UUID) -> Bool {
        guard unreadID == id else { return false }
        acknowledgedBuild = offer?.buildVersion
        return true
    }
}

extension SettingsPageContext {
    mutating func applyUpdate(_ state: SettingsUpdateState, reminder: AppUpdateReminder, checked: Date?) -> Bool {
        let available = reminder.offer?.displayVersion
        let skipped = reminder.skipped?.displayVersion
        guard updateState != state || availableUpdateVersion != available
            || skippedUpdateVersion != skipped || lastUpdateCheckDate != checked else { return false }
        updateState = state
        availableUpdateVersion = available
        skippedUpdateVersion = skipped
        lastUpdateCheckDate = checked
        return true
    }
}

extension EngineDockMenuApplication {
    var teUpdateAlert: TEUpdateAlert? {
        updateReminder.alert(language: settings.editor.snapshot?.preferences.language ?? .fallback)
    }

    func checkForUpdates() {
        guard let updateService else { return }
        if let id = teUpdateReminder { acknowledgeTEUpdate(id) }
        updateService.checkNow()
    }

    func publishUpdateReminder() {
        let lit = teUpdateReminder != nil
        if lit != appUpdateAvailable { setAppUpdateAvailable(lit) }
        onTEReminderChange?()
    }
}

/// The read build in one small file beside the settings: a public build number, nothing else.
struct AppUpdateReadMemory {
    let url: URL
    func load() -> String? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 1024,
              let data = try? Data(contentsOf: url),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return value["build"] as? String
    }
    func save(_ build: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["build": build], options: [.sortedKeys]) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

/// The offered or skipped version beside the settings. It is read back only by the
/// installed build that saw it, on the feed that made it.
struct AppUpdateOfferMemory {
    private struct Stored: Codable {
        let installed: String
        let channel: UpdateChannel
        let build: String
        let version: String
        let summaries: [String: String]?
        let skipped: Bool? // absent in older files and for pending offers
    }
    let url: URL
    let installed: String

    func load(channel: UpdateChannel) -> AppUpdateRecord? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 1024,
              let data = try? Data(contentsOf: url),
              let value = try? JSONDecoder().decode(Stored.self, from: data),
              value.installed == installed, value.channel == channel, !value.build.isEmpty, value.build.utf8.count <= 32,
              SettingsAbout(appVersion: value.version).version == value.version, value.version != "unknown" else { return nil }
        let offer = AppUpdateOffer(buildVersion: value.build, displayVersion: value.version, summaries: value.summaries ?? [:])
        return value.skipped == true ? .skipped(offer) : .available(offer)
    }
    func save(_ record: AppUpdateRecord?, channel: UpdateChannel) {
        guard let record else { try? FileManager.default.removeItem(at: url); return }
        let offer: AppUpdateOffer
        let skipped: Bool?
        switch record {
        case .available(let value): offer = value; skipped = nil
        case .skipped(let value): offer = value; skipped = true
        }
        let value = Stored(installed: installed, channel: channel, build: offer.buildVersion,
                           version: offer.displayVersion, summaries: skipped == true ? nil : offer.summaries, skipped: skipped)
        guard let data = try? JSONEncoder().encode(value) else { return }
        try? data.write(to: url, options: .atomic)
    }
}

/// D532 option B: the gear's blue update lamp follows the updater. It lights for a found update, goes out when the
/// check says there is none (also after "Skip this version") or the channel changed, and a failed check leaves it as it
/// was: a version already found is still waiting when one later check cannot reach the feed.
public enum AppUpdateLamp {
    public static func lit(after state: SettingsUpdateState, wasLit: Bool) -> Bool {
        switch state {
        case .available: return true
        case .failed, .checking: return wasLit
        default: return false
        }
    }
}

/// A07: which feed a finished check belongs to. A check reports the channel it was started for; switching channels while one
/// runs must neither show that older answer for the new channel nor lose the new channel's check.
/// b15: the new channel's check stays owed until the app actually starts one; a session ending, or an updater that is
/// still busy, never clears it. Pure so the rule is pinned without Sparkle.
public struct AppUpdateChannelGuard: Equatable, Sendable {
    enum Check: Equatable, Sendable { case quiet, manual }

    public private(set) var selected: UpdateChannel
    /// The channel the session in progress was started for; nil when none is known.
    public private(set) var started: UpdateChannel?
    private var owed: Check?
    public var checkOwed: Bool { owed != nil }
    var manualOwed: Bool { owed == .manual }
    private(set) var isManualCheck = false

    public init(selected: UpdateChannel) { self.selected = selected }

    /// The user picked a channel. True when it changed: the new feed's check is then owed until `checkIssued()`.
    public mutating func select(_ channel: UpdateChannel) -> Bool {
        guard channel != selected else { return false }
        selected = channel
        owed = .quiet
        return true
    }

    /// One press or several, the manual check also satisfies any quiet check of this feed.
    mutating func requestManualCheck() { owed = .manual }

    func hasOwedCheck(automatic: Bool) -> Bool { manualOwed || (automatic && checkOwed) }

    mutating func takeOwedCheck(automatic: Bool, busy: Bool) -> Check? {
        guard started == nil, !busy, hasOwedCheck(automatic: automatic), let check = owed else { return nil }
        checkIssued()
        return check
    }

    /// Only dispatch changes the kind of the running check. A queued press leaves the probe's answer quiet.
    public mutating func checkIssued() {
        isManualCheck = manualOwed
        owed = nil
    }

    /// A check began (Sparkle reads the feed for the channel selected at that moment).
    public mutating func sessionBegan() { if !validatingFeed { started = selected } }

    /// Sparkle also asks for the feed while it validates its configuration at launch. No check runs then, and no end follows.
    public var validatingFeed = false

    /// Whether the result of the session in progress answers the channel now selected.
    public var acceptsResult: Bool { started == nil || started == selected }

    /// The session ended. True when a check of the selected channel is still owed (it stays owed until issued).
    public mutating func sessionEnded() -> Bool {
        started = nil
        isManualCheck = false
        return checkOwed
    }
}

/// b15: an owed channel check waits for a busy updater (a session still winding down, or `canCheckForUpdates` false) with
/// a bounded back-off instead of being dropped. After the last delay it stays owed; the next session end or channel
/// change asks again.
public enum AppUpdateOwedCheck {
    public static let retryDelays: [TimeInterval] = [1, 2, 5, 10, 30, 60]
    /// The wait before attempt `attempt + 1`; nil once the retries are spent.
    public static func delay(afterAttempt attempt: Int) -> TimeInterval? {
        retryDelays.indices.contains(attempt) ? retryDelays[attempt] : nil
    }
}

public enum AppUpdateServiceFactory {
    /// nil unless this build has the updater compiled in and the bundle carries a valid configuration.
    @MainActor public static func make(bundle: Bundle) -> (any AppUpdateServing)? {
        guard let info = bundle.infoDictionary, let configuration = AppUpdateConfiguration(info: info) else { return nil }
        #if MODELPLAN_SPARKLE && canImport(Sparkle)
        return SparkleAppUpdateService(feedURL: configuration.feedURL)
        #else
        _ = configuration
        return nil
        #endif
    }
}

#if MODELPLAN_SPARKLE && canImport(Sparkle)
/// Sparkle 2 behind `AppUpdateServing`. Offers updates, never installs behind the user (SUAutomaticallyUpdate is
/// absent and forced off here), sends no system profile, and asks only for the feed URL in Info.plist.
@MainActor final class SparkleAppUpdateService: AppUpdateServing {
    var onStateChange: ((SettingsUpdateState, AppUpdateOffer?) -> Void)?
    var isManualCheck: Bool { channels.isManualCheck }
    var lastUpdateCheckDate: Date? { controller.updater.lastUpdateCheckDate }
    private let relay = SparkleUpdaterRelay()
    private lazy var controller = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: relay,
                                                               userDriverDelegate: relay)
    private var started = false
    private var automaticChecks = false
    private let interval = AppUpdateSchedule.interval(unit: Double.random(in: 0..<1))
    private var nextProbe: Task<Void, Never>?
    private var channels = AppUpdateChannelGuard(selected: .stable)
    private var owedRetry: Task<Void, Never>?
    private var lastState: (SettingsUpdateState, AppUpdateOffer?) = (.notChecked, nil)
    private var stateBeforeCheck: (SettingsUpdateState, AppUpdateOffer?)?

    private func report(_ state: SettingsUpdateState, offer: AppUpdateOffer?) {
        lastState = (state, offer)
        onStateChange?(state, offer)
    }

    init(feedURL: URL) { relay.configuredFeed = feedURL }

    func start(automaticChecks: Bool, channel: UpdateChannel) {
        guard !started else { return apply(automaticChecks: automaticChecks, channel: channel) }
        started = true
        relay.owner = self
        relay.channel = channel
        channels = AppUpdateChannelGuard(selected: channel)
        let updater = controller.updater
        updater.sendsSystemProfile = false
        updater.automaticallyDownloadsUpdates = false
        // A scheduled Sparkle window can hold the session open until the user answers. Information
        // checks finish at the answer, so the app can ask again even with an outstanding reminder.
        updater.automaticallyChecksForUpdates = false
        self.automaticChecks = automaticChecks
        channels.validatingFeed = true
        controller.startUpdater()
        channels.validatingFeed = false
        report(.notChecked, offer: nil)
        NSWorkspace.shared.notificationCenter.addObserver(relay, selector: #selector(SparkleUpdaterRelay.didWake(_:)),
                                                          name: NSWorkspace.didWakeNotification, object: nil)
        checkIfOverdue()
    }

    fileprivate func checkIfOverdue() {
        guard started else { return }
        nextProbe?.cancel()
        nextProbe = nil
        let updater = controller.updater
        let busy = channels.manualOwed || channels.started != nil || updater.sessionInProgress || !updater.canCheckForUpdates
        let delay = AppUpdateSchedule.poll(lastCheck: updater.lastUpdateCheckDate, now: Date(),
                                           interval: interval, automatic: automaticChecks, busy: busy) {
            channels.checkIssued()
            updater.checkForUpdateInformation()
        }
        guard let delay else { return }
        nextProbe = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.checkIfOverdue()
        }
    }

    func stop() {
        started = false
        nextProbe?.cancel()
        nextProbe = nil
        owedRetry?.cancel()
        owedRetry = nil
        channels = AppUpdateChannelGuard(selected: relay.channel)
        stateBeforeCheck = nil
        relay.owner = nil
        NSWorkspace.shared.notificationCenter.removeObserver(relay)
    }

    func apply(automaticChecks: Bool, channel: UpdateChannel) {
        guard started else { return }
        let toggled = self.automaticChecks != automaticChecks
        self.automaticChecks = automaticChecks
        if !automaticChecks {
            nextProbe?.cancel()
            nextProbe = nil
        }
        if channels.select(channel) {
            relay.channel = channel
            // A found beta must not stay on the row after switching back to stable: ask again quietly.
            report(.notChecked, offer: nil)
            runOwedCheck()
        } else if !automaticChecks && !channels.manualOwed {
            owedRetry?.cancel()
            owedRetry = nil
        } else if toggled && automaticChecks && channels.checkOwed {
            runOwedCheck()
        } else if toggled && automaticChecks {
            checkIfOverdue()
        }
    }

    /// Issues the owed check when the updater can take it, else retries with a bounded back-off. The flag is cleared only
    /// when the check is actually issued.
    private func runOwedCheck(attempt: Int = 0) {
        owedRetry?.cancel()
        owedRetry = nil
        guard started, channels.hasOwedCheck(automatic: automaticChecks) else { return }
        let updater = controller.updater
        let busy = updater.sessionInProgress || !updater.canCheckForUpdates
        if let check = channels.takeOwedCheck(automatic: automaticChecks, busy: busy) {
            switch check {
            case .manual: controller.checkForUpdates(nil)
            case .quiet: updater.checkForUpdateInformation()
            }
            return
        }
        guard let delay = AppUpdateOwedCheck.delay(afterAttempt: attempt) else { return }
        owedRetry = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.runOwedCheck(attempt: attempt + 1)
        }
    }

    fileprivate func sessionBegan() {
        guard channels.started == nil else { return }
        channels.sessionBegan()
        guard channels.started != nil else { return }
        stateBeforeCheck = lastState
        report(.checking, offer: nil)
    }

    fileprivate func sessionEnded() {
        if let previous = stateBeforeCheck {
            stateBeforeCheck = nil
            if channels.acceptsResult { report(previous.0, offer: previous.1) }
        }
        guard channels.sessionEnded() || automaticChecks else { return }
        // Sparkle may still count the finished session as running inside its own callback: ask on the next turn.
        Task { @MainActor [weak self] in
            guard let self, self.started else { return }
            if self.channels.hasOwedCheck(automatic: self.automaticChecks) { self.runOwedCheck() }
            else if self.automaticChecks { self.checkIfOverdue() }
        }
    }

    func checkNow() {
        guard started else { return }
        // A second press during the person's own check brings its window to the front.
        if isManualCheck, channels.acceptsResult { return controller.checkForUpdates(nil) }
        channels.requestManualCheck()
        runOwedCheck()
    }

    fileprivate func observe(_ outcome: AppUpdateOutcome) {
        // A07: an answer from the previous channel's feed is not this channel's.
        guard channels.acceptsResult,
              let (state, offer) = outcome.settingsState else { return }
        stateBeforeCheck = nil
        report(state, offer: offer)
    }
}

/// Sparkle's delegates are @objc protocols and cannot be main-actor isolated; Sparkle calls them on the main
/// thread, so each hops with `MainActor.assumeIsolated` (the Pulse `UpdaterRelay` pattern).
private final class SparkleUpdaterRelay: NSObject, SPUUpdaterDelegate, SPUStandardUserDriverDelegate {
    weak var owner: SparkleAppUpdateService?

    @objc func didWake(_ notification: Notification) {
        Task { @MainActor [weak self] in self?.owner?.checkIfOverdue() }
    }
    /// Read by Sparkle at every check, so a channel change applies to the next one.
    var channel: UpdateChannel = .stable
    /// SUFeedURL from Info.plist (already validated by AppUpdateConfiguration).
    var configuredFeed: URL?

    nonisolated func allowedChannels(for updater: SPUUpdater) -> Set<String> { channel.sparkleChannels }

    /// R1393-9: read by Sparkle at every check; nil keeps SUFeedURL (stable).
    nonisolated func feedURLString(for updater: SPUUpdater) -> String? {
        MainActor.assumeIsolated { owner?.sessionBegan() }
        guard let configuredFeed, channel == .beta else { return nil }
        return AppUpdateFeed.url(for: channel, configured: configuredFeed).absoluteString
    }

    // Nothing but the feed URL goes out: no profile, no extra parameters.
    nonisolated func feedParameters(for updater: SPUUpdater, sendingSystemProfile sendingProfile: Bool) -> [[String: String]] { [] }

    nonisolated func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        var summaries: [String: String] = [:]
        summaries["en"] = item.propertiesDictionary["modelplanSummaryEn"] as? String
        summaries["zh"] = item.propertiesDictionary["modelplanSummaryZh"] as? String
        let offer = AppUpdateOffer(buildVersion: item.versionString, displayVersion: item.displayVersionString,
                                   summaries: summaries)
        MainActor.assumeIsolated { owner?.observe(.found(offer)) }
    }

    nonisolated func updaterDidNotFindUpdate(_ updater: SPUUpdater) {
        MainActor.assumeIsolated { owner?.observe(.noUpdate) }
    }

    nonisolated func updater(_ updater: SPUUpdater, didAbortWithError error: any Error) {
        // Only a feed or archive that could not be reached or read is a failed check (Pulse's reading of
        // Sparkle's errors); "no update" arrives here too for a user-initiated check.
        let nsError = error as NSError
        let outcome: AppUpdateOutcome
        if nsError.domain == SUSparkleErrorDomain, nsError.code == Int(SUError.noUpdateError.rawValue) {
            outcome = .noUpdate
        } else if nsError.domain == NSURLErrorDomain || (nsError.domain == SUSparkleErrorDomain && [
            SUError.downloadError.rawValue, SUError.appcastParseError.rawValue, SUError.appcastError.rawValue,
        ].contains(Int32(nsError.code))) {
            outcome = .unreachable
        } else {
            outcome = .dismissed
        }
        MainActor.assumeIsolated { owner?.observe(outcome) }
    }

    /// A07: every cycle ends here, found or not; a channel switched during it is then asked.
    nonisolated func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: (any Error)?) {
        MainActor.assumeIsolated { owner?.sessionEnded() }
    }

    /// "Skip this version" in Sparkle's window: that version is no longer offered, so the row and the lamp clear.
    nonisolated func updater(_ updater: SPUUpdater, userDidMake choice: SPUUserUpdateChoice, forUpdate updateItem: SUAppcastItem,
                             state: SPUUserUpdateState) {
        guard choice == .skip else { return }
        let skipped = AppUpdateOffer(buildVersion: updateItem.versionString, displayVersion: updateItem.displayVersionString)
        MainActor.assumeIsolated { owner?.observe(.skipped(skipped)) }
    }

    // Gentle reminders (Sparkle 2, background apps): a scheduled find never pops a window over the user's work.
    // The app's Alerts row opens the same update window as "Check for Updates" in General.
    nonisolated var supportsGentleScheduledUpdateReminders: Bool { true }

    /// R1393-7: a scheduled find never shows Sparkle's window, in either focus state.
    /// Only "Check for updates" (a user-initiated check, which never comes through here) shows Sparkle's UI.
    nonisolated func standardUserDriverShouldHandleShowingScheduledUpdate(_ update: SUAppcastItem,
                                                                          andInImmediateFocus immediateFocus: Bool) -> Bool {
        AppUpdateSchedule.showsScheduledWindow(immediateFocus: immediateFocus)
    }
}
#endif
