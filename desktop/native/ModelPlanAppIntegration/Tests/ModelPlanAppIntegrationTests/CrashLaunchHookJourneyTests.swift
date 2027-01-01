// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// macrevb-1392-8: the AppKit launch journey (real applicationDidFinishLaunching, activation policy, status item) for the
/// restart prompt. It uses window-server APIs, so it runs on the GUI lane; the headless observations live in MenuHostDispatchJourneyTests.
@MainActor final class CrashLaunchHookJourneyTests: XCTestCase {
    private func makeApp(languages: [String] = ["en"]) throws -> EngineDockMenuApplication {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("menu-host-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        return EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: languages),
            createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment,
            makeClient: { _, store in SettingsJourneyClient(store: store, rows: rows) }, activateSettings: {})
    }

    /// macrevb-1392-4: the shipped launch hook runs the restart check. Each launch is a fresh app on the same synthetic
    /// marker; the prompt and the browser are observed only.
    func testLaunchHookAsksOnceAfterAnUnexpectedQuitOnly() async throws {
        let application = NSApplication.shared
        let previousMenu = application.mainMenu, previousPolicy = application.activationPolicy()
        defer { application.mainMenu = previousMenu; application.setActivationPolicy(previousPolicy) }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crash-launch-" + UUID().uuidString, isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        let marker = UncleanQuitMarker(directory: dir)
        let boot = Date(timeIntervalSince1970: 1_800_000_000)
        var prompts = 0, opened: [URL] = []
        /// Launches through applicationDidFinishLaunching, lets the check run, then quits cleanly or not.
        func run(boot: Date, cleanQuit: Bool, expectPrompt: Bool = false) async throws {
            let app = try makeApp()
            app.openPublicURL = { opened.append($0) }
            app.confirmFeedback = { _, _, reply in reply(true) }
            app.crashPrompt = { _ in prompts += 1; return .dismiss }
            app.crashCheckLaunch = { EngineDockMenuApplication.CrashCheckLaunch(marker: marker, bootTime: boot, delay: .milliseconds(1)) }
            app.setActivityPaused(true)
            app.applicationDidFinishLaunching(.init(name: NSApplication.didFinishLaunchingNotification, object: application))
            let before = prompts
            let end = ContinuousClock.now + .seconds(expectPrompt ? 20 : 0.3)
            while !(expectPrompt && prompts > before), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
            await app.prepareForTermination()
            app.removeStatusItem()
            if cleanQuit { app.applicationWillTerminate(.init(name: NSApplication.willTerminateNotification, object: application)) }
        }
        try await run(boot: boot, cleanQuit: false)
        XCTAssertEqual(prompts, 0, "first launch, no prompt")
        XCTAssertTrue(FileManager.default.fileExists(atPath: marker.url.path), "the launch hook wrote the marker")
        try await run(boot: boot, cleanQuit: true, expectPrompt: true)
        XCTAssertEqual(prompts, 1, "same-boot restart after an unexpected quit asks once")
        XCTAssertTrue(opened.isEmpty, "dismiss opens no browser")
        XCTAssertFalse(FileManager.default.fileExists(atPath: marker.url.path), "a clean quit removes the marker")
        try await run(boot: boot, cleanQuit: false)
        XCTAssertEqual(prompts, 1, "after a clean quit, no prompt")
        try await run(boot: boot.addingTimeInterval(600), cleanQuit: true)
        XCTAssertEqual(prompts, 1, "after a reboot, no prompt")
        XCTAssertTrue(opened.isEmpty)
    }

    /// Ends the open modal session with `code`. Outside an event the loop looks at its answer only after the next one.
    private func answer(_ code: NSApplication.ModalResponse) {
        guard NSApplication.shared.modalWindow != nil else { return }
        NSApplication.shared.stopModal(withCode: code)
        if let wake = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0,
                                         windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
            NSApplication.shared.postEvent(wake, atStart: true)
        }
    }

    /// #4053: the shipped question, not a stand-in. This test is main-actor work itself: it only sees the open question and
    /// can answer it because the question leaves the main actor running.
    func testTheShippedQuestionLeavesTheAppRunningAndItsAnswerIsFollowed() async throws {
        let application = NSApplication.shared
        for (code, links, exports) in [(NSApplication.ModalResponse.alertFirstButtonReturn, 1, 0),
                                       (.alertSecondButtonReturn, 0, 1), (.alertThirdButtonReturn, 0, 0)] {
            let app = try makeApp(); defer { app.composition.dock.close() }
            var opened = 0, exported = 0
            app.openPublicURL = { _ in opened += 1 }
            app.confirmFeedback = { _, _, reply in reply(true) }
            app.exportDiagnostics = { _, _, _ in exported += 1 }
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crash-open-" + UUID().uuidString, isDirectory: true)
            addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
            let marker = UncleanQuitMarker(directory: dir), boot = Date(timeIntervalSince1970: 1_800_000_000)
            XCTAssertFalse(marker.beginRun(bootTime: boot))
            // Beyond the wait below, so that a late question is seen before it is given up on.
            let giveUp = Timer(timeInterval: 25, repeats: false) { _ in MainActor.assumeIsolated { self.answer(.abort) } }
            RunLoop.main.add(giveUp, forMode: .modalPanel)
            defer { giveUp.invalidate() }
            let check = Task { await app.runCrashFeedbackCheck(marker: marker, bootTime: boot, delay: .milliseconds(1)) }
            var seen = false
            let end = ContinuousClock.now + .seconds(20)
            while true {
                seen = application.modalWindow != nil
                if seen || ContinuousClock.now >= end { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertTrue(seen, "main-actor work runs while the question is open")
            answer(code)
            await check.value
            XCTAssertEqual(opened, links, "\(code.rawValue)")
            XCTAssertEqual(exported, exports, "\(code.rawValue)")
        }
    }
}
