// Copyright (c) 2026 qunqin24. Licensed under the Apache License, Version 2.0.
// ModelPlan adaptation: explicit requests only; no UserDefaults default-on,
// LaunchAgents, adoption or path repair. Requested choice stays in Settings.
import Foundation
import ServiceManagement

public enum PulseLoginState: Equatable, Sendable { case on, off, needsApproval, unavailable }
public enum PulseLoginOrigin: Sendable { case explicitUserChoice, firstRunCompletion, restoration, systemObservation }
public enum PulseLoginResult: Equatable, Sendable {
    case unchanged(PulseLoginState), performed(PulseLoginState), failed(PulseLoginState), unsupported
}
@MainActor public protocol PulseLoginService: AnyObject {
    var state: PulseLoginState { get }
    func register() throws
    func unregister() throws
    /// True only when SMAppService reports `.notFound` (typically the app is not in /Applications).
    var isNotFound: Bool { get }
}
extension PulseLoginService { public var isNotFound: Bool { false } }
@MainActor private final class MainAppLoginService: PulseLoginService {
    var state: PulseLoginState {
        switch SMAppService.mainApp.status {
        case .enabled: return .on
        case .notRegistered: return .off
        case .requiresApproval: return .needsApproval
        case .notFound: return .unavailable
        @unknown default: return .unavailable
        }
    }
    var isNotFound: Bool { SMAppService.mainApp.status == .notFound }
    func register() throws { try SMAppService.mainApp.register() }
    func unregister() throws { try SMAppService.mainApp.unregister() }
}

/// Where the running bundle lives. This, not SMAppService's `.notFound` (which macOS also returns for a
/// real /Applications copy whose Launch Services record is stale or unsigned), decides the "not in Applications" copy.
public enum BundleLocation: Equatable, Sendable {
    case applications, userApplications, translocated, elsewhere, unknown
    public var isOutsideApplications: Bool { self == .translocated || self == .elsewhere }
    public var isInstalledInApplications: Bool { self == .applications || self == .userApplications }
    /// Normalizes symlinks (/var -> /private/var), "..", and the /System/Volumes/Data firmlink prefix before comparing.
    public static func classify(path: String, home: String = NSHomeDirectory()) -> BundleLocation {
        guard !path.isEmpty else { return .unknown }
        func normal(_ raw: String) -> String {
            // Resolve the deepest ancestor that exists (resolvingSymlinksInPath leaves a path alone when its last item is missing).
            var base = URL(fileURLWithPath: raw).standardized, tail: [String] = []
            while base.path != "/", !FileManager.default.fileExists(atPath: base.path) {
                tail.insert(base.lastPathComponent, at: 0); base.deleteLastPathComponent()
            }
            var p = tail.reduce(base.resolvingSymlinksInPath()) { $0.appendingPathComponent($1) }.path
            if p.hasPrefix("/System/Volumes/Data/") { p.removeFirst("/System/Volumes/Data".count) }
            return p
        }
        let marker = "/AppTranslocation/"
        let p = normal(path)
        // Translocation lives only under the per-user temp area (/private/var/folders/..., also seen as /var/folders/...);
        // a folder merely named AppTranslocation inside Applications is an ordinary install.
        let temp = p.hasPrefix("/var/") ? "/private" + p : p
        if temp.hasPrefix("/private/var/folders/"), temp.contains(marker) { return .translocated }
        func under(_ dir: String) -> Bool { p.range(of: dir.hasSuffix("/") ? dir : dir + "/", options: [.anchored, .caseInsensitive]) != nil }
        if under("/Applications") { return .applications }
        if !home.isEmpty, under(normal(home) + "/Applications") { return .userApplications }
        return .elsewhere
    }
}

/// Opens System Settings > Login Items (SMAppService keeps this call out of the app-integration sources).
@MainActor public func openLoginItemsSettings() { SMAppService.openSystemSettingsLoginItems() }

/// Modern app-bundle route only. Bare executables report unsupported and never
/// write a LaunchAgent. Neither initialization nor observation registers anything.
@MainActor public final class PulseLoginItem {
    private let isAppBundle: Bool
    private let service: any PulseLoginService
    public let location: BundleLocation
    public init(isAppBundle: Bool, service: any PulseLoginService, location: BundleLocation = .unknown) {
        self.isAppBundle = isAppBundle; self.service = service; self.location = location
    }
    public convenience init(bundle: Bundle = .main) {
        self.init(isAppBundle: bundle.bundleIdentifier != nil && bundle.bundlePath.hasSuffix(".app"),
                  service: MainAppLoginService(), location: .classify(path: bundle.bundleURL.path))
    }
    /// Why the last register attempt did not leave the item enabled (the thrown error, or the status read back).
    public private(set) var failureReason: String?
    /// SMAppService.mainApp reports `.notFound` before the first register() even for a correctly placed app (Apple documents
    /// it as "no registered item for this app"). In /Applications or ~/Applications that is just "not registered yet", the
    /// LaunchAtLogin/CodexBar pattern: stay switchable and let register() decide.
    private var observed: PulseLoginState {
        let value = service.state
        if value == .unavailable, service.isNotFound, location.isInstalledInApplications { return .off }
        // A copy outside Applications must never be registerable, whatever the system says (.notRegistered included).
        // An item that is already on or awaiting approval stays visible so it can still be switched off.
        if value == .off, location.isOutsideApplications { return .unavailable }
        return value
    }
    public var state: PulseLoginState { isAppBundle ? observed : .unavailable }
    /// D87 / G3-69: the system said the app was not found, as opposed to any other unavailable cause.
    public var isNotFound: Bool { isAppBundle && location == .elsewhere && observed == .unavailable }
    /// Launched from a quarantined copy macOS runs from a randomized read-only path.
    public var isTranslocated: Bool { isAppBundle && location == .translocated }
    public func request(enabled: Bool, origin: PulseLoginOrigin) -> PulseLoginResult {
        guard isAppBundle else { return .unsupported }
        let observed = self.observed
        guard origin == .explicitUserChoice || origin == .firstRunCompletion else { return .unchanged(observed) }
        switch (observed, enabled) {
        case (.off, true), (.on, false), (.needsApproval, false): break
        case (.unavailable, _): return .unsupported
        default: return .unchanged(observed)
        }
        do {
            if enabled { try service.register() } else { try service.unregister() }
            // Approval-required and externally changed state are reported as
            // observed, never converted optimistically into enabled/disabled.
            let after = self.observed
            if enabled, after != .on, after != .needsApproval {
                failureReason = "macOS did not enable the login item (status: \(after))."
                return .failed(after)
            }
            failureReason = nil
            return .performed(after)
        } catch { failureReason = error.localizedDescription; return .failed(self.observed) }
    }
}
