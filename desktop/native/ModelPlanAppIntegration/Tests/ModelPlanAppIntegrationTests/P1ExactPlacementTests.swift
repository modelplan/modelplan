// SPDX-License-Identifier: MIT
import AppKit
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

private actor P1SyntheticEngine: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    let store: EngineStore
    private(set) var rows: WireRowsSnapshot
    private var revision: UInt64 = 1
    let context = EngineDeliveryContext(sessionID: "p1-synthetic", floor: .init(storeEpoch: "p1-synthetic", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        try await publishLifecycleConsent(store, for: context)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() async {}
    /// Swaps the rows of a live app in place (same pattern as S4RowsClient.replaceRows), so one launch can serve several fixtures.
    func replaceRows(_ next: WireRowsSnapshot) async throws {
        rows = next; revision += 1
        let delivery = EngineDeliveryContext(sessionID: context.sessionID, floor: context.floor, revision: revision)
        await store.consume(.connection(.ready(delivery)))
        await store.consume(.context(delivery))
        try await publishLifecycleConsent(store, for: delivery)
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch, consentGeneration: delivery.floor.generation, data: next), delivery: delivery), invalidRowCount: next.projection.invalidRowCount))
    }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion {
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
        return .init(requestID: .string("p1-rows"))
    }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class P1NoWindowSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) { XCTFail("Unexpected first-run presentation in no-window test") }
    func hide() {}
}

@MainActor private final class P1EngineBox { var engine: P1SyntheticEngine? }

@MainActor final class P1ExactPlacementTests: XCTestCase {
    private func protect(_ app: EngineDockMenuApplication) {
        app.makeFirstRunSurface = { _ in P1NoWindowSurface() }
        addTeardownBlock { @MainActor in
            await app.stopLifecycle()
            app.composition.dock.close()
        }
    }

    func testBottomSystemDockWithPreferredRightOnNormalEntry() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("p1-bottom-right-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { preferences in
            preferences.showDock = true; preferences.autoHide = true; preferences.dockEdge = .right
            for _ in 0..<16 { preferences.onboarding.next() }
        }
        let display = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 820))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 700, y: 500)) },
            makeClient: { _, store in P1SyntheticEngine(store: store, rows: rows) }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        protect(app)
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !app.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused)
        let observed = try XCTUnwrap(app.currentSettingsContext.dockPlacementObservation)
        let actual = try XCTUnwrap(app.composition.dock.edgePresentation?.placement)
        XCTAssertEqual(observed.edge, .right); XCTAssertFalse(observed.recovering)
        XCTAssertEqual(actual.edge, .right); XCTAssertEqual(actual.frame.maxX, display.usableFrame.maxX, accuracy: 0.01)
        await app.stopLifecycle(); app.composition.dock.close()
    }
    func testRegisteredBackgroundDragCommitsCrossDisplayAndSurvivesRestart() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("p1-drag-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in p.showDock = true; p.autoHide = false; p.dockDisplayID = "primary"; p.dockEdge = .right; p.followActiveDisplay = false; for _ in 0..<16 { p.onboarding.next() } }
        let primary = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1200, height: 900), visibleFrame: CGRect(x: 0, y: 0, width: 1200, height: 900))
        let secondary = DockDisplayArea(id: "secondary", frame: CGRect(x: -1000, y: 100, width: 1000, height: 800), visibleFrame: CGRect(x: -1000, y: 100, width: 1000, height: 800))
        var pointer = CGPoint(x: 800, y: 450), presence = DockPresence()
        let environment: @MainActor () -> DockEdgeEnvironment = { .init(displays: [primary, secondary], layouts: [], primaryDisplayID: "primary", pointer: pointer, presence: presence) }
        func make(_ settings: SettingsStore) -> EngineDockMenuApplication {
            EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"), dockEnvironment: environment,
                makeClient: { _, target in P1SyntheticEngine(store: target, rows: rows) }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        }
        let app = make(store); protect(app); await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1,2] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !app.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused)
        let host = app.composition.dock, initial = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertEqual(initial.displayID, "primary"); XCTAssertEqual(initial.edge, .right)
        try await Task.sleep(for: .milliseconds(400))
        let handler = try XCTUnwrap(host.dockView.backgroundDragDelegate)
        let bounds = host.dockView.bounds
        let candidates = (0..<Int(bounds.height)).lazy.flatMap { y in (0..<Int(bounds.width)).lazy.map { x in CGPoint(x: CGFloat(x)+0.5, y: CGFloat(y)+0.5) } }
        let local = try XCTUnwrap(candidates.first { handler.backgroundCanDrag(local: $0) && host.dockView.isPainted(atLocal: $0) })
        let start = CGPoint(x: initial.frame.minX + local.x, y: initial.frame.maxY - local.y)
        pointer = start; presence.mouseButtonDown = true
        XCTAssertTrue(handler.beginBackgroundMove(local: local, global: start))
        let destination = CGPoint(x: -999, y: 500); pointer = destination
        handler.updateBackgroundMove(global: destination)
        let preview = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertTrue(handler.isBackgroundMoving); XCTAssertEqual(preview.displayID, "secondary"); XCTAssertEqual(preview.edge, .left)
        XCTAssertNotNil(host.dockView.registeredMoveOutlinePath)
        presence.mouseButtonDown = false; handler.endBackgroundMove(global: destination)
        for _ in 0..<1000 { if await store.snapshot().preferences.dockDisplayID == "secondary" { break }; try await Task.sleep(for: .milliseconds(10)) }
        let saved = await store.snapshot().preferences
        XCTAssertEqual(saved.dockDisplayID, "secondary"); XCTAssertEqual(saved.dockEdge, .left)
        XCTAssertFalse(saved.followActiveDisplay)
        XCTAssertEqual(app.currentSettingsContext.dockPlacementObservation?.displayID, "secondary")
        await app.stopLifecycle(); host.close()
        pointer = CGPoint(x: 800, y: 450)
        let reopened = make(try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"]))
        protect(reopened)
        await reopened.prepare(); reopened.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1,2] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !reopened.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(reopened.composition.dock.edgePresentation?.placement?.displayID, "secondary")
        XCTAssertEqual(reopened.composition.dock.edgePresentation?.placement?.edge, .left)
        XCTAssertFalse(try XCTUnwrap(reopened.currentSettingsContext.dockPlacementObservation).recovering)
        await reopened.stopLifecycle(); reopened.composition.dock.close()
    }
    func testSameEdgeDragKeepsFollowActiveAcrossRelaunch() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("p1-follow-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in p.showDock = true; p.autoHide = false; p.dockEdge = .right; p.followActiveDisplay = true; for _ in 0..<16 { p.onboarding.next() } }
        let primary = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1200, height: 900), visibleFrame: CGRect(x: 0, y: 0, width: 1200, height: 900))
        let secondary = DockDisplayArea(id: "secondary", frame: CGRect(x: 1400, y: 100, width: 1000, height: 800), visibleFrame: CGRect(x: 1400, y: 100, width: 1000, height: 800))
        var pointer = CGPoint(x: 600, y: 450), presence = DockPresence()
        let environment: @MainActor () -> DockEdgeEnvironment = { .init(displays: [primary, secondary], layouts: [], primaryDisplayID: "primary", pointer: pointer, presence: presence) }
        func make(_ settings: SettingsStore) -> EngineDockMenuApplication {
            EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"), dockEnvironment: environment,
                makeClient: { _, target in P1SyntheticEngine(store: target, rows: rows) }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        }
        let app = make(store); protect(app); await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1,2] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !app.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(app.lifecyclePaused)
        let host = app.composition.dock, initial = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertEqual(initial.displayID, "primary"); XCTAssertEqual(initial.edge, .right)
        try await Task.sleep(for: .milliseconds(400))
        let handler = try XCTUnwrap(host.dockView.backgroundDragDelegate), bounds = host.dockView.bounds
        let candidates = (0..<Int(bounds.height)).lazy.flatMap { y in (0..<Int(bounds.width)).lazy.map { x in CGPoint(x: CGFloat(x)+0.5, y: CGFloat(y)+0.5) } }
        let local = try XCTUnwrap(candidates.first { handler.backgroundCanDrag(local: $0) && host.dockView.isPainted(atLocal: $0) })
        let start = CGPoint(x: initial.frame.minX + local.x, y: initial.frame.maxY - local.y)
        pointer = start; presence.mouseButtonDown = true
        XCTAssertTrue(handler.beginBackgroundMove(local: local, global: start))
        let destination = CGPoint(x: 1199, y: 700); pointer = destination
        handler.updateBackgroundMove(global: destination)
        let preview = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertEqual(preview.displayID, "primary"); XCTAssertEqual(preview.edge, .right)
        XCTAssertNotEqual(preview.alongFraction, initial.alongFraction)
        presence.mouseButtonDown = false; handler.endBackgroundMove(global: destination)
        for _ in 0..<1000 { if abs((await store.snapshot().preferences.dockAlongFraction) - preview.alongFraction) < 0.000001 { break }; try await Task.sleep(for: .milliseconds(10)) }
        let saved = await store.snapshot().preferences
        XCTAssertTrue(saved.followActiveDisplay); XCTAssertEqual(saved.dockAlongFraction, preview.alongFraction, accuracy: 0.000001)
        await app.stopLifecycle(); host.close()
        pointer = CGPoint(x: 1900, y: 450)
        let reopened = make(try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"]))
        protect(reopened)
        await reopened.prepare(); reopened.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1,2] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !reopened.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(reopened.composition.dock.edgePresentation?.placement?.displayID, "secondary")
        let after = await store.snapshot().preferences
        XCTAssertEqual(after.dockAlongFraction, preview.alongFraction, accuracy: 0.000001)
        await reopened.stopLifecycle(); reopened.composition.dock.close()
    }



    /// MENU-12: an actually open widget menu protects the widget; when AppKit ends tracking without
    /// the close callback, the flag clears anyway, so it never blocks the collapse.
    func testMENU12OpenMenuProtectsAndAStaleFlagClears() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("p1-menu12-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in p.autoHide = false; for _ in 0..<16 { p.onboarding.next() } }
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 820))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 50, y: 200)) },
            makeClient: { _, target in P1SyntheticEngine(store: target, rows: rows) }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        protect(app); await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !app.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        let host = app.composition.dock
        XCTAssertNotNil(host.edgePresentation?.paintedFrame)
        let menu = host.menu()
        host.menuWillOpen(menu)
        XCTAssertTrue(host.menuOpenForChecks, "an open widget menu protects the widget")
        // AppKit ended tracking but the close callback was missed: the flag must not stay set.
        NotificationCenter.default.post(name: NSMenu.didEndTrackingNotification, object: menu)
        for _ in 0..<100 where host.menuOpenForChecks { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(host.menuOpenForChecks, "a stale menu flag clears with the end of tracking")
        host.menuWillOpen(menu); host.menuDidClose(menu)
        XCTAssertFalse(host.menuOpenForChecks)
        await app.stopLifecycle(); host.close()
    }

    func testFreshQuotaWidgetShowAndSavedChoicesOnNormalEntry() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("right-placement-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let fresh = await store.snapshot().preferences
        XCTAssertTrue(fresh.showDock); XCTAssertFalse(fresh.autoHide, "D114: a fresh install starts expanded")
        XCTAssertEqual(fresh.dockEdge, .right); XCTAssertNil(fresh.dockDisplayID)
        // The rest of this journey starts from a saved "off", which D114 keeps as it is.
        _ = try await store.update { p in for _ in 0..<16 { p.onboarding.next() }; p.autoHide = false }
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 820))
        let entry = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            makeClient: { _, store in P1SyntheticEngine(store: store, rows: rows) }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        protect(entry)
        await entry.prepare()
        entry.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !entry.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(entry.lifecyclePaused)
        let observed = try XCTUnwrap(entry.currentSettingsContext.dockPlacementObservation)
        XCTAssertEqual(entry.composition.dock.edgePresentation?.state, .expanded)
        let placement = try XCTUnwrap(entry.composition.dock.edgePresentation?.placement)
        XCTAssertEqual(entry.composition.dock.currentMenuBarPreferences?.dockEdge, .right)
        XCTAssertEqual(observed.edge, .right, "A usable preferred edge must not be silently replaced")
        XCTAssertFalse(observed.recovering)
        XCTAssertEqual(placement.edge, .right)
        XCTAssertEqual(placement.frame.maxX, screen.usableFrame.maxX, accuracy: 0.01)
        // Owner decision 11-06: one checkable Show Quota Gauges item; its checkmark is the saved switch.
        let showDock = try XCTUnwrap(entry.liveStatusMenu?.items.first { $0.title == "Show Quota Bar" }, "The status menu must offer the switch")
        XCTAssertTrue(showDock.isEnabled); XCTAssertEqual(showDock.state, .on)
        XCTAssertFalse(entry.composition.dock.menu().items.contains { $0.title == "Hide Quota Gauges" })
        XCTAssertTrue(entry.composition.dock.menu().items.contains { $0.title == "Auto-Collapse" && $0.state == .off })
        let editor = entry.settingsHost.application.editor
        _ = try await editor.commit(SettingsB21Edit.autoHide(true))
        for _ in 0..<300 { if entry.composition.dock.edgePresentation?.state == .sliver { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(entry.composition.dock.edgePresentation?.state, .sliver, "Auto-hide is an explicit saved option")
        XCTAssertTrue(entry.composition.dock.menu().items.contains { $0.title == "Auto-Collapse" && $0.state == .on }, "the widget menu follows Settings")
        var accessibility = SettingsEnvironment(); accessibility.reduceMotion = false
        entry.updateSystemAccessibility(accessibility)
        XCTAssertFalse(try XCTUnwrap(entry.composition.latestSettings).effective.reduceMotion)
        // Unchecking turns the widget off; checking turns it on and locates it with the pulse.
        try await chooseShowQuotaWidget(entry, checked: true)
        XCTAssertEqual(entry.composition.dock.edgePresentation?.state, .suppressed(.userHidden))
        try await chooseShowQuotaWidget(entry, checked: false)
        for _ in 0..<300 { if entry.composition.dock.dockView.layer?.sublayers?.contains(where: { $0.name == "dock.locate-highlight" }) == true { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(entry.composition.dock.edgePresentation?.state, .expanded)
        let animated = try XCTUnwrap(entry.composition.dock.dockView.layer?.sublayers?.first { $0.name == "dock.locate-highlight" })
        XCTAssertTrue(animated.animationKeys()?.contains("locate-pulse") == true)
        accessibility.reduceMotion = true; entry.updateSystemAccessibility(accessibility)
        XCTAssertFalse(animated.animationKeys()?.contains("locate-pulse") == true)
        for _ in 0..<400 {
            if entry.composition.dock.dockView.layer?.sublayers?.contains(where: { $0.name == "dock.locate-highlight" }) != true { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(entry.composition.dock.dockView.layer?.sublayers?.contains(where: { $0.name == "dock.locate-highlight" }) == true, "Locating highlight must expire")
        let afterReveal = await store.snapshot().preferences
        XCTAssertTrue(afterReveal.autoHide); XCTAssertTrue(afterReveal.showDock); XCTAssertEqual(afterReveal.dockEdge, .right); XCTAssertNil(afterReveal.dockDisplayID)
        for _ in 0..<400 {
            if entry.composition.dock.edgePresentation?.state == .sliver { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(entry.composition.dock.edgePresentation?.state, .sliver, "The temporary reveal returns to the normal auto-hide rule")
        // The Settings switch and the status checkmark are the same stored setting.
        _ = try await editor.commit(SettingsB21Edit.showDock(false))
        XCTAssertEqual(entry.composition.dock.edgePresentation?.state, .suppressed(.userHidden))
        try await chooseShowQuotaWidget(entry, checked: false)
        for _ in 0..<300 { if entry.composition.dock.dockView.layer?.sublayers?.contains(where: { $0.name == "dock.locate-highlight" }) == true { break }; try await Task.sleep(for: .milliseconds(10)) }
        let staticReveal = try XCTUnwrap(entry.composition.dock.dockView.layer?.sublayers?.first { $0.name == "dock.locate-highlight" })
        XCTAssertTrue(staticReveal.animationKeys()?.isEmpty ?? true, "Reduce Motion uses a static highlight")
        XCTAssertTrue(try XCTUnwrap(entry.composition.dock.currentMenuBarPreferences).showDock)
        XCTAssertEqual(entry.composition.dock.edgePresentation?.state, .expanded)
        _ = try await editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertNotNil(entry.liveStatusMenu?.items.first { $0.title == "显示额度条" && $0.isEnabled && $0.state == .on })
        XCTAssertTrue(entry.composition.dock.menu().items.contains { $0.title == "自动收起" && $0.state == .on })
        XCTAssertFalse(entry.composition.dock.menu().items.contains { $0.title.contains("隐藏") })
        _ = try await editor.commit(SettingsB21Edit.language(.english))
        _ = try await editor.commit(SettingsB21Edit.autoHide(false))
        _ = try await editor.commit(SettingsB21Edit.dockEdge(.left))
        XCTAssertEqual(entry.currentSettingsContext.dockPlacementObservation?.edge, .left)
        _ = try await editor.commit(SettingsB21Edit.dockEdge(.right))
        XCTAssertEqual(entry.currentSettingsContext.dockPlacementObservation?.edge, .right)
        XCTAssertFalse(try XCTUnwrap(entry.currentSettingsContext.dockPlacementObservation).recovering)
        await entry.stopLifecycle(); entry.composition.dock.close()
        let restartedStore = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        let restarted = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: restartedStore, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            makeClient: { _, store in P1SyntheticEngine(store: store, rows: rows) }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        protect(restarted)
        await restarted.prepare()
        restarted.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !restarted.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(restarted.currentSettingsContext.dockPlacementObservation?.edge, .right)
        XCTAssertFalse(try XCTUnwrap(restarted.currentSettingsContext.dockPlacementObservation).recovering)
        XCTAssertEqual(restarted.composition.dock.edgePresentation?.placement?.edge, .right)
        _ = try await restarted.settingsHost.application.editor.commit(SettingsB21Edit.dockDisplay("missing"))
        XCTAssertTrue(try XCTUnwrap(restarted.currentSettingsContext.dockPlacementObservation).recovering)
        let saved = await restartedStore.snapshot().preferences
        XCTAssertEqual(saved.dockDisplayID, "missing"); XCTAssertEqual(saved.dockEdge, .right)
        await restarted.stopLifecycle(); restarted.composition.dock.close()
    }


    // Hosted-only: normal entry with detached views, synthetic rows and synthetic pointer facts.
    func testNormalEntryCardLeavesAndCardBodyDoesNotPin() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("card-journey-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in p.autoHide = false; for _ in 0..<16 { p.onboarding.next() } }
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 820))
        var pointer = CGPoint(x: 1400, y: 450), cardFrame: CGRect?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: pointer, cardFrame: cardFrame) },
            makeClient: { _, target in P1SyntheticEngine(store: target, rows: rows) }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        protect(app); await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        for _ in 0..<1000 { if !app.lifecyclePaused { break }; try await Task.sleep(for: .milliseconds(10)) }
        let host = app.composition.dock
        let placement = try XCTUnwrap(host.edgePresentation?.placement)
        let id = try XCTUnwrap(host.interactionEnvironment().catalogue.first)
        pointer = CGPoint(x: placement.frame.midX, y: placement.frame.midY)
        let nozzle = try XCTUnwrap(host.dockView.nozzleEventDelegate)
        nozzle.hoverNozzle(id)
        for _ in 0..<100 { if host.detachedCardForChecks != nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNotNil(host.detachedCardForChecks)
        cardFrame = CGRect(x: placement.frame.minX - 320, y: placement.frame.midY - 90, width: 300, height: 180)
        pointer = CGPoint(x: try XCTUnwrap(cardFrame).midX, y: try XCTUnwrap(cardFrame).midY)
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertNotNil(host.detachedCardForChecks, "Card remains open while pointer is over it")
        pointer = CGPoint(x: 50, y: 200)
        for _ in 0..<200 { if host.detachedCardForChecks == nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(host.detachedCardForChecks, "Ordinary card closes after the shared-region leave grace")
        pointer = CGPoint(x: placement.frame.midX, y: placement.frame.midY)
        // No synthetic nil event: the sampled exit must retire the stale hover itself.
        nozzle.hoverNozzle(id)
        for _ in 0..<100 { if host.detachedCardForChecks != nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        let card = try XCTUnwrap(host.detachedCardForChecks)
        pointer = CGPoint(x: try XCTUnwrap(cardFrame).midX, y: try XCTUnwrap(cardFrame).midY)
        let click = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: .init(x: 10, y: 10), modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
        card.mouseDown(with: click)
        pointer = CGPoint(x: 50, y: 200)
        for _ in 0..<200 { if host.detachedCardForChecks == nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(host.detachedCardForChecks, "Clicking the card body must not pin it")
        await app.stopLifecycle(); host.close()
    }

}

// G3-30 colour and G3-32 ring marks, both through the normal entry (EngineRowsEntry + settings store).
extension P1ExactPlacementTests {
    private struct Station { let id: String; let vendorKey: String; let name: String; let accounts: Int; var remaining: Double? = nil; var weekly: Double? = nil; var resetIn: TimeInterval? = nil }

    private func synthetic(_ stations: [Station]) throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let account = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        var serial = 0
        projection["rows"] = stations.enumerated().map { order, station -> [String: Any] in
            var row = template
            row["id"] = station.id; row["order"] = order + 1; row["vendorKey"] = station.vendorKey
            if station.vendorKey.isEmpty { row.removeValue(forKey: "vendorKey") }
            row["name"] = ["en": station.name, "zh": station.name]
            row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["expiresAt"] = "2099-01-01T00:00:00Z"
            row["accounts"] = (0..<station.accounts).map { _ -> [String: Any] in
                serial += 1
                var copy = account
                copy["subscriptionRef"] = String(format: "%016x", serial)
                copy["valueState"] = "current"; copy["freshUntil"] = "2099-01-01T00:00:00Z"
                if let remaining = station.remaining, var windows = copy["windows"] as? [[String: Any]], !windows.isEmpty {
                    // A live reading: the capture's window is past its validity.
                    let observed = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-60))
                    windows[0]["remainingPercent"] = remaining; windows[0]["role"] = "session"; windows[0]["durationSeconds"] = 18000
                    windows[0]["limitKey"] = "five_hour"; windows[0]["poolKey"] = "main"
                    windows[0]["current"] = true; windows[0]["observedAt"] = observed
                    windows[0]["resetsAt"] = "2099-01-01T00:00:00Z"; windows[0]["validUntil"] = "2099-01-01T00:00:00Z"
                    windows[0].removeValue(forKey: "modelScope")
                    if let resetIn = station.resetIn { windows[0]["resetsAt"] = ISO8601DateFormatter().string(from: Date().addingTimeInterval(resetIn)); windows[0]["validUntil"] = windows[0]["resetsAt"] }
                    var live = [windows[0]]
                    if let weekly = station.weekly {
                        var week = windows[0]
                        week["id"] = "week"; week["role"] = "weekly"; week["durationSeconds"] = 604800; week["limitKey"] = "weekly"; week["remainingPercent"] = weekly
                        live.append(week)
                    }
                    copy["windows"] = live; copy["route"] = "runtime_rpc"; copy["observedAt"] = observed
                }
                return copy
            }
            return row
        }
        json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }

    /// Ring names a batch must present: the station name, then "<name> · 2" for a second account.
    private static func expectedRingNames(_ stations: [Station]) -> [String] {
        stations.flatMap { station in (0..<station.accounts).map { $0 == 0 ? station.name : "\(station.name) · \($0 + 1)" } }
    }

    /// Exact multiset equality of the presented and expected names: nothing stripped, duplicates kept.
    private static func ringNamesMatch(shown: [String], expected: [String]) -> Bool { shown.sorted() == expected.sorted() }

    func testG332FallbackMonogramsKeepTwoCharactersAndDropAccountSuffixes() {
        let names = ["Gemini", "Grok", "GLM", "Z.ai", "智谱清言", "Work Bench B", "Grok · 2"]
        XCTAssertEqual(names.map(DockVendorFallback.mark), ["Ge", "Gr", "GL", "Za", "智谱", "Wo", "Gr"])
        for name in names {
            XCTAssertLessThanOrEqual(DockVendorFallback.mark(name).count, 2)
        }
    }

    func testRingNamePredicateKeepsDuplicatesAndSuffixes() {
        let expected = Self.expectedRingNames([Station(id: "a", vendorKey: "grok", name: "Grok", accounts: 2)])
        XCTAssertEqual(expected, ["Grok", "Grok · 2"])
        XCTAssertTrue(Self.ringNamesMatch(shown: ["Grok · 2", "Grok"], expected: expected))
        XCTAssertFalse(Self.ringNamesMatch(shown: ["Grok", "Grok"], expected: expected), "two rings both named Grok are not Grok and Grok · 2")
        XCTAssertFalse(Self.ringNamesMatch(shown: ["Grok"], expected: expected))
        XCTAssertFalse(Self.ringNamesMatch(shown: ["Grok", "Grok · 2", "Grok · 2"], expected: expected))
    }

    private func launch(_ rows: WireRowsSnapshot, size: SettingsSize, percentages: Bool, stations: Int, tag: String, engine: P1EngineBox? = nil, ringNames: [String]? = nil) async throws -> (EngineDockMenuApplication, DockInstrumentView) {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("p1-\(tag)-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in
            p.showDock = true; p.autoHide = false; p.dockEdge = .right; p.size = size; p.showPercentages = percentages
            for _ in 0..<16 { p.onboarding.next() }
        }
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            makeClient: { _, target in let made = P1SyntheticEngine(store: target, rows: rows); engine?.engine = made; return made }, makeSettingsSurface: { _ in P1NoWindowSurface() }, activateSettings: {})
        protect(app)
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        let view = app.composition.dock.dockView
        var ready = false
        for _ in 0..<1000 {
            if !app.lifecyclePaused, view.interactionTargets(edge: .right).count == min(stations, stations > 8 ? 7 : 8),
               ringNames.map({ Self.ringNamesMatch(shown: view.presentedReadingsForChecks.values.map(\.name), expected: $0) }) ?? true { ready = true; break }
            try await Task.sleep(for: .milliseconds(10))
        }
        if !ready { XCTFail("\(tag) \(size.rawValue): the window never showed \(stations) rings") }
        return (app, view)
    }

    /// SET-9: each Quota Gauges setting changes the running widget; nothing is relaunched.
    /// The red threshold drives the ring's red band, not only the number.
    func testWidgetSettingsChangeTheRunningWidget() async throws {
        let rows = try synthetic([Station(id: "live", vendorKey: "openai", name: "Codex", accounts: 1, remaining: 20)])
        let (app, view) = try await launch(rows, size: .medium, percentages: true, stations: 1, tag: "live")
        addTeardownBlock { @MainActor in await app.stopLifecycle(); app.composition.dock.close() }
        let settings = app.settingsHost.application
        func settled(_ what: String, _ predicate: () -> Bool) async throws {
            for _ in 0..<300 where !predicate() { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(predicate(), what)
        }
        func reading() throws -> DockInstrumentReading { try XCTUnwrap(view.presentedReadingsForChecks.values.first) }
        // The default threshold (25) makes 20% red; 15 makes the same reading amber, not normal: since D539 (#1424) the
        // warning threshold is shared and never below 40, so 20% stays inside the warning band (red 15 < 20 <= 40). Then back to red.
        XCTAssertEqual(try reading().status, .critical)
        XCTAssertEqual(try reading().outer?.status, .critical)
        try await settings.commit(.redBelow(15))
        try await settled("the ring leaves red") { (try? reading().outer?.status) == .warning }
        XCTAssertEqual(try reading().status, .warning)
        try await settings.commit(.redBelow(25))
        try await settled("the ring returns to red") { (try? reading().outer?.status) == .critical }
        // The same running view hides and restores the readout.
        let id = try XCTUnwrap(view.interactionTargets(edge: .right).first?.id)
        XCTAssertNotNil(view.helpReadoutAnchor(id))
        try await settings.commit(.showPercentages(false))
        try await settled("the readout disappears") { view.helpReadoutAnchor(id) == nil }
        try await settings.commit(.showPercentages(true))
        try await settled("the readout returns") { view.helpReadoutAnchor(id) != nil }
    }

    /// D42: catalogue rows such as Gemini carry no vendor key; the tool ID names their mark.
    func testARowWithoutAVendorKeyShowsTheMarkForItsToolID() async throws {
        let rows = try synthetic([Station(id: "gemini", vendorKey: "", name: "Gemini CLI", accounts: 1)])
        let (app, view) = try await launch(rows, size: .medium, percentages: false, stations: 1, tag: "nokey")
        let reading = try XCTUnwrap(view.presentedReadingsForChecks.values.first)
        XCTAssertEqual(reading.vendorResourceKey, "gemini")
        try assertTEWidgetMark("logo-gemini", for: reading.subscriptionID, in: view)
        await app.stopLifecycle(); app.composition.dock.close()
    }
}
