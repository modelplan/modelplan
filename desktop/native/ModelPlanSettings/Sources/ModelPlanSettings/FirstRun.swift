// SPDX-License-Identifier: MIT
import Foundation

public enum LoginRequestReason: Equatable, Sendable { case explicitUserChoice, restoration, systemObservation }
public enum LoginServicePolicy {
    /// No automatic repair of an externally disabled item, and no pretend approval success.
    public static func request(choice: Bool, observed: LoginServiceState, reason: LoginRequestReason) -> SettingsActionRequest? {
        guard reason == .explicitUserChoice else { return nil }
        switch (observed, choice) {
        case (.notRegistered, true): return .setLoginEnabled(true)
        case (.enabled, false), (.requiresApproval, false): return .setLoginEnabled(false)
        default: return nil
        }
    }
}
public struct LoginChoiceCommit: Sendable {
    public let snapshot: SettingsSnapshot
    public let observedState: LoginServiceState
    public let request: SettingsActionRequest?
    /// Consumers must check this revision again before acting on an async/stale request.
    public var revision: UInt64 { snapshot.revision }
}

public extension SettingsStore {
    func commitOpenAtLogin(_ enabled: Bool, capabilities: SettingsCapabilities, expectedRevision: UInt64) throws -> LoginChoiceCommit {
        let saved = try update(expectedRevision: expectedRevision) { $0.openAtLogin = enabled }
        return .init(snapshot: saved, observedState: capabilities.login,
                     request: LoginServicePolicy.request(choice: enabled, observed: capabilities.login, reason: .explicitUserChoice))
    }
    /// #2976: the first-run page was shown, so it is not shown by itself again. The page asks nothing about the login item,
    /// so nothing is registered: the setting says what the system has now.
    func recordFirstRunShown(login: LoginServiceState, expectedRevision: UInt64) throws -> SettingsSnapshot {
        guard onboardingDefinition == .task65 else { throw SettingsError.invalidPreference }
        return try update(expectedRevision: expectedRevision) { p in
            p.openAtLogin = login == .enabled || login == .requiresApproval
            p.onboarding = OnboardingState(definition: .task65)
            p.onboarding.next(in: .task65)
        }
    }
}

public extension SettingsStore {
    /// After success, the app resets the one shared in-memory scheduler's budgets/dwell as well.
    func resetFirstUseHints(expectedRevision: UInt64) throws -> SettingsSnapshot {
        try update(expectedRevision: expectedRevision) { $0.helpHints = .init() }
    }
}
