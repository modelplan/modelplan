// SPDX-License-Identifier: MIT
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import XCTest
import ModelPlanCore
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@testable import ModelPlanAppIntegration

private actor PairedSyntheticClient: EngineClient {
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    func start() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func retry() throws -> EngineDeliveryContext { throw EngineClientError.notReady }
    func stop() {}
    func subscribeRows(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor private final class EntryDeadlineTimer: DockEdgeScheduling {
    private(set) var action: (@MainActor () -> Void)?
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) { self.action = action }
    func cancel() { action = nil }
    func fire() { let saved = action; action = nil; saved?() }
}
@MainActor private final class DiagnosticSettingsSurface: SettingsWindowSurface {
    var pane: String?
    private var waiter: CheckedContinuation<Void,Never>?
    func waitForShow() async { if pane != nil{return};await withCheckedContinuation{waiter=$0} }
    func prepare() async {}
    func show(paneID: String?) { pane = paneID;waiter?.resume();waiter=nil }
    func hide() {}
}
actor EntrySyntheticClient: EngineClient {
    let store: EngineStore, rows: WireRowsSnapshot
    let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
    /// The `surfaces/query` reply; nil is an engine without the query.
    let finished: WireSurfaces?
    init(store: EngineStore, rows: WireRowsSnapshot, finished: WireSurfaces? = nil) {
        self.store = store; self.rows = rows; self.finished = finished
    }
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { true }
    func surfaces(_ query: WireSurfacesQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        guard let finished else { throw EngineClientError.unsupportedCapability }
        let id = WireRequestID.string("synthetic-surfaces")
        let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: finished), delivery: context)
        await store.consume(.response(requestID: id, .surfaces(reply)))
        return .init(requestID: id)
    }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        // The app asks for finished rows only under a consent of this delivery.
        if finished != nil { try await publishLifecycleConsent(store, for: context) }
        let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: rows), delivery: context)
        await store.consume(.rowsChanged(reply, invalidRowCount: rows.projection.invalidRowCount))
        return context
    }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func stop() {}
    func subscribeRows(timeout: Duration?) -> EngineRequestCompletion { .init(requestID: .string("synthetic")) }
    func consent(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor final class HostPairedProjectionTests: XCTestCase {
    enum WindowSources { case captured, distinct, restrictedWithLegacyMember, legacy }

    struct ResetFactsFixture {
        var count = 2
        var expiresIn: TimeInterval = 108_000
        var retainedPartial = false
        var restarted = false
        /// What the engine says of the account: "arrived" or "not_arrived"; nil is no answer (#3494).
        var answer: String? = nil
    }

    static func rows(weekly: Double, fiveHour: Double? = nil, secondWeekly: Double? = nil, sequence: Int = 7, weeklyDeadline: String = "2028-12-01T00:00:00Z", accountFreshUntil: String? = nil, resetID: String? = nil, unbound: Bool = false, reserveBalance: Double? = nil, reserveUnit: String = "unknown", resetCardClock: Date? = nil, resetConfirmed: Bool = false, resetFacts: ResetFactsFixture = .init(), windowSources: WindowSources = .captured, readerFailed: Bool = false, includeSession: Bool = true, extraWindow: Bool = false, weeklyFull: Bool? = nil, weeklyObservedAt: String? = nil) throws -> WireRowsSnapshot {
        let captures = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json")
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: captures)) as? [String: Any])
        root["sequence"] = sequence
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        if let resetID {
            // D466 / DOCK-3.7-05: an announcement is news for at most 24 h after its publication (it used to stay until
            // expiresAt), so it is published 6 h before the 2027-06-01 clocks of the tests that use it.
            projection["resetEvents"] = [["version": 1, "id": resetID, "provider": "synthetic",
                "rowId": "codex", "status": "announced",
                "publishedAt": "2027-05-31T18:00:00Z", "expiresAt": "2027-07-01T00:00:00Z",
                "source": ["kind": "public", "publicationId": "synthetic"]]]
        } else { projection.removeValue(forKey: "resetEvents") }
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var row = rows[0], accounts = try XCTUnwrap(row["accounts"] as? [[String: Any]])
        var account = accounts[0], windows = try XCTUnwrap(account["windows"] as? [[String: Any]])
        var session = windows[0]
        row["consent"] = "allowed"; row["state"] = readerFailed ? "failed" : "fresh"; row["surfaces"] = ["dock"]
        row["name"] = ["en": "Synthetic account", "zh": "合成账户"]
        row["expiresAt"] = "2027-01-01T00:00:00Z"
        row["stateAfterExpiry"] = ["state": "stale",
            "reason": ["code": "stale_reading", "text": ["en": "Last known", "zh": "旧读数"]],
            "nextStep": NSNull()]
        if unbound { account["subscriptionRef"] = NSNull() }
        else { account["subscriptionRef"] = "aaaaaaaaaaaaaaaa" }
        account["valueState"] = readerFailed ? "retained" : "current"
        account["observedAt"] = "2026-12-01T00:00:00Z"; account["freshUntil"] = accountFreshUntil ?? weeklyDeadline
        account["lastFailure"] = NSNull()
        if let reserveBalance { account["credits"] = ["balance": reserveBalance, "unit": reserveUnit] }
        session["id"] = "session:18000:main:main"; session["role"] = "session"
        session["durationSeconds"] = 18000; session["limitKey"] = "main"; session["poolKey"] = "main"
        session.removeValue(forKey: "modelScope"); session["current"] = true
        session["observedAt"] = "2026-12-01T00:00:00Z"
        session["validUntil"] = "2027-01-01T00:00:00Z"; session["resetsAt"] = "2027-01-01T00:00:00Z"
        if let fiveHour { session["remainingPercent"] = fiveHour }
        var week = session
        week["id"] = "weekly:604800:main:main"; week["role"] = "weekly"; week["durationSeconds"] = 604800
        week["remainingPercent"] = weekly; week["validUntil"] = weeklyDeadline
        week["resetsAt"] = weeklyDeadline
        if let weeklyFull { week["full"] = weeklyFull }
        if let weeklyObservedAt {
            account["observedAt"] = weeklyObservedAt
            week["observedAt"] = weeklyObservedAt
        }
        if let wall = resetCardClock {
            let stamp = ISO8601DateFormatter()
            // macrev2-1289-11 (R11 round 5): a weekly cycle already in progress before the confirmation (began 4 days
            // earlier, resets in 3), so the confirmation stays until a qualifying restart; the far-future default would
            // compute a cycle start after now.
            week["resetsAt"] = stamp.string(from: wall.addingTimeInterval(3 * 86400)); week["validUntil"] = week["resetsAt"]
            let scheduled = stamp.string(from: wall.addingTimeInterval(3600))
            var event: [String: Any] = ["version": 1, "id": "synthetic-card-reset", "provider": "openai",
                "rowId": "codex", "status": "announced", "publishedAt": stamp.string(from: wall.addingTimeInterval(-60)),
                "expiresAt": stamp.string(from: wall.addingTimeInterval(7200)),
                "schedule": ["precision": "deadline", "from": scheduled, "through": scheduled],
                "source": ["kind": "publication", "publicationId": "synthetic",
                    "url": "https://example.invalid/digest", "links": [
                        ["type": "aihot", "url": "https://aihot.news/example-reset"],
                        ["type": "official", "url": "https://status.openai.com/incidents/demo-reset"],
                        ["type": "original", "url": "https://x.com/OpenAI/status/123"],
                        ["type": "original", "url": "https://x.com/OpenAI/status/123"],
                        ["type": "original", "url": "https://x.com/OpenAI/status/456?token=canary"],
                        ["type": "official", "url": "https://status.openai.com:8443/incidents/demo-reset"],
                        ["type": "official", "url": "https://status.openai.com/incidents/demo-reset#section"],
                        ["type": "publication", "url": "https://example.invalid/invalid-type"]]]]
            if resetConfirmed {
                event["status"] = "confirmed"
                event["confirms"] = "synthetic-card-reset"
                event.removeValue(forKey: "schedule")
            }
            if let answer = resetFacts.answer {
                var arrival: [String: Any] = ["subscriptionRef": "aaaaaaaaaaaaaaaa", "state": answer]
                if answer == "arrived" { arrival["arrivedAt"] = stamp.string(from: wall.addingTimeInterval(-30)) }
                event["arrivals"] = [arrival]
            }
            projection["resetEvents"] = [event]
            account["resetCards"] = ["state": resetFacts.retainedPartial ? "partial" : "complete",
                "count": resetFacts.count, "earliestExpiresAt": stamp.string(from: wall.addingTimeInterval(resetFacts.expiresIn)),
                "truncated": resetFacts.retainedPartial, "sources": []]
            if resetFacts.retainedPartial { account["valueState"] = "retained" }
            if resetFacts.restarted {
                let fresh = stamp.string(from: wall.addingTimeInterval(-5))
                account["observedAt"] = fresh
                session["observedAt"] = fresh
                week["observedAt"] = fresh
                // The qualifying restart: the weekly cycle began 30 s ago, 30 s after the confirmation (published 60 s ago).
                week["resetsAt"] = stamp.string(from: wall.addingTimeInterval(604800 - 30)); week["validUntil"] = week["resetsAt"]
            }
        }
        if windowSources == .legacy {
            session.removeValue(forKey: "source"); week.removeValue(forKey: "source")
        }
        windows = includeSession ? [session, week] : [week]
        if extraWindow {
            var extra = week
            extra["id"] = "extra"; extra["role"] = "other"; extra["durationSeconds"] = 60; extra["remainingPercent"] = 1
            windows.append(extra)
        }
        if windowSources == .distinct || windowSources == .restrictedWithLegacyMember {
            session["source"] = "local_history"; session["observedAt"] = "2026-12-01T23:23:00Z"
            session["remainingPercent"] = 9
            week["source"] = "runtime"; week["observedAt"] = "2026-12-01T23:49:00Z"
            var extra = week
            extra["id"] = "missing-provenance"; extra["limitKey"] = "code_review"; extra["poolKey"] = "code_review"
            extra.removeValue(forKey: "source"); extra.removeValue(forKey: "observedAt")
            windows = [session, week, extra]
        }
        if windowSources == .restrictedWithLegacyMember {
            var scoped = session
            scoped["id"] = "restricted-runtime"; scoped["limitKey"] = "code_review"; scoped["poolKey"] = "code_review"
            scoped["remainingPercent"] = 38
            windows = [scoped]
        }
        account["windows"] = windows; accounts = [account]
        if let secondWeekly {
            var other = account, otherWeek = week
            other["subscriptionRef"] = "bbbbbbbbbbbbbbbb"; other["accountLocator"] = "bbbbbbbbbbbbbbbb"
            otherWeek["remainingPercent"] = secondWeekly
            var otherSession = session
            if windowSources == .restrictedWithLegacyMember {
                other["route"] = "saved_login_api"
                other["observedAt"] = "2026-12-01T23:37:00Z"
                otherSession.removeValue(forKey: "source")
                otherWeek.removeValue(forKey: "source")
            }
            other["windows"] = [otherSession, otherWeek]; accounts.append(other)
        }
        row["accounts"] = accounts; rows = [row]; projection["rows"] = rows; root["projection"] = projection
        return try JSONDecoder().decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    func testAcceptedPairKeepsWeeklyAndFencesReplacementEvenWithSameSequence() async throws {
        let store = EngineStore(), source = EngineDockMenuProvider(store: store)
        let provider = EngineDockContentProvider(source: source), client = PairedSyntheticClient()
        let paired = HostPairedProjection(store: store, source: source, provider: provider, client: client)
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        func deliver(_ snapshot: WireRowsSnapshot) async throws {
            let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                consentGeneration: 1, data: snapshot), delivery: context)
            await store.consume(.rowsChanged(reply, invalidRowCount: snapshot.projection.invalidRowCount))
        }
        try await deliver(Self.rows(weekly: 75))
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z"))
        let first = try paired.make(.init(snapshot: nil, diagnostics: .init(), now: now))
        let input = try XCTUnwrap(first.value.snapshot.inputs.first)
        let reading = try DockInstrumentProjection.evaluate(input, now: now)
        XCTAssertEqual(reading.dataState, .stale); XCTAssertEqual(reading.remainingPercent, 75)
        XCTAssertTrue(paired.isCurrent(first.sourceToken))
        try await deliver(Self.rows(weekly: 33))
        XCTAssertFalse(paired.isCurrent(first.sourceToken), "same sequence cannot hide different admitted bytes")
        paired.invalidate()
        let second = try paired.make(.init(snapshot: nil, diagnostics: .init(), now: now))
        XCTAssertEqual(try DockInstrumentProjection.evaluate(XCTUnwrap(second.value.snapshot.inputs.first), now: now).remainingPercent, 33)
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        XCTAssertFalse(paired.isCurrent(second.sourceToken))
    }
    func testD18NormalOptionArrowsSaveAndAnnounceWithEitherReduceMotionSource() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-keyboard-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let snapshot = try Self.rows(weekly: 75, secondWeekly: 55)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()

        let application = app.settingsHost.application
        let dock = app.composition.dock, view = dock.dockView
        let first = "aaaaaaaaaaaaaaaa", second = "bbbbbbbbbbbbbbbb"
        for _ in 0..<200 where application.editor.isSaving { try await Task.sleep(for: .milliseconds(10)) }
        var environment = application.editor.environment
        func optionArrow(keyCode: UInt16, order: [String], announcement: String) async throws {
            XCTAssertTrue(dock.interactionEnvironment().reducedMotion)
            let children = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let focused = try XCTUnwrap(children.first { $0.accessibilityIdentifier() == "dock.subscription." + first })
            XCTAssertFalse(try XCTUnwrap(focused.accessibilityLabel()).isEmpty)
            focused.setAccessibilityFocused(true)
            let key = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.option],
                timestamp: 0, windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "",
                isARepeat: false, keyCode: keyCode))
            view.keyDown(with: key)
            let deadline = ContinuousClock.now + .seconds(2)
            while (view.accessibilityValue() as? String)?.hasSuffix(announcement) != true && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            let saved = await settings.snapshot()
            XCTAssertEqual(saved.preferences.subscriptions.order, order)
            XCTAssertTrue((view.accessibilityValue() as? String)?.hasSuffix(announcement) == true)
        }

        environment.reduceMotion = true
        application.update(environment: environment)
        XCTAssertEqual(application.editor.snapshot?.preferences.motion, .system)
        try await optionArrow(keyCode: 125, order: [second, first], announcement: "position 2 of 2")

        environment.reduceMotion = false
        application.update(environment: environment)
        // The previous reorder keeps the editor busy until its commit observers acknowledge; never start over it.
        for _ in 0..<200 where application.editor.isSaving { try await Task.sleep(for: .milliseconds(10)) }
        _ = try await application.editor.commit(SettingsB20Edit.motion(.on))
        try await optionArrow(keyCode: 126, order: [first, second], announcement: "position 1 of 2")
    }

    func testNormalSettingsQuotaControlsDriveTheDisplayedMembers() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("quota-settings-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let snapshot = try Self.rows(weekly: 25, secondWeekly: 20)
        func start() async throws -> EngineDockMenuApplication {
            let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
            let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
                dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
                makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
            addTeardownBlock { @MainActor in await app.composition.stop() }
            await app.prepare(); app.allowDockPresentation(); await app.composition.start()
            return app
        }
        let app = try await start()
        let editor = app.settingsHost.application.editor
        let original = try XCTUnwrap(editor.snapshot)
        let rows = try SettingsCatalogue.rows(preferences: original.preferences, context: editor.context)
        for key in [SettingKey.redBelow, .yellowBelow, .showPercentages, .percentageMode, .percentagePin] {
            XCTAssertEqual(rows.first { $0.key == key }?.availability, .available, key.rawValue)
        }
        XCTAssertEqual(original.preferences.redBelow, 25)

        let view = app.composition.dock.dockView
        let first = "aaaaaaaaaaaaaaaa", second = "bbbbbbbbbbbbbbbb"
        func reading(_ id: String) throws -> DockInstrumentReading { try XCTUnwrap(view.presentedReadingsForChecks[id]) }
        XCTAssertEqual(try reading(first).readout, "25%")
        XCTAssertEqual(try reading(first).status, .critical)
        XCTAssertNotNil(view.helpReadoutAnchor(first))
        let thresholdRow = try XCTUnwrap(rows.first { $0.key == .redBelow })
        guard case .choice(let selected, let options) = thresholdRow.value else { return XCTFail("Expected threshold choices") }
        XCTAssertEqual(selected, "25")
        for option in options {
            let threshold = try XCTUnwrap(Int(option))
            _ = try await editor.commit(SettingsB20Edit.redBelow(threshold))
            // D539: above the red line these readings still meet the fixed warning threshold.
            XCTAssertEqual(try reading(first).status, threshold >= 25 ? .critical : .warning, option)
            XCTAssertEqual(try reading(second).status, threshold >= 20 ? .critical : .warning, option)
        }
        _ = try await editor.commit(SettingsB20Edit.redBelow(20))
        XCTAssertEqual(try reading(first).status, .warning)
        XCTAssertEqual(try reading(second).readout, "20%")
        XCTAssertEqual(try reading(second).status, .critical)
        _ = try await editor.commit(SettingsB20Edit.percentagePin(first, .fiveHour))
        XCTAssertEqual(try reading(first).selectedWindowID, "session:18000:main:main")
        XCTAssertEqual(try reading(second).selectedWindowID, "weekly:604800:main:main")
        _ = try await editor.commit(SettingsB20Edit.percentagePin(first, .week))
        XCTAssertEqual(try reading(first).readout, "25%")
        _ = try await editor.commit(SettingsB20Edit.percentageMode(.used))
        XCTAssertEqual(try reading(first).readout, "75%")
        XCTAssertEqual(try reading(second).readout, "80%")
        XCTAssertEqual(try reading(second).status, .critical, "the threshold still applies to remaining quota")
        _ = try await editor.commit(SettingsB20Edit.showPercentages(false))
        XCTAssertNil(view.helpReadoutAnchor(first))
        XCTAssertNil(view.helpReadoutAnchor(second))
        _ = try await editor.commit(SettingsB20Edit.showPercentages(true))
        XCTAssertNotNil(view.helpReadoutAnchor(first))
        await app.composition.stop()

        let relaunched = try await start()
        let restored = try XCTUnwrap(relaunched.settingsHost.application.editor.snapshot)
        XCTAssertEqual(restored.preferences.redBelow, 20)
        let restoredReadings = relaunched.composition.dock.dockView.presentedReadingsForChecks
        XCTAssertEqual(restoredReadings[first]?.status, .warning)
        XCTAssertEqual(restoredReadings[second]?.status, .critical)
        XCTAssertEqual(restoredReadings[first]?.readout, "75%")

    }

    func testS11PulseBandsReachTheRenderedRingsReadoutsAndCardRows() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-bands-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let fixture = try Self.rows(weekly: 50, secondWeekly: 51)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: fixture) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock, view = dock.dockView
        let first = "aaaaaaaaaaaaaaaa", second = "bbbbbbbbbbbbbbbb"
        let editor = app.settingsHost.application.editor
        for id in [first, second] { _ = try await editor.commit(SettingsB20Edit.percentagePin(id, .week)) }

        func assertBand(_ id: String, _ expected: DockQuotaStatus, line: UInt = #line) throws {
            let reading = try XCTUnwrap(view.presentedReadingsForChecks[id], line: line)
            XCTAssertEqual(reading.status, expected, line: line)
            XCTAssertEqual(reading.outer?.status, expected, line: line)
            let card = try XCTUnwrap(dock.cardContent(for: id, at: wall), line: line)
            XCTAssertEqual(card.rows.first { $0.id == "quota:weekly:604800:main:main" }?.tone, expected, line: line)
        }
        // D539: the default warning threshold includes exactly 50%.
        try assertBand(first, .warning)
        try assertBand(second, .normal)
        _ = try await editor.commit(SettingsB20Edit.yellowBelow(40))
        try assertBand(first, .normal)
        _ = try await editor.commit(SettingsB20Edit.yellowBelow(50))
        try assertBand(first, .warning)

        let delivery = try XCTUnwrap(app.composition.store.snapshot.delivery)
        var sequence = Int(fixture.sequence)
        func deliver(weekly: Double, secondWeekly: Double) async throws {
            sequence += 1
            let snapshot = try Self.rows(weekly: weekly, secondWeekly: secondWeekly, sequence: sequence)
            let reply = try EngineReply(envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: snapshot), delivery: delivery)
            await app.composition.store.consume(.rowsChanged(reply, invalidRowCount: snapshot.projection.invalidRowCount))
        }
        try await deliver(weekly: 25, secondWeekly: 10)
        try assertBand(first, .critical)
        try assertBand(second, .critical)
        _ = try await editor.commit(SettingsB20Edit.redBelow(10))
        try assertBand(first, .warning)
        try assertBand(second, .critical)

        let saved = try XCTUnwrap(editor.snapshot)
        let settingsRows = try SettingsCatalogue.rows(preferences: saved.preferences, context: editor.context)
        let thresholdRow = try XCTUnwrap(settingsRows.first { $0.key == .redBelow })
        guard case .choice(_, let options) = thresholdRow.value else { return XCTFail("Expected threshold choices") }
        for option in options {
            let threshold = try XCTUnwrap(Int(option))
            _ = try await editor.commit(SettingsB20Edit.redBelow(threshold))
            try await deliver(weekly: Double(threshold), secondWeekly: Double(threshold) + 1)
            try assertBand(first, .critical)
            try assertBand(second, .warning)
        }
    }

    func testNormalEntryReprojectsAtVerifiedDeadlineWithoutNewRowsAndClearsOnRevoke() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-entry-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        var wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z")), elapsed = 0.0
        let timer = EntryDeadlineTimer(), snapshot = try Self.rows(weekly: 75)
        var acceptedStore: EngineStore?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment:normalEntryTestEnvironment, deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: timer,
            makeClient: { _, store in acceptedStore = store; return EntrySyntheticClient(store: store, rows: snapshot) },
            activateSettings: {})
        await app.prepare()
        await app.composition.start()
        let id = "aaaaaaaaaaaaaaaa"
        let initial = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
        XCTAssertEqual(initial.rows.first(where: { $0.id == "quota:weekly:604800:main:main" })?.value, "75%")
        XCTAssertNotNil(timer.action)
        wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2028-12-01T00:00:00Z"))
        elapsed = 50_000_000; timer.fire()
        let expired = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
        XCTAssertEqual(expired.rows.first(where: { $0.id == "quota:weekly:604800:main:main" })?.value, "--")
        let store = try XCTUnwrap(acceptedStore)
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        XCTAssertNil(try app.composition.dock.cardContent(for: id, at: wall))
        await app.composition.stop()
    }

    /// A cockpit reply with one published peak of the `codex` row, then `rows`, as the engine sends them.
    private func deliverPeak(_ status: String, from: Date, to: Date, then rows: WireRowsSnapshot,
                             to app: EngineDockMenuApplication) async throws {
        let store = app.composition.store, stamp = ISO8601DateFormatter()
        let delivery = try XCTUnwrap(store.snapshot.delivery)
        let capture = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireCockpitData.json").standardizedFileURL
        var value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var details = try XCTUnwrap(value["details"] as? [String: Any])
        details["peaks"] = [["rowId": "codex", "startsAt": stamp.string(from: from), "endsAt": stamp.string(from: to),
                             "status": status]]
        value["details"] = details
        let cockpit = try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: value))
        await store.consume(.response(requestID: .string("synthetic-peaks"), .cockpit(try EngineReply(
            envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: cockpit), delivery: delivery))))
        await store.consume(.rowsChanged(try EngineReply(
            envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: rows), delivery: delivery),
            invalidRowCount: rows.projection.invalidRowCount))
    }

    /// #3143: the peaks of a cockpit reply reach the hover card through the normal entry (store, provider, paired projection,
    /// adapter, host). The rows after the reply are unchanged, so only the peak differs. The hatch of the tile comes with the
    /// engine's own row (#3272).
    func testNormalEntryKeepsPublishedPeaksOnTheWidgetAndItsCard() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-peaks-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let stamp = ISO8601DateFormatter()
        let wall = try XCTUnwrap(stamp.date(from: "2026-12-02T00:00:00Z"))
        let first = try Self.rows(weekly: 75)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: first) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let id = "aaaaaaaaaaaaaaaa"
        let composition = app.composition, dock = composition.dock
        func deliver(_ status: String, from: Date, to: Date, sequence: Int) async throws {
            try await deliverPeak(status, from: from, to: to, then: Self.rows(weekly: 75, sequence: sequence), to: app)
        }
        func row() throws -> DockContentRow { try XCTUnwrap(composition.presentedContent.snapshot.presentationRows[id]) }
        func peakLine() throws -> String? {
            try XCTUnwrap(dock.cardContent(for: id, at: wall)).rows.first { $0.id == "te.peak" }?.value
        }
        XCTAssertFalse(try row().hasPeakRules, "no published peak, no rules")
        XCTAssertNil(try peakLine())

        let from = wall.addingTimeInterval(-3600), to = wall.addingTimeInterval(7200)
        try await deliver("confirmed", from: from, to: to, sequence: 8)
        XCTAssertEqual(try row().peaks, [DockPeakWindow(from: from, to: to)])
        XCTAssertTrue(try row().hasPeakRules)
        XCTAssertEqual(try peakLine(), TEWidgetCardWords.peakNow(until: to, chinese: false))

        // An unconfirmed window keeps the plan's rules but is never drawn as a peak.
        try await deliver("tentative", from: from, to: to, sequence: 9)
        XCTAssertEqual(try row().peaks, [DockPeakWindow(from: from, to: to, tentative: true)])
        XCTAssertTrue(try row().hasPeakRules)
        XCTAssertNil(try peakLine())
    }

    /// `tile-peak` of the state table: a running peak at 33 % left (four lit cells) hatches the eight empty cells of the bar and nothing
    /// else, through the normal entry at S, M and L in both finishes. The same tile before the peak is the comparison.
    func testNormalEntryHatchesOnlyTheEmptyCellsDuringAPeak() async throws {
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        func rows(_ sequence: Int) throws -> WireRowsSnapshot {
            try Self.rows(weekly: 33, sequence: sequence, weeklyDeadline: "2026-12-06T00:00:00Z", includeSession: false,
                          weeklyObservedAt: "2026-12-01T23:59:00Z")
        }
        let id = "aaaaaaaaaaaaaaaa", scale = 4
        let sizes: [(SettingsSize, CGFloat)] = [(.small, 48), (.medium, 56), (.large, 64)]
        for (size, side) in sizes {
            for finish in [SettingsTheme.day, .night] {
                let name = "\(size) \(finish)"
                let root = FileManager.default.temporaryDirectory.appendingPathComponent("peak-hatch-" + UUID().uuidString)
                addTeardownBlock { try? FileManager.default.removeItem(at: root) }
                let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
                _ = try await settings.update {
                    $0.showDock = true; $0.dockEdge = .right; $0.size = size; $0.te.appearance = finish; $0.showPercentages = true
                }
                let first = try rows(7)
                let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                    applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
                    dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
                    makeClient: { _, store in EntrySyntheticClient(store: store, rows: first) }, activateSettings: {})
                addTeardownBlock { @MainActor in await app.composition.stop() }
                await app.prepare(); app.allowDockPresentation(); await app.composition.start()
                let view = app.composition.dock.dockView
                XCTAssertEqual(view.presentedReadingsForChecks[id]?.remainingPercent, 33, name)
                XCTAssertEqual(view.teTilesForChecks.first?.cells, 4, name)
                let before = try Self.pixels(view, scale: scale)
                // The same rows as the engine states them during the peak.
                app.composition.dock.teStatedRowsForChecks = { surface, readings, model in
                    TEWidgetRowsForChecks.standIn(surface, readings, model).flatMap { stated in
                        try? editedTEWidget(stated) { rows in for index in rows.indices { rows[index]["peak"] = true } }
                    }
                }
                try await deliverPeak("confirmed", from: wall.addingTimeInterval(-3600), to: wall.addingTimeInterval(7200),
                                      then: rows(8), to: app)
                let after = try Self.pixels(view, scale: scale)
                XCTAssertEqual(before.width, after.width, name)
                XCTAssertEqual(before.bytes.count, after.bytes.count, name)
                guard before.bytes.count == after.bytes.count else { return }

                let tile = try XCTUnwrap(TEWidgetLayout(side: side, count: 1).tiles.first)
                let place = TEWidgetTileLayout.of(side: side), bar = place.bar.offsetBy(dx: tile.minX, dy: tile.minY)
                let step = (bar.width + place.barGap) / 12
                let cells = (0..<12).map { CGRect(x: bar.minX + step * CGFloat($0), y: bar.minY, width: step - place.barGap, height: bar.height) }
                var hatched = Set<Int>(), stray = 0
                for y in 0..<(before.bytes.count / 4 / before.width) {
                    for x in 0..<before.width {
                        let at = (y * before.width + x) * 4
                        guard before.bytes[at..<(at + 4)] != after.bytes[at..<(at + 4)] else { continue }
                        // A cell's edge may cut a pixel, so a cell reaches one pixel further; the gap beside it is four wide.
                        let point = CGPoint(x: (CGFloat(x) + 0.5) / CGFloat(scale), y: (CGFloat(y) + 0.5) / CGFloat(scale))
                        let reach = 1 / CGFloat(scale)
                        if let cell = cells.firstIndex(where: { $0.insetBy(dx: -reach, dy: -reach).contains(point) }) {
                            hatched.insert(cell)
                        } else { stray += 1 }
                    }
                }
                XCTAssertEqual(hatched.sorted(), Array(4..<12), "\(name): four lit cells stay solid, eight empty ones are hatched")
                XCTAssertEqual(stray, 0, "\(name): the peak changes nothing between the cells or beside the bar")
                app.composition.dock.close()
            }
        }
    }

    /// The view's pixels, four bytes each, from the top row down.
    private static func pixels(_ view: DockInstrumentView, scale: Int) throws -> (bytes: [UInt8], width: Int) {
        let width = Int(view.bounds.width) * scale, height = Int(view.bounds.height) * scale
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        try bytes.withUnsafeMutableBytes { buffer in
            let context = try XCTUnwrap(CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.translateBy(x: 0, y: CGFloat(height))
            context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
            view.draw(view.bounds)
        }
        return (bytes, width)
    }

    func testNormalEntryPreservesTwoStableAccountsAndClearsBothOnRevocation() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-multi-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        var wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z")), elapsed = 0.0
        let timer = EntryDeadlineTimer(), snapshot = try Self.rows(weekly: 75, secondWeekly: 33)
        var acceptedStore: EngineStore?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment:normalEntryTestEnvironment, deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: timer,
            makeClient: { _, store in acceptedStore = store; return EntrySyntheticClient(store: store, rows: snapshot) },
            activateSettings: {})
        await app.prepare(); await app.composition.start()
        for (id, value) in [("aaaaaaaaaaaaaaaa", "75%"), ("bbbbbbbbbbbbbbbb", "33%")] {
            let card = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
            XCTAssertEqual(card.rows.first(where: { $0.id == "quota:weekly:604800:main:main" })?.value, value)
        }
        let store = try XCTUnwrap(acceptedStore)
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        func replace(_ snapshot: WireRowsSnapshot) async throws {
            let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                consentGeneration: 1, data: snapshot), delivery: context)
            await store.consume(.rowsChanged(reply, invalidRowCount: snapshot.projection.invalidRowCount))
        }
        try await replace(Self.rows(weekly: 66, secondWeekly: 22, sequence: 8))
        for (id, value) in [("aaaaaaaaaaaaaaaa", "66%"), ("bbbbbbbbbbbbbbbb", "22%")] {
            let card = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
            XCTAssertEqual(card.rows.first(where: { $0.id == "quota:weekly:604800:main:main" })?.value, value)
        }
        XCTAssertNotNil(timer.action)
        wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2028-12-01T00:00:00Z"))
        elapsed = 50_000_000; timer.fire()
        for id in ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"] {
            let card = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
            XCTAssertEqual(card.rows.first(where: { $0.id == "quota:weekly:604800:main:main" })?.value, "--")
        }
        try await replace(Self.rows(weekly: 55, secondWeekly: 11, sequence: 9, weeklyDeadline: "2029-12-01T00:00:00Z"))
        for (id, value) in [("aaaaaaaaaaaaaaaa", "55%"), ("bbbbbbbbbbbbbbbb", "11%")] {
            let card = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
            XCTAssertEqual(card.rows.first(where: { $0.id == "quota:weekly:604800:main:main" })?.value, value)
        }
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        XCTAssertNil(try app.composition.dock.cardContent(for: "aaaaaaaaaaaaaaaa", at: wall))
        XCTAssertNil(try app.composition.dock.cardContent(for: "bbbbbbbbbbbbbbbb", at: wall))
        await app.composition.stop()
    }

    func testResetOnlyReplacementWithSameSequenceFencesPriorPair() async throws {
        let store = EngineStore(), source = EngineDockMenuProvider(store: store)
        let provider = EngineDockContentProvider(source: source), client = PairedSyntheticClient()
        let paired = HostPairedProjection(store: store, source: source, provider: provider, client: client)
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        func deliver(_ snapshot: WireRowsSnapshot) async throws {
            let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                consentGeneration: 1, data: snapshot), delivery: context)
            await store.consume(.rowsChanged(reply, invalidRowCount: snapshot.projection.invalidRowCount))
        }
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z"))
        try await deliver(Self.rows(weekly: 75, resetID: "reset-one"))
        let first = try paired.make(.init(snapshot: nil, diagnostics: .init(), now: now))
        XCTAssertEqual(first.value.signals.first?.reset?.id, "reset-one")
        try await deliver(Self.rows(weekly: 75, resetID: "reset-two"))
        XCTAssertFalse(paired.isCurrent(first.sourceToken), "reset event bytes belong to the same delivery as rows")
        paired.invalidate()
        let second = try paired.make(.init(snapshot: nil, diagnostics: .init(), now: now))
        XCTAssertEqual(second.value.signals.first?.reset?.id, "reset-two")
    }

    func testNormalCardShowsEachAdmittedWindowsOwnSourceAndAge() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("window-provenance-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let readings = try Self.rows(weekly: 75, windowSources: .distinct)
        var elapsed = 0.0
        let display = DockDisplayArea(id: "synthetic", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 880))
        var pointer = CGPoint(x: 700, y: 450)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: readings) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()

        let id = "aaaaaaaaaaaaaaaa", dock = app.composition.dock, view = dock.dockView
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let anchor = try XCTUnwrap(view.interactionAnchor(id))
        pointer = CGPoint(x: placement.frame.minX + anchor.midX - view.bounds.minX,
            y: placement.frame.maxY - anchor.midY + view.bounds.minY)
        try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
        elapsed += 0.301; dock.interactionControllerForChecks?.refresh()
        XCTAssertFalse(dock.card.isHidden)
        func text(_ root: NSView, named name: String) -> String? {
            if let field = root as? NSTextField, field.accessibilityIdentifier() == "dock.card.text." + name { return field.stringValue }
            return root.subviews.lazy.compactMap { text($0, named: name) }.first
        }
        // Issue #2088: an old reading says its age once, in the header's plan slot, after the plan name.
        XCTAssertTrue(text(dock.card, named: "plan")?.hasSuffix("read 37 min ago") == true)
        XCTAssertNil(text(dock.card, named: "source"))
        // The header names the selected window's source and age; only a row that differs repeats it.
        // WP-15 (DOCK-3.8-50, V1-FINAL §2): the header carries only the age; no row repeats a source or age.
        XCTAssertFalse(text(dock.card, named: "row.quota:session:18000:main:main.detail")?.contains("Local history") == true)
        XCTAssertFalse(text(dock.card, named: "row.quota:weekly:604800:main:main.detail")?.contains("Tool runtime · 11m ago") == true)
        XCTAssertFalse(text(dock.card, named: "row.quota:missing-provenance.detail")?.contains("Unknown source · Reading time unknown") == true)
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(text(dock.card, named: "plan")?.hasSuffix("37 分钟前读到") == true)
        XCTAssertFalse(text(dock.card, named: "row.quota:weekly:604800:main:main.detail")?.contains("工具自带接口 · 11分钟前") == true)
        XCTAssertFalse(text(dock.card, named: "row.quota:missing-provenance.detail")?.contains("未知来源 · 读数时间未知") == true)
        _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.percentagePin(id, .week))
        XCTAssertTrue(text(dock.card, named: "plan")?.hasSuffix("11 分钟前读到") == true)
    }

    func testNormalCardRetainsAccountProvenanceForRestrictedAndSourceLessMembers() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-restricted-provenance-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let snapshot = try Self.rows(weekly: 75, secondWeekly: 55, windowSources: .restrictedWithLegacyMember)
        let display = DockDisplayArea(id: "synthetic", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 880))
        var pointer = CGPoint(x: 700, y: 450), elapsed = 0.0
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()

        let dock = app.composition.dock, view = dock.dockView
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let events = try XCTUnwrap(view.nozzleEventDelegate)
        func open(_ id: String) throws {
            let anchor = try XCTUnwrap(view.interactionAnchor(id))
            pointer = CGPoint(x: placement.frame.minX + anchor.midX - view.bounds.minX,
                y: placement.frame.maxY - anchor.midY + view.bounds.minY)
            events.hoverNozzle(id)
            elapsed += 0.301
            dock.interactionControllerForChecks?.refresh()
            XCTAssertFalse(dock.card.isHidden)
        }
        func text(_ name: String, in root: NSView) -> String? {
            if let field = root as? NSTextField, field.accessibilityIdentifier() == "dock.card.text." + name { return field.stringValue }
            return root.subviews.lazy.compactMap { text(name, in: $0) }.first
        }

        let restricted = "aaaaaaaaaaaaaaaa"
        XCTAssertNil(try XCTUnwrap(view.presentedReadingsForChecks[restricted]).outer)
        try open(restricted)
        XCTAssertTrue(text("plan", in: dock.card)?.contains("last ") == true)
        XCTAssertNil(text("source", in: dock.card))
        XCTAssertEqual(text("row.quota:restricted-runtime.value", in: dock.card), "38%")
        XCTAssertFalse(text("row.quota:restricted-runtime.detail", in: dock.card)?.contains("Local history · 37m ago") == true)
        let editor = app.settingsHost.application.editor
        _ = try await editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(text("plan", in: dock.card)?.contains("上次 ") == true)
        XCTAssertEqual(text("row.quota:restricted-runtime.value", in: dock.card), "38%")
        XCTAssertFalse(text("row.quota:restricted-runtime.detail", in: dock.card)?.contains("本机历史 · 37分钟前") == true)
        XCTAssertNil(try XCTUnwrap(view.presentedReadingsForChecks[restricted]).outer)
        _ = try await editor.commit(SettingsB21Edit.language(.english))

        dock.interactionControllerForChecks?.dismissCard()
        events.hoverNozzle(nil)
        try open("bbbbbbbbbbbbbbbb")
        XCTAssertTrue(text("plan", in: dock.card)?.hasSuffix("read 23 min ago") == true)
        XCTAssertNil(text("row.source.label", in: dock.card), "The header names the source")
        _ = try await editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(text("plan", in: dock.card)?.hasSuffix("23 分钟前读到") == true)
        _ = try await editor.commit(SettingsB21Edit.language(.english))

        dock.interactionControllerForChecks?.dismissCard()
        events.hoverNozzle(nil)
        let legacy = try Self.rows(weekly: 55, sequence: 8, windowSources: .legacy)
        XCTAssertTrue(legacy.projection.rows.flatMap(\.accounts).flatMap(\.windows).allSatisfy { $0.source == nil })
        let delivery = try XCTUnwrap(app.composition.store.snapshot.delivery)
        let reply = try EngineReply(envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
            consentGeneration: delivery.floor.generation, data: legacy), delivery: delivery)
        await app.composition.store.consume(.rowsChanged(reply, invalidRowCount: legacy.projection.invalidRowCount))
        try open(restricted)
        XCTAssertTrue(text("plan", in: dock.card)?.contains("last ") == true)
        XCTAssertNil(text("row.source.value", in: dock.card), "provenance lives in the header (card.js cd-h), not a second row")
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(text("plan", in: dock.card)?.contains("上次 ") == true)
    }

    /// DOCK-3.8-07 / D40: the card's reset time uses the prototype's compact form in both languages.
    func testNormalCardResetTimeUsesTheCompactPrototypeFormat() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("reset-copy-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let resets = ISO8601DateFormatter().string(from: wall.addingTimeInterval(2 * 3600 + 14 * 60))
        let snapshot = try Self.rows(weekly: 75, weeklyDeadline: resets)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let id = "aaaaaaaaaaaaaaaa", dock = app.composition.dock
        func weekly() throws -> String {
            let content = try XCTUnwrap(try dock.cardContent(for: id, at: wall))
            return try XCTUnwrap(content.rows.first { $0.id == "quota:weekly:604800:main:main" }?.detail)
        }
        let english = try weekly()
        XCTAssertTrue(english.hasPrefix("in 2h 14m"), english)
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        let chinese = try weekly()
        XCTAssertTrue(chinese.hasPrefix("2时14分后"), chinese)
    }

    /// G3-06 residual (DOCK-3.8-08): a money balance without a currency is grouped with at
    /// most two decimals, never the raw floating-point value.
    func testNormalCardShowsAMoneyBalanceWithoutTheRawFloat() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("money-balance-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let snapshot = try Self.rows(weekly: 75, reserveBalance: 14_207.8550653333, reserveUnit: "money")
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let id = "aaaaaaaaaaaaaaaa", dock = app.composition.dock
        func balance() throws -> DockCardRow {
            let content = try XCTUnwrap(try dock.cardContent(for: id, at: wall))
            return try XCTUnwrap(content.rows.first { $0.id == "reserve" })
        }
        XCTAssertEqual(try balance().label, "Reserve")
        XCTAssertEqual(try balance().value, "Banked resets 1 · Balance 14,207.86")
        XCTAssertEqual(try balance().detail, "expired · Currency not reported")
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertEqual(try balance().label, "储备")
        XCTAssertEqual(try balance().value, "额外重置 1 · 余额 14,207.86")
    }

    /// DOCK-3.6-18: an open card, including its scoped extra-quota rows, shows no native tooltip.
    func testNormalCardShowsNoNativeTooltips() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("card-tooltips-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let readings = try Self.rows(weekly: 75, extraWindow: true)
        var elapsed = 0.0
        let display = DockDisplayArea(id: "synthetic", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 880))
        var pointer = CGPoint(x: 700, y: 450)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: readings) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let id = "aaaaaaaaaaaaaaaa", dock = app.composition.dock, view = dock.dockView
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let anchor = try XCTUnwrap(view.interactionAnchor(id))
        pointer = CGPoint(x: placement.frame.minX + anchor.midX - view.bounds.minX,
            y: placement.frame.maxY - anchor.midY + view.bounds.minY)
        try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
        elapsed += 0.299; dock.interactionControllerForChecks?.refresh()
        XCTAssertTrue(dock.card.isHidden, "TE waits 300 ms before showing the card")
        elapsed += 0.002; dock.interactionControllerForChecks?.refresh()
        XCTAssertFalse(dock.card.isHidden)
        let content = try XCTUnwrap(try dock.cardContent(for: id, at: wall))
        XCTAssertTrue(content.rows.contains { $0.kind == .extraQuota }, "precondition: the card has a scoped extra row")
        func tooltips(_ root: NSView) -> [String] { (root.toolTip.map { [$0] } ?? []) + root.subviews.flatMap(tooltips) }
        XCTAssertEqual(tooltips(dock.card), [])
        // DOCK-3.6-18: no native tooltip on the widget itself either; details go to accessible labels.
        XCTAssertEqual(tooltips(view), [])
    }

    func testNormalReserveLabelAndNumberHaveVisibleRoomInBothLanguages() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("reserve-extent-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let snapshot = try Self.rows(weekly: 75, reserveBalance: 19_613.9573653333)
        let display = DockDisplayArea(id: "synthetic", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 820))
        var pointer = CGPoint(x: 700, y: 450)
        var elapsed = 0.0
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()

        let dock = app.composition.dock, view = dock.dockView
        let id = "aaaaaaaaaaaaaaaa"
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let nozzle = try XCTUnwrap(view.interactionAnchor(id))
        pointer = CGPoint(x: placement.frame.minX + nozzle.midX - view.bounds.minX,
            y: placement.frame.maxY - nozzle.midY + view.bounds.minY)
        try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
        elapsed += 0.301; dock.interactionControllerForChecks?.refresh()
        XCTAssertFalse(dock.card.isHidden)

        func field(_ root: NSView, id: String) -> NSTextField? {
            if let field = root as? NSTextField, field.accessibilityIdentifier() == "dock.card.text." + id { return field }
            return root.subviews.lazy.compactMap { field($0, id: id) }.first
        }
        func assertVisible(_ field: NSTextField, text: String) throws {
            XCTAssertEqual(field.stringValue, text)
            XCTAssertFalse(field.isHiddenOrHasHiddenAncestor)
            let font = try XCTUnwrap(field.font)
            let glyphs = (text as NSString).size(withAttributes: [.font: font])
            let visible = dock.card.convert(field.bounds, from: field).intersection(dock.card.bounds)
            XCTAssertGreaterThanOrEqual(visible.width, floor(glyphs.width), "\(text) needs visible horizontal space")
            XCTAssertGreaterThanOrEqual(visible.height, floor(glyphs.height), "\(text) needs visible vertical space")
        }
        for (language, title) in [(SettingsLanguage.english, "Reserve"), (.chinese, "储备")] {
            _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(language))
            let name = try XCTUnwrap(field(dock.card, id: "row.reserve.label"))
            let value = try XCTUnwrap(field(dock.card, id: "row.reserve.value"))
            try assertVisible(name, text: title)
            // The row's own "Reserve" label is not repeated in its value (owner 2026-11-28).
            // The line wraps inside its column when long, so check the text and that it is on the card, not its one-line width.
            XCTAssertEqual(value.stringValue, language == .english ? "Banked resets 1 · 19,614" : "额外重置 1 · 19,614")
            XCTAssertFalse(value.isHiddenOrHasHiddenAncestor)
            XCTAssertTrue(dock.card.bounds.contains(dock.card.convert(value.bounds, from: value)), "the reserve text is not clipped by the card")
            XCTAssertLessThanOrEqual(dock.card.convert(name.bounds, from: name).maxX,
                dock.card.convert(value.bounds, from: value).minX)
        }
    }

    /// G3-75 (build 14b): the reserve line is plain labelled text that hovering never changes, with no native tooltip,
    /// and VoiceOver reads it once. Unit-level copy for every case lives in `testReserveLineNamesEachFigureInBothLanguages`.
    func testNormalReserveRowHoverLeavesTheTextAndSpeechUnchanged() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("reserve-hover-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let snapshot = try Self.rows(weekly: 75, reserveBalance: 19_613.9573653333, reserveUnit: "credits")
        let display = DockDisplayArea(id: "synthetic", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 820))
        var pointer = CGPoint(x: 700, y: 450)
        var elapsed = 0.0
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock, view = dock.dockView
        let id = "aaaaaaaaaaaaaaaa"
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let nozzle = try XCTUnwrap(view.interactionAnchor(id))
        pointer = CGPoint(x: placement.frame.minX + nozzle.midX - view.bounds.minX,
            y: placement.frame.maxY - nozzle.midY + view.bounds.minY)
        try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
        elapsed += 0.301; dock.interactionControllerForChecks?.refresh()
        XCTAssertFalse(dock.card.isHidden)
        func texts(_ root: NSView) -> [String] {
            ((root as? NSTextField).flatMap { $0.isHiddenOrHasHiddenAncestor ? nil : [$0.stringValue] } ?? []) + root.subviews.flatMap(texts)
        }
        func tooltips(_ root: NSView) -> [String] { (root.toolTip.map { [$0] } ?? []) + root.subviews.flatMap(tooltips) }
        for (language, expected) in [(SettingsLanguage.english, "Banked resets 1 · Credits 19,614"), (.chinese, "额外重置 1 · 点数 19,614")] {
            _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(language))
            let before = texts(dock.card)
            XCTAssertTrue(before.contains(expected), "the labelled reserve text is on the card without any hover: \(before)")
            // Pointer onto the row: a real mouse-entered on the row view, and the pointer inside the card.
            var rowView: NSView?
            func find(_ root: NSView) { if !(root is NSTextField), root !== dock.card, root.accessibilityLabel()?.contains(expected) == true { rowView = root }; root.subviews.forEach(find) }
            find(dock.card)
            let row = try XCTUnwrap(rowView, "the reserve row is an accessibility group carrying the text")
            let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [], timestamp: 0,
                windowNumber: 0, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
            row.mouseEntered(with: event)
            elapsed += 0.5; dock.interactionControllerForChecks?.refresh()
            XCTAssertEqual(texts(dock.card), before, "hovering the reserve row does not replace its text")
            XCTAssertEqual(tooltips(dock.card), [], "no tooltip appears on the reserve row")
            row.mouseExited(with: event)
            XCTAssertEqual(texts(dock.card), before)
            // VoiceOver: the row speaks the text once; its text fields are not read again.
            let speech = try XCTUnwrap(dock.card.rowSpeechForChecks("reserve"))
            XCTAssertEqual(speech.label?.components(separatedBy: expected).count, 2, "the labelled text is spoken once: \(speech)")
            XCTAssertEqual(speech.spokenChildren, [], "the row's text fields are not read a second time")
        }
    }

    /// G3-75: every shape of the reserve line, in both languages: resets only, credits only, both, and a money balance.
    func testReserveLineNamesEachFigureInBothLanguages() {
        func text(_ resets: String?, _ credits: String?, _ cls: String, _ english: Bool) -> String {
            DockContentRow.reserveText(resets: resets, credits: credits, creditsClass: cls, creditsLabel: english ? "Reserve" : "储备", english: english)
        }
        // Resets only.
        XCTAssertEqual(text("↺3", nil, "", true), "Banked resets 3"); XCTAssertEqual(text("↺3", nil, "", false), "额外重置 3")
        // Credits only (the producer's value carries a unit suffix that the label replaces).
        XCTAssertEqual(text(nil, "19,614 credits", "credits", true), "Credits 19,614")
        XCTAssertEqual(text(nil, "19,614 点数", "credits", false), "点数 19,614")
        // Both.
        XCTAssertEqual(text("↺1", "19,614 credits", "credits", true), "Banked resets 1 · Credits 19,614")
        XCTAssertEqual(text("↺1", "19,614 点数", "credits", false), "额外重置 1 · 点数 19,614")
        // Money balance keeps the currency formatting it arrived with, and is never called credits.
        XCTAssertEqual(text("↺1", "14,207.86", "money", true), "Banked resets 1 · Balance 14,207.86")
        XCTAssertEqual(text(nil, "$14,207.86", "money", true), "Balance $14,207.86")
        XCTAssertEqual(text("↺1", "14,207.86", "money", false), "额外重置 1 · 余额 14,207.86")
        XCTAssertEqual(text(nil, "¥14,207.86", "money", false), "余额 ¥14,207.86")
        // An unclassified unit makes no claim about what it is, and the row's own "Reserve" label is not
        // repeated in its text (owner bad case 2026-11-28: "储备   储备 1,865").
        XCTAssertEqual(text(nil, "19,614", "", true), "19,614"); XCTAssertEqual(text(nil, "19,614", "", false), "19,614")
        XCTAssertEqual(DockContentRow.reserveText(resets: "↺1", credits: "19,614", creditsLabel: "储备", english: false), "额外重置 1 · 19,614")
        XCTAssertEqual(DockContentRow.reserveText(resets: nil, credits: "7", creditsLabel: "Tokens", english: true), "Tokens 7")
        // A reset line with no count.
        XCTAssertEqual(text("↺", nil, "", true), "Banked resets --")
    }

    func testResetSourceURLRejectsUnsafeAddressParts() throws {
        for raw in [
            "http://status.openai.com/incidents/demo",
            "https://user:password@status.openai.com/incidents/demo",
            "https://status.openai.com:8443/incidents/demo",
            "https://status.openai.com/incidents/demo?token=canary",
            "https://status.openai.com/incidents/demo#fragment",
        ] {
            XCTAssertFalse(EngineRowsEventDecoder.isHTTPSSourceURL(try XCTUnwrap(URL(string: raw))), raw)
        }
    }

    func testNormalOpenCardUpdatesReportedResetExpiryWithoutNewRows() async throws {
        let captureDirectory = ProcessInfo.processInfo.environment["MODELPLAN_546_CARD_CAPTURE_DIR"].map { URL(fileURLWithPath: $0) }
        for (language, labels) in [
            ("en", ["expires in 12m", "expires in 9m", "expired"]),
            ("zh", ["12 分钟后到期", "9 分钟后到期", "已到期"]),
        ] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("reset-expiry-" + UUID().uuidString)
            addTeardownBlock { try? FileManager.default.removeItem(at: root) }
            let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: [language])
            let start = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T16:00:00Z"))
            var wall = start
            let snapshot = try Self.rows(weekly: 75, resetCardClock: start, resetFacts: .init(count: 1, expiresIn: 12 * 60))
            let display = DockDisplayArea(id: "synthetic", frame: .init(x: 0, y: 0, width: 1440, height: 900),
                visibleFrame: .init(x: 0, y: 0, width: 1440, height: 880))
            var pointer = CGPoint(x: 700, y: 450)
            let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings,
                createsNativePanels: false, bundleURL: root.appendingPathComponent("Synthetic.app"),
                dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
                deadlineNow: { wall }, deadlineScheduling: EntryDeadlineTimer(),
                makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
            addTeardownBlock { @MainActor in await app.composition.stop() }
            await app.prepare(); app.allowDockPresentation(); await app.composition.start()
            let dock = app.composition.dock, view = dock.dockView
            let id = "aaaaaaaaaaaaaaaa"
            let placement = try XCTUnwrap(dock.edgePresentation?.placement)
            let anchor = try XCTUnwrap(view.interactionAnchor(id))
            pointer = CGPoint(x: placement.frame.minX + anchor.midX - view.bounds.minX,
                              y: placement.frame.maxY - anchor.midY + view.bounds.minY)
            try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
            let delivery = try XCTUnwrap(app.composition.store.snapshot.delivery)
            let revision = try XCTUnwrap(app.settingsHost.application.editor.snapshot?.revision)

            func text(_ view: NSView) -> [String] {
                (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap(text)
            }
            for (offset, label) in zip([0.0, 180, 720], labels) {
                wall = start.addingTimeInterval(offset)
                let deadline = ContinuousClock.now + .seconds(2)
                while (dock.card.isHidden || !text(dock.card).contains(label)) && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertFalse(dock.card.isHidden, language)
                XCTAssertTrue(text(dock.card).contains(label), "Expected drawn label: " + label)
                XCTAssertEqual(try dock.cardContent(for: id, at: wall)?.rows.first { $0.id == "reserve" }?.detail, label)
                XCTAssertEqual(app.composition.store.snapshot.delivery, delivery)
                XCTAssertEqual(app.composition.store.snapshot.rows?.sequence, snapshot.sequence)
                XCTAssertEqual(app.settingsHost.application.editor.snapshot?.revision, revision)
                if let captureDirectory {
                    let bitmap = try XCTUnwrap(dock.card.bitmapImageRepForCachingDisplay(in: dock.card.bounds))
                    dock.card.cacheDisplay(in: dock.card.bounds, to: bitmap)
                    let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
                    try png.write(to: captureDirectory.appendingPathComponent("\(language)-\(Int(offset)).png"))
                }
            }
            await app.composition.stop()
        }
    }

    func testNormalCardAdmitsOnlyVerifiedResetFactsAndLinks() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("reset-card-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: 12, day: 2, hour: 16)))
        let snapshot = try Self.rows(weekly: 75, resetCardClock: wall)
        let officialURL = "https://status.openai.com/incidents/demo-reset"
        let originalURL = "https://x.com/OpenAI/status/123"
        let aihotURL = "https://aihot.news/example-reset"
        let publicationURL = "https://example.invalid/digest"
        guard case .available(let decoded) = EngineRowsEventDecoder.decode(snapshot) else {
            return XCTFail("Expected the explicit reset event")
        }
        XCTAssertEqual(Set(try XCTUnwrap(decoded.first).sourceLinks.map(\.url.absoluteString)),
                       Set([officialURL, originalURL, aihotURL, publicationURL]))
        XCTAssertEqual(decoded.first?.sourceLinks.filter { $0.kind == "official" }.map(\.url.absoluteString), [officialURL])
        var elapsed = 0.0
        let display = DockDisplayArea(id: "synthetic", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 880))
        var pointer = CGPoint(x: 700, y: 450)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            cockpitEntryEnabled: true,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { elapsed }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation()
        let dock = app.composition.dock
        var opened: [URL] = []
        dock.openCardSourceURL = { opened.append($0) }
        var cockpitOpens = 0
        dock.showConsole = { cockpitOpens += 1 }
        await app.composition.start()
        XCTAssertTrue(dock.card.isHidden, "an admitted public event must not open the card")
        XCTAssertEqual(cockpitOpens, 0)
        let id = "aaaaaaaaaaaaaaaa", view = dock.dockView
        XCTAssertEqual(view.presentedNoticesForChecks[id]?.key.kind, .resetAnnounced)
        let placement = try XCTUnwrap(dock.edgePresentation?.placement)
        let anchor = try XCTUnwrap(view.interactionAnchor(id))
        pointer = CGPoint(x: placement.frame.minX + anchor.midX - view.bounds.minX,
            y: placement.frame.maxY - anchor.midY + view.bounds.minY)
        try XCTUnwrap(view.nozzleEventDelegate).hoverNozzle(id)
        elapsed += 0.301; dock.interactionControllerForChecks?.refresh()
        XCTAssertFalse(dock.card.isHidden)
        func text(_ root: NSView) -> [String] {
            (root as? NSTextField).map { [$0.stringValue] } ?? root.subviews.flatMap(text)
        }
        XCTAssertTrue(text(dock.card).contains { $0.hasPrefix("By ") && $0.hasSuffix("17:00") }, "b8-owner-73: \"By Tomorrow 17:00\", the day in words")
        // card.js:79-81: the count leads the one reserve line, its earliest expiry on the right.
        func reserve() throws -> DockCardRow {
            try XCTUnwrap(try XCTUnwrap(dock.cardContent(for: id, at: wall)).rows.first { $0.id == "reserve" })
        }
        XCTAssertEqual(try reserve().label, "Reserve"); XCTAssertEqual(try reserve().value, "2")
        XCTAssertTrue(text(dock.card).contains("expires in 1d 6h"))
        // The verified title and state are readable in the TE card's neutral palette.
        func fields(_ root: NSView) -> [NSTextField] { ((root as? NSTextField).map { [$0] } ?? []) + root.subviews.flatMap(fields) }
        let noticeFields = fields(dock.card).filter { $0.accessibilityIdentifier().hasPrefix("dock.card.text.row.reset-event:") }
        let resetTitle = try XCTUnwrap(noticeFields.first { $0.accessibilityIdentifier().hasSuffix(".label") })
        XCTAssertGreaterThan(resetTitle.frame.width, 150, "the reset title has the full evidence column")
        let state = try XCTUnwrap(noticeFields.first { $0.accessibilityIdentifier().hasSuffix(".pill") })
        XCTAssertTrue(state.stringValue.contains("Announced"))
        for field in [resetTitle, state] {
            let ink = try XCTUnwrap(field.textColor?.usingColorSpace(.sRGB))
            XCTAssertEqual(ink.redComponent, ink.greenComponent, accuracy: 0.02)
            XCTAssertEqual(ink.greenComponent, ink.blueComponent, accuracy: 0.02)
        }
        let content = try XCTUnwrap(dock.cardContent(for: id, at: wall))
        XCTAssertEqual(content.links.map(\.url.absoluteString), [originalURL, aihotURL, officialURL, publicationURL])
        XCTAssertEqual(content.links.map(\.label), ["Original ↗", "AIHot ↗", "Official source ↗", "Source ↗"])
        func buttons(_ root: NSView) -> [NSButton] {
            (root as? NSButton).map { [$0] } ?? root.subviews.flatMap(buttons)
        }
        // Links flow in reading order: top to bottom, then left to right.
        func arrangedLinkLabels() -> [String] {
            dock.card.subviews.compactMap { $0 as? NSButton }
                .filter { $0.accessibilityIdentifier().hasPrefix("dock.card.link.") }
                .sorted { $0.frame.minY != $1.frame.minY ? $0.frame.minY < $1.frame.minY : $0.frame.minX < $1.frame.minX }
                .map(\.title)
        }
        XCTAssertEqual(arrangedLinkLabels(), content.links.map(\.label))
        let official = try XCTUnwrap(buttons(dock.card).first { $0.title == "Official source ↗" })
        official.performClick(nil)
        XCTAssertEqual(opened.map(\.absoluteString), [officialURL])
        let oldAction = try XCTUnwrap(dock.card.onOpenURL)
        oldAction(URL(string: "https://example.invalid/unlisted")!)
        XCTAssertEqual(opened.count, 1)
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertTrue(text(dock.card).contains { $0.hasSuffix("17:00 前") }, "b8-owner-73: \"明天 17:00 前\", the day in words")
        XCTAssertEqual(try reserve().label, "储备"); XCTAssertEqual(try reserve().value, "2 次")
        XCTAssertTrue(text(dock.card).contains("1天6时后到期"))
        let chinese = try XCTUnwrap(dock.cardContent(for: id, at: wall))
        XCTAssertEqual(chinese.links.map(\.url.absoluteString), [aihotURL, officialURL, originalURL, publicationURL])
        XCTAssertEqual(chinese.links.map(\.label), ["AIHot ↗", "官方来源 ↗", "原文 ↗", "来源 ↗"])
        XCTAssertEqual(arrangedLinkLabels(), chinese.links.map(\.label))
        oldAction(try XCTUnwrap(URL(string: officialURL)))
        XCTAssertEqual(opened.count, 1, "rebuilding the card retires the old link action")

        let store = app.composition.store
        let delivery = try XCTUnwrap(store.snapshot.delivery)
        func render(_ snapshot: WireRowsSnapshot) async throws {
            let reply = try EngineReply(envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
                consentGeneration: delivery.floor.generation, data: snapshot), delivery: delivery)
            await store.consume(.rowsChanged(reply, invalidRowCount: snapshot.projection.invalidRowCount))
            let delegate = try XCTUnwrap(view.nozzleEventDelegate)
            delegate.hoverNozzle(nil)
            delegate.hoverNozzle(id)
            elapsed += 0.301; dock.interactionControllerForChecks?.refresh()
            XCTAssertFalse(dock.card.isHidden)
        }
        // #3494: the app judges no reset itself, and "an absent answer means \"cannot tell\"": the card claims neither way.
        try await render(Self.rows(weekly: 75, sequence: 8, resetCardClock: wall, resetConfirmed: true))
        XCTAssertTrue(text(dock.card).contains { $0.hasSuffix(" 收到确认") })
        XCTAssertFalse(text(dock.card).contains("本机读到的每周额度还没重置"), "no answer is not \"not arrived\"")
        // D166: a confirmation shows its time; the balance stays the local reading.
        try await render(Self.rows(weekly: 75, sequence: 9, resetCardClock: wall, resetConfirmed: true,
            resetFacts: .init(answer: "not_arrived")))
        XCTAssertTrue(text(dock.card).contains { $0.hasSuffix(" 收到确认") })
        XCTAssertTrue(text(dock.card).contains("本机读到的每周额度还没重置"), "b8-owner-73: say what this Mac shows, not only that the balance is the local reading")
        XCTAssertTrue(text(dock.card).contains("官方额度重置"))
        XCTAssertFalse(text(dock.card).contains { $0.hasSuffix("17:00 前") })
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.english))
        try await render(Self.rows(weekly: 75, sequence: 10, resetCardClock: wall, resetConfirmed: true,
            resetFacts: .init(count: 1, expiresIn: 12 * 60, retainedPartial: true)))
        XCTAssertEqual(try reserve().value, "1")
        XCTAssertTrue(text(dock.card).contains("expires in 12m · Reported subset · Details truncated · Last known reading"))
        // #3494 replaced DOCK-3.7-03's own restart rule ("`restartedReading` and its callers are gone"): a restarted
        // reading alone changes nothing, the engine's answer does.
        try await render(Self.rows(weekly: 75, sequence: 11, resetCardClock: wall, resetConfirmed: true,
            resetFacts: .init(count: 1, expiresIn: -60, restarted: true)))
        XCTAssertTrue(text(dock.card).contains { $0.hasPrefix("Confirmation received ") })
        XCTAssertEqual(app.composition.resetSignals.first { $0.id == id }?.reset?.status, .confirmed)
        try await render(Self.rows(weekly: 75, sequence: 12, resetCardClock: wall, resetConfirmed: true,
            resetFacts: .init(count: 1, expiresIn: -60, restarted: true, answer: "arrived")))
        XCTAssertTrue(text(dock.card).contains { $0.hasPrefix("Reset on this account since ") })
        XCTAssertFalse(text(dock.card).contains { $0.hasPrefix("Confirmation received ") }, "an arrived reset is no longer news")
        XCTAssertFalse(text(dock.card).contains("Local reading rose · your balance is the local reading"))
        XCTAssertNil(app.composition.resetSignals.first { $0.id == id }?.reset, "no dot either")
        XCTAssertEqual(try reserve().value, "1")
        XCTAssertTrue(text(dock.card).contains("expired"))
        let confirmedAction = try XCTUnwrap(dock.card.onOpenURL)
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: delivery, nextFloor: nil)))
        XCTAssertTrue(dock.card.isHidden)
        confirmedAction(content.links[1].url)
        XCTAssertEqual(opened.count, 1, "a withdrawn card cannot open its old source")
    }

    func testNormalEntryMagnifiesNozzleWithoutMovingItsReadout() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-magnification-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let clock = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        // Keep the tightest window above the 50 % amber band (#562), so the readout is neutral
        // ink, with ink-heavy digits ("58%") like the original 42.5 % fixture had.
        let readings = try Self.rows(weekly: 75, fiveHour: 58, secondWeekly: 55)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: {
                // Test each committed edge. This branch predates the bottom-reservation placement port.
                let display = DockDisplayArea(id: "synthetic-display", frame: .init(x: 0, y: 0, width: 1440, height: 900),
                    visibleFrame: .init(x: 0, y: 0, width: 1440, height: 875))
                return .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: .init(x: 700, y: 400))
            }, deadlineNow: { clock },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: readings) }, activateSettings: {})
        await app.prepare()
        let application = app.settingsHost.application
        var environment = application.editor.environment
        environment.reduceMotion = false
        application.update(environment: environment)
        app.allowDockPresentation()
        await app.composition.start()
        addTeardownBlock { @MainActor in await app.composition.stop() }

        let view = app.composition.dock.dockView
        let id = "aaaaaaaaaaaaaaaa"
        let restingReadout = try XCTUnwrap(view.helpReadoutAnchor(id))
        func pixels() throws -> Data {
            try XCTUnwrap(view.presentedImageForChecks?.dataProvider?.data) as Data
        }
        let resting = try pixels()
        // Evidence for review: what the ring looks like at rest and magnified, under dock-visual/.
        func capture(_ name: String) throws {
            let root = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.temporaryDirectory
            let output = root.appendingPathComponent("dock-instrument-checks/dock-visual/magnification", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            guard let image = view.presentedImageForChecks,
                  let writer = CGImageDestinationCreateWithURL(output.appendingPathComponent(name + ".png") as CFURL, "public.png" as CFString, 1, nil) else { return }
            CGImageDestinationAddImage(writer, image, nil); CGImageDestinationFinalize(writer)
        }
        try capture("resting")
        let skin = try XCTUnwrap(view.presentedSkinForChecks)
        XCTAssertNotNil(view.registeredHullBounds)
        let nozzle = try XCTUnwrap(view.interactionAnchor(id))
        let restingWidth = try XCTUnwrap(view.presentedImageForChecks).width
        let station = try XCTUnwrap(skin.stations.first { $0.subscriptionID == id })
        let viewportOrigin = CGPoint(x: station.centre.x - nozzle.midX, y: station.centre.y - nozzle.midY)
        let scale = CGFloat(try XCTUnwrap(view.presentationBackingScale))
        func crop(_ frame: CGRect, origin: CGPoint) throws -> Data {
            let image = try XCTUnwrap(view.presentedImageForChecks)
            let region = frame.offsetBy(dx: -origin.x, dy: -origin.y)
                .applying(.init(scaleX: scale, y: scale)).integral
            let cropped = try XCTUnwrap(image.cropping(to: region))
            XCTAssertEqual(cropped.width, Int(region.width))
            XCTAssertEqual(cropped.height, Int(region.height))
            // CGImage crops may retain parent storage. Compare tightly packed RGBA bytes.
            let stride = cropped.width * 4
            let context = try XCTUnwrap(CGContext(data: nil, width: cropped.width, height: cropped.height,
                bitsPerComponent: 8, bytesPerRow: stride, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
            context.setBlendMode(.copy)
            context.interpolationQuality = .none
            context.draw(cropped, in: CGRect(x: 0, y: 0, width: cropped.width, height: cropped.height))
            return Data(bytes: try XCTUnwrap(context.data), count: stride * cropped.height)
        }
        let nozzleFrame = nozzle.offsetBy(dx: viewportOrigin.x, dy: viewportOrigin.y)
        let restingNozzle = try crop(nozzleFrame, origin: skin.bounds.origin)
        func inkMask(_ rgba: Data) -> Set<Int> {
            // The fixture paints bright, neutral text over the dark backing.
            // Ignore anti-aliased edge noise and lower-intensity material.
            let pixels = Array(rgba)
            return Set(stride(from: 0, to: pixels.count, by: 4).filter {
                min(pixels[$0], pixels[$0 + 1], pixels[$0 + 2]) >= 220
            })
        }
        let restingInk = inkMask(try crop(station.readout, origin: skin.bounds.origin))
        XCTAssertFalse(restingInk.isEmpty, "The registered readout crop must contain painted glyphs")
        func assertHoverPixels(line: UInt = #line) throws {
            XCTAssertNotEqual(try crop(nozzleFrame, origin: viewportOrigin), restingNozzle,
                              "Hover must transform pixels inside the registered nozzle, even with the viewport shift removed", line: line)
            let hoverInk = inkMask(try crop(station.readout, origin: viewportOrigin))
            // A moved readout changes most of its ink; two edge pixels are anti-aliasing next to
            // the magnified neighbour (strong mode).
            XCTAssertLessThanOrEqual(restingInk.symmetricDifference(hoverInk).count, max(2, restingInk.count / 50),
                                     "The painted readout must stay fixed in the skin coordinate space", line: line)
        }
        XCTAssertGreaterThan(view.bounds.width, skin.bounds.width, "The view reserves hover space beyond the approved skin")
        XCTAssertEqual(restingWidth, Int(ceil(skin.bounds.width * CGFloat(view.presentationBackingScale ?? 1))))
        let events = try XCTUnwrap(view.nozzleEventDelegate)
        events.hoverNozzle(id)
        try assertHoverPixels()
        XCTAssertEqual(view.helpReadoutAnchor(id), restingReadout)
        let subtle = try XCTUnwrap(view.nozzlePosesForChecks[id])
        XCTAssertEqual(subtle.scale, 1.15)
        // G3-74: concentric, no travel.
        XCTAssertEqual(subtle.offset.x, 0); XCTAssertEqual(subtle.offset.y, 0)
        // R64 D-2: the pose eases over 0.12 s (prototype dock.css:38), not an instant swap.
        XCTAssertTrue(view.animatesPoses)
        XCTAssertEqual(try XCTUnwrap(view.lastPoseTransitionForChecks), 0.12, accuracy: 0.0001)
        let grown = CGRect(x: nozzle.midX + subtle.offset.x - nozzle.width * subtle.scale / 2,
                           y: nozzle.midY + subtle.offset.y - nozzle.height * subtle.scale / 2,
                           width: nozzle.width * subtle.scale, height: nozzle.height * subtle.scale)
        XCTAssertFalse(grown.intersects(try XCTUnwrap(view.helpReadoutAnchor(id))), "the magnified ring never covers its readout")
        XCTAssertGreaterThan(try XCTUnwrap(view.presentedImageForChecks).width, restingWidth)
        XCTAssertTrue(view.isPainted(atLocal: CGPoint(x: nozzle.midX, y: nozzle.midY)))
        try capture("subtle")
        XCTAssertNil(view.nozzlePosesForChecks["bbbbbbbbbbbbbbbb"])
        events.hoverNozzle(nil)
        XCTAssertEqual(try pixels(), resting)

        _ = try await application.editor.commit(SettingsB21Edit.magnification(.none))
        events.hoverNozzle(id)
        XCTAssertTrue(view.nozzlePosesForChecks.isEmpty)
        XCTAssertEqual(try pixels(), resting)
        _ = try await application.editor.commit(SettingsB21Edit.magnification(.strong))
        events.hoverNozzle(id)
        XCTAssertEqual(view.nozzlePosesForChecks[id]?.scale, 1.5)
        try capture("strong")
        let neighbour = try XCTUnwrap(view.nozzlePosesForChecks["bbbbbbbbbbbbbbbb"])
        XCTAssertGreaterThan(neighbour.scale, 1)
        XCTAssertLessThan(neighbour.scale, 1.5)
        XCTAssertEqual(view.helpReadoutAnchor(id), restingReadout)
        try assertHoverPixels()
        _ = try await application.editor.commit(SettingsB20Edit.motion(.on))
        events.hoverNozzle(id)
        XCTAssertTrue(view.nozzlePosesForChecks.isEmpty)
        XCTAssertEqual(try pixels(), resting)

        _ = try await application.editor.commit(SettingsB20Edit.motion(.system))
        _ = try await application.editor.commit(SettingsB20Edit.size(.large))
        let edges: [(SettingsDockEdge, DockEdge)] = [(.left, .left), (.right, .right), (.bottom, .bottom)]
        for (edge, expectedPlacement) in edges {
            _ = try await application.editor.commit(SettingsB21Edit.dockEdge(edge))
            XCTAssertEqual(app.composition.dock.edgePresentation?.placement?.edge, expectedPlacement)
            let edgeEvents = try XCTUnwrap(view.nozzleEventDelegate)
            for hoveredID in ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"] {
                edgeEvents.hoverNozzle(hoveredID)
                XCTAssertEqual(view.nozzlePosesForChecks[hoveredID]?.scale, 1.5, "\(edge) \(hoveredID)")
                for (id, pose) in view.nozzlePosesForChecks {
                    let anchor = try XCTUnwrap(view.interactionAnchor(id))
                    let width = anchor.width * pose.scale, height = anchor.height * pose.scale
                    let posed = CGRect(x: anchor.midX + pose.offset.x - width / 2,
                                       y: anchor.midY + pose.offset.y - height / 2, width: width, height: height)
                    XCTAssertTrue(view.bounds.contains(posed), "\(edge) \(id) pose \(posed) outside \(view.bounds)")
                }
                edgeEvents.hoverNozzle(nil)
            }
        }
    }

    func testNormalMenuKeepsActionsAndLocalizesOneLinePerFailedReader() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-menu-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let clock = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let healthy = try Self.rows(weekly: 75, fiveHour: 60, secondWeekly: 55)
        let failed = try Self.rows(weekly: 75, fiveHour: 60, secondWeekly: 55, sequence: 8, readerFailed: true)
        let surface = DiagnosticSettingsSurface()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            cockpitEntryEnabled: true, dockEnvironment: normalEntryTestEnvironment, deadlineNow: { clock },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: healthy) },
            makeSettingsSurface: { _ in surface }, activateSettings: {})
        app.displayList = { [] } // D635: one display, so no Move to items
        await app.prepare()
        await app.composition.start()
        addTeardownBlock { @MainActor in await app.composition.stop() }
        let editor = app.settingsHost.application.editor

        func items() throws -> [NSMenuItem] {
            // MENU-50: the range's total line appears only with cockpit figures; these checks are about the other rows.
            try XCTUnwrap(app.liveStatusMenu).items.filter { !$0.isSeparatorItem && $0.accessibilityIdentifier() != "status.rangeTotal" }
        }
        let english = ["Time range", "Open Deck", "Bring Deck Back", "Center", "Show Quota Bar", "Find Quota Bar", "Reset Position", "Settings…", "Help…", "Send Feedback…", "Quit ModelPlan"]
        let chinese = ["时间段", "打开完整面板", "找回完整面板", "居中", "显示额度条", "找到额度条", "重置位置", "设置…", "帮助…", "发送反馈…", "退出 ModelPlan"]
        XCTAssertEqual(try items().map(\.title), english)
        _ = try await editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertEqual(try items().map(\.title), chinese)

        let delivery = try XCTUnwrap(app.composition.store.snapshot.delivery)
        let reply = try EngineReply(envelope: .init(sessionId: delivery.sessionID, storeEpoch: delivery.floor.storeEpoch,
            consentGeneration: 1, data: failed), delivery: delivery)
        await app.composition.store.consume(.rowsChanged(reply, invalidRowCount: failed.projection.invalidRowCount))
        let zhProblem = "合成账户：读取失败 · 查看…"
        XCTAssertEqual(try items().filter { $0.title == zhProblem }.count, 1)
        XCTAssertEqual(try items().filter { $0.title != zhProblem }.map(\.title), chinese)
        _ = try await editor.commit(SettingsB21Edit.language(.english))
        let enProblem = "Synthetic account: Couldn't read · Details…"
        XCTAssertEqual(try items().filter { $0.title == enProblem }.count, 1)
        XCTAssertEqual(try items().filter { $0.title != enProblem }.map(\.title), english)
        let problem = try XCTUnwrap(try items().first { $0.title == enProblem })
        _ = try XCTUnwrap(problem.target as? NSObject).perform(try XCTUnwrap(problem.action), with: problem)
        await surface.waitForShow()
        XCTAssertEqual(surface.pane, "subscriptions", "master spec S2: the health line opens Settings › 订阅")
    }

    func testS07NormalEntryDistinguishesPaintedHelpTargetsAndFocus() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("dock-help-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z"))
        let snapshot = try Self.rows(weekly: 75, resetID: "synthetic-dock-help")
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall }, deadlineScheduling: EntryDeadlineTimer(),
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()

        let view = app.composition.dock.dockView
        let id = "aaaaaaaaaaaaaaaa"
        let skin = try XCTUnwrap(view.presentedSkinForChecks)
        let station = try XCTUnwrap(skin.stations.first(where: { $0.subscriptionID == id }))
        let origin = view.layoutOriginForChecks
        let center = CGPoint(x: station.centre.x - origin.x, y: station.centre.y - origin.y)
        let number = try XCTUnwrap(view.helpReadoutAnchor(id))
        let event = try XCTUnwrap(view.helpNoticeAnchor(id))
        let ring = try XCTUnwrap([0.0, .pi / 2, .pi, .pi * 1.5].map { angle in
            CGPoint(x: center.x + cos(angle) * station.outer.radius, y: center.y + sin(angle) * station.outer.radius)
        }.first { view.isPainted(atLocal: $0) && !number.contains($0) && !event.contains($0) })
        XCTAssertEqual(view.helpAnchorID(atLocal: center), "dock.nozzle." + id)
        XCTAssertEqual(view.helpAnchorID(atLocal: ring), "dock.rings." + id)
        XCTAssertEqual(view.helpAnchorID(atLocal: CGPoint(x: number.midX, y: number.midY)), "dock.number." + id)
        XCTAssertEqual(view.helpAnchorID(atLocal: CGPoint(x: event.midX, y: event.midY)), "dock.notice." + id)
        XCTAssertNil(view.helpAnchorID(atLocal: CGPoint(x: view.bounds.maxX + 1, y: view.bounds.maxY + 1)))

        let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
        let subscription = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.subscription." + id })
        let quotaValue = try XCTUnwrap(subscription.accessibilityValue() as? String)
        let quotaHelp = subscription.accessibilityHelp()
        let ringHelp = "额度环\n查看当前用量。"
        subscription.setAccessibilityFocused(true)
        XCTAssertEqual(view.focusedHelpAnchorID, "dock.rings." + id)
        XCTAssertTrue(view.setFocusedHelpExplanation(ringHelp, for: "dock.rings." + id))
        XCTAssertEqual(subscription.accessibilityHelp(), ringHelp)
        XCTAssertEqual(subscription.accessibilityValue() as? String, quotaValue)
        app.composition.dock.refreshDockContent()
        XCTAssertEqual(subscription.accessibilityHelp(), ringHelp, "A same-target redraw preserves the active explanation")
        subscription.setAccessibilityFocused(false)
        XCTAssertNil(view.focusedHelpAnchorID)
        XCTAssertEqual(subscription.accessibilityHelp(), quotaHelp)
        XCTAssertFalse(view.setFocusedHelpExplanation(ringHelp, for: "dock.rings." + id))

        let notice = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.notice." + id })
        notice.setAccessibilityFocused(true)
        XCTAssertEqual(view.focusedHelpAnchorID, "dock.notice." + id)
        notice.setAccessibilityFocused(false)
        XCTAssertNil(view.focusedHelpAnchorID)

        let nozzleEvents = try XCTUnwrap(view.nozzleEventDelegate)
        XCTAssertTrue(nozzleEvents.beginNozzle(id: id, local: ring))
        nozzleEvents.moveNozzle(local: CGPoint(x: ring.x + 12, y: ring.y + 12))
        XCTAssertNil(view.helpAnchorID(atLocal: ring))
        nozzleEvents.cancelNozzle()
        XCTAssertEqual(view.helpAnchorID(atLocal: ring), "dock.rings." + id)

        let grip = try XCTUnwrap(view.registeredGripRects.first)
        XCTAssertEqual(view.helpAnchorID(atLocal: CGPoint(x: grip.midX, y: grip.midY)), "dock.grip.0")
        let gripNode = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.grip.0" })
        gripNode.setAccessibilityFocused(true)
        XCTAssertEqual(view.focusedHelpAnchorID, "dock.grip.0")
        let gripHelp = "Move the widget\nDrag the grip to another edge."
        XCTAssertTrue(view.setFocusedHelpExplanation(gripHelp, for: "dock.grip.0"))
        XCTAssertFalse(view.setFocusedHelpExplanation(nil, for: "dock.rings." + id))
        XCTAssertEqual(gripNode.accessibilityHelp(), gripHelp)
        XCTAssertTrue(view.setFocusedHelpExplanation(nil, for: "dock.grip.0"))
        XCTAssertNil(gripNode.accessibilityHelp())
        XCTAssertTrue(view.setFocusedHelpExplanation(gripHelp, for: "dock.grip.0"))

        app.composition.dock.close()
        XCTAssertNil(gripNode.accessibilityHelp(), "Retirement must clear even a retained AX node")
        XCTAssertNil(view.helpAnchorID(atLocal: ring))
        XCTAssertNil(view.focusedHelpAnchorID)
    }

    func testNormalEntryLanguageChangeReprojectsSameAdmittedDelivery() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-language-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z"))
        var interactionElapsed=0.0
        let timer = EntryDeadlineTimer(), snapshot = try Self.rows(weekly: 75, secondWeekly: 55)
        let surface = DiagnosticSettingsSurface()
        let display = DockDisplayArea(id: "synthetic", frame: .init(x: 0, y: 0, width: 1440, height: 900), visibleFrame: .init(x: 0, y: 80, width: 1440, height: 820))
        var pointer = CGPoint(x: 700, y: 450)
        var acceptedStore: EngineStore?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [display], layouts: [], primaryDisplayID: "synthetic", pointer: pointer) },
            deadlineNow: { wall }, deadlineElapsed: { interactionElapsed }, deadlineScheduling: timer,
            makeClient: { _, store in acceptedStore = store; return EntrySyntheticClient(store: store, rows: snapshot) },
            makeSettingsSurface: { _ in surface },
            activateSettings: {})
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let problems = try XCTUnwrap(app.liveStatusMenu).items.filter { $0.title == "Synthetic account: Reading stale · Details…" }
        XCTAssertEqual(problems.count, 1, "Multiple members from one provider produce one diagnostic line")
        let problem = try XCTUnwrap(problems.first)
        _ = try XCTUnwrap(problem.target as? NSObject).perform(try XCTUnwrap(problem.action), with: problem)
        await surface.waitForShow()
        XCTAssertEqual(surface.pane, "subscriptions", "master spec S2: the health line opens Settings › 订阅")
        let id = "aaaaaaaaaaaaaaaa"
        XCTAssertEqual(try app.composition.dock.cardContent(for: id, at: wall)?.name, "Synthetic account")
        // WP-15 (DOCK-3.8-50): no stale badge; the header carries the reading's age.
        XCTAssertEqual(try app.composition.dock.cardContent(for: id, at: wall)?.stateLabel, "")
        XCTAssertTrue(try app.composition.dock.cardContent(for: id, at: wall)?.plan.contains("last ") == true)
        XCTAssertEqual(try app.composition.dock.cardContent(for: id, at: wall)?.sourceAndAge, "")
        let dockView = app.composition.dock.dockView
        let placement = try XCTUnwrap(app.composition.dock.edgePresentation?.placement)
        let anchor = try XCTUnwrap(dockView.interactionAnchor(id))
        pointer = CGPoint(x: placement.frame.minX + anchor.midX - dockView.bounds.minX,
            y: placement.frame.maxY - anchor.midY + dockView.bounds.minY)
        try XCTUnwrap(app.composition.dock.dockView.nozzleEventDelegate).hoverNozzle(id)
        interactionElapsed += 0.301; app.composition.dock.interactionControllerForChecks?.refresh()
        XCTAssertFalse(app.composition.dock.card.isHidden)
        let store = try XCTUnwrap(acceptedStore), before = store.snapshot.rows?.sequence
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        XCTAssertEqual(store.snapshot.rows?.sequence, before, "no new engine delivery")
        XCTAssertFalse(app.composition.dock.card.isHidden, "A same-delivery language change preserves the hovered card")
        let card = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
        XCTAssertEqual(card.name, "合成账户")
        XCTAssertTrue(card.plan.contains("上次 "), "The header keeps the original observation age in Chinese: \(card.plan)")
        XCTAssertEqual(card.sourceAndAge, "")
        XCTAssertTrue(app.composition.menuPresentation.detail.contains("合成账户"))
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        XCTAssertNil(try app.composition.dock.cardContent(for: id, at: wall))
        XCTAssertFalse(app.composition.menuPresentation.detail.contains("合成账户"))
        await app.composition.stop()
    }

    func testNormalEntryUniqueUnboundMemberUsesSnapshotScopedProofAndClears() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-unbound-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z"))
        let timer = EntryDeadlineTimer(), snapshot = try Self.rows(weekly: 75, unbound: true)
        var acceptedStore: EngineStore?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment:normalEntryTestEnvironment, deadlineNow: { wall }, deadlineElapsed: { 0 }, deadlineScheduling: timer,
            makeClient: { _, store in acceptedStore = store; return EntrySyntheticClient(store: store, rows: snapshot) },
            activateSettings: {})
        await app.prepare(); await app.composition.start()
        let id = "codex#saved_login_api"
        let card = try XCTUnwrap(app.composition.dock.cardContent(for: id, at: wall))
        XCTAssertEqual(card.rows.first(where: { $0.id == "quota:weekly:604800:main:main" })?.value, "75%")
        let store = try XCTUnwrap(acceptedStore)
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: context, nextFloor: nil)))
        XCTAssertNil(try app.composition.dock.cardContent(for: id, at: wall))
        await app.composition.stop()
    }

    func testNormalHostCloseCancelsDeadlineAndRetiresCachedContent() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-close-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-06-01T00:00:00Z"))
        let timer = EntryDeadlineTimer(), snapshot = try Self.rows(weekly: 75)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment:normalEntryTestEnvironment, deadlineNow: { wall }, deadlineElapsed: { 0 }, deadlineScheduling: timer,
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: snapshot) }, activateSettings: {})
        await app.prepare(); await app.composition.start()
        XCTAssertFalse(app.composition.presentedContent.snapshot.inputs.isEmpty)
        let late = try XCTUnwrap(timer.action)
        app.composition.dock.close()
        XCTAssertNil(timer.action)
        XCTAssertTrue(app.composition.presentedContent.snapshot.inputs.isEmpty)
        late()
        XCTAssertTrue(app.composition.presentedContent.snapshot.inputs.isEmpty)
        await app.composition.stop()
    }

    func testV17StatusButtonUsesCommittedModeAndAdmittedRemainingQuota() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-display-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let fixture = try Self.rows(weekly: 15, fiveHour: 9)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: fixture) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()

        let button = NSButton(), icon = NSImage(size: .init(width: 16, height: 16))
        EngineDockMenuApplication.configureStatusButton(button, image: icon, barThickness: 22)
        let editor = app.settingsHost.application.editor
        // MENU-04: the person can choose the display in Settings, not only through a commit.
        XCTAssertNil(app.currentSettingsContext.unavailableControls[.menuDisplay])
        let settingsRows = try SettingsCatalogue.rows(preferences: try XCTUnwrap(editor.snapshot).preferences, context: editor.context)
        let menuDisplayRow = try XCTUnwrap(settingsRows.first { $0.key == .menuDisplay })
        XCTAssertEqual(menuDisplayRow.availability, .available, "the menu-bar display control must be usable")
        func assertStatus(_ expected: String, line: UInt = #line) {
            app.applyStatusContent(to: button, detail: "")
            XCTAssertEqual(button.title, expected, line: line)
            XCTAssertTrue(button.image?.isTemplate == true, line: line)
        }
        _ = try await editor.commit(SettingsB21Edit.menuDisplay(.tightest))
        assertStatus("9%")
        // MENU-06: with the default tightest title, the reset dot stays at the icon's top right
        // instead of moving to the end of "9%".
        button.sizeToFit()
        app.noticeIndicator.attach(to: button)
        let iconRect = try XCTUnwrap(button.cell?.imageRect(forBounds: button.bounds))
        XCTAssertEqual(app.noticeIndicator.frame.maxX, iconRect.maxX, accuracy: 0.5)
        XCTAssertLessThan(app.noticeIndicator.frame.maxX, button.bounds.maxX - 8, "the dot must not sit after the percentage")
        app.noticeIndicator.removeFromSuperview()
        _ = try await editor.commit(SettingsB20Edit.percentageMode(.used))
        _ = try await editor.commit(SettingsB20Edit.percentagePin("aaaaaaaaaaaaaaaa", .week))
        // MENU-04: the title follows the used/remaining choice and the pin, as the widget does.
        assertStatus("85%")
        _ = try await editor.commit(SettingsB21Edit.menuDisplay(.twoWindows))
        assertStatus("5h 91% wk 85%")
        _ = try await editor.commit(SettingsB21Edit.language(.chinese))
        assertStatus("5h 91% 周 85%")
        _ = try await editor.commit(SettingsB21Edit.menuDisplay(.icon))
        assertStatus("")
        _ = try await editor.commit(SettingsB21Edit.menuDisplay(.tightest))
        assertStatus("85%")
        let delivery = try XCTUnwrap(app.composition.store.snapshot.delivery)
        await app.composition.store.consume(.clearPrivateViews(.init(revision: delivery.revision + 1,
            reason: .generationAdvanced, previous: delivery, nextFloor: nil)))
        assertStatus("")
    }

    /// G3-93 / MENU-05: a fresh profile shows the tightest number beside the icon without anyone choosing it
    /// (the other entry tests commit the choice first), and a profile that saved "icon" keeps it.
    func testG3_93FreshProfileShowsTheTightestNumberAndAnExistingChoiceStays() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("g393-default-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let fixture = try Self.rows(weekly: 15)
        func launch() async throws -> (EngineDockMenuApplication, NSButton) {
            let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
            let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
                dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
                makeClient: { _, store in EntrySyntheticClient(store: store, rows: fixture) }, activateSettings: {})
            await app.prepare(); app.allowDockPresentation(); await app.composition.start()
            let button = NSButton()
            EngineDockMenuApplication.configureStatusButton(button, image: NSImage(size: .init(width: 16, height: 16)), barThickness: 22)
            app.applyStatusContent(to: button, detail: "")
            return (app, button)
        }
        let (fresh, freshButton) = try await launch()
        XCTAssertEqual(freshButton.title, "15%", "a fresh profile shows the tightest number by default")
        XCTAssertEqual(freshButton.imagePosition, .imageLeading)
        _ = try await fresh.settingsHost.application.editor.commit(SettingsB21Edit.menuDisplay(.icon))
        await fresh.composition.stop()
        let (kept, keptButton) = try await launch()
        XCTAssertEqual(keptButton.title, "", "an existing profile keeps its icon-only choice")
        XCTAssertEqual(keptButton.imagePosition, .imageOnly)
        await kept.composition.stop()
    }

    /// Build 13 owner review (ledger: none): with the pointer on the menu-bar item the "0%" kept turning into "0".
    /// Every refresh re-set the title, image and position, and the reset dot was then placed from the button's
    /// previous bounds, so it landed on the "%" and moved back on the next refresh. A refresh that changes nothing
    /// now writes nothing, and the dot's place does not depend on the bounds the button happens to hold.
    func testMenuBarItemDoesNotJumpWhenAnUnchangedReadingIsRefreshed() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-stable-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let fixture = try Self.rows(weekly: 15)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: fixture) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.menuDisplay(.tightest))

        final class CountingButton: NSButton {
            var titleWrites = 0, imageWrites = 0, positionWrites = 0
            override var title: String { didSet { titleWrites += 1 } }
            override var image: NSImage? { didSet { imageWrites += 1 } }
            override var imagePosition: NSControl.ImagePosition { didSet { positionWrites += 1 } }
        }
        let button = CountingButton()
        let icon = NSImage(size: .init(width: 16, height: 16))
        EngineDockMenuApplication.configureStatusButton(button, image: icon, barThickness: 22)
        app.applyStatusContent(to: button, detail: "detail")
        XCTAssertEqual(button.title, "15%")
        let (title, image, position) = (button.titleWrites, button.imageWrites, button.positionWrites)
        for _ in 0..<3 {
            EngineDockMenuApplication.configureStatusButton(button, image: icon, barThickness: 22)
            app.applyStatusContent(to: button, detail: "detail")
        }
        XCTAssertEqual(button.titleWrites, title, "an unchanged title is not written again")
        XCTAssertEqual(button.imageWrites, image, "an unchanged image is not replaced")
        XCTAssertEqual(button.positionWrites, position, "an unchanged image position is not written again")
        XCTAssertEqual(button.title, "15%")
    }

    /// G3-57 (owner build 14b): the percentage vanished from the menu bar next to the icon. The path of a refresh
    /// after the #756 change (configure, apply, place the dot) must leave "15%" in the title, the icon leading it, and
    /// must show it again when the item first rendered icon-only (no reading yet) and a reading arrives afterwards.
    func testPercentageTextStaysAfterTheStablePathAndAfterAnIconOnlyStart() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-percent-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let wall = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T00:00:00Z"))
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let fixture = try Self.rows(weekly: 15)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: fixture) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let button = NSButton(frame: .zero), dot = DockNoticeIndicatorView(frame: .zero)
        let icon = NSImage(size: .init(width: 16, height: 16))
        func render() {
            EngineDockMenuApplication.configureStatusButton(button, image: icon, barThickness: 22)
            app.applyStatusContent(to: button, detail: "detail")
            dot.attach(to: button)
        }
        // First render: the display style shows no percentage yet, so the item is icon only.
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.menuDisplay(.icon))
        render()
        XCTAssertEqual(button.title, ""); XCTAssertEqual(button.imagePosition, .imageOnly)
        // A reading style arrives: the title comes back with the icon leading it.
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.menuDisplay(.tightest))
        render()
        XCTAssertEqual(button.title, "15%", "the percentage shows after an icon-only start")
        XCTAssertEqual(button.imagePosition, .imageLeading)
        for _ in 0..<3 { render() }
        XCTAssertEqual(button.title, "15%", "unchanged refreshes keep the percentage")
        XCTAssertEqual(button.imagePosition, .imageLeading)
        XCTAssertNotNil(button.image)
    }

    /// The reset dot stays on the icon's top right whatever size the button still holds from before a refresh.
    func testResetDotStaysOnTheIconWhateverBoundsTheButtonHolds() throws {
        let button = NSButton(frame: .zero)
        EngineDockMenuApplication.configureStatusButton(button, image: NSImage(size: .init(width: 16, height: 16)), barThickness: 22)
        button.title = "0%"; button.imagePosition = .imageLeading
        let dot = DockNoticeIndicatorView(frame: .zero)
        var placed = [CGFloat]()
        for width: CGFloat in [14, 48, 96, 240] { // stale: narrower than the content, about right, then much wider
            button.frame = NSRect(x: 0, y: 0, width: width, height: 22)
            dot.attach(to: button)
            placed.append(dot.frame.minX)
        }
        XCTAssertEqual(Set(placed.map { ($0 * 2).rounded() }).count, 1, "the dot does not move with the button's bounds: \(placed)")
        let content = NSRect(x: 0, y: 0, width: ceil(try XCTUnwrap(button.cell).cellSize.width), height: 22)
        XCTAssertLessThan(dot.frame.maxX, content.maxX - 8, "the dot never sits on the percentage")
    }

    /// Build 14 crash: placing the reset dot from a copy of the button's cell over-released the button's image, and the
    /// next render read a freed object. Percentage plus icon is rendered many times, each inside its own autorelease
    /// pool so any over-release is paid back inside the loop; the image must stay the same object and readable.
    func testRepeatedPercentPlusIconRendersDoNotOverReleaseTheButtonImage() throws {
        let button = NSButton(frame: .zero)
        let icon = NSImage(size: .init(width: 16, height: 16))
        EngineDockMenuApplication.configureStatusButton(button, image: icon, barThickness: 22)
        button.title = "15%"; button.imagePosition = .imageLeading
        let dot = DockNoticeIndicatorView(frame: .zero)
        let identity = ObjectIdentifier(try XCTUnwrap(button.image))
        for round in 0..<500 {
            autoreleasepool {
                EngineDockMenuApplication.configureStatusButton(button, image: icon, barThickness: 22)
                button.frame = NSRect(x: 0, y: 0, width: CGFloat(14 + round % 200), height: 22)
                dot.attach(to: button)
                _ = button.cell?.cellSize
                button.display()
            }
        }
        let after = try XCTUnwrap(button.image, "the image survives repeated renders")
        XCTAssertEqual(ObjectIdentifier(after), identity, "an unchanged image keeps its identity")
        XCTAssertEqual(after.size, NSSize(width: 16, height: 16))
        XCTAssertTrue(after.isTemplate)
    }

    func testV17ExpiredOnlyReadingLeavesAnIconWithoutRevocation() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-expiry-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let iso = ISO8601DateFormatter()
        var wall = try XCTUnwrap(iso.date(from: "2026-12-02T00:00:00Z"))
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let fixture = try Self.rows(weekly: 15, weeklyDeadline: "2026-12-02T00:01:00Z", includeSession: false)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: fixture) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.menuDisplay(.tightest))
        let button = NSButton()
        EngineDockMenuApplication.configureStatusButton(button, image: NSImage(size: .init(width: 16, height: 16)), barThickness: 22)
        app.applyStatusContent(to: button, detail: "")
        XCTAssertEqual(button.title, "15%")
        let delivery = try XCTUnwrap(app.composition.store.snapshot.delivery)

        wall = try XCTUnwrap(iso.date(from: "2026-12-02T00:02:00Z"))
        app.applyStatusContent(to: button, detail: "")
        XCTAssertEqual(button.title, "")
        XCTAssertTrue(button.image?.isTemplate == true)
        XCTAssertEqual(app.composition.store.snapshot.delivery, delivery)
        XCTAssertNotNil(app.composition.store.snapshot.rows)
    }

    /// glm-632-1: the two-window title uses the Dock's expiry rule, so a window that expired leaves the title.
    func testV17TwoWindowTitleDropsAnExpiredWindow() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("status-two-expiry-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let iso = ISO8601DateFormatter()
        var wall = try XCTUnwrap(iso.date(from: "2026-12-02T00:00:00Z"))
        let store = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let fixture = try Self.rows(weekly: 15, fiveHour: 9, weeklyDeadline: "2026-12-02T00:01:00Z", accountFreshUntil: "2028-12-01T00:00:00Z")
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in EntrySyntheticClient(store: store, rows: fixture) }, activateSettings: {})
        addTeardownBlock { @MainActor in await app.composition.stop() }
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.menuDisplay(.twoWindows))
        let button = NSButton()
        EngineDockMenuApplication.configureStatusButton(button, image: NSImage(size: .init(width: 16, height: 16)), barThickness: 22)
        app.applyStatusContent(to: button, detail: "")
        XCTAssertEqual(button.title, "5h 9% wk 15%")

        wall = try XCTUnwrap(iso.date(from: "2026-12-02T00:02:00Z"))
        app.applyStatusContent(to: button, detail: "")
        XCTAssertEqual(button.title, "5h 9%", "the expired weekly window must not keep its old percentage")
    }

    /// glm-632-1: the title applies the Dock's own rule to each window. The provider blanks most expired windows
    /// first, so the rule is checked here on the inputs the title receives: a number whose reset has passed.
    func testV17TwoWindowTitleRefusesANumberTheDockRefuses() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var input = DockInstrumentInput(id: "synthetic", name: "Synthetic", windows: [
            .init(id: "session", period: .fiveHour, label: "5h", remainingPercent: 9, resetsAt: now.addingTimeInterval(3600), durationSeconds: 18000),
            .init(id: "week", period: .week, label: "Weekly", remainingPercent: 15, resetsAt: now.addingTimeInterval(-60), durationSeconds: 604800)])
        input.dataState = .fresh
        var preferences = SettingsPreferences(); preferences.menuDisplay = .twoWindows; preferences.language = .english
        XCTAssertEqual(EngineMenuBarTitle.make(inputs: [input], preferences: preferences, now: now), "5h 9%")
    }

    func testNormalEntryKeepsLoadingAndFailureOutOfMenusWithoutAdmittedRows() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("paired-first-open-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        var acceptedStore: EngineStore?
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment:normalEntryTestEnvironment, makeClient: { _, store in acceptedStore = store; return PairedSyntheticClient() }, activateSettings: {})
        await app.prepare()
        XCTAssertTrue(app.composition.menuPresentation.detail.contains("Loading"))
        XCTAssertTrue(app.composition.menuPresentation.detail.contains("Settings"))
        app.renderMenu()
        XCTAssertFalse(app.liveStatusMenu?.items.first?.title.isEmpty ?? true)
        XCTAssertFalse(app.liveStatusMenu?.items.contains { $0.title.contains("Loading") && $0.title.contains("Settings") } ?? true)
        let initialDockMenu = app.composition.dock.menu()
        XCTAssertFalse(initialDockMenu.items.contains { $0.title.contains("Loading") && $0.title.contains("Settings") })
        let store = try XCTUnwrap(acceptedStore)
        await store.consume(.connection(.stopped(.requested)))
        let projected = EngineDockContentProvider(source: app.composition.provider)
        let status = NSButton()
        func assertFailureCopy(_ expected: String, language: SettingsLanguage, line: UInt = #line) {
            let detail = app.composition.menuPresentation.detail
            app.applyStatusContent(to: status, detail: detail)
            XCTAssertEqual(status.toolTip, expected, line: line)
            XCTAssertEqual(status.accessibilityHelp(), expected, line: line)
            XCTAssertEqual(app.composition.presentedContent.emptyText, expected, line: line)
            projected.language = language.rawValue
            let content = projected.makeContent(.init(snapshot: nil, diagnostics: .init(), now: Date()))
            XCTAssertEqual(content.emptyText, expected, line: line)
            XCTAssertEqual(content.menuStatusLines, [expected], line: line)
            XCTAssertFalse(app.liveStatusMenu?.items.contains { $0.title == expected } ?? true, line: line)
            XCTAssertFalse(app.composition.dock.menu().items.contains { $0.title == expected }, line: line)
        }
        assertFailureCopy("Readings unavailable. Check the reading service connection in Settings.", language: .english)
        _ = try await app.settingsHost.application.editor.commit(SettingsB21Edit.language(.chinese))
        assertFailureCopy("读数不可用，请在设置中检查读取服务连接。", language: .chinese)
        await app.composition.stop()
    }

}
