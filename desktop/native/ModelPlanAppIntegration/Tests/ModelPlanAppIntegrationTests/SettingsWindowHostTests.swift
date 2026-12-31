// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

@MainActor final class TestSettingsSurface: SettingsWindowSurface {
    var prepared = 0, hidden = 0
    var shown: [String?] = []
    var preparation: (() async -> Void)?
    var onShow: (() -> Void)?
    func prepare() async { prepared += 1; await preparation?() }
    func show(paneID: String?) { shown.append(paneID); onShow?() }
    func hide() { hidden += 1 }
}

@MainActor final class SettingsWindowHostTests: XCTestCase {
    private func application() throws -> SettingsApplicationCoordinator {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("settings-host-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return SettingsApplicationCoordinator(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json"))) { _ in }
    }

    func testD771DefaultSettingsUseNativeSurfaceInTE() async throws {
        let app = try application(), surface = TestSettingsSurface()
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() },
                                      activate: {}, makeSurface: { _ in surface })
        var webBuilds = 0
        host.makeFirstRunWindow = { webBuilds += 1; return nil }
        await host.present(origin: .userInitiated)
        await host.present(paneID: "subscriptions", origin: .userInitiated, subscriptionFocus: "codex")
        XCTAssertEqual(webBuilds, 0)
        XCTAssertEqual(surface.shown, [nil, "subscriptions"])
    }

    func testD771NativeCatalogueIncludesSettingsAndTEControls() throws {
        var context = SettingsPageContext()
        context.configureV1NormalEntry()
        context.capabilities.diagnosticsExportAvailable = true
        let rows = try SettingsCatalogue.rows(preferences: SettingsPreferences(), context: context)
        let keys = Set(rows.map(\.key))
        let restored: Set<SettingKey> = [.language, .login, .notificationConsent, .redBelow, .yellowBelow,
            .showDock, .privacyStatement, .exportDiagnostics, .teAppearance, .teContrast, .teKeySounds, .teHaptics, .teSelfTest]
        XCTAssertTrue(restored.isSubset(of: keys))
        XCTAssertTrue(SettingsStructure.task65.panes.contains { $0.id == "plugins" })
    }

    func testD771WidgetKeepsRetainedQuotaButMovesUnreadableSubscriptionToManagement() async throws {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        var payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(payload["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let store = EngineStore(), source = EngineDockMenuProvider(store: store)
        let provider = EngineDockContentProvider(source: source)
        provider.teWidgetEnabled = true
        let context = EngineDeliveryContext(sessionID: "te-widget", floor: .init(storeEpoch: "te-widget", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context)))
        await store.consume(.context(context))
        for (index, state) in ["retained", "none"].enumerated() {
            var row = template
            account["valueState"] = state
            row["state"] = "failed"
            row["accounts"] = [account]
            projection["rows"] = [row]
            payload["projection"] = projection
            payload["sequence"] = index + 1
            let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: payload))
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID,
                storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: rows), delivery: context), invalidRowCount: 0))
            let content = provider.makeContent(.init(snapshot: nil, diagnostics: .init(), now: Date()))
            XCTAssertEqual(content.snapshot.inputs.count, state == "retained" ? 1 : 0, state)
            XCTAssertEqual(content.snapshot.subscriptions.map(\.tool), ["codex"], state)
        }
    }

    func testD771ManagementKeepsTheNativeAccountRosterBeforeConsentFactsArrive() async throws {
        let app = try application()
        await app.reload()
        var context = app.editor.context
        context.subscriptions = [
            .init(id: "0000000000000011", name: .init("Codex", "Codex"), plan: "Pro", source: .fresh, tool: "codex"),
            .init(id: "0000000000000012", name: .init("Codex", "Codex"), plan: "Team", source: .fresh, tool: "codex"),
            .init(id: "claude", name: .init("Claude Code", "Claude Code"), source: .stale, tool: "claude"),
            .init(id: "cursor", name: .init("Cursor", "Cursor"), source: .unavailable, isUnstable: true,
                  cause: .words("file_unreadable", tool: "cursor"), tool: "cursor"),
        ]
        app.update(context: context)
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        let panel = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: "0000000000000012")
        func visibleRows() throws -> [[String: Any]] {
            try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
        }
        let initial = try visibleRows()
        XCTAssertEqual(initial.compactMap { $0["id"] as? String }, context.subscriptions.map(\.id))
        XCTAssertEqual(initial.compactMap { $0["status"] as? String }, ["reading", "reading", "reading", "failed"])
        XCTAssertEqual(panel.snapshot()["subscriptionFocus"] as? String, "0000000000000012")
        XCTAssertTrue((initial.last?["actions"] as? [String])?.contains("dismiss") == true)
        try await app.editor.commit(TESurfaceEdit.dismissSubscription("cursor", true))
        XCTAssertEqual(try visibleRows().last?["dismissed"] as? Bool, true)
        XCTAssertEqual(try visibleRows().last?["actions"] as? [String], ["restore"])
        XCTAssertEqual(try visibleRows().last?["hidden"] as? Bool, false, "A dismissal flag alone does not pause reading")
    }

    /// #2976: the first-run page keeps a consent left with "Not now" closed while the same request repeats, and opens it
    /// again for a new one. The panel delivers only a changed snapshot, so the request is part of it.
    func testANewRequestForTheSameToolIsNotARepeatedSnapshot() async throws {
        let app = try application()
        await app.reload()
        var context = app.editor.context
        context.subscriptions = [.init(id: "claude", name: .init("Claude Code", "Claude Code"), source: .stale, tool: "claude")]
        app.update(context: context)
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        func request(_ page: TEManagedSubscriptions) -> String? { page.snapshot()["subscriptionFocusRequest"] as? String }
        let first = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: "claude", firstRun: true)
        let again = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: "claude", firstRun: true)
        XCTAssertEqual(first.snapshot()["subscriptionFocus"] as? String, "claude")
        let firstRequest = try XCTUnwrap(request(first))
        XCTAssertEqual(request(first), firstRequest, "a repeated snapshot is the same request")
        XCTAssertNotEqual(try XCTUnwrap(request(again)), firstRequest)
    }

    func testAnOpenedRowGivesTheDayOfAReadingThatIsNotFromToday() async throws {
        let app = try application()
        await app.reload()
        let today = Date()
        let older = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -3, to: today))
        var context = app.editor.context
        context.subscriptions = [
            .init(id: "0000000000000011", name: .init("Codex", "Codex"), source: .fresh, tool: "codex", observedAt: today),
            .init(id: "claude", name: .init("Claude Code", "Claude Code"), source: .stale, tool: "claude", observedAt: older),
        ]
        app.update(context: context)
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        let panel = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: nil)
        let tools = try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "HH:mm"
        let clock = formatter.string(from: today)
        formatter.dateFormat = "M/d"
        XCTAssertEqual(tools.compactMap { $0["last"] as? String }, [clock, formatter.string(from: older)])
    }

    func testAStableSubscriptionMovesWhileAnotherOneIsUnstable() async throws {
        let app = try application()
        await app.reload()
        var context = app.editor.context
        context.subscriptions = [
            .init(id: "0000000000000011", name: .init("Codex", "Codex"), source: .fresh, tool: "codex"),
            .init(id: "cursor", name: .init("Cursor", "Cursor"), source: .unavailable, isUnstable: true, tool: "cursor"),
            .init(id: "claude", name: .init("Claude Code", "Claude Code"), source: .fresh, tool: "claude"),
        ]
        app.update(context: context)
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: rows), ready: { true })
        let panel = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: nil)
        XCTAssertNil(panel.moveEdit(tool: "cursor", to: "claude"))
        let edit = try XCTUnwrap(panel.moveEdit(tool: "claude", to: "0000000000000011"))
        try await app.editor.commit(edit)
        let saved = try XCTUnwrap(app.editor.snapshot?.preferences)
        XCTAssertEqual(try saved.presentedSubscriptionIDs(["0000000000000011", "claude"], includingHidden: true),
                       ["claude", "0000000000000011"])
    }

    func testD943ARetiredToolOrOneThatIsNotOpenIsOfferedNoRetry() async throws {
        let (manager, entry, _) = try await TEManagedSubscriptionsTests.manager(.allowed)
        entry.controller.onRetryTool = { _ in }
        func row(_ tool: String, code: String) throws -> [String: Any] {
            var context = manager.editor.context
            context.subscriptions = [.init(id: "0000000000000011", name: .init("Codex", "Codex"), source: .unavailable,
                                           cause: .words(code, tool: tool), tool: tool, readRoute: .runtimeRpc)]
            manager.editor.update(context: context)
            let rows = try XCTUnwrap(manager.snapshot()["subscriptionTools"] as? [[String: Any]])
            return try XCTUnwrap(rows.first { ($0["id"] as? String) == "0000000000000011" })
        }
        let lost = try row("codex", code: "network")
        XCTAssertEqual(lost["status"] as? String, "failed")
        XCTAssertTrue(try XCTUnwrap(lost["actions"] as? [String]).contains("retry"))
        for (tool, code, status) in [("codex", "unsupported_client", "failed"), ("antigravity", "runtime_missing", "not-open")] {
            let offered = try row(tool, code: code)
            XCTAssertEqual(offered["status"] as? String, status, code)
            XCTAssertFalse(try XCTUnwrap(offered["actions"] as? [String]).contains("retry"), code)
        }
    }

    func testManagementExportsDeclaredPlansAsReadOnlyRowsBesideTools() async throws {
        let app = try application()
        await app.reload()
        let declaredTool = "declared:Team%20%2F%20EU"
        let declaredMember = declaredTool + "#manual"
        var context = app.editor.context
        context.subscriptions = [
            .init(id: declaredMember, name: .init("Team / EU", "Team / EU"), source: .unavailable,
                  tool: declaredTool, readRoute: .manual),
            .init(id: "codex#runtime_rpc", name: .init("Codex", "Codex"), source: .unavailable,
                  tool: "codex", readRoute: .runtimeRpc),
        ]
        app.update(context: context)
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let snapshot = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: snapshot), ready: { true })
        entry.controller.onRetryTool = { _ in XCTFail("The declared plan has no reader to retry") }
        let panel = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: declaredMember)
        let state = panel.snapshot()
        let tools = try XCTUnwrap(state["subscriptionTools"] as? [[String: Any]])
        XCTAssertEqual(tools.count, 2)
        let declared = try XCTUnwrap(tools.first)
        let panelID = try XCTUnwrap(declared["id"] as? String)
        XCTAssertNotNil(panelID.range(of: "^declared:[a-f0-9]{64}$", options: .regularExpression))
        XCTAssertEqual(state["subscriptionFocus"] as? String, panelID)
        XCTAssertEqual(declared["name"] as? String, "Team / EU")
        XCTAssertNil(declared["tool"])
        XCTAssertEqual(declared["routes"] as? [String], [])
        XCTAssertEqual(declared["actions"] as? [String], [])
        XCTAssertEqual(tools.last?["tool"] as? String, "codex")
        XCTAssertEqual(tools.last?["actions"] as? [String], ["move", "alias", "retry", "dismiss"])
    }

    func testD692SubscriptionDisclosuresNameLocalizedReadingLocations() async throws {
        let app = try application()
        await app.reload()
        _ = try await app.editor.commit(SettingsB21Edit.language(.chinese))
        var context = app.editor.context
        context.subscriptions = [
            .init(id: "0000000000000011", name: .init("Codex", "Codex"), source: .fresh, tool: "codex", readRoute: .runtimeRpc),
            .init(id: "0000000000000012", name: .init("Codex", "Codex"), source: .fresh, tool: "codex", readRoute: .savedLoginApi),
        ]
        app.update(context: context)
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        let snapshot = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: fixture))
        let entry = ScopeConsentEntry(client: SettingsJourneyClient(store: EngineStore(), rows: snapshot), ready: { true },
                                      makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1,
                      consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let runtime = try WireConsentScope(scope: "kiro.runtime_usage", tool: "kiro", route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let status = try WireConsentScope(scope: "kiro.status", tool: "kiro", route: .statusLine,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        entry.controller.receiveAcceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [runtime, status]))
        let panel = TEManagedSubscriptions(entry: entry, editor: app.editor, focus: nil)
        let tools = try XCTUnwrap(panel.snapshot()["subscriptionTools"] as? [[String: Any]])
        XCTAssertEqual(tools.first(where: { $0["id"] as? String == "0000000000000011" })?["location"] as? String,
                       "Codex 本机服务的额度接口（account/rateLimits/read）")
        XCTAssertEqual(tools.first(where: { $0["id"] as? String == "0000000000000012" })?["location"] as? String,
                       "~/.codex/auth.json 里的额度令牌")
        let kiro = try XCTUnwrap(tools.first { $0["id"] as? String == "kiro" })
        XCTAssertEqual(kiro["localLocation"] as? String,
                       "Kiro 本机服务的用量接口（_kiro/account/getUsage） · Kiro 的本机状态栏读数")
        XCTAssertEqual(kiro["actions"] as? [String], ["allow", "paths", "dismiss"])

        // A found, not connected tool can be hidden and shown again.
        func found() throws -> [String: Any] {
            try XCTUnwrap((panel.snapshot()["subscriptionTools"] as? [[String: Any]])?.first { $0["id"] as? String == "kiro" })
        }
        XCTAssertEqual(try found()["attached"] as? Bool, false)
        XCTAssertEqual(try found()["detected"] as? Bool, true)
        try await app.editor.commit(TESurfaceEdit.dismissSubscription("kiro", true))
        XCTAssertEqual(try found()["dismissed"] as? Bool, true)
        XCTAssertEqual(try found()["actions"] as? [String], ["restore"])
        try await app.editor.commit(TESurfaceEdit.dismissSubscription("kiro", false))
        XCTAssertEqual(try found()["dismissed"] as? Bool, false)
        XCTAssertEqual(try found()["actions"] as? [String], ["allow", "paths", "dismiss"])
    }

    func testEntryPointsReuseOneEditorAndLazySurface() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var builds = 0
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }) { editor in
            XCTAssertTrue(editor === app.editor); builds += 1; return surface
        }
        XCTAssertEqual(builds, 0)
        await host.present(paneID: "dock")
        try await app.commit(.size(.large))
        await host.present(paneID: "appearance")
        XCTAssertEqual(builds, 1); XCTAssertEqual(surface.prepared, 2)
        XCTAssertEqual(surface.shown.compactMap { $0 }, ["dock", "appearance"])
        XCTAssertEqual(app.editor.effective?.size, .large)
        let item = host.menuItem(title: "Settings…")
        XCTAssertTrue(item.target === host); XCTAssertNotNil(item.action)
        XCTAssertEqual(item.keyEquivalent, ","); XCTAssertEqual(item.keyEquivalentModifierMask, .command)
    }

    func testBlockedEntryDoesNotLoadOrConstructAWindow() async throws {
        let app = try application()
        let host = SettingsWindowHost(application: app, canPresent: { false }, environment: { .init() }) { _ in
            XCTFail("ineligible entry constructed a window"); return TestSettingsSurface()
        }
        await host.present()
        XCTAssertNil(app.editor.snapshot)
    }

    func testEligibilityIsRecheckedAfterPreparation() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var allowed = true
        surface.preparation = { allowed = false }
        let host = SettingsWindowHost(application: app, canPresent: { allowed }, environment: { .init() }, makeSurface: { _ in surface })
        await host.present()
        XCTAssertEqual(surface.prepared, 1); XCTAssertTrue(surface.shown.isEmpty)
    }

    func testSuspendRetiresPendingPresentationAndKeepsSingleton() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var host: SettingsWindowHost!
        var builds = 0
        host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }) { _ in builds += 1; return surface }
        surface.preparation = { host.suspend() }
        await host.present()
        XCTAssertTrue(surface.shown.isEmpty); XCTAssertEqual(surface.hidden, 1)
        surface.preparation = nil
        await host.present()
        XCTAssertEqual(builds, 1); XCTAssertEqual(surface.shown.count, 1)
    }

    func testLatestConcurrentEntryWinsWithoutOrderingAnOldPane() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var waiting: CheckedContinuation<Void, Never>?
        let reached = expectation(description: "first preparation suspended")
        surface.preparation = {
            if surface.prepared == 1 { await withCheckedContinuation { waiting = $0; reached.fulfill() } }
        }
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, makeSurface: { _ in surface })
        let first = Task { await host.present(paneID: "general") }
        await fulfillment(of: [reached], timeout: 2)
        await host.present(paneID: "appearance")
        waiting?.resume(); await first.value
        XCTAssertEqual(surface.shown.compactMap { $0 }, ["appearance"])
    }

    func testReadOnlyEnvironmentFeedsSameApplicationWithoutPreferenceCommit() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var environment = SettingsEnvironment(); environment.reduceMotion = true; environment.darkAppearance = true
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { environment }, makeSurface: { _ in surface })
        await host.present()
        XCTAssertTrue(app.latest?.effective.reduceMotion == true)
        XCTAssertTrue(app.latest?.effective.darkAppearance == true)
        XCTAssertEqual(app.latest?.snapshot.revision, 0)
        XCTAssertEqual(app.latest?.reason, .restore)
    }
    func testPreparationCannotLeaveConsumersBehindTheSharedEditor() async throws {
        let app = try application(), surface = TestSettingsSurface()
        surface.preparation = {
            do { _ = try await app.editor.store.update { $0.size = .small } }
            catch { XCTFail("preparation write failed: \(error)") }
            await app.editor.reload()
        }
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, makeSurface: { _ in surface })
        await host.present()
        XCTAssertEqual(app.editor.effective?.size, .small)
        XCTAssertEqual(app.latest?.effective.size, .small)
        XCTAssertEqual(app.latest?.snapshot.revision, app.editor.snapshot?.revision)
        XCTAssertEqual(surface.shown.count, 1)
    }

    func testMenuAndGearActionsReachTheSameHost() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var builds = 0
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, activate: {}) { _ in builds += 1; return surface }
        let gear = expectation(description: "gear action shown")
        surface.onShow = { gear.fulfill() }; host.action()
        await fulfillment(of: [gear], timeout: 2)
        let menu = expectation(description: "menu action shown")
        surface.onShow = { menu.fulfill() }
        let item = host.menuItem(title: "Settings…")
        _ = host.perform(try XCTUnwrap(item.action), with: item)
        await fulfillment(of: [menu], timeout: 2)
        XCTAssertEqual(builds, 1); XCTAssertEqual(surface.shown.count, 2)
    }

    func testNormalEntrySettingsMenuAndWidgetActionShareTheWindow() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("settings-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let surface = TestSettingsSurface()
        var builds = 0
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, makeSettingsSurface: { _ in builds += 1; return surface },
            activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        defer { app.composition.dock.close() }

        let menu = try XCTUnwrap(app.liveStatusMenu)
        let settings = try XCTUnwrap(menu.items.first { $0.title == "Settings…" })
        XCTAssertEqual(settings.keyEquivalent, ",")
        XCTAssertEqual(settings.keyEquivalentModifierMask, .command)
        let menuShown = expectation(description: "Settings menu opens the actual shared host")
        surface.onShow = { menuShown.fulfill() }
        _ = try XCTUnwrap(settings.target as? NSObject).perform(try XCTUnwrap(settings.action), with: settings)
        await fulfillment(of: [menuShown], timeout: 2)

        let widgetShown = expectation(description: "Widget Settings action opens the same host")
        surface.onShow = { widgetShown.fulfill() }
        let nodes = try XCTUnwrap(app.composition.dock.dockView.accessibilityChildren() as? [NSAccessibilityElement])
        let entry = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.empty" })
        XCTAssertTrue(entry.accessibilityPerformPress())
        await fulfillment(of: [widgetShown], timeout: 2)
        XCTAssertEqual(builds, 1)
        XCTAssertEqual(surface.shown.count, 2)
    }

    func testNormalEntryApplicationMenuDispatchesCommandComma() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("settings-key-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let surface = TestSettingsSurface()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, makeSettingsSurface: { _ in surface }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.stopLifecycle(); await app.composition.stop() }
        await app.prepare()
        let key = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command,
            timestamp: 0, windowNumber: 0, context: nil, characters: ",", charactersIgnoringModifiers: ",",
            isARepeat: false, keyCode: 43))
        let command = try XCTUnwrap(app.applicationMenu.items.first?.submenu?.items.first { $0.keyEquivalent == "," })
        XCTAssertEqual(command.title, "Settings…")
        XCTAssertTrue(command.target === app.settingsHost)
        let shown = expectation(description: "Command-comma opened the shared Settings host")
        surface.onShow = { shown.fulfill() }
        XCTAssertTrue(app.applicationMenu.performKeyEquivalent(with: key))
        await fulfillment(of: [shown], timeout: 2)
        XCTAssertEqual(surface.shown.count, 1)

        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertEqual(command.title, "设置…")
        let localized = expectation(description: "Localized application command still opens the same host")
        surface.onShow = { localized.fulfill() }
        XCTAssertTrue(app.applicationMenu.performKeyEquivalent(with: key))
        await fulfillment(of: [localized], timeout: 2)

        surface.onShow = { XCTFail("Paused Command-comma reopened Settings") }
        app.setActivityPaused(true)
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { false }, displaysAsleep: { _ in false })
        XCTAssertTrue(app.lifecyclePaused)
        XCTAssertFalse(command.isEnabled)
        XCTAssertFalse(app.applicationMenu.performKeyEquivalent(with: key))
        XCTAssertEqual(surface.shown.count, 2)
    }

    func testNormalEntryDoesNotOfferUpdateActionWithAnAdvertisedCapability() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("no-updates-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, activateSettings: {})
        defer { app.composition.dock.close() }
        var context = app.settingsHost.application.editor.context
        context.capabilities.updateServiceAvailable = true
        app.settingsHost.application.update(context: context)
        await app.prepare()
        // D531/D5 (#1393): prepare() reports the update capability only for a real update service; this entry has none,
        // so an advertised capability does not survive it and the update rows stay unavailable.
        XCTAssertNil(app.updateService)
        XCTAssertFalse(app.settingsHost.application.editor.context.capabilities.updateServiceAvailable)
        let menu = try XCTUnwrap(app.liveStatusMenu)
        XCTAssertFalse(menu.items.contains { $0.title == "Check for updates" || $0.title == "检查更新" })
        XCTAssertTrue(menu.items.contains { $0.title == "Quit ModelPlan" })
        // The menu never offers the action even when the capability is advertised after launch (D532: the reminder is the
        // gear lamp and About, not a menu item).
        context = app.settingsHost.application.editor.context
        context.capabilities.updateServiceAvailable = true
        app.settingsHost.application.update(context: context)
        app.renderMenu()
        let rerendered = try XCTUnwrap(app.liveStatusMenu)
        XCTAssertFalse(rerendered.items.contains { $0.title == "Check for updates" || $0.title == "检查更新" })
        XCTAssertTrue(rerendered.items.contains { $0.title == "Quit ModelPlan" })
    }

    func testSuspendAlsoRetiresAnEntryStillQueuedOnTheMainActor() async throws {
        let app = try application(), surface = TestSettingsSurface()
        let unexpected = expectation(description: "suspended queued action ordered a window"); unexpected.isInverted = true
        surface.onShow = { unexpected.fulfill() }
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() }, activate: {}, makeSurface: { _ in surface })
        host.action(); host.suspend()
        await fulfillment(of: [unexpected], timeout: 0.05)
        XCTAssertNil(app.editor.snapshot)
    }

    func testDefaultUIObservationPreservesAuthoritativeWindowAndEntranceGates() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var environment = SettingsEnvironment(); environment.fullscreen = true; environment.entranceAccepted = true
        app.update(environment: environment)
        let host = SettingsWindowHost(application: app, canPresent: { true }, makeSurface: { _ in surface })
        await host.present()
        XCTAssertTrue(app.editor.environment.fullscreen)
        XCTAssertTrue(app.editor.environment.entranceAccepted)
        XCTAssertFalse(try XCTUnwrap(app.latest).effective.dockAllowed)
    }

    func testActivationOccursOnlyImmediatelyBeforeAnExplicitUserShow() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var events: [String] = []
        surface.preparation = { events.append("prepare") }; surface.onShow = { events.append("show") }
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() },
            activate: { events.append("activate") }, makeSurface: { _ in surface })
        await host.present(origin: .userInitiated)
        // A second activation follows the show: Settings has by then made the app regular.
        XCTAssertEqual(events, ["prepare", "activate", "show", "activate"])
        events = []; await host.present(origin: .restoration)
        XCTAssertEqual(events, ["prepare", "show"])
        events = []; await host.present()
        XCTAssertEqual(events, ["prepare", "show"])
    }

    func testLostEligibilityDoesNotActivateForAUserRequest() async throws {
        let app = try application(), surface = TestSettingsSurface()
        var allowed = true, activations = 0
        surface.preparation = { allowed = false }
        let host = SettingsWindowHost(application: app, canPresent: { allowed }, environment: { .init() },
            activate: { activations += 1 }, makeSurface: { _ in surface })
        await host.present(origin: .userInitiated)
        XCTAssertEqual(activations, 0); XCTAssertTrue(surface.shown.isEmpty)
    }

    func testActivationReentrancyCannotOrderASuspendedWindow() async throws {
        let app = try application(), surface = TestSettingsSurface()
        weak var current: SettingsWindowHost?
        let host = SettingsWindowHost(application: app, canPresent: { true }, environment: { .init() },
            activate: { current?.suspend() }, makeSurface: { _ in surface })
        current = host
        await host.present(origin: .userInitiated)
        XCTAssertTrue(surface.shown.isEmpty); XCTAssertEqual(surface.hidden, 1)
    }

}
