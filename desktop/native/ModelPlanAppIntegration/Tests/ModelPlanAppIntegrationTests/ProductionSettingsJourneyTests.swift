// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCore
import ModelPlanDock
@testable import ModelPlanSettings
@testable import ModelPlanAppIntegration

@MainActor final class ProductionSettingsJourneyTests: XCTestCase {
    private actor Desktop: CLITransport {
        func execute(_ command: CLICommand) async throws -> CommandResult { throw TransportError.launchFailed }
    }
    private final class Port: CommunityConsentCommandPort {
        var availability: SettingsConnectionAvailability = .unverified
        var reads = 0, grants = 0, granted = false
        var toolID = "codex", keychainState = "unset", readingMode = "automatic"
        var expectedKeychain: [String: String] = [:]
        var recordKeychain = true, reportsTool = true
        func readCanonicalConsent() async throws -> ConsentPreview {
            reads += 1
            let tools = reportsTool ? """
            {"id":"\(toolID)","displayName":"Synthetic tool","accessClass":"standard","detected":true,"allowed":\(granted),"backend":"native","readerId":"native:\(toolID)","keychain":"\(keychainState)","hosts":["example.test"]}
            """ : ""
            return try FeedDecoder.consentPreview(Data("""
            {"generation":\(granted ? 2 : 1),"consentTextVersion":2,"mode":"\(readingMode)","consentText":{"en":"Synthetic consent","zh":"合成授权"},"tools":[\(tools)]}
            """.utf8))
        }
        func applyConsentJSON(_ payload: Data) async throws {
            let value = try XCTUnwrap(JSONSerialization.jsonObject(with: payload) as? [String: Any])
            XCTAssertEqual(value["allow"] as? [String], [toolID])
            XCTAssertEqual(value["deny"] as? [String], [])
            XCTAssertEqual(value["keychain"] as? [String: String], expectedKeychain)
            if recordKeychain, expectedKeychain["claude"] == "allow" { keychainState = "allowed" }
            grants += 1; granted = true
        }
    }
    private final class Placement: CommunityPlacementProducing {
        var onPlacementObserved: ((DockEdgePlacement?, Bool) -> Void)?
    }
    private final class Surface: SettingsWindowSurface {
        var panes: [String?] = []
        func prepare() async {}
        func show(paneID: String?) { panes.append(paneID) }
        func hide() {}
    }
    private final class Scheduler: DockEdgeScheduling {
        func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
        func cancel() {}
    }
    private func store() throws -> SettingsStore {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("production-settings-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return try SettingsStore(url: root.appendingPathComponent("settings.json"))
    }
    private func backend(_ port: Port) -> CommunityConnectionBackend {
        let transport = Desktop()
        return .init(port: port, desktop: .init(readOnly: transport, normal: transport))
    }
    func testFactoryRestoresSameEditorAndOnlyExplicitConfirmationGrantsOnce() async throws {
        let app = SettingsApplicationCoordinator(store: try store(), apply: { _ in })
        let port = Port(); port.availability = .init(canInspect: true, canGrant: true, canForget: true)
        let backend = backend(port), firstRun = Surface()
        let base = CommunitySettingsSession(application: app, canPresent: { true }, activate: {}, makeSurface: { _ in XCTFail("Unexpected settings surface"); return Surface() })
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend,
            placementSource: Placement(), canPresent: { true }, makeFirstRun: { editor in
                XCTAssertTrue(editor === app.editor); return firstRun
            })
        var canonicalDeliveries = 0
        backend.onCanonicalReadback = { _ in canonicalDeliveries += 1 }
        await entry.restorePreferences()
        XCTAssertEqual(firstRun.panes.count, 1); XCTAssertEqual(port.reads, 1); XCTAssertEqual(port.grants, 0)
        let snapshot = try XCTUnwrap(app.editor.connections.snapshot)
        let intent = SettingsConnectionIntent(snapshot: snapshot)
        XCTAssertEqual(intent.orderedTools, [.codex]); XCTAssertEqual(port.grants, 0)
        let confirmation = try XCTUnwrap(app.editor.connections.requestAllow(intent))
        XCTAssertEqual(port.grants, 0)
        await app.editor.connections.confirm(confirmation.id)
        await app.editor.connections.confirm(confirmation.id)
        XCTAssertEqual(port.grants, 1); XCTAssertEqual(port.reads, 3)
        XCTAssertEqual(canonicalDeliveries, 2, "Only inspected and committed canonical readback reach the refresh hook")
        XCTAssertEqual(app.editor.connections.snapshot?.consentGeneration, 2)
        XCTAssertEqual(app.editor.connections.snapshot?.tools.first?.authorization, .allowed)
        entry.flow.dispose()
    }
    func testUnavailableRealBackendMenuHasHumanReasonAndReachesSameLocalAbout() async throws {
        let app = SettingsApplicationCoordinator(store: try store(), apply: { _ in })
        let port = Port(), surface = Surface(), firstRun = Surface()
        let base = CommunitySettingsSession(application: app, canPresent: { true }, activate: {}, makeSurface: { editor in
            XCTAssertTrue(editor === app.editor); return surface
        })
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(port),
            placementSource: Placement(), canPresent: { true }, makeFirstRun: { _ in firstRun })
        await entry.restorePreferences()
        entry.updateUsageState(snapshot: nil, diagnostics: .init(), now: Date())
        XCTAssertEqual(entry.currentUsageNextStep?.destination, .about)
        XCTAssertTrue(entry.currentUsageMessage.chinese.contains("关于"))
        XCTAssertFalse(entry.usageAccessMenuItem.title.contains("Request unavailable"))
        let target = try XCTUnwrap(entry.usageAccessMenuItem.target as? NSObject)
        let action = try XCTUnwrap(entry.usageAccessMenuItem.action)
        _ = target.perform(action, with: entry.usageAccessMenuItem)
        for _ in 0..<1000 where surface.panes.isEmpty { await Task.yield() }
        XCTAssertEqual(surface.panes.count, 1); XCTAssertEqual(surface.panes.first ?? nil, "about")
        XCTAssertEqual(port.reads, 0); XCTAssertEqual(port.grants, 0)
        XCTAssertEqual(firstRun.panes.count, 1)
        entry.flow.dispose()
    }
    private func control(_ view: NSView, _ id: String) throws -> ConnectionButton {
        func find(_ view: NSView) -> ConnectionButton? {
            if let button = view as? ConnectionButton, button.accessibilityIdentifier() == id { return button }
            return view.subviews.lazy.compactMap(find).first
        }
        return try XCTUnwrap(find(view), "Missing actual mounted control: " + id)
    }
    func testClaudeKeychainChoiceMountsFromActualFactoryAndOnlyExplicitOptInIsSent() async throws {
        for recordsChoice in [true, false] {
            let app = SettingsApplicationCoordinator(store: try store(), apply: { _ in })
            let port = Port(); port.toolID = "claude"; port.recordKeychain = recordsChoice
            port.expectedKeychain = ["claude": "allow"]
            port.availability = .init(canInspect: true, canGrant: true, canForget: true)
            let firstRun = Surface()
            var mounted: SettingsConnectionsView?
            let base = CommunitySettingsSession(application: app, canPresent: { true }, environment: { .init() }, activate: {})
            let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(port),
                placementSource: Placement(), canPresent: { true }, makeFirstRun: { editor in
                    XCTAssertTrue(editor === app.editor)
                    mounted = SettingsConnectionsView(editor: editor, firstRun: true)
                    return firstRun
                })
            await entry.restorePreferences()
            let view = try XCTUnwrap(mounted)
            let choice = try control(view, "connections.keychain.claude")
            XCTAssertEqual(choice.state, .off); XCTAssertEqual(port.grants, 0)
            choice.invoke?()
            XCTAssertEqual(try control(view, "connections.keychain.claude").state, .on)
            XCTAssertEqual(port.grants, 0, "Checking is a draft, never a Keychain read or grant")
            try control(view, "connections.allowSelected").invoke?()
            guard case .awaitingConfirmation(let confirmation) = app.editor.connections.phase else { return XCTFail("Missing exact confirmation") }
            XCTAssertTrue(SettingsConnectionPresentation.confirmation(confirmation.action).english.contains("Keychain"))
            XCTAssertEqual(port.grants, 0)
            try control(view, "connections.confirm").invoke?()
            for _ in 0..<1000 where port.grants == 0 || app.editor.connections.isBusy { await Task.yield() }
            XCTAssertEqual(port.grants, 1); XCTAssertEqual(port.reads, 3)
            XCTAssertEqual(app.editor.connections.snapshot?.tools.first?.keychain, recordsChoice ? .allowed : .unset)
            XCTAssertEqual(app.editor.connections.phase, recordsChoice ? .idle : .failed(.invalidResponse))
            await app.editor.connections.confirm(confirmation.id); XCTAssertEqual(port.grants, 1)
            XCTAssertNil(view.window, "Construction proof must not open a real window")
            entry.flow.dispose()
        }
    }
    func testClaudeKeychainChangedDraftAndUncheckedNormalSettingsNeverGrantOrDenyIt() async throws {
        let app = SettingsApplicationCoordinator(store: try store(), apply: { _ in })
        await app.reload()
        _ = try await app.editor.completeFirstRun(options: .init(preferences: app.editor.snapshot!.preferences),
            action: .done, host: .standalone, expectedRevision: app.editor.snapshot!.revision)
        let port = Port(); port.toolID = "claude"; port.keychainState = "allowed"
        port.availability = .init(canInspect: true, canGrant: true, canForget: true)
        let surface = Surface(); var mounted: SettingsConnectionsView?
        let base = CommunitySettingsSession(application: app, canPresent: { true }, environment: { .init() }, activate: {}, makeSurface: { editor in
            mounted = SettingsConnectionsView(editor: editor); return surface
        })
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(port),
            placementSource: Placement(), canPresent: { true }, makeFirstRun: { _ in XCTFail("Completed setup must use normal Settings"); return Surface() })
        defer { entry.flow.dispose() }
        await entry.restorePreferences(); await entry.flow.perform(.connections)
        let view = try XCTUnwrap(mounted)
        XCTAssertEqual(try control(view, "connections.keychain.claude").state, .off, "Recorded allow never becomes a new checked intention")
        try control(view, "connections.keychain.claude").invoke?()
        try control(view, "connections.connect.claude").invoke?()
        guard case .awaitingConfirmation(let old) = app.editor.connections.phase else { return XCTFail("Missing confirmation") }
        try control(view, "connections.keychain.claude").invoke?()
        await app.editor.connections.confirm(old.id); XCTAssertEqual(port.grants, 0, "Editing the checkbox invalidates its old confirmation")
        try control(view, "connections.connect.claude").invoke?()
        try control(view, "connections.confirm").invoke?()
        for _ in 0..<1000 where port.grants == 0 || app.editor.connections.isBusy { await Task.yield() }
        XCTAssertEqual(port.grants, 1); XCTAssertEqual(port.keychainState, "allowed", "An unchecked choice is omitted, never deny/Forget")
        XCTAssertEqual(app.editor.connections.phase, .idle); XCTAssertNil(view.window)
    }
    private struct PlacementTimeout: Error, CustomStringConvertible {
        let description: String
    }
    private func waitForPlacement(in store: SettingsStore, after revision: UInt64,
                                  edge: SettingsDockEdge, floating: Bool = false,
                                  timeout: Duration = .seconds(5),
                                  widget: () -> DockEdgePlacement?) async throws -> SettingsSnapshot {
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            let saved = await store.snapshot()
            if saved.revision > revision, saved.preferences.dockEdge == edge,
               (saved.preferences.dockFloating == true) == floating,
               let placement = widget(), String(describing: placement.edge) == edge.rawValue,
               (placement.floating != nil) == floating {
                return saved
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        let position = floating ? "floating with the \(edge) edge" : "docked on the \(edge) edge"
        throw PlacementTimeout(description: "Timed out waiting for a stored revision after \(revision) and the widget \(position)")
    }
    func testMissingPlacementSaveReportsWhatTimedOut() async throws {
        let store = try store()
        try await store.update { $0.dockEdge = .left }
        let before = await store.snapshot()
        // Both sides already show the requested edge, but the new save never arrives.
        let layout = DockEdgeLayout(displayID: "fixture", edge: .left, expandedSize: .init(width: 80, height: 180),
                                    sliverLength: 180, sliverThickness: 4, hoverRects: [])
        let widget = DockEdgePlacement(displayID: "fixture", edge: .left, alongFraction: 0.5,
                                       frame: .zero, sliverFrame: .zero, wakeFrame: .zero, layout: layout)
        do {
            _ = try await waitForPlacement(in: store, after: before.revision, edge: .left,
                                           timeout: .milliseconds(50)) { widget }
            XCTFail("A missing save must time out")
        } catch let error as PlacementTimeout {
            XCTAssertTrue(error.description.contains("stored revision after \(before.revision)"))
            XCTAssertTrue(error.description.contains("widget docked on the left edge"))
        }
    }
    func testActualHostThroughSameFactoryKeepsObservedPlacementSynchronizedWithoutPersistingRecovery() async throws {
        let store = try store()
        try await store.update { $0.dockDisplayID = "missing"; $0.dockEdge = .right; $0.dockAlongFraction = 0.75 }
        let before = await store.snapshot()
        let screen = DockDisplayArea(id: "fixture", frame: .init(x: 0, y: 0, width: 1200, height: 900), visibleFrame: .init(x: 0, y: 0, width: 1200, height: 900))
        let host = StaticDockPreviewHost(appearance: { view, rows, _ in
            try view.applyCommunity(rows); view.setFrameSize(.init(width: 80, height: 180))
            return .init(hoverRects: [view.bounds])
        }, currentDate: { Date(timeIntervalSince1970: 1_800_000_000) }, createsNativePanels: false,
        nativeEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "fixture") }, elapsedClock: { 0 }, edgeScheduling: Scheduler(), purpose: .production)
        defer { host.close() }
        XCTAssertEqual(host.purpose, .production)
        let app = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        let base = CommunitySettingsSession(application: app, canPresent: { false })
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(Port()), placementSource: host, canPresent: { false })
        await entry.restorePreferences(); host.setPresentationAllowed(true)
        let placement = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertNoThrow(try CommunityDockPlacementFacts.requireSynchronized(placement, recovering: true, application: app))
        XCTAssertEqual(app.editor.context.dockPlacementObservation?.displayID, "fixture")
        host.setPresentationAllowed(false)
        XCTAssertNil(app.editor.context.dockPlacementObservation)
        let after = await store.snapshot()
        XCTAssertEqual(after.revision, before.revision)
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        XCTAssertEqual(try encoder.encode(after.preferences), try encoder.encode(before.preferences), "Observed recovery must never rewrite the saved preferred display/edge/fraction")
        XCTAssertNil(host.nativePanel)
        // Use the same commit port called by the production Dock's drag receipt.
        let commit = try XCTUnwrap(host.commitDisplayPlacement, "The real factory must wire the return path to the same editor")
        host.setPresentationAllowed(true)
        // Hold the real save past the old turn limit, then deliver it through the factory's port.
        let delayedSave = Task { @MainActor in
            for _ in 0...1000 { await Task.yield() }
            guard !Task.isCancelled else { return }
            commit("fixture", .left, 0.35)
        }
        defer { delayedSave.cancel() }
        let saved = try await waitForPlacement(in: store, after: after.revision, edge: .left) {
            host.edgePresentation?.placement
        }
        let moved = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertEqual(moved.edge, .left)
        XCTAssertNoThrow(try CommunityDockPlacementFacts.requireSynchronized(moved, recovering: false, application: app))
        XCTAssertEqual(saved.preferences.dockEdge, .left)
        XCTAssertEqual(saved.preferences.dockAlongFraction, 0.35)
        let row = try XCTUnwrap(try SettingsCatalogue.rows(preferences: saved.preferences, context: app.editor.context).first { $0.key == .dockEdge })
        XCTAssertTrue(row.subtitle.chinese.contains("的左侧"))
        host.setPresentationAllowed(false)
        XCTAssertNil(host.nativePanel)
        entry.flow.dispose()
    }
    func testFreshFactoryFirstRunExplainsKeychainRecordsAndTheUncheckedNextStep() async throws {
        let cases = [("allowed", "Allowed by your choice", "已按你的选择允许"),
                     ("denied", "Not allowed by your choice", "你选择了不允许"),
                     ("unset", "Permission not requested yet", "尚未请求权限")]
        for (raw, english, chinese) in cases {
            let app = SettingsApplicationCoordinator(store: try store(), apply: { _ in })
            let port = Port(); port.toolID = "claude"; port.keychainState = raw
            port.availability = .init(canInspect: true, canGrant: true, canForget: true)
            var mounted: SettingsConnectionsView?
            let base = CommunitySettingsSession(application: app, canPresent: { true }, environment: { .init() }, activate: {})
            let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(port),
                canPresent: { true }, makeFirstRun: { editor in
                    XCTAssertTrue(editor === app.editor)
                    mounted = SettingsConnectionsView(editor: editor, firstRun: true)
                    return Surface()
                })
            await entry.restorePreferences()
            let view = try XCTUnwrap(mounted)
            for language in [SettingsLanguage.english, .chinese] {
                view.apply(language: language)
                let labels = view.arrangedSubviews.compactMap { ($0 as? NSTextField)?.stringValue }
                let expected = language == .english ? "Keychain permission: " + english : "钥匙串权限：" + chinese
                XCTAssertTrue(labels.contains(expected), "The actual first-run section must translate " + raw)
                XCTAssertTrue(labels.contains { $0.contains(language == .english ? "usage cannot be read" : "无法读取用量") })
                XCTAssertFalse(labels.contains { $0 == "?" || $0.hasSuffix(": " + raw) || $0.hasSuffix("：" + raw) })
                XCTAssertEqual(try control(view, "connections.keychain.claude").state, .off)
            }
            XCTAssertEqual(port.grants, 0); XCTAssertNil(view.window)
            entry.flow.dispose()
        }
    }
    func testFreshFactoryWithNoToolsOffersSignInRecheckAndLocalSettingsAction() async throws {
        let app = SettingsApplicationCoordinator(store: try store(), apply: { _ in })
        let port = Port(); port.reportsTool = false
        port.availability = .init(canInspect: true, canGrant: true, canForget: true)
        var mounted: SettingsConnectionsView?
        let base = CommunitySettingsSession(application: app, canPresent: { true }, environment: { .init() }, activate: {})
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(port),
            canPresent: { true }, makeFirstRun: { editor in
                mounted = SettingsConnectionsView(editor: editor, firstRun: true); return Surface()
            })
        defer { entry.flow.dispose() }
        await entry.restorePreferences()
        let view = try XCTUnwrap(mounted)
        for language in [SettingsLanguage.english, .chinese] {
            view.apply(language: language)
            let labels = view.arrangedSubviews.compactMap { ($0 as? NSTextField)?.stringValue }
            XCTAssertTrue(labels.contains { $0.contains(language == .english ? "Sign in to a supported tool" : "请先登录受支持的工具") })
            XCTAssertTrue(try control(view, "connections.detect").isEnabled)
            XCTAssertFalse(try control(view, "connections.allowSelected").isEnabled)
        }
        entry.updateUsageState(snapshot: nil, diagnostics: .init(), now: Date())
        XCTAssertNotNil(entry.currentUsageNextStep)
        XCTAssertFalse(entry.usageAccessMenuItem.title.contains("?"))
        XCTAssertEqual(port.grants, 0); XCTAssertNil(view.window)
    }

    func testFreshFactoryReadingOffOffersTheSameLocalAboutAction() async throws {
        let app = SettingsApplicationCoordinator(store: try store(), apply: { _ in })
        let port = Port(); port.readingMode = "off"
        port.availability = .init(canInspect: true, canGrant: true, canForget: true)
        let surface = Surface(); var mounted: SettingsConnectionsView?
        let base = CommunitySettingsSession(application: app, canPresent: { true }, environment: { .init() }, activate: {},
            makeSurface: { editor in XCTAssertTrue(editor === app.editor); return surface })
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(port),
            canPresent: { true }, makeFirstRun: { editor in
                mounted = SettingsConnectionsView(editor: editor, firstRun: true); return Surface()
            })
        defer { entry.flow.dispose() }
        await entry.restorePreferences()
        let view = try XCTUnwrap(mounted)
        XCTAssertFalse(try control(view, "connections.allowSelected").isEnabled)
        XCTAssertEqual(app.editor.connections.snapshot?.mode, .off)
        let help = try control(view, "connections.modeHelp")
        XCTAssertTrue(help.isEnabled); help.invoke?()
        for _ in 0..<1000 where surface.panes.isEmpty { await Task.yield() }
        XCTAssertEqual(surface.panes.first ?? nil, "about")
        XCTAssertEqual(port.grants, 0); XCTAssertNil(view.window)
    }

    /// #2617 at the production widget: a drop away from every edge stays there, is saved, and Settings says so.
    /// Fails before: the widget jumped to the nearest edge on release.
    func testTheProductionWidgetDroppedMidScreenStaysFloatingAndIsSaved() async throws {
        let store = try store()
        try await store.update { $0.dockEdge = .right; $0.dockDisplayID = "fixture"; $0.autoHide = false }
        let screen = DockDisplayArea(id: "fixture", frame: .init(x: 0, y: 0, width: 1200, height: 900), visibleFrame: .init(x: 0, y: 0, width: 1200, height: 900))
        var now: TimeInterval = 0
        var presence = DockPresence()
        var pointer = CGPoint(x: 1180, y: 450)
        let host = ProductionDockFactory.community(createsNativePanels: false,
            nativeEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "fixture", pointer: pointer, presence: presence) },
            elapsedClock: { now }, edgeScheduling: Scheduler())
        defer { host.close() }
        let app = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        let base = CommunitySettingsSession(application: app, canPresent: { false })
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(Port()),
            placementSource: host, canPresent: { false })
        defer { entry.flow.dispose() }
        await entry.restorePreferences(); host.setPresentationAllowed(true)
        host.requestAutoCollapse = { _ in }
        now = 1; host.refreshPresence()
        let placement = try XCTUnwrap(host.edgePresentation?.placement)
        let handler = try XCTUnwrap(host.dockView.backgroundDragDelegate)
        let bounds = host.dockView.bounds
        let candidates = (0..<Int(bounds.height)).lazy.flatMap { y in
            (0..<Int(bounds.width)).lazy.map { x in CGPoint(x: CGFloat(x) + 0.5, y: CGFloat(y) + 0.5) }
        }
        let local = try XCTUnwrap(candidates.first { handler.backgroundCanDrag(local: $0) && host.dockView.isPainted(atLocal: $0) })
        let start = CGPoint(x: placement.frame.minX + local.x, y: placement.frame.maxY - local.y)
        pointer = start; presence.mouseButtonDown = true
        XCTAssertTrue(handler.beginBackgroundMove(local: local, global: start))
        let drop = CGPoint(x: 600, y: 450)
        pointer = drop; handler.updateBackgroundMove(global: drop)
        let carried = try XCTUnwrap(host.edgePresentation?.paintedFrame)
        let carriedEdge = try XCTUnwrap(host.edgePresentation?.placement?.edge)
        let expectedEdge = try XCTUnwrap(SettingsDockEdge(rawValue: String(describing: carriedEdge)))
        let beforeDrop = await store.snapshot()
        presence.mouseButtonDown = false; handler.endBackgroundMove(global: drop)
        let saved = try await waitForPlacement(in: store, after: beforeDrop.revision, edge: expectedEdge, floating: true) {
            host.refreshPresence()
            return host.edgePresentation?.placement
        }
        host.refreshPresence()
        let rested = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertEqual(rested.frame.minX, carried.minX, accuracy: 0.5)
        XCTAssertEqual(rested.frame.minY, carried.minY, accuracy: 0.5)
        XCTAssertEqual(saved.preferences.dockFloating, true)
        XCTAssertEqual(try XCTUnwrap(saved.preferences.dockFloatingSpot).x, Double(carried.minX), accuracy: 0.5)
        let row = try XCTUnwrap(try SettingsCatalogue.rows(preferences: saved.preferences, context: app.editor.context).first { $0.key == .dockEdge })
        XCTAssertTrue(row.subtitle.english.contains("Currently floating"))

        // Auto-collapse cannot apply while floating: the menu item and the row are off and say why, until it docks.
        // Fails before: both stayed enabled.
        func menuItem(_ id: String) -> NSMenuItem? { host.menu().items.first { $0.accessibilityIdentifier() == id } }
        func autoCollapseRow() throws -> SettingsRow {
            let preferences = try XCTUnwrap(app.editor.snapshot).preferences
            return try XCTUnwrap(try SettingsCatalogue.rows(preferences: preferences, context: app.editor.context).first { $0.key == .autoHide })
        }
        XCTAssertEqual(try XCTUnwrap(menuItem("dock.menu.autoCollapse")).isEnabled, false)
        XCTAssertEqual(menuItem("dock.menu.autoCollapse.reason")?.title,
                       SettingsDockPlacementText.unavailableWhileFloating.value(saved.preferences.language))
        XCTAssertEqual(try autoCollapseRow().availability, .unavailableWhileFloating)
        _ = try await app.editor.commit(SettingsB21Edit.dockEdge(.left)) // not the pre-drop edge
        for _ in 0..<1000 where app.editor.context.dockPlacementObservation?.floating != false { host.refreshPresence(); await Task.yield() }
        XCTAssertEqual(try XCTUnwrap(menuItem("dock.menu.autoCollapse")).isEnabled, true)
        XCTAssertNil(menuItem("dock.menu.autoCollapse.reason"))
        XCTAssertEqual(try autoCollapseRow().availability, .available)

        // Free float chosen in Settings: the widget floats at the saved edge and height, with no spot.
        XCTAssertTrue(app.editor.context.capabilities.dockFloatingAvailable, "the TE widget host offers Free float")
        let left = try XCTUnwrap(host.edgePresentation?.placement)
        _ = try await app.editor.commit(SettingsB21Edit.dockMode(edge: nil, floating: true))
        for _ in 0..<1000 where app.editor.context.dockPlacementObservation?.floating != true { host.refreshPresence(); await Task.yield() }
        let free = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertNotNil(free.floating)
        XCTAssertEqual(free.frame.minX, left.frame.minX, accuracy: 0.5)
        XCTAssertEqual(free.frame.minY, left.frame.minY, accuracy: 0.5)
        XCTAssertEqual(try autoCollapseRow().availability, .unavailableWhileFloating)
        let freed = await store.snapshot()
        XCTAssertNil(freed.preferences.dockFloatingSpot)
    }

    func testRealCommunityFactoryRegistersTheGestureHandlerAndPersistsItsDropWithOfficialSkinWithoutAWindow() async throws {
        let store = try store()
        try await store.update { $0.dockEdge = .right; $0.dockDisplayID = "fixture"; $0.autoHide = false }
        let screen = DockDisplayArea(id: "fixture", frame: .init(x: 0, y: 0, width: 1200, height: 900), visibleFrame: .init(x: 0, y: 0, width: 1200, height: 900))
        var now: TimeInterval = 0
        var presence = DockPresence()
        var pointer = CGPoint(x: 1180, y: 450)
        let host = ProductionDockFactory.community(createsNativePanels: false,
            nativeEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "fixture", pointer: pointer, presence: presence) },
            elapsedClock: { now }, edgeScheduling: Scheduler())
        defer { host.close() }
        let app = SettingsApplicationCoordinator(store: store) { host.apply($0) }
        let base = CommunitySettingsSession(application: app, canPresent: { false })
        let entry = try CommunityApplicationFactory.connectSettings(base: base, application: app, backend: backend(Port()),
            placementSource: host, canPresent: { false })
        defer { entry.flow.dispose() }
        await entry.restorePreferences(); host.setPresentationAllowed(true)
        now = 1; host.refreshPresence()
        XCTAssertEqual(host.purpose, .production)
        XCTAssertEqual(host.edgePresentation?.state, .expanded)
        let placement = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertEqual(placement.edge, .right)
        let handler = try XCTUnwrap(host.dockView.backgroundDragDelegate,
            "This must be the production handler installed by present, not a test-installed callback")
        let bounds = host.dockView.bounds
        let candidates = (0..<Int(bounds.height)).lazy.flatMap { y in
            (0..<Int(bounds.width)).lazy.map { x in CGPoint(x: CGFloat(x) + 0.5, y: CGFloat(y) + 0.5) }
        }
        let local = try XCTUnwrap(candidates.first { handler.backgroundCanDrag(local: $0) && host.dockView.isPainted(atLocal: $0) },
            "The official hull must expose a painted, registered background drag point")
        XCTAssertTrue(host.dockView.hitTest(local) === host.dockView, "The registered hull point must reach the actual Dock view")
        XCTAssertTrue(handler.backgroundCanDrag(local: local))
        XCTAssertFalse(handler.backgroundCanDrag(local: CGPoint(x: -1, y: 2)))
        let start = CGPoint(x: placement.frame.minX + local.x, y: placement.frame.maxY - local.y)
        pointer = start; presence.mouseButtonDown = true
        XCTAssertTrue(handler.beginBackgroundMove(local: local, global: start))
        let drop = CGPoint(x: 1, y: 450)
        pointer = drop; handler.updateBackgroundMove(global: drop)
        XCTAssertTrue(handler.isBackgroundMoving)
        XCTAssertEqual(host.edgePresentation?.placement?.edge, .left,
            "The actual official factory must register a left destination, not just its starting edge")
        XCTAssertNotNil(host.dockView.registeredMoveOutlinePath, "The actual official hull has an exact move-outline path")
        let beforeDrop = await store.snapshot()
        presence.mouseButtonDown = false; handler.endBackgroundMove(global: drop)
        let saved = try await waitForPlacement(in: store, after: beforeDrop.revision, edge: .left) {
            host.edgePresentation?.placement
        }
        let moved = try XCTUnwrap(host.edgePresentation?.placement)
        XCTAssertEqual(saved.preferences.dockEdge, .left); XCTAssertEqual(moved.edge, .left)
        XCTAssertNoThrow(try CommunityDockPlacementFacts.requireSynchronized(moved, recovering: false, application: app))
        let row = try XCTUnwrap(try SettingsCatalogue.rows(preferences: saved.preferences, context: app.editor.context).first { $0.key == .dockEdge })
        XCTAssertTrue(row.subtitle.chinese.contains("的左侧"))
        host.setPresentationAllowed(false)
        XCTAssertNil(host.dockView.backgroundDragDelegate)
        XCTAssertNil(host.nativePanel)
    }

}
