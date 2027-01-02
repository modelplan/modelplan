// SPDX-License-Identifier: MIT
import AppKit
import CryptoKit
import XCTest
@_spi(SettingsAcceptance) import ModelPlanSettings
import ModelPlanEngineStore
import ModelPlanEngineClient
import ModelPlanWire
@testable import ModelPlanAppIntegration

private actor RowsEntryClient: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool {
        context.sessionID == "synthetic-entry" && context.floor.storeEpoch == "synthetic-entry" &&
            context.floor.generation == 1 && context.revision == 1
    }
    let store: EngineStore
    private(set) var rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "synthetic-entry", floor: .init(storeEpoch: "synthetic-entry", generation: 1), revision: 1)
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context)))
        await store.consume(.context(context))
        try await publish(rows)
        return context
    }
    func publish(_ value: WireRowsSnapshot) async throws {
        rows = value
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: value), delivery: context), invalidRowCount: value.projection.invalidRowCount))
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string(request.requestId)) }
    private(set) var refreshes: [WireRefreshRequestParams] = []
    private var recovery: WireRowsSnapshot?
    func recoverOnRefresh(_ value: WireRowsSnapshot) { recovery = value }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        refreshes.append(request)
        let id = WireRequestID.string("synthetic-refresh")
        if let recovery {
            let scheduled = [try WireRefreshScheduled(scope: "codex.runtime_usage", at: .init("2026-12-25T17:55:31Z"))]
            let envelope = try WireEnvelope(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                                            consentGeneration: 1, data: scheduled)
            await store.consume(.response(requestID: id, .refresh(.init(envelope: envelope, delivery: context))))
            try await publish(recovery)
        }
        return .init(requestID: id)
    }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("synthetic-plugin")) }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}
@MainActor private final class EntryConsoleSurface: EngineRowsConsoleSurface {
    var shown = 0
    var lastRows: [String] = []
    let composition: EngineDockMenuComposition
    init(_ composition: EngineDockMenuComposition) { self.composition = composition }
    func show() { shown += 1; render() }
    func render() { lastRows = composition.provider.dockContent.dockRows.map(\.id) }
    func hide() {}
}
@MainActor final class EngineRowsEntryTests: XCTestCase {
    /// Search from the window: the subscription rows have their own card, outside the consent view.
    private func settingNode(_ root: NSView, id: String) -> NSView? {
        if root.accessibilityIdentifier() == id { return root }
        for child in root.subviews { if let found = settingNode(child, id: id) { return found } }
        return nil
    }

    private func failedRows(state: String, code: String, accountless: Bool, tool: String? = nil, sequence: Int = 7) throws -> WireRowsSnapshot {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        root["sequence"] = sequence
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["menu", "settings", "dock"]
        if let tool { rows[0]["id"] = tool; rows[0]["name"] = ["en": "Antigravity", "zh": "Antigravity"] }
        rows[0]["state"] = state
        if code == "rpc_error" { rows[0]["consent"] = "allowed" }
        let said = ReaderCause.words(code, tool: tool ?? "codex")
        let text = ["en": said.reason.english, "zh": said.reason.chinese]
        rows[0]["reason"] = ["code": code, "text": text]
        if code == "parse_error", let step = said.nextStep {
            rows[0]["nextStep"] = ["action": "update_cli", "text": ["en": step.english, "zh": step.chinese]]
        }
        rows[0].removeValue(forKey: "expiresAt"); rows[0].removeValue(forKey: "stateAfterExpiry")
        if accountless {
            rows[0]["accounts"] = [[String: Any]]()
        } else {
            var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
            accounts[0]["valueState"] = "retained"
            accounts[0]["lastFailure"] = ["code": code, "at": "2026-11-16T00:00:00Z", "text": text]
            accounts[0]["observedAt"] = "2026-11-15T23:00:00Z"
            accounts[0]["freshUntil"] = "2026-11-15T23:30:00Z"
            rows[0]["state"] = "stale"
            rows[0]["expiresAt"] = "2026-11-16T00:30:00Z"
            accounts[0].removeValue(forKey: "resetCards")
            rows[0]["accounts"] = accounts
        }
        projection["rows"] = rows; root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func normalEntry(_ rows: WireRowsSnapshot, profile: URL) throws -> (EngineDockMenuApplication, RowsEntryClient) {
        let config = EngineClientConfiguration(executableURL: profile.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        var client: RowsEntryClient?
        let app = EngineRowsEntry.make(configuration: config, settingsStore: store, createsNativePanels: false,
            makeClient: { _, engine in let value = RowsEntryClient(store: engine, rows: rows); client = value; return value }, activateSettings: {})
        tearDownOnMain {
            app.settingsHost.window?.close()
            app.settingsHost.suspend()
        }
        return (app, try XCTUnwrap(client))
    }

    private func node(_ root: NSView, id: String) -> NSView? {
        if root.accessibilityIdentifier() == id { return root }
        for child in root.subviews { if let match = node(child, id: id) { return match } }
        return nil
    }
    func testPluginResultUsesAcceptedRequestPairAcrossOtherResponsesAndClear() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("u8-plugin-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: captures.appendingPathComponent("WireRowsSnapshot.json")))
        let plugin = try WireDecoder.decode(WirePluginInstallResult.self, from: Data(contentsOf: captures.appendingPathComponent("WirePluginInstallResult.json")))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile), createsNativePanels: false, makeClient: { _, store in RowsEntryClient(store: store, rows: rows) })
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "epoch", generation: 1), revision: 1)
        await app.composition.store.consume(.connection(.ready(context)))
        await app.composition.store.consume(.context(context))
        let controller = app.scopeConsentEntry.controller
        controller.requestPluginInstall(.codex)
        guard case .confirmation(let id, _) = controller.pluginPhase else { return XCTFail("Missing user confirmation") }
        await controller.confirmPluginInstall(id)
        if case .unverified = controller.pluginPhase {} else { XCTFail("Completion is not a plugin result") }
        let reply = EngineReply(envelope: try WireEnvelope(sessionId: "synthetic", storeEpoch: "epoch", consentGeneration: 1, data: plugin), delivery: context)
        await app.composition.store.consume(.response(requestID: .string("other"), .pluginInstall(reply)))
        if case .unverified = controller.pluginPhase {} else { XCTFail("An unrelated result cannot complete this request") }
        await app.composition.store.consume(.response(requestID: .string("synthetic-plugin"), .pluginInstall(reply)))
        if case .result(.codex, .planned) = controller.pluginPhase {} else { XCTFail("Only the accepted matching pair sets result") }
        await app.composition.store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        if case .idle = controller.pluginPhase {} else { XCTFail("Clear must withdraw the result synchronously") }
    }
    func testUnrelatedStoreEventsDoNotSatisfyConsentReadback() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("u8-readback-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures").standardizedFileURL
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures.appendingPathComponent("WireConsentFacts.json"))) as? [String: Any])
        var scopes = try XCTUnwrap(object["scopes"] as? [[String: Any]])
        scopes[0]["route"] = "local_log"; scopes[0]["detected"] = true; scopes[0]["state"] = "unset"; scopes[0]["defaultCheck"] = true
        scopes[0].removeValue(forKey: "disabledReason"); scopes[0].removeValue(forKey: "keychain"); object["scopes"] = scopes
        let facts = try WireDecoder.decode(WireConsentFacts.self, from: JSONSerialization.data(withJSONObject: object))
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: captures.appendingPathComponent("WireRowsSnapshot.json")))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile), createsNativePanels: false, makeClient: { _, store in RowsEntryClient(store: store, rows: rows) })
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "epoch", generation: 1), revision: 1)
        let reply = EngineReply(envelope: try WireEnvelope(sessionId: "synthetic", storeEpoch: "epoch", consentGeneration: 1, data: facts), delivery: context)
        await app.composition.store.consume(.connection(.ready(context)))
        await app.composition.store.consume(.context(context))
        await app.composition.store.consume(.consentChanged(reply))
        app.scopeConsentEntry.controller.choose(facts.scopes[0].scope, selected: true) // Settings no longer pre-selects (G3-67)
        let request = try XCTUnwrap(app.scopeConsentEntry.controller.requestAllow())
        await app.scopeConsentEntry.controller.confirm(request.id)
        if case .waitingForFacts = app.scopeConsentEntry.controller.phase {} else { XCTFail("Completion cannot prove consent") }
        await app.composition.store.consume(.connection(.ready(context)))
        if case .waitingForFacts = app.scopeConsentEntry.controller.phase {} else { XCTFail("Unrelated snapshot must not count as readback") }
        await app.composition.store.consume(.consentChanged(reply))
        if case .idle = app.scopeConsentEntry.controller.phase {} else { XCTFail("A newly accepted consent event closes readback") }
    }
    func testScopeConsentIsWiredFromNormalEntryAndClearsBeforeAcknowledgement() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("u8-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireConsentFacts.json").standardizedFileURL
        let facts = try WireDecoder.decode(WireConsentFacts.self, from: Data(contentsOf: capture))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: profile), createsNativePanels: false)
        let entry = app.scopeConsentEntry
        XCTAssertTrue(app.settingsHost.scopeConsentEntry === entry)
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "epoch", generation: 1), revision: 1)
        await app.composition.store.consume(.connection(.ready(context)))
        await app.composition.store.consume(.context(context))
        let reply = EngineReply(envelope: try WireEnvelope(sessionId: "synthetic", storeEpoch: "epoch", consentGeneration: 1, data: facts), delivery: context)
        await app.composition.store.consume(.consentChanged(reply))
        XCTAssertEqual(entry.controller.facts?.consentTextVersion, facts.consentTextVersion)
        XCTAssertTrue(entry.controller.isMutationServiceReady)
        var pageContext=app.settingsHost.application.editor.context
        pageContext.subscriptions=[.init(id:"synthetic-sub",name:.init("Synthetic subscription","合成订阅"),source:.fresh)]
        app.settingsHost.application.update(context:pageContext)
        let window = SettingsWindowController(editor: app.settingsHost.application.editor, scopeConsentEntry: entry)
        func find(_ view: NSView, _ id: String) -> Bool { view.accessibilityIdentifier() == id || view.subviews.contains { find($0, id) } }
        XCTAssertTrue(try XCTUnwrap(window.window?.contentView).subviews.contains { find($0, "settings.scopeConsent") })
        await window.prepare();window.selectPane("subscriptions")
        let shown=await window.acceptanceCheckpoint()
        // D87/D89: visibility and order moved into the Subscriptions rows (SettingsWindowController filters .visible and .order out
        // of the catalogue when the rows view is present); the rows are exercised by G1SettingsJourneys.testG1_SET_9_13.
        let retained:Set<String>=[SettingKey.alias.rawValue]
        let replaced:Set<String>=[SettingKey.detectedReaders.rawValue,SettingKey.optionalReaders.rawValue]
        XCTAssertTrue(Set(shown.settings?.visibleKeys ?? []).isSuperset(of:retained),"SET-9-16 per-subscription alias control must remain (visibility lives in the rows)")
        XCTAssertTrue(Set(shown.settings?.visibleKeys ?? []).isDisjoint(with:replaced),"U8 replaces only the legacy consent rows")
        XCTAssertFalse(shown.windowVisible,"construction proof must not order a Settings window")
        func falseEmpty(_ view:NSView) -> Bool {
            if let text=view as? NSTextField,["No matching settings","没有匹配的设置"].contains(text.stringValue),!text.isHiddenOrHasHiddenAncestor { return true }
            return view.subviews.contains(where:falseEmpty)
        }
        XCTAssertFalse(try XCTUnwrap(window.window?.contentView).subviews.contains(where:falseEmpty),"visible consent controls are not an empty pane")
        func searchField(_ root:NSView) -> NSSearchField? {
            (root as? NSSearchField) ?? root.subviews.lazy.compactMap(searchField).first
        }
        let search=try XCTUnwrap(searchField(try XCTUnwrap(window.window?.contentView)))
        search.stringValue="synthetic-sub"
        window.controlTextDidChange(Notification(name:NSControl.textDidChangeNotification,object:search))
        let searched=await window.acceptanceCheckpoint()
        XCTAssertTrue(Set(searched.settings?.visibleKeys ?? []).isSuperset(of:retained),"SET-9-16 controls must remain searchable by subscription")
        XCTAssertTrue(Set(searched.settings?.visibleKeys ?? []).isDisjoint(with:replaced))
        search.stringValue=""; window.controlTextDidChange(Notification(name:NSControl.textDidChangeNotification,object:search))
        window.selectPane("diagnostics")
        let diagnostics=await window.acceptanceCheckpoint()
        XCTAssertTrue(Set(diagnostics.settings?.visibleKeys ?? []).contains(SettingKey.source.rawValue), "Source information moved to Diagnostics")
        await app.composition.store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        XCTAssertNil(entry.controller.facts, "Private UI must clear on the accepted delivery turn")
        XCTAssertFalse(entry.controller.canMutate)
        XCTAssertTrue(entry.controller.canInspect, "An online engine must allow consent recovery after clear")
    }
    func testEntryMigratesSettingsForRunningEditionAndKeepsSharedChoice() async throws {
        let left = Data(#"{"schemaVersion":1,"preferences":{"dockEdge":"left","language":"zh-CN"}}"#.utf8)
        let right = Data(#"{"schemaVersion":1,"preferences":{"dockEdge":"right","language":"en"}}"#.utf8)
        let core = Data(#"{"schemaVersion":1,"localeIdentifier":"en","favouriteModelIDs":["legacy-model"]}"#.utf8)
        let damaged = Data("invalid JSON".utf8)
        let cases: [(ProductionEdition, Data?, Data?, SettingsDockEdge, SettingsLanguage)] = [
            (.official, left, right, .left, .chinese),
            (.neutral, left, right, .right, .english),
            (.official, nil, right, .right, .english),
            (.neutral, left, nil, .left, .chinese),
            (.official, damaged, right, .right, .english),
            (.neutral, left, damaged, .left, .chinese)
        ]
        for (edition, official, community, edge, language) in cases {
            let support = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: support) }
            for (group, bytes) in [("Beta07", official), ("Native", community)] {
                guard let bytes else { continue }
                let directory = support.appendingPathComponent("ModelPlan").appendingPathComponent(group)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                try bytes.write(to: directory.appendingPathComponent("settings-v1.json"))
            }
            let native = support.appendingPathComponent("ModelPlan/Native")
            try FileManager.default.createDirectory(at: native, withIntermediateDirectories: true)
            try core.write(to: native.appendingPathComponent("community-v1.json"))
            let first = try EngineRowsEntry.makeSettingsStore(applicationSupport: support, edition: edition)
            let initial = await first.snapshot()
            let initialCore = await first.coreSnapshot()
            XCTAssertEqual(initial.preferences.dockEdge, edge)
            XCTAssertEqual(initial.preferences.language, language)
            XCTAssertEqual(initialCore?.favouriteModelIDs, ["legacy-model"])
            let restarted = try EngineRowsEntry.makeSettingsStore(applicationSupport: support, edition: edition)
            let saved = await restarted.snapshot()
            let savedCore = await restarted.coreSnapshot()
            XCTAssertEqual(saved.preferences.dockEdge, edge)
            XCTAssertEqual(saved.preferences.language, language)
            XCTAssertEqual(savedCore?.favouriteModelIDs, ["legacy-model"])
        }
    }

    func testNormalEntryStoreReadsMigratedSettingsAndCoreAfterRestart() async throws {
        let support = FileManager.default.temporaryDirectory.appendingPathComponent("u6-migration-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: support) }
        let native = support.appendingPathComponent("ModelPlan/Native")
        try FileManager.default.createDirectory(at: native, withIntermediateDirectories: true)
        let settings = native.appendingPathComponent("settings-v1.json")
        let core = native.appendingPathComponent("community-v1.json")
        let oldSettings = Data(#"{\"schemaVersion\":1,\"preferences\":{\"theme\":\"day\",\"dockEdge\":\"bottom\"}}"#.replacingOccurrences(of: "\\\"", with: "\"").utf8)
        let oldCore = Data(#"{\"schemaVersion\":1,\"localeIdentifier\":\"en\",\"favouriteModelIDs\":[\"legacy-model\"]}"#.replacingOccurrences(of: "\\\"", with: "\"").utf8)
        try oldSettings.write(to: settings); try oldCore.write(to: core)
        let first = try EngineRowsEntry.makeSettingsStore(applicationSupport: support)
        let initial = await first.snapshot(); let initialCore = await first.coreSnapshot()
        XCTAssertEqual(initial.preferences.dockEdge, .bottom)
        XCTAssertEqual(initialCore?.favouriteModelIDs, ["legacy-model"])
        let config = EngineClientConfiguration(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true)
        let app = EngineRowsEntry.make(configuration: config, settingsStore: first, createsNativePanels: false)
        let appCore = await app.coreSnapshot()
        XCTAssertEqual(appCore?.favouriteModelIDs, ["legacy-model"])
        _ = try await app.updateCore(.init(localeIdentifier: "en", favouriteModelIDs: ["updated-model"]))
        let restarted = try EngineRowsEntry.makeSettingsStore(applicationSupport: support)
        let after = await restarted.snapshot(); let afterCore = await restarted.coreSnapshot()
        XCTAssertEqual(after.preferences.dockEdge, .bottom)
        XCTAssertEqual(afterCore?.favouriteModelIDs, ["updated-model"])
        XCTAssertEqual(try Data(contentsOf: settings), oldSettings)
        XCTAssertEqual(try Data(contentsOf: core), oldCore)
    }
    func testNormalEntryFactoryFeedsActualDockAndMenuThenWithdrawsBeforeClearAck() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("u6-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(object["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]
        rows[0]["expiresAt"] = "2099-01-01T00:00:00Z" // This scenario is live on the real clock; the separate expiry scenario advances beyond it.
        rows[0]["name"] = ["en": "Engine-only row", "zh": "引擎行"]
        rows[0]["reason"] = ["code": "ok", "text": ["en": "Engine-only reason", "zh": "引擎原因"]]
        projection["rows"] = rows; object["projection"] = projection
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
        let settingsSurface = TestSettingsSurface()
        var consoleSurface: EntryConsoleSurface?
        // One press shows Settings once and activates the app twice: before the window, and one turn after it, when
        // showing it has made the app a regular one (SettingsWindowHost.present). The press ends with the second.
        let onePress = ["activate", "show", "activate"]
        var settingsEvents: [String] = []
        let pressEnded = XCTestExpectation(description: "the Settings press ran to its end")
        pressEnded.expectedFulfillmentCount = onePress.count
        settingsSurface.onShow = { settingsEvents.append("show"); pressEnded.fulfill() }
        let settingsStore = try SettingsStore(url: profile.appendingPathComponent("settings.json"))
        try await settingsStore.update { $0.language = .english }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settingsStore, createsNativePanels: false, cockpitEntryEnabled: true,
            makeClient: { _, store in RowsEntryClient(store: store, rows: fixture) },
            makeSettingsSurface: { _ in settingsSurface },
            makeConsole: { let surface = EntryConsoleSurface($0); consoleSurface = surface; return surface },
            activateSettings: { settingsEvents.append("activate"); pressEnded.fulfill() })
        tearDownOnMain { app.settingsHost.suspend() }
        let row = try XCTUnwrap(fixture.projection.rows.first)
        let ref = try XCTUnwrap(row.accounts.first?.subscriptionRef)
        let answer = try teCardRow(teHoverCard("privateMenu"), id: ref, tool: row.id)
        app.composition.contentProvider.surfaceRows = { [answer] }
        XCTAssertNotNil(app.composition.dock.showSettings, "Normal Dock Settings must not be a nil action")
        XCTAssertNotNil(app.composition.dock.showConsole, "Normal Dock Console must not be a nil action")
        await app.prepare()
        XCTAssertTrue(app.dockHelpInstalled, "normal entry installs the real Help presenter and Dock binding")
        await app.composition.start()
        XCTAssertEqual(settingsEvents, [], "The start of the app neither shows Settings nor activates for it")
        app.composition.dock.showSettings?()
        await fulfillment(of: [pressEnded], timeout: 10)
        XCTAssertEqual(settingsSurface.shown.count, 1, "One press shows Settings once")
        XCTAssertEqual(settingsEvents, onePress, "One press shows Settings once, between its two activations")
        app.composition.dock.showConsole?(); XCTAssertEqual(consoleSurface?.shown, 1)
        XCTAssertEqual(consoleSurface?.lastRows, ["codex"])
        XCTAssertEqual(app.composition.provider.dockContent.dockRows.map(\.id), ["codex"])
        XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title.contains("Engine-only reason") })
        XCTAssertTrue(app.composition.menuPresentation.detail.contains("Engine-only reason"))
        let settingsSnapshot = try XCTUnwrap(app.settingsHost.application.editor.snapshot)
        let settingsRows = try SettingsCatalogue.rows(preferences: settingsSnapshot.preferences,
            context: app.settingsHost.application.editor.context, paneID: nil)
        guard case .subscriptions(let sources) = try XCTUnwrap(settingsRows.first { $0.key == .source }).value else {
            return XCTFail("Settings must expose subscription source status")
        }
        XCTAssertTrue(sources.contains { $0.id == "0123456789abcdef" })
        XCTAssertNil(app.composition.dock.nativePanel)
        // Simulate tracking while retaining the actual instances that were already displayed.
        let trackedStatus = try XCTUnwrap(app.liveStatusMenu)
        let trackedDock = app.composition.dock.menu()
        app.menuWillOpen(trackedStatus); app.composition.dock.menuWillOpen(trackedDock)
        NotificationCenter.default.post(name: NSMenu.didBeginTrackingNotification, object: trackedDock)
        let retainedButUntrackedDock = app.composition.dock.menu()
        XCTAssertFalse(trackedDock === retainedButUntrackedDock, "A retained old menu must remain independently scrubbed")
        let unrelated = NSMenu()
        unrelated.addItem(withTitle: "Unrelated synthetic title", action: nil, keyEquivalent: "")
        XCTAssertFalse(trackedStatus.items.contains { $0.title.contains("Engine-only reason") })
        XCTAssertFalse(trackedDock.items.contains { $0.title.contains("Engine-only reason") })
        // Defense in depth: retained owned menu items must still be scrubbed if a stale item exists.
        for menu in [trackedStatus, trackedDock, retainedButUntrackedDock] {
            menu.addItem(withTitle: "Engine-only reason", action: nil, keyEquivalent: "")
        }
        let retainedItems = trackedStatus.items + trackedDock.items + retainedButUntrackedDock.items
        let retainedReading = try XCTUnwrap(retainedItems.first { $0.title.contains("Engine-only reason") })
        retainedReading.attributedTitle = NSAttributedString(string: "Engine-only reason")
        retainedReading.toolTip = "Engine-only reason"
        retainedReading.representedObject = "Engine-only reason"
        retainedReading.identifier = NSUserInterfaceItemIdentifier("private-reason")
        XCTAssertTrue(trackedStatus.items.contains { $0.title.contains("Engine-only reason") })
        XCTAssertTrue(trackedDock.items.contains { $0.title.contains("Engine-only reason") })
        var clearObservedBeforeReturn = false
        let originalMenuChange = app.composition.menuDidChange
        app.composition.menuDidChange = {
            originalMenuChange?()
            if app.composition.provider.dockContent.status == .cleared {
                clearObservedBeforeReturn = true
                XCTAssertFalse(trackedStatus.items.contains { $0.title.contains("Engine-only reason") }, "The tracked status menu must be scrubbed before acknowledgement")
                XCTAssertFalse(trackedDock.items.contains { $0.title.contains("Engine-only reason") }, "The tracked Dock menu must be scrubbed before acknowledgement")
                XCTAssertFalse(retainedButUntrackedDock.items.contains { $0.title.contains("Engine-only reason") })
                XCTAssertEqual(unrelated.items.first?.title, "Unrelated synthetic title", "Only this app composition's owned menus may be scrubbed")
                XCTAssertFalse(retainedItems.contains { $0.title.contains("Engine-only reason") }, "Retained item instances must also lose private titles")
                XCTAssertNil(retainedReading.attributedTitle)
                XCTAssertNil(retainedReading.toolTip)
                XCTAssertNil(retainedReading.representedObject)
                XCTAssertNil(retainedReading.identifier)
                XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title.contains("Engine-only reason") })
                XCTAssertFalse(app.composition.menuPresentation.detail.contains("Engine-only reason"))
            }
        }
        await app.composition.store.consume(.clearPrivateViews(.init(revision: 2, reason: .connectionLost, previous: nil, nextFloor: nil)))
        XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title.contains("Engine-only reason") })
        XCTAssertFalse(app.composition.menuPresentation.detail.contains("Engine-only reason"))
        XCTAssertEqual(consoleSurface?.lastRows, [])
        app.composition.dock.menuDidClose(trackedDock)
        XCTAssertTrue(clearObservedBeforeReturn)
        XCTAssertTrue(app.composition.provider.dockContent.dockRows.isEmpty)
        await app.composition.stop()
        XCTAssertEqual(settingsEvents, onePress, "Nothing after the press shows Settings or activates for it again")
    }
    func testFreshGeneratedWindowReachesDockInputAndMenuReading() async throws {
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        rows[0]["surfaces"] = ["dock", "menu"]; rows[0]["state"] = "fresh"
        rows[0]["expiresAt"] = "2027-01-01T00:00:00Z"
        rows[0]["stateAfterExpiry"] = ["state": "stale", "reason": ["code": "ok", "text": ["en": "Engine expiry reason", "zh": "引擎到期原因"]]]
        var accounts = try XCTUnwrap(rows[0]["accounts"] as? [[String: Any]])
        accounts[0]["valueState"] = "current"; accounts[0]["freshUntil"] = "2027-01-01T00:00:00Z"
        var windows = try XCTUnwrap(accounts[0]["windows"] as? [[String: Any]])
        windows[0]["current"] = true; windows[0]["remainingPercent"] = 73
        windows[0]["validUntil"] = "2027-01-01T00:00:00Z"; windows[0]["resetsAt"] = "2027-01-01T00:00:00Z"
        accounts[0]["windows"] = windows; rows[0]["accounts"] = accounts
        projection["rows"] = rows; root["projection"] = projection
        let fixture = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let store = EngineStore(), source = EngineDockMenuProvider(store: store)
        let adapter = EngineDockContentProvider(source: source)
        let fake = RowsEntryClient(store: store, rows: fixture); _ = try await fake.start()
        // A fixed clock: the reading above is current until 2027-01-01, whatever day the test runs.
        let live = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let content = adapter.makeContent(.init(snapshot: nil, diagnostics: .init(), now: live))
        XCTAssertEqual(content.snapshot.inputs.first?.windows.first?.remainingPercent, 73)
        XCTAssertEqual(content.snapshot.inputs.first?.dataState, .fresh)
        // macrev2-403-6: model-scoped windows are Other, not the general menu quota.
        XCTAssertFalse((content.menuStatusLines ?? []).joined().contains("73%"))
        let row = try XCTUnwrap(fixture.projection.rows.first)
        let ref = try XCTUnwrap(row.accounts.first?.subscriptionRef)
        let answer = try teCardRow(teHoverCard("expiredMenu"), id: ref, tool: row.id)
        adapter.surfaceRows = { [answer] }
        let expired = adapter.makeContent(.init(snapshot: nil, diagnostics: .init(), now: Date(timeIntervalSince1970: 1_830_297_600)))
        XCTAssertNil(expired.snapshot.inputs.first?.windows.first?.remainingPercent)
        // Member identity rule: a verified subscription ref, not its tool row, keys the card.
        XCTAssertEqual(expired.snapshot.presentationRows["0123456789abcdef"]?.reason, "Engine expiry reason")
        XCTAssertTrue((expired.menuStatusLines ?? []).joined().contains("Engine expiry reason"))
    }

    /// SET-9-42/D202 through the actual entry and rendered Settings row, not the provider's intermediate output.
    func testAccountlessFailedReaderShowsReasonAndFixOnItsNormalSettingsToolRow() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("set942-accountless-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let (app, _) = try normalEntry(failedRows(state: "failed", code: "runtime_missing", accountless: true), profile: profile)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        for _ in 0..<100 where !app.settingsHost.application.editor.context.subscriptions.contains(where: { $0.id == "codex" }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let subscription = try XCTUnwrap(app.settingsHost.application.editor.context.subscriptions.first { $0.id == "codex" })
        XCTAssertEqual(subscription.causeCode, "runtime_missing")
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView)
        view.layoutSubtreeIfNeeded()
        XCTAssertEqual((settingNode(view, id: "subscriptions.status.codex") as? NSTextField)?.stringValue, "Quota: can't read · The tool runtime is missing")
        XCTAssertEqual((settingNode(view, id: "subscriptions.fix.codex") as? NSButton)?.title, "Install Node.js")
        await app.composition.stop()
    }

    /// G3-218 (macrev2-1277-1), #3313: the native menu line for Antigravity runtime_missing says that the app is not open, in
    /// the engine's sentence for this tool, as its card does; never the generic runtime sentence or the code.
    func testMenuLineForAntigravityRuntimeMissingSaysItIsNotOpen() async throws {
        let rows = try failedRows(state: "failed", code: "runtime_missing", accountless: false, tool: "antigravity")
        let store = EngineStore(), source = EngineDockMenuProvider(store: store)
        let adapter = EngineDockContentProvider(source: source)
        let fake = RowsEntryClient(store: store, rows: rows); _ = try await fake.start()
        let row = try XCTUnwrap(rows.projection.rows.first)
        let ref = try XCTUnwrap(row.accounts.first?.subscriptionRef)
        let answer = try teCardRow(teHoverCard("bare:cause:runtime_missing:" + row.reason.text.en), id: ref, tool: row.id)
        adapter.surfaceRows = { [answer] }
        let content = adapter.makeContent(.init(snapshot: nil, diagnostics: .init(), now: Date()))
        let line = (content.menuStatusLines ?? []).joined(separator: " · ")
        XCTAssertTrue(line.contains("Antigravity is not open"), line)
        XCTAssertFalse(line.contains("not installed"), line)
        XCTAssertFalse(line.contains("runtime_missing"), line)
    }

    /// S9 (post-merge sampling 11-20, #1099 D322-2): a fresh $0 Grok Build balance (no usage percentage) is on the
    /// Settings surface only. The Settings projection read only Dock members plus accountless failures, so the
    /// account-backed row fell through both and Settings had no Grok line. Fails before: no Grok subscription.
    func testAFreeGrokBalanceKeepsOneSettingsLineWithItsBalanceAndNoWidgetRing() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("s9-free-grok-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var row = rows[0], account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        // The rows builder's D322 output: surfaces Settings only, fresh, usage_not_reported, a current $0 USD balance.
        row["id"] = "grok"; row["vendorKey"] = "xai"; row["name"] = ["en": "Grok Build", "zh": "Grok Build"]
        row["surfaces"] = ["settings"]; row["state"] = "fresh"; row["consent"] = "allowed"
        row["reason"] = ["code": "usage_not_reported", "text": ["en": "The X Subscription reports no usage percentage; only the balance is shown",
                                                                  "zh": "X 订阅不提供用量百分比，只显示余额"]]
        row["expiresAt"] = "2099-01-01T00:00:00Z"; row.removeValue(forKey: "stateAfterExpiry"); row.removeValue(forKey: "nextStep")
        account["plan"] = ["id": "grok", "name": ["en": "Grok Build", "zh": "Grok Build"]]
        account["credits"] = ["balance": 0.0, "unit": "money", "currency": "USD"]
        account["windows"] = [[String: Any]](); account["valueState"] = "current"; account["lastFailure"] = NSNull()
        account["observedAt"] = "2026-11-20T00:00:00Z"; account["freshUntil"] = "2099-01-01T00:00:00Z"
        account.removeValue(forKey: "resetCards"); account.removeValue(forKey: "activity"); account.removeValue(forKey: "today")
        row["accounts"] = [account]; rows[0] = row
        projection["rows"] = rows; projection.removeValue(forKey: "resetEvents"); root["projection"] = projection
        let snapshot = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        let (app, _) = try normalEntry(snapshot, profile: profile)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        for _ in 0..<100 where !app.settingsHost.application.editor.context.subscriptions.contains(where: { $0.tool == "grok" }) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let grok = app.settingsHost.application.editor.context.subscriptions.filter { $0.tool == "grok" }
        XCTAssertEqual(grok.count, 1, "exactly one Settings line for the account")
        let line = try XCTUnwrap(grok.first)
        XCTAssertTrue(line.plan.contains("Grok Build") && line.plan.contains("$0"), line.plan)
        XCTAssertEqual(line.causeCode, "usage_not_reported")
        XCTAssertNil(try app.composition.dock.cardContent(for: line.id), "no widget ring or card")
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView); view.layoutSubtreeIfNeeded()
        let status = try XCTUnwrap((settingNode(view, id: "subscriptions.status." + line.id) as? NSTextField)?.stringValue)
        XCTAssertTrue(status.contains("usage percentage"), status)
        await app.composition.stop()
    }

    func testAccountlessParseFailureShowsReasonAndFixOnItsNormalSettingsToolRow() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("set942-parse-error-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let (app, _) = try normalEntry(failedRows(state: "failed", code: "parse_error", accountless: true), profile: profile)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView); view.layoutSubtreeIfNeeded()
        XCTAssertEqual((settingNode(view, id: "subscriptions.status.codex") as? NSTextField)?.stringValue,
                       "Quota: can't read · " + ReaderCause.words("parse_error").reason.english + " · Update ModelPlan")
        // b8-owner-56 (#1462): a changed format cannot be fixed by a retry; the only fix is "Check for updates", drawn once the D531
        // updater (#1393) sets SubscriptionRowActions.checkUpdate. Until then the row has no button, not a misleading "Open Settings".
        XCTAssertNil(settingNode(view, id: "subscriptions.fix.codex"))
        await app.composition.stop()
    }

    func testRetainedHTTP401ShowsItsCauseAndFixOnItsNormalSettingsToolRow() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("set942-http-401-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let (app, _) = try normalEntry(failedRows(state: "stale", code: "http_401", accountless: false), profile: profile)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView); view.layoutSubtreeIfNeeded()
        let retained = try XCTUnwrap(app.settingsHost.application.editor.context.subscriptions.first { $0.tool == "codex" && $0.source == .stale })
        let status = try XCTUnwrap((settingNode(view, id: "subscriptions.status." + retained.id) as? NSTextField)?.stringValue)
        XCTAssertTrue(status.contains("Sign-in expired"), status)
        XCTAssertTrue(status.contains("reading is old"), status)
        XCTAssertEqual((settingNode(view, id: "subscriptions.fix." + retained.id) as? NSButton)?.title, "Check the sign-in")
        await app.composition.stop()
    }

    func testAccountlessKeychainWaitShowsItsOwnNormalSettingsFix() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("set942-keychain-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let (app, _) = try normalEntry(failedRows(state: "needs_keychain", code: "keychain_unavailable", accountless: true), profile: profile)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView); view.layoutSubtreeIfNeeded()
        XCTAssertEqual((settingNode(view, id: "subscriptions.status.codex") as? NSTextField)?.stringValue, "Quota: needs permission", "b8-owner-56: the part, then its state")
        XCTAssertEqual((settingNode(view, id: "subscriptions.fix.codex") as? NSButton)?.title, "Allow Keychain reading")
        await app.composition.stop()
    }

    func testRetainedFailedRefreshKeepsItsCauseAlongsideStaleStatusOnNormalSettingsRow() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("set942-retained-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let (app, _) = try normalEntry(failedRows(state: "stale", code: "closed", accountless: false), profile: profile)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView); view.layoutSubtreeIfNeeded()
        let retained = try XCTUnwrap(app.settingsHost.application.editor.context.subscriptions.first { $0.tool == "codex" && $0.source == .stale })
        let status = try XCTUnwrap((settingNode(view, id: "subscriptions.status." + retained.id) as? NSTextField)?.stringValue)
        XCTAssertTrue(status.contains("reading is old"), status)
        XCTAssertTrue(status.contains("the reason is unknown"), status)
        XCTAssertEqual((settingNode(view, id: "subscriptions.fix." + retained.id) as? NSButton)?.title, "Retry")
        await app.composition.stop()
    }

    /// #3344: the Go journey supplies the four failures. Here the synthetic engine restores their
    /// last accountless row from a copied profile, with the consent reply deliberately held back.
    func testRetryOnRelaunchAfterFourFailedReadsReachesTheEngineOnce() async throws {
        _ = NSApplication.shared
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let saved = root.appendingPathComponent("saved"), profile = root.appendingPathComponent("relaunch")
        try files.createDirectory(at: saved, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: root) }
        let settings = try EngineRowsEntry.makeSettingsStore(applicationSupport: saved, preferredLanguages: ["en"])
        _ = try await completedOnboarding(settings)
        let failed = try failedRows(state: "failed", code: "rpc_error", accountless: true, sequence: 4)
        let snapshot = "failed-rows.json"
        try JSONEncoder().encode(failed).write(to: saved.appendingPathComponent(snapshot))
        try files.copyItem(at: saved, to: profile)
        let restored = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: profile.appendingPathComponent(snapshot)))
        let (app, client) = try normalEntry(restored, profile: profile)
        let fresh = try HostPairedProjectionTests.rows(weekly: 75, sequence: 5, weeklyObservedAt: "2026-12-25T17:55:32Z")
        await client.recoverOnRefresh(fresh)
        tearDownOnMain {
            await app.stopLifecycle()
            await app.composition.stop()
        }
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(),
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false }, screenLocked: { false })
        for _ in 0..<300 where app.lifecycleState?.reason != .awaitingConsent { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(app.lifecycleState?.reason, .awaitingConsent)
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView)
        view.layoutSubtreeIfNeeded()
        let status = try XCTUnwrap(settingNode(view, id: "subscriptions.status.codex") as? NSTextField).stringValue
        let button = try XCTUnwrap(settingNode(view, id: "subscriptions.fix.codex") as? NSButton)
        XCTAssertEqual(button.title, "Retry")
        button.performClick(nil)
        XCTAssertNotNil(settingNode(view, id: "subscriptions.notice.codex"))
        let before = await client.refreshes
        XCTAssertTrue(before.isEmpty)
        try await publishLifecycleConsent(client.store, for: client.context)
        for _ in 0..<300 {
            if settingNode(view, id: "subscriptions.fix.codex") == nil,
               app.scopeConsentEntry.controller.retryNotice(tool: "codex") == nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let requests = await client.refreshes
        XCTAssertEqual(requests.count, 1)
        XCTAssertNil(requests.first?.member)
        XCTAssertNil(requests.first?.scopes)
        XCTAssertNotEqual((settingNode(view, id: "subscriptions.status.codex") as? NSTextField)?.stringValue, status)
        XCTAssertNil(settingNode(view, id: "subscriptions.fix.codex"))
        XCTAssertNil(app.scopeConsentEntry.controller.retryNotice(tool: "codex"))
        let rows = await client.rows
        XCTAssertEqual(rows.projection.rows.first?.state, .fresh)
    }

    func testOpenSettingsToolRowUpdatesWhenTheSameReaderCauseChanges() async throws {
        _ = NSApplication.shared
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("set942-cause-update-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let initial = try failedRows(state: "failed", code: "closed", accountless: true)
        let (app, client) = try normalEntry(initial, profile: profile)
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        defer { app.composition.dock.close() }
        await app.settingsHost.present(paneID: "subscriptions")
        let view = try XCTUnwrap(app.settingsHost.window?.contentView); view.layoutSubtreeIfNeeded()
        XCTAssertEqual((settingNode(view, id: "subscriptions.status.codex") as? NSTextField)?.stringValue,
                       "Quota: temporarily unavailable · The quota could not be read; the reason is unknown")
        let updated = try failedRows(state: "failed", code: "runtime_missing", accountless: true)
        try await client.publish(updated)
        for _ in 0..<100 where (settingNode(view, id: "subscriptions.status.codex") as? NSTextField)?.stringValue != "Quota: can't read · The tool runtime is missing" {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual((settingNode(view, id: "subscriptions.status.codex") as? NSTextField)?.stringValue,
                       "Quota: can't read · The tool runtime is missing")
        XCTAssertEqual((settingNode(view, id: "subscriptions.fix.codex") as? NSButton)?.title, "Install Node.js")
        await app.composition.stop()
    }

    func testNormalSettingsContextUsesBundleNoticesAndAcceptedEngineReadiness() async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("u6-about-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let bundle = profile.appendingPathComponent("Synthetic.app")
        let resources = bundle.appendingPathComponent("Contents/Resources")
        let helpers = bundle.appendingPathComponent("Contents/Helpers")
        try FileManager.default.createDirectory(at: resources, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: helpers, withIntermediateDirectories: true)
        let helper = Data("synthetic-not-executable".utf8)
        let hash = SHA256.hash(data: helper).map { String(format: "%02x", $0) }.joined()
        try helper.write(to: helpers.appendingPathComponent("modelplan"))
        try Data(hash.utf8).write(to: resources.appendingPathComponent("modelplan.sha256"))
        var native = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<3 { native.deleteLastPathComponent() }
        let pin = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: native.appendingPathComponent("consent-cli-pin.json"))) as? [String: Any])
        let sources = try XCTUnwrap(pin["sourceSHA256ByArchitecture"] as? [String: String])
        let info: [String: Any] = ["CFBundleShortVersionString": "3.2.1", "ModelPlanPublicSource": String(repeating: "a", count: 40),
            "ModelPlanHelperVersion": CommunityConsentBundleIdentity.version,
            "ModelPlanBundledHelperSHA256": hash,
            "ModelPlanSourceHelperSHA256ByArchitecture": sources]
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: bundle.appendingPathComponent("Contents/Info.plist"))
        try Data("Synthetic MIT notice".utf8).write(to: resources.appendingPathComponent("LICENSE.txt"))
        try Data("Synthetic dependency notices".utf8).write(to: resources.appendingPathComponent("CLI-THIRD-PARTY-NOTICES.md"))
        XCTAssertTrue(CommunityConsentBundleIdentity.matches(bundle: bundle))
        let summary = try RowsRowsSummary(state: .empty, reason: .init(code: .ok, text: .init(en: "Synthetic", zh: "合成")), text: .init(en: "Synthetic", zh: "合成"))
        let fixture = try WireRowsSnapshot(sequence: 1, projection: .init(rowsVersion: 1, rows: [], rowsSummary: summary))
        let app = EngineRowsEntry.make(configuration: .init(executableURL: helpers.appendingPathComponent("modelplan"), applicationVersion: "3.2.1", allowedEnvironment: [:]),
            settingsStore: try SettingsStore(url: profile.appendingPathComponent("settings.json")), createsNativePanels: false, bundleURL: bundle,
            makeClient: { _, store in RowsEntryClient(store: store, rows: fixture) })
        XCTAssertEqual(app.currentSettingsContext.about.appVersion, "3.2.1")
        XCTAssertEqual(app.currentSettingsContext.licenseNotices.count, 2)
        XCTAssertNotEqual(app.currentSettingsContext.about.macOSVersion, "unknown")
        XCTAssertNotEqual(app.currentSettingsContext.about.cliState, .ready)
        await app.prepare(); await app.composition.start()
        XCTAssertNil(app.currentSettingsContext.unavailableControls[.magnification])
        XCTAssertEqual(app.currentSettingsContext.about.cliVersion, CommunityConsentBundleIdentity.version)
        XCTAssertEqual(app.currentSettingsContext.about.cliState, .ready)
        await app.composition.store.consume(.connection(.stopped(.requested)))
        XCTAssertEqual(app.currentSettingsContext.about.cliState, .unavailable)
        await app.composition.stop()
        try Data("synthetic-mismatched-helper".utf8).write(to: helpers.appendingPathComponent("modelplan"))
        let unverified = EngineRowsEntry.make(configuration: .init(executableURL: helpers.appendingPathComponent("modelplan"), applicationVersion: "3.2.1", allowedEnvironment: [:]),
            settingsStore: try SettingsStore(url: profile.appendingPathComponent("settings-unverified.json")), createsNativePanels: false, bundleURL: bundle,
            makeClient: { _, store in RowsEntryClient(store: store, rows: fixture) })
        await unverified.prepare(); await unverified.composition.start()
        XCTAssertEqual(unverified.currentSettingsContext.about.appVersion, "3.2.1")
        XCTAssertEqual(unverified.currentSettingsContext.licenseNotices.count, 2)
        XCTAssertEqual(unverified.currentSettingsContext.about.cliState, .unavailable, "Protocol readiness cannot promote an unverified helper")
        XCTAssertEqual(unverified.currentSettingsContext.about.cliVersion, "unknown")
        await unverified.composition.stop()
    }

}
