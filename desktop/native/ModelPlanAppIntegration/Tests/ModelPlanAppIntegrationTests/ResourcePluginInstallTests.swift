// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanResources
@testable import ModelPlanAppIntegration

/// The packaged entry and fixtures use the default. An explicit resource surface can opt in.
@MainActor final class ResourcePluginInstallTests: XCTestCase {
    private func make(installs: Bool?, reader: (() -> ResourceReader)? = nil) async throws -> EngineDockMenuApplication {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("resource-install-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.autoHide = false }
        var choices = CockpitPluginPreferences()
        XCTAssertTrue(choices.apply(.setSetting("resources", "intervalSeconds", 2)))
        try await CockpitPluginStore(directory: root).save(choices)
        let configuration = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic",
                                                      allowedEnvironment: [:], offline: true, readOnly: true)
        if let installs {
            return EngineRowsEntry.make(configuration: configuration, settingsStore: store, createsNativePanels: false,
                                        dockEnvironment: normalEntryTestEnvironment, installsResourcePlugin: installs, resourceReader: reader, activateSettings: {})
        }
        return EngineRowsEntry.make(configuration: configuration, settingsStore: store, createsNativePanels: false,
                                    dockEnvironment: normalEntryTestEnvironment, resourceReader: reader, activateSettings: {})
    }

    func testAFixtureAppLeavesTheResourcePluginOut() async throws {
        let app = try await make(installs: nil)
        await app.prepare(); app.allowDockPresentation()
        let dock = app.composition.dock; defer { dock.close() }
        // The installation is asynchronous (it loads the saved plugin choices first); give it the time it would take.
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertNil(app.resourcePlugin, "a fixture app never samples this Mac")
        XCTAssertNil(dock.pluginScreenRequested)
    }

    /// macrevb-1096-10: the fixture that opts in supplies a counting synthetic reader, so installing the plugin can never
    /// reach SystemResourceReader (this Mac's CPU, memory and disk). Only this reader is ever asked to sample.
    private final class CountingReader: ResourceReader {
        private(set) var reads = 0
        func read(uptime: TimeInterval, unixMs: Int64) -> ResourceSample? { reads += 1; return nil }
    }

    #if DEBUG
    func testPackagedEntryNeverCreatesAReaderWhileTheWidgetShowsAndHides() async throws {
        let reader = CountingReader()
        var constructions = 0
        let app = try await make(installs: nil, reader: {
            constructions += 1
            return reader
        })
        await app.prepare()
        let dock = app.composition.dock
        defer { dock.close() }
        for _ in 0..<150 where app.cockpitPluginModel == nil { try await Task.sleep(for: .milliseconds(20)) }
        let model = try XCTUnwrap(app.cockpitPluginModel)
        XCTAssertTrue(model.preferences.enabledIDs().contains("resources"))
        XCTAssertEqual(model.preferences.value("resources", "intervalSeconds"), 2)
        XCTAssertTrue(app.settingsHost.cockpitPlugins === model)
        app.allowDockPresentation()
        for visible in [true, false, true] {
            dock.reportWidgetShownForChecks(visible)
            XCTAssertEqual(dock.isWidgetShown, visible)
            try await Task.sleep(for: .milliseconds(20))
            XCTAssertNil(app.resourcePlugin, "no sampler to arm a timer")
            XCTAssertEqual(constructions, 0)
            XCTAssertEqual(reader.reads, 0)
        }
    }
    #endif

    func testAnExplicitResourceSurfaceInstallsThePlugin() async throws {
        let reader = CountingReader()
        let app = try await make(installs: true, reader: { reader })
        await app.prepare(); app.allowDockPresentation()
        let dock = app.composition.dock; defer { dock.close() }
        for _ in 0..<150 where app.resourcePlugin == nil { try await Task.sleep(nanoseconds: 20_000_000) }
        let host = try XCTUnwrap(app.resourcePlugin, "the explicit resource surface gets the default-on resource plugin")
        XCTAssertNotNil(app.cockpitPluginModel)
        host.pageRunning(["resources"])
        for _ in 0..<150 where reader.reads == 0 { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertGreaterThan(reader.reads, 0, "the visible column requests samples")
        host.pageRunning([])
        host.setWidgetShown(false)
    }
}
