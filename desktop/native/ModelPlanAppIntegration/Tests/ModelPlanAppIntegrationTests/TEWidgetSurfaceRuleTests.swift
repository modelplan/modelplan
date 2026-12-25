// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanWire
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// #2850: the widget's surface rules. Every return time is the engine's (`surfaces/query`, #2644); Swift formats none.
@MainActor final class TEWidgetSurfaceRuleTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_800_000_000)

    /// The strings of a surface's subscriptions, as the widget paints them.
    private func words(_ surface: WireSurface, side: CGFloat, chinese: Bool, tape: Date? = nil) throws -> [[String]] {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        try view.applyTEWidget(TEWidgetTileFace(surface, chinese: chinese, zaiMarkEnabled: true).tiles, rows: [],
                               layout: TEWidgetLayout(side: side, count: surface.rows.count), dark: true, locale: chinese ? "zh-Hans" : "en",
                               topMark: nil, now: base, deckOpen: false, tapeTime: tape, font: StaticDockPreviewHost.teWidgetFont)
        return try surface.rows.map { try XCTUnwrap(view.teTileWordsForChecks($0.memberId), $0.memberId) }
    }

    /// A used-up tile writes the engine's rounded time, and "—" where the engine knows none: never a percentage, also
    /// under a time strip.
    func testAUsedUpTileWritesTheEngineReturnTimeAndNeverAPercentage() throws {
        for (scene, english, chinese) in [("used_up", ["5.9d", "26h", "5m"], ["5.9天", "26时", "5分"]),
                                          ("all_used_up_unknown", ["—", "—"], ["—", "—"])] {
            let surface = try teWidgetScene(scene)
            for side in [CGFloat(48), 56, 64] {
                for tape in [nil, base.addingTimeInterval(3600)] {
                    for (zh, expected) in [(false, english), (true, chinese)] {
                        let painted = try words(surface, side: side, chinese: zh, tape: tape)
                        for (tile, time) in zip(painted, expected) {
                            XCTAssertTrue(tile.contains(time), "\(scene) \(side): \(tile)")
                            XCTAssertTrue(tile.contains(zh ? "恢复" : "back"), "\(scene) \(side): \(tile)")
                            XCTAssertFalse(tile.contains { $0.contains("%") }, "\(scene) \(side): \(tile)")
                        }
                    }
                }
            }
        }
    }

    /// `tile-overage`: a tile in paid use writes the return time as its number, "back" beside the mark and the word for paid
    /// use under the number, at every size, and never a percentage (design ruling on #3331).
    func testThePaidUseReturnLineStandsUnderTheNumberAtEverySize() throws {
        for (scene, chinese, english) in [("paid_use", "5.9天", "5.9d"), ("overage", "2时", "2h")] {
            let surface = try teWidgetScene(scene)
            let row = try XCTUnwrap(surface.rows.firstIndex { $0.tile == .paidUse })
            for side in [CGFloat(48), 56, 64] {
                let zh = try words(surface, side: side, chinese: true)[row], en = try words(surface, side: side, chinese: false)[row]
                XCTAssertEqual(zh, ["恢复", chinese, "超额"], "\(scene) \(side)")
                XCTAssertEqual(en, ["back", english, "Overage"], "\(scene) \(side)")
            }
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
                    for (index, tile) in layout.tiles.enumerated() {
                        XCTAssertEqual(tile.size, CGSize(width: side, height: side))
                        for other in layout.tiles.dropFirst(index + 1) { XCTAssertFalse(tile.intersects(other)) }
                    }
                }
            }
        }
    }
}
