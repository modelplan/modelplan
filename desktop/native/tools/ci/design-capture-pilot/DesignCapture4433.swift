// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanTEShell
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

extension DesignCaptureWidget {
    /// Both editions start with identical legacy files and no shared settings document.
    func testHostedDesignCapture4433FirstStart() async throws {
        let out = try output()
        _ = NSApplication.shared
        let onboarding = try JSONSerialization.jsonObject(with: JSONEncoder().encode(OnboardingState.finished()))
        let legacy: [(group: String, edge: String, theme: String, language: String)] = [
            ("Beta07", "left", "night", "zh-CN"),
            ("Native", "right", "day", "en")
        ]
        for edition in [ProductionEdition.official, .neutral] {
            let support = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: support) }
            let root = support.appendingPathComponent("ModelPlan")
            for file in legacy {
                let directory = root.appendingPathComponent(file.group)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let preferences: [String: Any] = [
                    "dockEdge": file.edge, "theme": file.theme, "language": file.language,
                    "showDock": true, "autoHide": false, "onboarding": onboarding
                ]
                let data = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "preferences": preferences],
                                                      options: [.sortedKeys])
                try data.write(to: directory.appendingPathComponent("settings-v1.json"))
            }
            XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("settings.json").path))
            let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: support, edition: edition)
            let snapshot = await settings.snapshot()
            let official = edition == .official
            XCTAssertEqual(snapshot.preferences.dockEdge, official ? .left : .right)
            XCTAssertEqual(snapshot.preferences.te.appearance, official ? .night : .day)
            XCTAssertEqual(snapshot.preferences.language, official ? .chinese : .english)
            let prefix = "first-start-\(edition.rawValue)"
            try await withWidget(settings: settings, edition: edition) { app, desk in
                let dock = app.composition.dock
                let placement = try XCTUnwrap(dock.edgePresentation?.placement)
                XCTAssertEqual(placement.edge, official ? .left : .right)
                try capture(dock, desk, "widget", snapshot.preferences.dockEdge.rawValue, to: out, prefix: prefix)
                defer { app.settingsHost.suspend() }
                for (pane, section, name) in [("general", "section-general", "general"),
                                              ("appearance", "section-appearance", "appearance"),
                                              ("dock", "section-widget", "quota-bar")] {
                    await app.settingsHost.present(paneID: pane, origin: .userInitiated)
                    _ = try await SettingsWindowCaptureTests.captureWindow(app, key: section,
                        prepare: { view in
                            let frame = try XCTUnwrap(view as? TEWindowFrame)
                            XCTAssertEqual(frame.finish, official ? .black : .silver)
                        }, file: "\(prefix)-\(name).png", into: out)
                }
            }
        }
    }
}
