// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

@MainActor private final class DockStripClock {
    var wall = Date(timeIntervalSince1970: 1_800_000_000)
    var elapsed = 10.0
}
@MainActor private final class DockStripTimer: DockEdgeScheduling {
    var deadline: Double?, action: (@MainActor () -> Void)?
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) { self.deadline = deadline; self.action = action }
    func cancel() { deadline = nil; action = nil }
    func fireIfDue(_ now: Double) { if let deadline, now >= deadline { let saved = action; cancel(); saved?() } }
}
private actor DockStripEngine: EngineClient {
    let store: EngineStore
    let context = EngineDeliveryContext(sessionID: "dock-strip", floor: .init(storeEpoch: "dock-strip", generation: 1), revision: 1)
    var rows: WireRowsSnapshot
    var requests: [String] = []
    init(store: EngineStore, rows: WireRowsSnapshot) { self.store = store; self.rows = rows }
    nonisolated func isCurrent(_ value: EngineDeliveryContext) -> Bool { value.sessionID == "dock-strip" && value.revision == 1 }
    func supportsCapability(_ value: String) async -> Bool { value == "memberRefreshV1" }
    func start() async throws -> EngineDeliveryContext { requests.append("start"); await store.consume(.connection(.ready(context))); await store.consume(.context(context)); return context }
    func stop() async { requests.append("stop") }
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func deliver(_ value: WireRowsSnapshot) async throws { rows = value; await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch, consentGeneration: 1, data: value), delivery: context), invalidRowCount: 0)) }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { requests.append("rows"); try await deliver(rows); return .init(requestID: .string("rows")) }
    func consent(timeout: Duration?) throws -> EngineRequestCompletion { requests.append("consent"); throw EngineClientError.unsupportedCapability }
    func grant(_ value: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ value: WireRefreshRequestParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ value: WireHistoryQueryParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ value: WirePluginInstallParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}
@MainActor private final class DockStripFixture {
    static let ids = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "cccccccccccccccc"]
    let clock = DockStripClock(), timer = DockStripTimer()
    let root: URL, store: SettingsStore
    var app: EngineDockMenuApplication!
    var engine: DockStripEngine!
    var raw: [String: Any]
    var pointer = CGPoint(x: 700, y: 400), cardFrame: CGRect?, presence = DockPresence()
    var displays = [DockDisplayArea(id: "primary", frame: .init(x: 0,y: 0,width: 1440,height: 900), visibleFrame: .init(x: 0,y: 80,width: 1440,height: 820))]
    var host: StaticDockPreviewHost { app.composition.dock }
    static func stamp(_ date: Date) -> String { ISO8601DateFormatter().string(from: date) }
    init(profile: URL? = nil, wall: Date? = nil, shortRemaining: [Int] = [41, 26, 0], weekly: [Int] = [70, 60, 50], shortRunsOut: [Int] = []) throws {
        root = profile ?? FileManager.default.temporaryDirectory.appendingPathComponent("dock-strip-" + UUID().uuidString)
        store = try EngineRowsEntry.makeSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../..").standardizedFileURL
        raw = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: repo.appendingPathComponent("schema/app-cli/captures/WireRowsSnapshot.json"))) as? [String: Any])
        if let wall { clock.wall = wall }
        var projection = try XCTUnwrap(raw["projection"] as? [String: Any])
        let base = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let account = try XCTUnwrap((base["accounts"] as? [[String: Any]])?.first)
        let window = try XCTUnwrap((account["windows"] as? [[String: Any]])?.first)
        var rows: [[String: Any]] = []
        for rowIndex in 0..<2 {
            var row = base; row["id"] = rowIndex == 0 ? "codex" : "claude-code"; row["order"] = rowIndex
            row.removeValue(forKey: "quotaDisplay")
            row["name"] = ["en": rowIndex == 0 ? "Synthetic Alpha" : "Synthetic Beta", "zh": rowIndex == 0 ? "合成甲" : "合成乙"]
            row["state"] = "fresh"; row["consent"] = "allowed"; row["surfaces"] = ["dock","menu","settings"]; row["expiresAt"] = "2099-01-01T00:00:00Z"
            row["accounts"] = (rowIndex == 0 ? [0,1] : [2]).map { index -> [String: Any] in
                var a = account; a["subscriptionRef"] = Self.ids[index]; a["route"] = "runtime_rpc"; a["valueState"] = "current"
                a.removeValue(forKey: "quotaDisplay")
                a["observedAt"] = Self.stamp(clock.wall.addingTimeInterval(-60)); a["freshUntil"] = "2099-01-01T00:00:00Z"
                a["plan"] = ["id":"pro", "name":["en":"Synthetic Pro","zh":"合成专业"]]
                a["credits"] = ["balance":1500,"unit":"credits"]
                a["windows"] = [0,1].map { number -> [String: Any] in
                    var w = window; w["id"] = number == 0 ? "short" : "week"; w["role"] = number == 0 ? "session" : "weekly"
                    w["durationSeconds"] = number == 0 ? 18000 : 604800; w["limitKey"] = number == 0 ? "five_hour" : "weekly"; w["poolKey"] = "main"
                    w["remainingPercent"] = number == 0 ? shortRemaining[index] : weekly[index]
                    w["current"] = true; w["observedAt"] = Self.stamp(clock.wall.addingTimeInterval(-60)); w["validUntil"] = "2099-01-01T00:00:00Z"
                    w["resetsAt"] = Self.stamp(clock.wall.addingTimeInterval(number == 0 ? 8040 : 86400)); w["validUntil"] = w["resetsAt"]; w.removeValue(forKey:"modelScope")
                    return w
                }
                return a
            }
            rows.append(row)
        }
        projection["rows"] = rows; projection["resetEvents"] = []
        // D474 decision 2 (C9): amber comes only from a producer estimate that runs out before the window's reset.
        projection["forecasts"] = shortRunsOut.map { index -> [String: Any] in
            ["source": index < 2 ? "codex" : "claude-code", "subscriptionRef": Self.ids[index], "windowId": "short",
             "runsOutAt": Self.stamp(clock.wall.addingTimeInterval(3600)), "pace": "tight", "basis": "recent-rate",
             "observedAt": Self.stamp(clock.wall.addingTimeInterval(-60))]
        }
        raw["projection"] = projection
    }
    func open(autoHide: Bool = false, cockpitEnabled: Bool = false, notifications: Bool = false) async throws {
        _ = try await store.update { p in p.autoHide = autoHide; p.showDock = true; p.language = .english; p.motion = .on; if notifications { p.notifications.optedIn = true }; for _ in 0..<16 { p.onboarding.next() } }
        let rows = try decode()
        app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"), applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: cockpitEnabled,
            dockEnvironment: { [weak self] in guard let self else { return .init(displays: [], layouts: []) }; return .init(displays: self.displays, layouts: [], primaryDisplayID: "primary", pointer: self.pointer, presence: self.presence, cardFrame: self.cardFrame) },
            deadlineNow: { [clock] in clock.wall }, deadlineElapsed: { [clock] in clock.elapsed }, deadlineScheduling: timer,
            makeClient: { [weak self] _, store in let engine = DockStripEngine(store: store, rows: rows); self?.engine = engine; return engine }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation(); await app.composition.start(); tick(0.5)
    }
    func decode() throws -> WireRowsSnapshot { try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: raw)) }
    func publish() async throws { raw["sequence"] = ((raw["sequence"] as? Int) ?? 1) + 1; try await engine.deliver(decode()) }
    func mutateFirstRowAccount(at index: Int, _ edit: (inout [String: Any]) -> Void) {
        var p = raw["projection"] as! [String: Any], rows = p["rows"] as! [[String: Any]], accounts = rows[0]["accounts"] as! [[String: Any]]
        edit(&accounts[index]); rows[0]["accounts"] = accounts; p["rows"] = rows; raw["projection"] = p
    }
    /// A subscription the widget keeps without any reading (the established ZCode placeholder): its cell shows "?".
    func setPlaceholder(state: String, code: String) {
        var p = raw["projection"] as! [String: Any], rows = p["rows"] as! [[String: Any]]
        rows.removeAll { $0["id"] as? String == "zai" }
        var row = rows[0]
        row["id"] = "zai"; row["order"] = 2; row["name"] = ["en": "Synthetic Gamma", "zh": "合成丙"]; row["vendorKey"] = "zai"
        // The strip marks a cell by the engine's class, so the reason carries it as the engine sends it.
        let said = CauseWords.of("zai").first { $0.code == code }!
        row["state"] = state; row["reason"] = ["code": code, "class": said.class, "text": ["en": said.text.en, "zh": said.text.zh]]
        row.removeValue(forKey: "expiresAt"); row.removeValue(forKey: "stateAfterExpiry")
        row["accounts"] = [["route": "unknown", "plan": ["id": "unknown"], "beta": false, "valueState": "none",
                            "windows": [[String: Any]]()]]
        rows.append(row); p["rows"] = rows; raw["projection"] = p
    }
    func tick(_ seconds: Double) { clock.elapsed += seconds; clock.wall.addTimeInterval(seconds); timer.fireIfDue(clock.elapsed); host.refreshPresence(); host.interactionControllerForChecks?.refresh() }
    func close() async { if let app { await app.composition.stop() }; try? FileManager.default.removeItem(at: root) }
}

@MainActor private func stripBitmap(_ view: DockSliverView) throws -> NSBitmapImageRep {
    let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
    view.cacheDisplay(in: view.bounds, to: bitmap)
    return bitmap
}

@MainActor final class DockStripJourneyTests: XCTestCase {
    func testSpokenStripSkipsAnAnswerThatCountsAHiddenAlert() async throws {
        let fixture = try DockStripFixture(shortRemaining: [51, 50, 0], shortRunsOut: [1])
        tearDownOnMain { await fixture.close() }
        try await fixture.open(autoHide: true)
        let size = try XCTUnwrap(fixture.host.edgePresentation?.placement).sliverFrame.size
        // An answer asked before a subscription was hidden still counts its alert, in the field and in the sentence.
        let loading = WireOfflineSurfaces.loading.widget
        let answered = try WireSurface(unread: 2, state: loading.state, title: loading.title, range: loading.range,
            sentence: RowsText(en: "2 unread; earlier answer", zh: "2 条未读；之前的回答"), note: loading.note,
            rows: loading.rows, restRows: loading.restRows, days: loading.days)
        fixture.host.teSurface = { _ in answered }
        fixture.host.teUnreadCount = 2
        let view = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(view.accessibilityLabel(), "Widget (tucked away): 2 unread; earlier answer")
        // The host's count now leaves out the hidden subscription's alert.
        fixture.host.teUnreadCount = 1
        XCTAssertEqual(view.teStrip?.unread, 1)
        let spoken = try XCTUnwrap(view.accessibilityLabel())
        XCTAssertTrue(spoken.hasPrefix("Widget (tucked away): 1 unread; "), spoken)
        XCTAssertFalse(spoken.contains("earlier answer"), spoken)
    }

    func testNormalEntryMarksOnlyTheCellsThatNeedIt() async throws {
        // D474 decision 2: the middle account runs out early because its estimate ends before the reset, not because it
        // reads 50 %. The third is used up.
        let fixture = try DockStripFixture(shortRemaining: [51, 50, 0], shortRunsOut: [1])
        tearDownOnMain { await fixture.close() }
        try await fixture.open(autoHide: true)
        XCTAssertEqual(fixture.host.edgePresentation?.state, .sliver)
        let size = try XCTUnwrap(fixture.host.edgePresentation?.placement).sliverFrame.size
        let view = try fixture.host.prepareSliver(size: size)
        func pixels() throws -> Data { try XCTUnwrap(try stripBitmap(view).tiffRepresentation) }
        let withMarks = try pixels()
        XCTAssertTrue(SettingsPreferences().sliverAlert)
        XCTAssertEqual(view.teStrip?.marks.map(\.subscriptionID), [DockStripFixture.ids[1], DockStripFixture.ids[2]])
        XCTAssertEqual(view.teStrip?.marks.map(\.kind), [.runsOut, .usedUp])
        XCTAssertTrue(view.quotaSegmentColorRolesForChecks.isEmpty, "no quota colour reaches the strip")
        XCTAssertTrue(view.noticeMarks.isEmpty, "no notice dot reaches the strip")
        let spoken = try XCTUnwrap(view.accessibilityLabel())
        XCTAssertTrue(spoken.hasPrefix("Widget (tucked away): "), spoken)
        XCTAssertTrue(spoken.contains("runs out early") && spoken.contains("used up"), spoken)
        fixture.host.teUnreadCount = 2
        XCTAssertEqual(view.teStrip?.unread, 2, "a new unread alert reaches the strip that is already shown")
        XCTAssertTrue(view.accessibilityLabel()?.hasPrefix("Widget (tucked away): 2 unread; ") == true)
        fixture.host.teUnreadCount = 0
        _ = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(view.teStrip?.unread, 0)
        let withoutUnread = try pixels()
        XCTAssertTrue(view.accessibilityPerformPress())
        XCTAssertEqual(fixture.host.edgePresentation?.state, .expanded)
        _ = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(try pixels(), withoutUnread, "Reveal leaves the quota marks painted")
        fixture.mutateFirstRowAccount(at: 1) { account in
            var windows = account["windows"] as! [[String: Any]]
            windows[0]["remainingPercent"] = 52
            account["windows"] = windows
        }
        var projection = fixture.raw["projection"] as! [String: Any]
        projection["forecasts"] = []; fixture.raw["projection"] = projection // the estimate no longer runs out first
        try await fixture.publish()
        _ = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(view.teStrip?.marks.map(\.kind), [.usedUp])
        fixture.host.teUnreadCount = 2
        _ = try await fixture.app.settingsHost.application.editor.commit(SettingsB20Edit.sliverAlert(false))
        _ = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(view.teStrip?.marks, [])
        XCTAssertEqual(view.teStrip?.unread, 0)
        XCTAssertEqual(view.accessibilityLabel(), "Widget (tucked away)")
        XCTAssertNotEqual(try pixels(), withMarks, "Switching the setting off must remove the painted marks")
    }

    func testOfficialResetAnnouncementCannotRefillThePersonalRing() async throws {
        let fixture = try DockStripFixture()
        tearDownOnMain { await fixture.close() }
        fixture.mutateFirstRowAccount(at: 0) { account in
            // Both readings have room. The engine keeps the short window selected during the hold.
            let verdict: [String: Any] = [
                "state": "normal", "available": true, "payAsYouGo": false, "readingUsable": true,
                "order": "000000000000000041.00", "limitingWindowId": "short",
                "cells": [["windowId": "short"], ["windowId": "week"]],
                "windows": [["id": "short", "state": "normal"], ["id": "week", "state": "normal"]],
            ]
            account["quotaDisplay"] = [verdict]
        }
        try await fixture.open()
        let member = DockStripFixture.ids[0]
        func reading() throws -> DockInstrumentReading {
            try XCTUnwrap(fixture.host.dockView.presentedReadingsForChecks[member])
        }

        let before = try reading()
        XCTAssertEqual(before.inner?.fraction, 0.41, "D399: the 5-hour window is the inner ring")
        XCTAssertEqual(before.outer?.fraction, 0.70, "D399: the weekly window is the outer ring")
        XCTAssertEqual(before.readout, "41%")
        XCTAssertNil(fixture.host.dockView.presentedNoticesForChecks[member])

        let start = DockStripFixture.stamp(fixture.clock.wall.addingTimeInterval(-1))
        let end = DockStripFixture.stamp(fixture.clock.wall.addingTimeInterval(3600))
        var projection = try XCTUnwrap(fixture.raw["projection"] as? [String: Any])
        projection["resetEvents"] = [[
            "version": 1, "id": "synthetic-public-reset", "provider": "openai", "rowId": "codex",
            "status": "announced", "planIds": ["pro"], "publishedAt": start, "expiresAt": end,
            "schedule": ["precision": "window", "from": start, "through": end],
            "source": ["kind": "publication", "publicationId": "synthetic"]
        ]]
        fixture.raw["projection"] = projection
        try await fixture.publish()
        let announcement = try reading()
        XCTAssertEqual(fixture.host.dockView.presentedNoticesForChecks[member]?.key.kind, .resetAnnounced)
        XCTAssertEqual(announcement.inner?.fraction, before.inner?.fraction)
        XCTAssertEqual(announcement.outer?.fraction, before.outer?.fraction)
        XCTAssertEqual(announcement.readout, before.readout)

        fixture.tick(2)
        fixture.mutateFirstRowAccount(at: 0) { account in
            var windows = account["windows"] as! [[String: Any]]
            windows[0]["remainingPercent"] = 82
            windows[0]["observedAt"] = DockStripFixture.stamp(fixture.clock.wall)
            account["windows"] = windows
        }
        try await fixture.publish()
        let updated = try reading()
        XCTAssertEqual(updated.inner?.fraction, 0.82, "D399: the refreshed 5-hour value stays on the inner ring")
        XCTAssertEqual(updated.outer?.fraction, 0.70, "D399: the weekly outer ring is unchanged")
        // D661a: the held window (5-hour, the tighter one at first) stays for 10 minutes even though the weekly window is now
        // 12 points lower, so the readout follows the refreshed 5-hour value. #1646 replaced the old least-remaining pick.
        XCTAssertEqual(updated.readout, "82%", "D661a: the held 5-hour window keeps the readout inside the 10-minute hold")
        XCTAssertEqual(fixture.host.dockView.presentedNoticesForChecks[member]?.key.kind, .resetAnnounced)
    }

    func testD661DialFollowsTheEngineWindowThroughTheHoldDeadline() async throws {
        let fixture = try DockStripFixture(shortRemaining: [82, 26, 0])
        tearDownOnMain { await fixture.close() }
        let deadline = DockStripFixture.stamp(fixture.clock.wall.addingTimeInterval(600))
        fixture.mutateFirstRowAccount(at: 0) { account in
            let held: [String: Any] = ["state": "normal", "available": true, "payAsYouGo": false,
                "readingUsable": true, "order": "", "limitingWindowId": "short",
                "cells": [["windowId": "short"], ["windowId": "week"]],
                "windows": [["id": "short", "state": "normal"], ["id": "week", "state": "normal"]]]
            var released = held
            released["from"] = deadline
            released["limitingWindowId"] = "week"
            account["quotaDisplay"] = [held, released]
            account["nextChangeAt"] = deadline
        }
        try await fixture.open()
        let member = DockStripFixture.ids[0]
        XCTAssertEqual(fixture.host.dockView.presentedReadingsForChecks[member]?.readout, "82%")
        fixture.tick(599)
        XCTAssertEqual(fixture.host.dockView.presentedReadingsForChecks[member]?.readout, "82%")
        fixture.tick(0.5)
        XCTAssertEqual(fixture.host.dockView.presentedReadingsForChecks[member]?.readout, "70%")
    }

    func testRevealAcknowledgesOneShotDotsWithoutClearingQuotaSegmentsOrFaceNotice() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var signal = DockSubscriptionSignal(id: "member")
        signal.dataState = .fresh; signal.alert = .warning
        signal.reset = DockResetSignal(id: "event", status: .announced, scheduledThrough: now.addingTimeInterval(60))
        var state = DockAttentionState()
        let stations = [signal.id: "station"]
        let before = try state.project([signal], stationBySubscription: stations, at: now)
        XCTAssertEqual(before.dots.count, 1)
        XCTAssertNotNil(before.menuNotice)
        try state.acknowledge(.dockRevealed, signals: [signal], at: now)
        let revealed = try state.project([signal], stationBySubscription: stations, at: now)
        XCTAssertTrue(revealed.dots.isEmpty)
        XCTAssertNil(revealed.menuNotice, "MENU-06 clears the menu-bar dot when the widget opens")
        XCTAssertNotNil(DockNoticeProjection.selected(for: signal, at: now))
        XCTAssertEqual(revealed.segments, before.segments)
        var unacknowledged = DockAttentionState()
        let expired = try unacknowledged.project([signal], stationBySubscription: stations, at: now.addingTimeInterval(60))
        XCTAssertTrue(expired.dots.isEmpty)
        XCTAssertNil(expired.menuNotice)
        var cockpit = DockAttentionState()
        try cockpit.acknowledge(.cockpitOpening, signals: [signal], at: now)
        let cockpitOpened = try cockpit.project([signal], stationBySubscription: stations, at: now)
        XCTAssertNil(cockpitOpened.menuNotice)
        XCTAssertEqual(cockpitOpened.dots, before.dots)
        XCTAssertEqual(cockpitOpened.segments, before.segments)
    }

    /// #2859: the "?" cell is marked only where the user has to act. An expired sign-in is; a timeout is not.
    func testOnlyAFailureTheUserMustActOnIsMarkedUnreadable() async throws {
        let fixture = try DockStripFixture(shortRemaining: [80, 80, 80], weekly: [80, 80, 80])
        tearDownOnMain { await fixture.close() }
        fixture.setPlaceholder(state: "needs_action", code: "login_expired")
        try await fixture.open(autoHide: true)
        let size = try XCTUnwrap(fixture.host.edgePresentation?.placement).sliverFrame.size
        let view = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(fixture.host.dockView.presentedReadingsForChecks.count, 4)
        XCTAssertEqual(view.teStrip?.marks.map(\.kind), [.unreadable])
        XCTAssertTrue(view.accessibilityLabel()?.contains("unreadable") == true, view.accessibilityLabel() ?? "no label")

        fixture.setPlaceholder(state: "failed", code: "timeout")
        try await fixture.publish()
        _ = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(fixture.host.dockView.presentedReadingsForChecks.count, 4, "the cell is still there")
        XCTAssertEqual(view.teStrip?.marks, [])
        XCTAssertFalse(view.accessibilityLabel()?.contains("unreadable") == true)

        // A refused saved key: only the user can replace it.
        fixture.setPlaceholder(state: "needs_action", code: "saved_key_refused")
        try await fixture.publish()
        _ = try fixture.host.prepareSliver(size: size)
        XCTAssertEqual(view.teStrip?.marks.map(\.kind), [.unreadable])
        XCTAssertTrue(view.accessibilityLabel()?.contains("unreadable") == true, view.accessibilityLabel() ?? "no label")
    }

    /// The collapsed strip with a low member and a public reset announcement: since #2859 neither colours it. A 9 %
    /// member that is not used up and has no early estimate has no mark, and every painted pixel is neutral.
    func testStripTakesNoQuotaColourAndNoEventDot() async throws {
        let fixture = try DockStripFixture(shortRemaining: [75, 9, 90], weekly: [90, 90, 90])
        tearDownOnMain { await fixture.close() }
        try await fixture.open(autoHide: true)
        let size = try XCTUnwrap(fixture.host.edgePresentation?.placement).sliverFrame.size
        let start = DockStripFixture.stamp(fixture.clock.wall.addingTimeInterval(-1))
        let end = DockStripFixture.stamp(fixture.clock.wall.addingTimeInterval(3600))
        var projection = try XCTUnwrap(fixture.raw["projection"] as? [String: Any])
        projection["resetEvents"] = [[
            "version": 1, "id": "synthetic-public-reset", "provider": "openai", "rowId": "codex",
            "status": "announced", "planIds": ["pro"], "publishedAt": start, "expiresAt": end,
            "schedule": ["precision": "window", "from": start, "through": end],
            "source": ["kind": "publication", "publicationId": "synthetic"]
        ]]
        fixture.raw["projection"] = projection
        try await fixture.publish()
        let view = try fixture.host.prepareSliver(size: size, backingScale: 2)
        XCTAssertEqual(view.teStrip?.marks, [])
        XCTAssertTrue(view.noticeMarks.isEmpty)
        let bitmap = try stripBitmap(view)
        var colourful = 0.0
        for x in 0..<bitmap.pixelsWide {
            for y in 0..<bitmap.pixelsHigh {
                guard let c = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB), c.alphaComponent > 0.5 else { continue }
                let parts = [c.redComponent, c.greenComponent, c.blueComponent].map(Double.init)
                colourful = max(colourful, parts.max()! - parts.min()!)
            }
        }
        XCTAssertLessThan(colourful, 0.05, "no amber, red, blue or green on the strip")
        let root = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.temporaryDirectory
        let out = root.appendingPathComponent("dock-instrument-checks/dock-visual/g3-51", isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent("after-strip-state3.png"))
    }

    /// G3-51: the artwork strip (archived and injected appearances; the app's TE strip has no glow since #2859) paints
    /// each alarming member's pitch as the prototype does (face.css .sl-segment): a gradient along the strip over the
    /// whole pitch, clear at both ends and full ink from 40 % to 60 %, at opacity .4. Checked pixel by pixel against
    /// the same strip without alerts.
    func testG351AlertPitchGlowsLikeThePrototype() throws {
        let size = CGSize(width: 4, height: 200)
        func strip(alerts: Bool) throws -> DockSliverView {
            let view = DockSliverView(frame: .zero)
            try view.apply(image: nil, logicalSize: size, scale: 2, accessibilityLabel: "strip", quotaReadings: [
                .init(subscriptionID: "warning", remainingPercent: 50, quotaRole: alerts ? .warning : nil,
                      ink: DockInk(234.0 / 255, 193.0 / 255, 123.0 / 255), from: 0.1, through: 0.4),
                .init(subscriptionID: "critical", remainingPercent: 0, quotaRole: alerts ? .critical : nil,
                      ink: DockInk(239.0 / 255, 68.0 / 255, 68.0 / 255), from: 0.6, through: 0.9),
            ])
            return view
        }
        let view = try strip(alerts: true)
        let segments = view.quotaSegmentColorRolesForChecks
        let critical = try XCTUnwrap(segments.first { $0.quotaRole == .critical })
        let warning = try XCTUnwrap(segments.first { $0.quotaRole == .warning })
        XCTAssertEqual(critical.opacity, 0.4); XCTAssertEqual(warning.opacity, 0.4)
        let alerted = try stripBitmap(view), neutral = try stripBitmap(try strip(alerts: false))
        XCTAssertEqual(alerted.pixelsWide, neutral.pixelsWide); XCTAssertEqual(alerted.pixelsHigh, neutral.pixelsHigh)

        let length = Double(alerted.pixelsHigh)
        func colour(_ bitmap: NSBitmapImageRep, along: Int) throws -> [Double] {
            let c = try XCTUnwrap(bitmap.colorAt(x: bitmap.pixelsWide / 2, y: along)?.usingColorSpace(.sRGB))
            return [c.redComponent, c.greenComponent, c.blueComponent].map(Double.init)
        }
        // Colour management between the drawing and the bitmap makes absolute values drift a few levels, so the
        // check is the gradient's shape (each sample's change over the plateau's change equals the prototype
        // weight) and its strength (the plateau moves the strip about .4 of the way to the ink).
        for (segment, ink) in [(critical, [239.0, 68, 68]), (warning, [234.0, 193, 123])] {
            let span = segment.span, width = span.upperBound - span.lowerBound
            var samples = [(k: Double, delta: Double, reach: Double)]()
            for step in 1..<40 {
                let t = Double(step) / 40, position = span.lowerBound + t * width
                guard position > segment.from + 1 / length, position < segment.through - 1 / length else { continue }
                let along = Int(position * length)
                let k = ((Double(along) + 0.5) / length - span.lowerBound) / width
                let base = try colour(neutral, along: along), got = try colour(alerted, along: along)
                samples.append((k, (0..<3).map { got[$0] - base[$0] }.map(abs).reduce(0, +),
                                (0..<3).map { ink[$0] / 255 - base[$0] }.map(abs).reduce(0, +)))
            }
            let label = segment.quotaRole.map { "\($0)" } ?? ""
            let plateau = samples.filter { (0.42...0.58).contains($0.k) }
            XCTAssertFalse(plateau.isEmpty, label)
            let peak = plateau.map(\.delta).reduce(0, +) / Double(max(1, plateau.count))
            let strength = peak / (plateau.map(\.reach).reduce(0, +) / Double(max(1, plateau.count)))
            XCTAssertGreaterThan(strength, 0.33, "\(label): the plateau is the prototype's .4 glow, not the old .18 tint")
            XCTAssertLessThan(strength, 0.5, label)
            for sample in samples {
                let weight = sample.k < 0.4 ? sample.k / 0.4 : (sample.k <= 0.6 ? 1 : (1 - sample.k) / 0.4)
                XCTAssertEqual(sample.delta / peak, weight, accuracy: 0.08, "\(label) k=\(sample.k)")
            }
        }
    }

    /// G3-58 (batch 2): a collapsed strip whose only low member is at 0 % says so on its own. Since #2859 that is the
    /// grey used-up mark in the dark slot, not a red glow.
    func testG358CollapsedZeroPercentMarkIsVisible() async throws {
        let fixture = try DockStripFixture(shortRemaining: [0, 90, 90], weekly: [90, 90, 90])
        tearDownOnMain { await fixture.close() }
        try await fixture.open(autoHide: true)
        XCTAssertEqual(fixture.host.edgePresentation?.state, .sliver)
        let size = try XCTUnwrap(fixture.host.edgePresentation?.placement).sliverFrame.size
        let view = try fixture.host.prepareSliver(size: size, backingScale: 2)
        let strip = try XCTUnwrap(view.teStrip)
        XCTAssertEqual(strip.marks.map(\.kind), [.usedUp])
        let mark = strip.rect(of: try XCTUnwrap(strip.marks.first), in: view.bounds)
        func centre() throws -> [Double] {
            let bitmap = try stripBitmap(view), factor = Double(bitmap.pixelsWide) / Double(view.bounds.width)
            let c = try XCTUnwrap(bitmap.colorAt(x: Int(Double(mark.midX) * factor), y: Int(Double(mark.midY) * factor))?.usingColorSpace(.sRGB))
            return [c.redComponent, c.greenComponent, c.blueComponent].map(Double.init)
        }
        let marked = try centre()
        _ = try await fixture.app.settingsHost.application.editor.commit(SettingsB20Edit.sliverAlert(false))
        _ = try fixture.host.prepareSliver(size: size, backingScale: 2)
        let empty = try centre()
        XCTAssertGreaterThan(marked[0] - empty[0], 0.15, "the mark stands out of the empty slot: \(marked) vs \(empty)")
        XCTAssertEqual(marked[0], marked[1], accuracy: 0.05, "and is grey: \(marked)")
    }
}
