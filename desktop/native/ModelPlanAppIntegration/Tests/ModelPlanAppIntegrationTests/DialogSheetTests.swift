// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanDock
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanEngineClient
@testable import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// #2997: the parent window of each dialog is the calling window, and a finished export leaves Settings usable.
@MainActor final class DialogSheetTests: XCTestCase {
    /// Stands in for AppKit's sheets: records each dialog's parent, confirms the disclosure and picks `destination`.
    private final class Recorder {
        var alertParents: [NSWindow?] = [], saveParents: [NSWindow?] = []
        var destination: URL?
        var surface: DialogSurface {
            DialogSurface(alert: { [self] _, window, reply in alertParents.append(window); reply(.alertFirstButtonReturn) },
                          save: { [self] _, window, reply in saveParents.append(window); reply(destination) })
        }
    }

    private func folder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("dialog-sheets-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return folder
    }

    private func window() -> NSWindow {
        let window = NSWindow(contentRect: .init(x: 80, y: 80, width: 480, height: 320), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        tearDownOnMain { window.orderOut(nil); window.close() }
        return window
    }

    func testEveryExportDialogHangsFromTheCallingWindowAndTheResultAsksNothing() async throws {
        let folder = try folder(), calling = window(), recorder = Recorder()
        recorder.destination = folder.appendingPathComponent("diagnostics.zip")
        let done = expectation(description: "saved")
        var saved: URL?
        DiagnosticsExportFlow.present(language: .english, window: calling, dialogs: recorder.surface,
            inputs: { DiagnosticsBundleInputs(logFiles: [], crashReports: folder, helper: nil, helperEnvironment: [:], summary: "synthetic") },
            saved: { saved = $0; done.fulfill() })
        await fulfillment(of: [done], timeout: 30)
        XCTAssertEqual(saved, recorder.destination)
        XCTAssertTrue(FileManager.default.fileExists(atPath: try XCTUnwrap(saved).path))
        XCTAssertEqual(recorder.alertParents.count, 1, "the disclosure only: a saved file opens no dialog")
        XCTAssertEqual(recorder.saveParents.count, 1)
        XCTAssertTrue((recorder.alertParents + recorder.saveParents).allSatisfy { $0 === calling })
    }

    func testAFailedExportIsASheetOnTheCallingWindow() async throws {
        let folder = try folder(), calling = window(), recorder = Recorder()
        recorder.destination = folder.appendingPathComponent("missing/diagnostics.zip")
        DiagnosticsExportFlow.present(language: .english, window: calling, dialogs: recorder.surface,
            inputs: { DiagnosticsBundleInputs(logFiles: [], crashReports: folder, helper: nil, helperEnvironment: [:], summary: "synthetic") },
            saved: { _ in XCTFail("nothing was saved") })
        for _ in 0..<600 where recorder.alertParents.count < 2 { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(recorder.alertParents.count, 2, "the disclosure, then the failure")
        XCTAssertTrue(recorder.alertParents.allSatisfy { $0 === calling })
    }

    func testSettingsActionsPassTheSettingsWindowAndASavedFileLeavesItUsable() async throws {
        let profile = try folder()
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic",
                                               allowedEnvironment: [:], offline: true, readOnly: true)
        let app = EngineRowsEntry.make(configuration: config,
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en-US"]),
            createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        defer { app.composition.dock.close() }
        var exportParents: [NSWindow?] = [], cacheParents: [NSWindow?] = [], feedbackParents: [NSWindow?] = [], revealed: [URL] = []
        app.exportDiagnostics = { _, _, window in exportParents.append(window) }
        app.confirmClearAppCache = { _, window, reply in cacheParents.append(window); reply(false) }
        app.confirmFeedback = { _, window, reply in feedbackParents.append(window); reply(false) }
        app.revealInFinder = { revealed.append($0) }
        tearDownOnMain { app.settingsHost.suspend() }
        await app.prepare()
        await app.settingsHost.present(paneID: "about", origin: .userInitiated)
        let settings = try XCTUnwrap(app.settingsHost.window)
        let editor = app.settingsHost.application.editor
        try editor.request(.exportDiagnostics)
        try editor.request(.clearAppCache)
        try editor.request(.openLink(.feedback))
        XCTAssertEqual(exportParents.count, 1); XCTAssertEqual(cacheParents.count, 1); XCTAssertEqual(feedbackParents.count, 1)
        XCTAssertTrue((exportParents + cacheParents + feedbackParents).allSatisfy { $0 === settings })

        let file = profile.appendingPathComponent("diagnostics.zip")
        app.diagnosticsExportSaved(file, from: settings)
        XCTAssertEqual(editor.context.diagnosticsExportFile, file)
        XCTAssertNil(settings.attachedSheet, "no result dialog")
        XCTAssertNil(NSApp.modalWindow, "Settings stays usable")
        try editor.request(.showExportedDiagnostics)
        XCTAssertEqual(revealed, [file])
        await app.composition.stop()
    }

    private final class Measures: @unchecked Sendable {
        private let lock = NSLock()
        private var taken = 0
        var count: Int { lock.lock(); defer { lock.unlock() }; return taken }
        func take() { lock.lock(); defer { lock.unlock() }; taken += 1 }
    }

    private func button(_ label: String, in view: NSView) -> NSButton? {
        if let button = view as? NSButton, button.accessibilityLabel() == label { return button }
        return view.subviews.lazy.compactMap { self.button(label, in: $0) }.first
    }

    func testTheAppCacheSizeIsReadAgainOnceItsSheetIsAnswered() async throws {
        let store = try SettingsStore(url: try folder().appendingPathComponent("preferences.json"))
        try await store.update { $0.language = .english }
        let editor = SettingsEditor(store: store); await editor.reload()
        var context = editor.context; context.capabilities.appCacheClearAvailable = true; editor.update(context: context)
        let calling = window(); calling.orderFront(nil)
        let alert = NSAlert(); alert.addButton(withTitle: "Clear")
        tearDownOnMain {
            let sheet = alert.window
            if calling.attachedSheet === sheet { calling.endSheet(sheet, returnCode: .cancel) }
            sheet.orderOut(nil)
            sheet.close()
        }
        editor.onHostRequest = { _ in AppDialog.show(alert, for: calling) }
        let measures = Measures()
        let privacy = TEPrivacySection(editor: editor, finish: .silver, measureCache: { measures.take(); return 1 })
        calling.contentView?.addSubview(privacy.page)
        try XCTUnwrap(button("Clear the app cache", in: privacy.page)).performClick(nil)
        XCTAssertNotNil(calling.attachedSheet)
        for _ in 0..<200 where measures.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(200))
        let whileAsking = measures.count
        calling.endSheet(alert.window, returnCode: .alertFirstButtonReturn)
        for _ in 0..<500 where measures.count == whileAsking { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertGreaterThan(measures.count, whileAsking)
    }

    func testAPluginTurnOffAskedOnTheCockpitHangsFromTheCockpit() async throws {
        let coordinator = EngineCockpitCoordinator { _ in throw CockpitBridgeError.unavailable }
        let bridge = await CockpitPluginBridge.load(directory: try folder(), coordinator: coordinator)
        let closer = CockpitPluginCloser(model: bridge.model, language: { .english })
        var parents: [NSWindow?] = []
        closer.presenter = { _, window in parents.append(window); return false }
        let cockpit = window()
        bridge.closer = closer
        bridge.pageWindow = { cockpit }
        coordinator.onPluginClose?("resources")
        for _ in 0..<200 where parents.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(parents.count, 1)
        XCTAssertTrue(parents.first.flatMap { $0 } === cockpit)
    }
}
