// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings

/// SWIFT-04: opening the preferences at launch. Seam only (behaviour unchanged): a failure is reported and the launch ends.
@MainActor public enum PreferencesBootstrap {
    public enum Choice: Equatable, Sendable { case retry, quit }
    public struct Message: Equatable, Sendable {
        public let title: String, body: String, retry: String, quit: String
    }
    public static let busyAttempts = 10
    public static let busyDelay: TimeInterval = 0.3

    public static func open<T>(attempts: Int = busyAttempts, delay: TimeInterval = busyDelay, _ open: () throws -> T,
                               wait: (TimeInterval) -> Void = { Thread.sleep(forTimeInterval: $0) },
                               report: (Error) -> Void = { _ in }, ask: (Error) -> Choice) -> T? {
        do { return try open() } catch { report(error); return nil }
    }

    public static func message(for error: Error, directory: URL, language: SettingsLanguage) -> Message {
        .init(title: "", body: "", retry: "", quit: "")
    }
}
