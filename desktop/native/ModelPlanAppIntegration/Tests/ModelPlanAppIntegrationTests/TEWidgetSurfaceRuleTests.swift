// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanEngineStore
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
        for (locale, drawn, spoken, unknown) in [("en", "5.9d", "Used up · in 5.9d", "Used up"),
                                                 ("zh-Hans", "5.9天", "额度用完 · 5.9天后", "额度用完")] {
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

    /// A tile in paid use writes the engine's time under its number, never in its place.
    func testATileInPaidUseTakesTheReturnTimeFromItsDetail() throws {
        let member = WP15Rows.Member.tight.ref
        let times = TEWidgetReturnTimeFeed.returnTimes(try enginePaidUse(member, zh: "5.9天", en: "5.9d"))
        XCTAssertEqual(times[member]?.overage, true)
        XCTAssertEqual(times[member]?.spoken(chinese: true), "5.9天后")
        XCTAssertEqual(times[member]?.spoken(chinese: false), "in 5.9d")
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
