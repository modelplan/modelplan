// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanSettings
@_spi(DockResourceChecks) import ModelPlanDock
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor final class OfficialDockEntryJourneyTests: XCTestCase {
    func testNormalEmptyEntryShowsAnAccessibleTileAndOpensSettings() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("official-dock-empty-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.autoHide = false }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store, createsNativePanels: false, dockEnvironment:normalEntryTestEnvironment, activateSettings:{})
        await app.prepare(); app.allowDockPresentation()
        let dock = app.composition.dock; defer { dock.close() }
        XCTAssertNil(dock.lastAppearanceError)
        XCTAssertNil(dock.dockView.presentedSkinForChecks)
        XCTAssertNotNil(dock.dockView.emptyStationRectForChecks)
        let children = try XCTUnwrap(dock.dockView.accessibilityChildren() as? [NSAccessibilityElement])
        let element = try XCTUnwrap(children.first { $0.accessibilityIdentifier() == "dock.empty" })
        // The engine was not started, so nothing says that there is no subscription: `widget-reading` of the state table.
        XCTAssertEqual(element.accessibilityLabel(), "Still reading the quotas")
        let view = dock.dockView, image = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        let painted = view.teStringsPaintedForChecks { view.cacheDisplay(in: view.bounds, to: image) }
        XCTAssertTrue(painted.contains("Reading"), "\(painted)")
        XCTAssertFalse(painted.contains("+") || painted.contains("Add"), "\(painted)")
        XCTAssertEqual(element.accessibilityHelp(), "Open Settings to connect a subscription")
        var opened = 0; dock.showSettings = { opened += 1 }
        XCTAssertTrue(element.accessibilityPerformPress()); XCTAssertEqual(opened, 1)
        // Exercise the real pointer dispatcher without fabricating a window event or bypassing the host gate.
        let rect = try XCTUnwrap(dock.dockView.emptyStationRectForChecks)
        XCTAssertFalse(try XCTUnwrap(dock.dockView.registeredDragRegions(excluding: [])).contains(CGPoint(x: rect.midX, y: rect.midY)))
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertTrue(dock.dockView.performPointerPress(atLocal: CGPoint(x: rect.midX, y: rect.midY)))
        XCTAssertEqual(opened, 2)
        dock.close()
        XCTAssertFalse(element.accessibilityPerformPress()); XCTAssertEqual(opened, 2)
    }

    /// G3-136 / macrev2-1051-2: the default self-built package is the NEUTRAL edition (D57/D321). With no
    /// subscriptions its community Dock still has an empty station: visible anchor, reason on hover, Settings on click.
    func testNeutralEditionEmptyEntryHoverCardAndClickOpensSettings() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("neutral-dock-empty-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try SettingsStore(url: root.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.autoHide = false }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store, createsNativePanels: false, dockEnvironment: normalEntryTestEnvironment, edition: .neutral, activateSettings: {})
        await app.prepare(); app.allowDockPresentation()
        let dock = app.composition.dock; defer { dock.close() }
        let view = dock.dockView
        XCTAssertNil(view.presentedSkinForChecks, "the TE widget uses no Rocket render recipe")
        let rect = try XCTUnwrap(view.emptyStationRectForChecks, "neutral empty station has a hit rect")
        XCTAssertGreaterThan(rect.width, 8); XCTAssertEqual(view.emptyStationAnchor, rect)
        let children = try XCTUnwrap(view.accessibilityChildren() as? [NSAccessibilityElement])
        let element = try XCTUnwrap(children.first { $0.accessibilityIdentifier() == "dock.empty" })
        var opened = 0; dock.showSettings = { opened += 1 }
        XCTAssertFalse(dock.emptyCardShownForChecks)
        view.hoverEmptyStationForChecks(atLocal: CGPoint(x: rect.midX, y: rect.midY))
        XCTAssertTrue(dock.emptyCardShownForChecks, "hover shows the reason card")
        view.hoverEmptyStationForChecks(atLocal: nil)
        XCTAssertFalse(dock.emptyCardShownForChecks, "leaving dismisses it")
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertTrue(view.performPointerPress(atLocal: CGPoint(x: rect.midX, y: rect.midY)))
        XCTAssertEqual(opened, 1)
        XCTAssertTrue(element.accessibilityPerformPress()); XCTAssertEqual(opened, 2)
    }

    func testNormalEngineRowsEntryPresentsOfficialDockHull() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("official-dock-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let app = EngineRowsEntry.make(
            configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try SettingsStore(url: root.appendingPathComponent("settings.json")), createsNativePanels: false, dockEnvironment:normalEntryTestEnvironment, activateSettings:{})
        await app.prepare()
        defer { app.composition.dock.close() }
        XCTAssertNil(app.composition.dock.lastAppearanceError, "Official appearance failed: \(String(describing: app.composition.dock.lastAppearanceError))")
        XCTAssertNotNil(app.composition.dock.dockView.registeredHullPath,
                        "The normal engine-rows entry must present the official Dock hull")
        XCTAssertNil(app.composition.dock.nativePanel)
    }
}
