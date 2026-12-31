// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

private actor MemberRefreshTestClient: EngineClient {
    let store: EngineStore
    let supported: Bool
    let context = EngineDeliveryContext(sessionID: "synthetic-refresh", floor: .init(storeEpoch: "synthetic-refresh", generation: 1), revision: 1)
    var outcome: WireMemberRefreshResult = try! .init(outcome: .started)
    var calls = 0
    var sent = 0
    /// Stands for the wait between the app's check and the send.
    var whilePreparing: (@Sendable () async -> Void)?
    func setWhilePreparing(_ work: @escaping @Sendable () async -> Void) { whilePreparing = work }
    func sentCount() -> Int { sent }
    init(store: EngineStore, supported: Bool = true) { self.store = store; self.supported = supported }
    nonisolated func isCurrent(_ value: EngineDeliveryContext) -> Bool { value.sessionID == "synthetic-refresh" && value.revision == 1 }
    func supportsCapability(_ capability: String) async -> Bool { supported && capability == "memberRefreshV1" }
    func start() async throws -> EngineDeliveryContext { await store.consume(.connection(.ready(context))); await store.consume(.context(context)); return context }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func setOutcome(_ value: WireMemberRefreshResult) { outcome = value }
    func requestCount() -> Int { calls }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { .init(requestID: .string("rows")) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?, prepared: @escaping @Sendable (WireRequestID) async -> Void) async throws -> EngineRequestCompletion {
        guard request.member != nil else { throw EngineClientError.unsupportedCapability }
        calls += 1
        let id = WireRequestID.string("member-\(calls)")
        await whilePreparing?()
        await prepared(id)
        // As ProcessEngineClient does: a task cancelled by now sends nothing.
        if Task.isCancelled { throw EngineClientError.interrupted(.notSent) }
        sent += 1
        let envelope = try WireEnvelope(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: outcome)
        await store.consume(.response(requestID: id, .memberRefresh(.init(envelope: envelope, delivery: context))))
        return .init(requestID: id)
    }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor final class MemberRefreshProductionTests: XCTestCase {
    func testDeckRefreshSummarizesDistinctSkipReasonsInBothLanguages() {
        let batch = EngineDockMenuApplication.MemberRefreshBatch()
        XCTAssertEqual(batch.result, SettingsText("No confirmed subscriptions to refresh", "没有可刷新的已确认订阅"))
        batch.skipped(.hiddenOrUnavailable)
        batch.skipped(.engineUnavailable)
        batch.skipped(.deferred)
        batch.skipped(.deferred)
        XCTAssertEqual(batch.result, SettingsText("Hidden or unavailable · 2 more", "已隐藏或暂不可用 · 另有 2 个原因"))
        let longest = EngineDockMenuApplication.MemberRefreshBatch()
        longest.skipped(.engineUnavailable)
        longest.skipped(.hiddenOrUnavailable)
        longest.skipped(.changed)
        XCTAssertEqual(longest.result, SettingsText("Subscription or engine unavailable · 2 more", "订阅或引擎暂不可用 · 另有 2 个原因"))
    }

    func testNormalEntryLeavesAdapterUnavailableWithoutCapability() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("member-unsupported-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false, makeClient: { _, store in MemberRefreshTestClient(store: store, supported: false) }, activateSettings: {})
        defer { app.composition.dock.close() }
        await app.prepare(); await app.composition.start()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertNil(app.memberRefreshAdapter)
        XCTAssertFalse(app.composition.dock.ringRefreshAvailable)
        await app.composition.stop()
    }
    /// #2672: the subscription is hidden after the request was admitted and before it is sent.
    func testASubscriptionHiddenWhileItsRefreshWaitsSendsNothing() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("member-hidden-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let member = try XCTUnwrap(EngineAccountMemberCatalogue(rows: rows.projection.rows).members.first { $0.isStable && ($0.account.subscriptionRef != nil || $0.account.accountLocator != nil) })
        var client: MemberRefreshTestClient?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false, makeClient: { _, store in let value = MemberRefreshTestClient(store: store); client = value; return value }, activateSettings: {})
        defer { app.composition.dock.close() }
        await app.prepare()
        await app.composition.start()
        for _ in 0..<100 { if app.memberRefreshAdapter != nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        let adapter = try XCTUnwrap(app.memberRefreshAdapter)
        let engine = try XCTUnwrap(client)
        let id = member.id
        await engine.setWhilePreparing {
            _ = try? await app.foundationStore.update { $0.subscriptions.hiddenIDs = [id] }
            await app.settingsCoordinatorForChecks.reload()
        }
        // In its own task, as the app sends it: the refusal cancels the task that sends.
        let request = Task { @MainActor in try await adapter.request(member: member, delivery: engine.context) }
        do { try await request.value; XCTFail("A hidden subscription must not be refreshed") }
        catch EngineClientError.interrupted(.notSent) {}
        XCTAssertTrue(app.composition.isHidden(id), "the subscription was hidden during the wait")
        let sent = await engine.sentCount()
        XCTAssertEqual(sent, 0)
        await app.composition.stop()
    }
    func testDeckRefreshAllRecordsOneCountForThreeStartedSubscriptions() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("deck-refresh-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        account.removeValue(forKey: "refreshNotBefore")
        account["freshUntil"] = "2099-01-01T00:00:00Z"
        row["surfaces"] = ["dock", "menu"]
        row["state"] = "fresh"
        row["expiresAt"] = "2099-01-01T00:00:00Z"
        let ids = (1...3).map { String(format: "%016x", $0) }
        row["accounts"] = ids.map { id in
            account.merging(["subscriptionRef": id, "accountLocator": id]) { _, new in new }
        }
        projection["rows"] = [row]
        json["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))

        let moment = Date()
        var client: MemberRefreshTestClient?
        let app = EngineRowsEntry.make(
            configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic",
                                 allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]),
            createsNativePanels: false, cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment,
            deadlineNow: { moment }, makeClient: { _, store in
                let engine = MemberRefreshTestClient(store: store)
                client = engine
                return engine
            }, activateSettings: {})
        defer { app.composition.dock.close() }
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        let engine = try XCTUnwrap(client)
        let delivery = engine.context
        let envelope = try WireEnvelope(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                                        consentGeneration: 1, data: rows)
        await app.composition.store.consume(.rowsChanged(.init(envelope: envelope, delivery: delivery), invalidRowCount: 0))
        for _ in 0..<100 where app.memberRefreshAdapter == nil || app.composition.presentedContent.snapshot.inputs.count != 3 {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(app.composition.presentedContent.snapshot.inputs.map(\.id).sorted(), ids)
        let adapter = try XCTUnwrap(app.memberRefreshAdapter)
        for member in app.composition.accountMembers.members {
            XCTAssertEqual(adapter.admission(for: member, delivery: delivery, now: moment), .ready)
        }
        let before = try XCTUnwrap(app.currentSettingsContext.refreshHistory)
        app.refreshFromCockpit("all")
        for _ in 0..<100 where app.currentSettingsContext.refreshHistory == before {
            try await Task.sleep(for: .milliseconds(10))
        }
        let sent = await engine.sentCount()
        XCTAssertEqual(sent, 3)
        let attempt = SettingsRefreshAttempt(at: moment, result: .init("Refresh started: 3", "开始刷新 3 项"))
        XCTAssertEqual(app.currentSettingsContext.refreshHistory, before + [attempt])
        app.refreshFromCockpit("missing")
        XCTAssertEqual(app.currentSettingsContext.refreshHistory?.last?.result?.english, "Hidden or unavailable")
        await app.composition.stop()
    }

    func testNormalEntryInstallsNegotiatedAdapterAndMapsOutcomes() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("member-refresh-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: Data(contentsOf: capture))
        let member = try XCTUnwrap(EngineAccountMemberCatalogue(rows: rows.projection.rows).members.first { $0.isStable && ($0.account.subscriptionRef != nil || $0.account.accountLocator != nil) })
        var client: MemberRefreshTestClient?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"]), createsNativePanels: false, makeClient: { _, store in let value = MemberRefreshTestClient(store: store); client = value; return value }, activateSettings: {})
        defer { app.composition.dock.close() }
        await app.prepare()
        await app.composition.start()
        for _ in 0..<100 { if app.memberRefreshAdapter != nil { break }; try await Task.sleep(for: .milliseconds(10)) }
        let adapter = try XCTUnwrap(app.memberRefreshAdapter)
        let engine = try XCTUnwrap(client)
        let context = engine.context
        XCTAssertEqual(adapter.admission(for: member, delivery: context, now: Date()), .ready)
        let moment = Date()
        app.composition.currentDate = { moment }
        let settings = app.settingsCoordinatorForChecks
        var page = settings.editor.context
        let previous = (0..<20).map {
            SettingsRefreshAttempt(at: Date(timeIntervalSince1970: Double($0)), result: .init("Earlier", "Earlier"))
        }
        page.refreshHistory = previous
        settings.update(context: page)

        try await adapter.request(member: member, delivery: context)
        let history = try XCTUnwrap(settings.editor.context.refreshHistory)
        let latest = SettingsRefreshAttempt(at: moment, result: .init("Refresh started: 1", "开始刷新 1 项"))
        XCTAssertEqual(history, Array(previous.dropFirst()) + [latest])

        await engine.setOutcome(try .init(outcome: .deferred, notBefore: .init("2099-01-01T00:00:00Z"), reason: .floor))
        try await adapter.request(member: member, delivery: context)
        XCTAssertEqual(adapter.admission(for: member, delivery: context, now: Date()), .deferred)
        XCTAssertEqual(settings.editor.context.refreshHistory, history)
        let requestCount = await engine.requestCount()
        XCTAssertEqual(requestCount, 2)
        let unsupported = AppServerMemberRefreshAdapter(client: engine, store: app.composition.store)
        await engine.setOutcome(try .init(outcome: .deferred, reason: .notGranted))
        do { try await unsupported.request(member: member, delivery: context); XCTFail("Unavailable refresh must not succeed") }
        catch EngineClientError.unsupportedCapability {}
        await app.composition.stop()
    }
}
