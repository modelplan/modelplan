// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// #2850: the widget's surface rules. Return times come from the engine (`surfaces/query`, #2644); Swift formats none.
@MainActor final class TEWidgetSurfaceRuleTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))

    private func scene(_ name: String) throws -> WireSurfaces {
        struct Scenes: Decodable { struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }; let scenes: [Scene] }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/surfaces/scenes.json").standardizedFileURL
        let scenes = try JSONDecoder().decode(Scenes.self, from: Data(contentsOf: url)).scenes
        return try XCTUnwrap(scenes.first { $0.name == name }, name).surfaces
    }

    /// The engine's own scenes: every used-up tile gives its rounded-up time, and no other tile gives one.
    func testEveryUsedUpTileOfTheEngineSceneGivesItsReturnTime() throws {
        let times = TEWidgetReturnTimeFeed.returnTimes(try scene("used_up"))
        XCTAssertEqual(times.count, 3)
        XCTAssertEqual(times["0000000000000002"], TEWidgetReturnTime(valueZH: "5.9", unitZH: "天", valueEN: "5.9", unitEN: "d"))
        XCTAssertEqual(times["0000000000000001"]?.spoken(chinese: true), "26时后")
        XCTAssertEqual(times["0000000000000003"]?.spoken(chinese: false), "in 5m")
        for other in ["normal", "unreadable", "waiting", "loading", "empty", "old", "eight", "nine"] {
            XCTAssertTrue(TEWidgetReturnTimeFeed.returnTimes(try scene(other)).isEmpty, other)
        }
    }

    /// 140 hours from now is 5.9 days: the tile writes the engine's value and, without one, formats none itself.
    func testAUsedUpTileWritesTheEngineReturnTimeAndNoneOfItsOwn() throws {
        let window = DockQuotaWindowInput(id: "week", period: .week, label: "Week",
            remainingPercent: 0, resetsAt: base.addingTimeInterval(140 * 3600), durationSeconds: 604_800)
        var input = DockInstrumentInput(id: "codex", name: "Codex", windows: [window])
        input.dataState = .fresh
        let reading = try DockInstrumentProjection.evaluate(input, now: base)
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.presentationBackingScale = 1
        let engine = TEWidgetReturnTime(valueZH: "5.9", unitZH: "天", valueEN: "5.9", unitEN: "d")
        func help() throws -> String {
            let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let node = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.subscription.codex" })
            return try XCTUnwrap(node.accessibilityHelp())
        }
        for (locale, drawn, spoken, unknown) in [("en", "5.9d", "Used up · back in 5.9d", "Used up"),
                                                 ("zh-Hans", "5.9天", "额度用完 · 5.9天后恢复", "额度用完")] {
            func apply(_ returnTimes: [String: TEWidgetReturnTime]) throws {
                try view.applyTEWidget([reading], layout: .init(side: 56, count: 1), dark: true, locale: locale, marks: [:],
                    topMark: nil, peakIDs: [], failedIDs: [], consentIDs: [], now: base, deckOpen: false,
                    returnTimes: returnTimes)
            }
            try apply(["codex": engine])
            XCTAssertEqual(view.teReturnTextForChecks("codex"), drawn)
            let withTime = try help()
            XCTAssertTrue(withTime.hasSuffix(spoken), withTime)
            try apply([:])
            XCTAssertNil(view.teReturnTextForChecks("codex"))
            let without = try help()
            XCTAssertTrue(without.hasSuffix(unknown), without)
        }
    }

    /// A week at `remaining` percent that resets `hours` from now; nil is an unknown reset.
    private func weekly(_ id: String, remaining: Double, hours: Double?) -> DockInstrumentInput {
        let window = DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: remaining,
            resetsAt: hours.map { base.addingTimeInterval($0 * 3600) }, durationSeconds: 604_800)
        var input = DockInstrumentInput(id: id, name: id, windows: [window])
        input.dataState = .fresh
        return input
    }

    /// Before the engine's first reply and after a failed query the table is empty: a used-up tile then writes "—" as
    /// its number, never a percentage, also under a time strip.
    func testWithAnEmptyReturnTimeTableNoUsedUpTileDrawsAPercentage() throws {
        var showsUsed = weekly("shows-used", remaining: 0, hours: 140)
        showsUsed.showUsedPercent = true
        let inputs = [weekly("used", remaining: 0, hours: 140), weekly("unknown", remaining: 0, hours: nil), showsUsed,
                      weekly("open", remaining: 58, hours: 100)]
        let readings = try inputs.map { try DockInstrumentProjection.evaluate($0, now: base) }
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.presentationBackingScale = 1
        for side in [CGFloat(48), 56, 64] {
            for locale in ["en", "zh-Hans"] {
                for tape in [nil, base.addingTimeInterval(3600)] {
                    try view.applyTEWidget(readings, layout: .init(side: side, count: readings.count), dark: true,
                        locale: locale, marks: [:], topMark: nil, peakIDs: [], failedIDs: [], consentIDs: [], now: base,
                        deckOpen: false, tapeTime: tape, returnTimes: [:])
                    for id in ["used", "unknown", "shows-used"] {
                        XCTAssertEqual(view.teNumberTextForChecks(id), "—", "\(id) \(side) \(locale)")
                    }
                    XCTAssertEqual(view.teNumberTextForChecks("open"), "58%")
                }
            }
        }
    }

    /// The line drawn under a tile in paid use says the state table's "N后恢复" and is never cut on the small tile, for
    /// hours, days and a monthly plan.
    func testThePaidUseReturnLineFitsTheSmallTile() throws {
        XCTAssertTrue(StaticDockPreviewHost.hasTEFont, "The line is measured in the widget's own face")
        var input = weekly("codex", remaining: 0, hours: 140)
        input.fullWindowIDs = ["week"]
        let reading = try DockInstrumentProjection.evaluate(input, now: base)
        XCTAssertTrue(reading.atOverageLimit)
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.presentationBackingScale = 1
        for (time, drawn) in [("26时", "26时后恢复"), ("5.9天", "5.9天后恢复"), ("29.9天", "29.9天后恢复")] {
            let engine = TEWidgetReturnTime(valueZH: time, unitZH: "", valueEN: time, unitEN: "", overage: true)
            try view.applyTEWidget([reading], layout: .init(side: 48, count: 1), dark: true, locale: "zh-Hans", marks: [:],
                topMark: nil, peakIDs: [], failedIDs: [], consentIDs: [], now: base, deckOpen: false,
                font: StaticDockPreviewHost.teWidgetFont, returnTimes: ["codex": engine])
            let line = try XCTUnwrap(view.tePaidUseLineForChecks("codex"))
            XCTAssertEqual(line.text, drawn)
            XCTAssertEqual(line.width, 43.5)
            XCTAssertLessThanOrEqual(line.needed, line.width, drawn)
            let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let help = nodes.first { $0.accessibilityIdentifier() == "dock.subscription.codex" }?.accessibilityHelp()
            XCTAssertTrue(help?.hasSuffix("超额按量 · \(time)后恢复") == true, help ?? "no help")
        }
    }

    /// The feed asks for a used-up subscription only, and a privacy clear drops what it holds.
    func testTheFeedAsksOnlyWhileAQuotaIsUsedUpAndDropsTheTimesOnAPrivacyClear() async throws {
        let member = WP15Rows.Member.tight
        for (sessionRemaining, usedUp) in [(9.0, false), (0.0, true)] {
            let store = EngineStore()
            let rows = try WP15Rows.snapshot([member], base: base, sessionRemaining: sessionRemaining)
            let engine = WP15Engine(store: store, rows: rows, finished: try engineUsedUp(member.ref, hours: 140))
            var changes = 0
            let feed = TEWidgetReturnTimeFeed(store: store, client: engine) { changes += 1 }
            defer { feed.stop() }
            _ = try await engine.start()
            if usedUp {
                for _ in 0..<500 where feed.returnTimes[member.ref] == nil { try await Task.sleep(for: .milliseconds(10)) }
                XCTAssertEqual(feed.returnTimes[member.ref]?.value(chinese: false), "140")
                let asked = await engine.asked
                XCTAssertEqual(asked, [[member.ref]])
                feed.clearPrivateViews(.init(revision: 2, reason: .generationAdvanced, previous: nil, nextFloor: nil))
                XCTAssertTrue(feed.returnTimes.isEmpty)
                XCTAssertEqual(changes, 2)
            } else {
                try await Task.sleep(for: .milliseconds(100))
                let asked = await engine.asked
                XCTAssertEqual(asked, [])
                XCTAssertTrue(feed.returnTimes.isEmpty)
            }
        }
    }

    /// Another face asks the same query with other hidden rows and order (#2969): its reply is not this feed's answer.
    func testTheFeedTakesOnlyTheReplyToItsOwnQuery() async throws {
        let member = WP15Rows.Member.tight
        let store = EngineStore()
        let rows = try WP15Rows.snapshot([member], base: base, sessionRemaining: 0)
        let engine = WP15Engine(store: store, rows: rows, finished: try engineUsedUp(member.ref, hours: 140))
        let feed = TEWidgetReturnTimeFeed(store: store, client: engine) {}
        defer { feed.stop() }
        _ = try await engine.start()
        for _ in 0..<500 where feed.returnTimes[member.ref] == nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(feed.returnTimes[member.ref]?.value(chinese: false), "140")
        let context = engine.context
        let other = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: try engineUsedUp(member.ref, hours: 12)), delivery: context)
        await store.consume(.response(requestID: .string("another-face"), .surfaces(other)))
        XCTAssertEqual(feed.returnTimes[member.ref]?.value(chinese: false), "140")
    }

    /// A tile in paid use writes the engine's time under its number, never in its place.
    func testATileInPaidUseTakesTheReturnTimeFromItsDetail() throws {
        let member = WP15Rows.Member.tight.ref
        let times = TEWidgetReturnTimeFeed.returnTimes(try enginePaidUse(member, zh: "5.9天", en: "5.9d"))
        XCTAssertEqual(times[member]?.overage, true)
        XCTAssertEqual(times[member]?.spoken(chinese: true), "5.9天后")
        XCTAssertEqual(times[member]?.spoken(chinese: false), "in 5.9d")
    }

    /// #3170, #3158: the engine writes at most eight widget rows (seven and "+N" from the ninth on). Every used-up tile
    /// the widget shows still gets its own time: after a subscription is moved into view, after one is hidden, and under
    /// the time strip.
    func testEveryShownUsedUpTileGetsItsTimeWithNineUsedUpSubscriptions() async throws {
        let refs = (1...9).map { String(repeating: String($0), count: 16) }
        let hours = Dictionary(uniqueKeysWithValues: refs.enumerated().map { ($0.element, $0.offset + 1) })
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("widget-nine-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        let moved = [refs[8]] + refs.dropLast()
        _ = try await settings.update { $0.subscriptions = .init(order: moved) }
        let rows = try WP15Rows.snapshot([], base: base, sessionForecastKnown: false, sessionRemaining: 0, refs: refs)
        let wall = base
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { wall },
            makeClient: { _, store in
                WP15Engine(store: store, rows: rows, finished: nil,
                           answer: { try eightSlotWidget(refs, hours: hours, query: $0) })
            },
            activateSettings: {})
        addTeardownBlock { @MainActor in app.composition.dock.close(); await app.composition.stop() }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        func expect(_ shown: [String], _ times: @MainActor () -> [String: TEWidgetReturnTime], _ step: String) async throws {
            for _ in 0..<500 where !shown.allSatisfy({ times()[$0] != nil }) {
                try await Task.sleep(for: .milliseconds(10))
            }
            for ref in shown {
                XCTAssertEqual(times()[ref]?.value(chinese: false), hours[ref].map(String.init), "\(step): \(ref)")
            }
        }
        let live = { app.composition.dock.teReturnTimes() }
        // Nine tiles do not fit: seven of their own and "+2".
        try await expect(Array(moved.prefix(7)), live, "moved into view")

        // One hidden: eight are left, and each has a tile of its own.
        let coordinator = SettingsApplicationCoordinator(store: app.foundationStore, context: app.currentSettingsContext) {
            app.composition.applySettings($0)
        }
        await coordinator.reload()
        coordinator.editor.update(context: app.currentSettingsContext)
        _ = try await coordinator.editor.commit(.visible(refs[0], false))
        let visible = moved.filter { $0 != refs[0] }
        try await expect(visible, live, "one hidden")


        // The time strip asks its own question, on a feed no face redraws here: the eight tiles again, one hidden.
        let store = EngineStore()
        let engine = WP15Engine(store: store, rows: rows, answer: { try eightSlotWidget(refs, hours: hours, query: $0) })
        let feed = TEWidgetReturnTimeFeed(store: store, client: engine) {}
        defer { feed.stop() }
        _ = try await engine.start()
        let at = base.addingTimeInterval(1800)
        for _ in 0..<500 where feed.preview(at: at, members: visible)?.answered != true {
            try await Task.sleep(for: .milliseconds(10))
        }
        let previewed = try XCTUnwrap(feed.preview(at: at, members: visible))
        XCTAssertTrue(previewed.answered)
        for ref in visible {
            XCTAssertEqual(previewed.times[ref]?.value(chinese: false), hours[ref].map(String.init), "previewed: \(ref)")
        }
    }

    /// "One square screen per vendor": the widget draws one square tile per subscription, up to eight, at every size and
    /// in both directions; a ninth makes the last tile "+2".
    func testTheWidgetDrawsOneSquareScreenPerSubscription() {
        for side in [CGFloat(48), 56, 64] {
            for horizontal in [false, true] {
                for count in 1...9 {
                    let layout = TEWidgetLayout(side: side, count: count, horizontal: horizontal)
                    XCTAssertEqual(layout.tiles.count, min(count, 8))
                    XCTAssertEqual(layout.hidden, count > 8 ? count - 7 : 0)
                    for (index, tile) in layout.tiles.enumerated() {
                        XCTAssertEqual(tile.size, CGSize(width: side, height: side))
                        for other in layout.tiles.dropFirst(index + 1) { XCTAssertFalse(tile.intersects(other)) }
                    }
                }
            }
        }
    }
}

/// The engine's widget rows for a query over used-up subscriptions, as `surfaces.Build` arranges them: the hidden ones
/// left out, the others in the query's order and then their own, eight slots at most with "+N" in the last.
private func eightSlotWidget(_ refs: [String], hours: [String: Int], query: WireSurfacesQueryParams) throws -> WireSurfaces {
    let rank = { (ref: String) in query.order.firstIndex(of: ref) ?? query.order.count }
    let listed = refs.filter { !query.hidden.contains($0) }.enumerated()
        .sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
    let own = listed.count <= 8 ? listed.count : 7
    let tiles = try listed.prefix(own).map { ref in
        try XCTUnwrap(try engineUsedUp(ref, hours: hours[ref].map(Double.init)).widget.rows.first)
    }
    let empty = try RowsText(en: "", zh: "")
    let widget = try WireSurface(state: .ready, title: empty, range: empty, sentence: empty, note: empty,
                                 rows: tiles, restRows: [], days: [])
    return try WireSurfaces(glance: widget, widget: widget, at: query.at)
}
