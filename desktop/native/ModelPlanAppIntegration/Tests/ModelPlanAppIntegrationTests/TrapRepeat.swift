// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import XCTest
@testable import ModelPlanAppIntegration
final class TrapRepeat00: EngineRowsEntryTests {}
final class TrapRepeat01: EngineRowsEntryTests {}
final class TrapRepeat02: EngineRowsEntryTests {}
final class TrapRepeat03: EngineRowsEntryTests {}
final class TrapRepeat04: EngineRowsEntryTests {}
final class TrapRepeat05: EngineRowsEntryTests {}
final class TrapRepeat06: EngineRowsEntryTests {}
final class TrapRepeat07: EngineRowsEntryTests {}
final class TrapRepeat08: EngineRowsEntryTests {}
final class TrapRepeat09: EngineRowsEntryTests {}
final class TrapRepeat10: EngineRowsEntryTests {}
final class TrapRepeat11: EngineRowsEntryTests {}
final class TrapRepeat12: EngineRowsEntryTests {}
final class TrapRepeat13: EngineRowsEntryTests {}
final class TrapRepeat14: EngineRowsEntryTests {}
final class TrapRepeat15: EngineRowsEntryTests {}
final class TrapRepeat16: EngineRowsEntryTests {}
final class TrapRepeat17: EngineRowsEntryTests {}
final class TrapRepeat18: EngineRowsEntryTests {}
final class TrapRepeat19: EngineRowsEntryTests {}
final class TrapRepeat20: EngineRowsEntryTests {}
final class TrapRepeat21: EngineRowsEntryTests {}
final class TrapRepeat22: EngineRowsEntryTests {}
final class TrapRepeat23: EngineRowsEntryTests {}
final class TrapRepeat24: EngineRowsEntryTests {}
final class TrapRepeat25: EngineRowsEntryTests {}
final class TrapRepeat26: EngineRowsEntryTests {}
final class TrapRepeat27: EngineRowsEntryTests {}
final class TrapRepeat28: EngineRowsEntryTests {}
final class TrapRepeat29: EngineRowsEntryTests {}
final class TrapRepeat30: EngineRowsEntryTests {}
final class TrapRepeat31: EngineRowsEntryTests {}
final class TrapRepeat32: EngineRowsEntryTests {}
final class TrapRepeat33: EngineRowsEntryTests {}
final class TrapRepeat34: EngineRowsEntryTests {}
final class TrapRepeat35: EngineRowsEntryTests {}
final class TrapRepeat36: EngineRowsEntryTests {}
final class TrapRepeat37: EngineRowsEntryTests {}
final class TrapRepeat38: EngineRowsEntryTests {}
final class TrapRepeat39: EngineRowsEntryTests {}
final class TrapRepeat40: EngineRowsEntryTests {}
final class TrapRepeat41: EngineRowsEntryTests {}
final class TrapRepeat42: EngineRowsEntryTests {}
final class TrapRepeat43: EngineRowsEntryTests {}
final class TrapRepeat44: EngineRowsEntryTests {}
final class TrapRepeat45: EngineRowsEntryTests {}
final class TrapRepeat46: EngineRowsEntryTests {}
final class TrapRepeat47: EngineRowsEntryTests {}
final class TrapRepeat48: EngineRowsEntryTests {}
final class TrapRepeat49: EngineRowsEntryTests {}
final class TrapRepeat50: EngineRowsEntryTests {}
final class TrapRepeat51: EngineRowsEntryTests {}
final class TrapRepeat52: EngineRowsEntryTests {}
final class TrapRepeat53: EngineRowsEntryTests {}
final class TrapRepeat54: EngineRowsEntryTests {}
final class TrapRepeat55: EngineRowsEntryTests {}
final class TrapRepeat56: EngineRowsEntryTests {}
final class TrapRepeat57: EngineRowsEntryTests {}
final class TrapRepeat58: EngineRowsEntryTests {}
final class TrapRepeat59: EngineRowsEntryTests {}

/// Drops the last reference to an app with an open Settings window on another thread.
@MainActor final class TrapOffMainTests: XCTestCase {
    private final class Box: @unchecked Sendable { var value: AnyObject?; init(_ value: AnyObject) { self.value = value } }
    func testAppReleasedOffMain() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let (box, seen) = try await make(profile)
        print("TRAP retained before the release:", seen.value != nil)
        await Task.detached { box.value = nil }.value
        print("TRAP retained after the release:", seen.value != nil)
        try await Task.sleep(for: .milliseconds(300))
        print("TRAP retained later:", seen.value != nil)
    }
    private final class Seen { weak var value: AnyObject?; init(_ value: AnyObject) { self.value = value } }
    private func make(_ profile: URL) async throws -> (Box, Seen) {
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store,
            createsNativePanels: false, activateSettings: {})
        await app.prepare()
        await app.settingsHost.present(paneID: "subscriptions", teSubscriptionsAllowed: false)
        app.settingsHost.suspend()
        await app.composition.stop()
        return (Box(app), Seen(app))
    }
}
