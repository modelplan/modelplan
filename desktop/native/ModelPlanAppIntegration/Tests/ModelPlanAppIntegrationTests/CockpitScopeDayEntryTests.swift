// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanCockpitWeb
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

#if MODELPLAN_TEST_ONLY_SPI
/// A synthetic page on the real bridge state: it reports what the app asks it to show and sends the
/// intents a person's clicks would send. No WebKit window.
@MainActor private final class ScopeDayPage: CockpitPageSurface {
    private let bridge: CockpitBridgeState
    var onReady: (() -> Void)?
    var onIntent: ((CockpitIntent) -> Void)?
    var onClosed: (() -> Void)?
    private(set) var data: WireCockpitData?
    private(set) var scopes: [String] = []
    var queryTicket: CockpitQueryTicket? { bridge.queryTicket }

    init(_ context: CockpitEngineContext) { bridge = .init(context: context) }

    func open() {
        do {
            let raw = try bridge.load(.init(theme: .night, locale: .en, profile: .full, redBelow: 25),
                shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
            var value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
            value["appearance"] = nil
            value["shell"] = nil
            value["redBelow"] = nil; value["yellowBelow"] = nil; value["showUsedPercent"] = nil; value["showAllModels"] = nil
            value["type"] = "ready"
            value["sequence"] = "1"
            value["appearanceVersion"] = 2
            value["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
            let message = String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
            _ = try bridge.accept(message, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
            onReady?()
        } catch { XCTFail("Synthetic page failed to become ready: \(error)") }
    }
    func updateScope(_ key: String) { scopes.append(key) }
    private(set) var ranges: [CockpitRange] = []
    /// CKP-SHELL-50: the app hands its range over before the page loads.
    func updateRange(_ value: CockpitRange) { ranges.append(value) }
    func display(_ data: WireCockpitData, ticket: CockpitQueryTicket) { self.data = data }
    func clearPrivateViews(adopting context: CockpitEngineContext?) async { data = nil; _ = try? bridge.clear(adopting: context) }
    private(set) var closed = false
    func discard() { closed = true; bridge.dispose(); onClosed?() }

    /// The engine key of the first displayed subscription (a tool row with no account is skipped), as the page names it: its verified reference,
    /// otherwise its row and route.
    var firstMemberKey: String? {
        guard let data, let row = data.projection.rows.first(where: { !$0.accounts.isEmpty }), let account = row.accounts.first else { return nil }
        let verified = Set(data.subscriptions.map(\.subscriptionRef))
        if let ref = account.subscriptionRef, verified.contains(ref) { return ref }
        return row.id + "#" + account.route.rawValue
    }
}

extension CommunityCockpitEntryTests {
    /// CKP-SHELL-50 (supersedes CKP-ENTRY-04): through the normal entry and the real app-server, a scope and a range
    /// chosen in the cockpit are still selected when it is opened again, after quitting and reopening the app, and on
    /// a later day. The range reaches each new page before it loads.
    @MainActor func testNormalEntryKeepsTheScopeAndRangeAcrossRestartsAndDays() async throws {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_U11_TEST_CLI"],
              FileManager.default.isExecutableFile(atPath: path) else {
            throw XCTSkip("The real synthetic-test CLI is not available")
        }
        let helper = URL(fileURLWithPath: path)
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("cockpit-scope-day-" + UUID().uuidString)
        let config = home.appendingPathComponent(".config/modelplan")
        try FileManager.default.createDirectory(at: config, withIntermediateDirectories: true)
        // The local-history grant needs a Codex home and the observed cache, as in the details journey.
        try FileManager.default.createDirectory(at: home.appendingPathComponent(".codex"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: home.appendingPathComponent("Library/Caches/modelplan/observed"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let environment = ["HOME": home.path, "TMPDIR": home.path, "PATH": "/usr/bin:/bin", "LANG": "C"]
        func command(_ arguments: [String], input: [String: Any]? = nil) async throws -> [String: Any] {
            let process = Process(), output = Pipe()
            process.executableURL = helper
            process.arguments = arguments
            process.environment = environment
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            let stdin = input.map { _ in Pipe() }
            process.standardInput = stdin ?? FileHandle.nullDevice
            try process.run()
            if let input, let stdin {
                try stdin.fileHandleForWriting.write(contentsOf: JSONSerialization.data(withJSONObject: input))
                try stdin.fileHandleForWriting.close()
            }
            let deadline = ContinuousClock.now + .seconds(5)
            while process.isRunning && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
            if process.isRunning { process.terminate(); throw CocoaError(.fileReadUnknown) }
            XCTAssertEqual(process.terminationStatus, 0, arguments.joined(separator: " "))
            return try XCTUnwrap(JSONSerialization.jsonObject(with: output.fileHandleForReading.readDataToEndOfFile()) as? [String: Any])
        }
        // The cockpit query needs a consent decision; grant the same synthetic local scope as the details journey.
        _ = try await command(["consent", "init", "--json"])
        let before = try await command(["consent", "--json"])
        _ = try await command(["consent", "grant", "--json"], input: [
            "requestId": UUID().uuidString.lowercased(), "expectStoreEpoch": try XCTUnwrap(before["storeEpoch"] as? String),
            "expectGeneration": try XCTUnwrap(before["generation"] as? Int),
            "consentTextVersion": try XCTUnwrap(before["consentTextVersion"] as? Int),
            "allow": ["codex.local_history"], "deny": [String]()
        ])
        // The real producer reads local.json as declared quota, with no provider credentials or calls.
        let iso = ISO8601DateFormatter(), real = Date()
        let fixture: [String: Any] = ["schemaVersion": 1, "plans": [["planId": "synthetic-scope-day"]], "windows": [[
            "planId": "synthetic-scope-day", "kind": "five_hour", "remainingPercent": 61, "resetMode": "rolling",
            "observedAt": iso.string(from: real.addingTimeInterval(-15)), "resetAt": iso.string(from: real.addingTimeInterval(7_200))
        ]]]
        try JSONSerialization.data(withJSONObject: fixture).write(to: config.appendingPathComponent("local.json"), options: .atomic)

        var pages: [ScopeDayPage] = []
        let previousFactory = CommunityCockpitApplicationFactory.verificationPageFactory
        CommunityCockpitApplicationFactory.verificationPageFactory = { context in
            let page = ScopeDayPage(context)
            pages.append(page)
            return page
        }
        defer { CommunityCockpitApplicationFactory.verificationPageFactory = previousFactory }
        // The app's clock: noon today, moved only by the test.
        let noon = try XCTUnwrap(Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: Date()))
        var wall = noon
        // Each launch is a new app on the same profile, as after quitting and reopening it (D64).
        func launch() async throws -> (EngineDockMenuApplication, SettingsStore) {
            let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: home, preferredLanguages: ["en"])
            let app = EngineRowsEntry.make(configuration: .init(executableURL: helper, applicationVersion: "synthetic-scope-day",
                allowedEnvironment: environment, offline: true, readOnly: true), settingsStore: settings,
                createsNativePanels: false, cockpitEntryEnabled: true, deadlineNow: { wall })
            await app.prepare()
            await app.composition.start()
            return (app, settings)
        }
        var (app, settings) = try await launch()

        func openAndWaitForData() async throws -> ScopeDayPage {
            let before = pages.count
            app.showConsole()
            let deadline = ContinuousClock.now + .seconds(30)
            while (pages.count == before || pages.last?.data == nil) && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(pages.count, before + 1, "Each open after a close builds a new page")
            let page = try XCTUnwrap(pages.last)
            XCTAssertNotNil(page.data, "The real cockpit response must reach the page")
            return page
        }
        func close(_ page: ScopeDayPage) {
            // The page's close key: the app routes it to the coordinator's normal close.
            page.onIntent?(.close)
            XCTAssertTrue(page.closed, "The close key closes the page")
        }

        do {
            let first = try await openAndWaitForData()
            XCTAssertEqual(first.scopes.first, "all", "A fresh app opens at All")
            let key = try XCTUnwrap(first.firstMemberKey, "The real response must list the synthetic subscription")
            first.onIntent?(.scopeSelect(key))
            XCTAssertEqual(first.scopes.last, key, "The selected engine key scopes the open page")
            close(first)

            wall = noon.addingTimeInterval(6 * 3600)
            let later = try await openAndWaitForData()
            XCTAssertEqual(later.scopes.first, key, "Opened again later the same day, the scope is remembered")
            XCTAssertEqual(later.scopes.last, key, "The fresh response keeps the remembered scope")
            close(later)

            // D64: quit and reopen the app the same day; the scope comes back.
            XCTAssertTrue(FileManager.default.fileExists(atPath: settings.directory.appendingPathComponent("cockpit-scope.json").path),
                          "The chosen scope is kept beside the settings")
            await app.composition.stop()
            wall = noon.addingTimeInterval(6.5 * 3600)
            (app, settings) = try await launch()
            let relaunched = try await openAndWaitForData()
            XCTAssertEqual(relaunched.scopes.first, key, "Reopened the same day after quitting, the scope is remembered")
            XCTAssertEqual(relaunched.scopes.last, key, "The fresh response keeps the restored scope")
            close(relaunched)

            wall = noon.addingTimeInterval(24 * 3600)
            let nextDay = try await openAndWaitForData()
            XCTAssertEqual(nextDay.scopes.first, key, "CKP-SHELL-50: the next day keeps the scope")
            XCTAssertEqual(nextDay.scopes.last, key)
            // MENU-52: the page's range key asks the app; the app keeps it for every surface.
            XCTAssertEqual(nextDay.ranges.first, .sevenDays, "A fresh profile starts at 7d")
            nextDay.onIntent?(.rangeSelect(.thirtyDays))
            XCTAssertEqual(app.cockpitRange.value, .thirtyDays)
            XCTAssertEqual(nextDay.ranges.last, .thirtyDays, "The app echoes the range to the open page")
            close(nextDay)

            // A launch on a later day restores both.
            await app.composition.stop()
            wall = noon.addingTimeInterval(49 * 3600)
            (app, settings) = try await launch()
            XCTAssertEqual(app.cockpitRange.value, .thirtyDays, "The range is kept across a restart")
            let laterDay = try await openAndWaitForData()
            XCTAssertEqual(laterDay.scopes.first, key, "A restart on a later day keeps the scope")
            XCTAssertEqual(laterDay.ranges.first, .thirtyDays, "The page has the range before it loads")
            close(laterDay)
            await app.composition.stop()
        } catch {
            await app.composition.stop()
            throw error
        }
    }
}
#endif
