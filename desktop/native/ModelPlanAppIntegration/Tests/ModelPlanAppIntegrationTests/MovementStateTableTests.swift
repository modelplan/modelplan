// SPDX-License-Identifier: MIT
// #3020: the movements that need no window (the Glance, the auto-hide strip and the card's safe triangle), against
// desktop/tests/shared/states/movements.json. Durations are read from the table. A movement main does not meet is an
// expected failure that names its repair.
import AppKit
import QuartzCore
import XCTest
import ModelPlanDock
@testable import ModelPlanAppIntegration

/// One row of the section "movements".
struct MovementRow: Decodable {
    let id: String
    let ms: Int?
    let reduceMs: Int?
    let repair: String?
    private enum CodingKeys: String, CodingKey { case id, ms, repair, reduceMs = "reduce_motion_ms" }

    var seconds: Double { Double(ms ?? -1) / 1000 }
    var reducedSeconds: Double { Double(reduceMs ?? -1) / 1000 }

    static func named(_ id: String) throws -> MovementRow {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/states/movements.json").standardizedFileURL
        let rows = try JSONDecoder().decode([MovementRow].self, from: Data(contentsOf: url))
        return try XCTUnwrap(rows.first { $0.id == id }, id)
    }
}

@MainActor final class MovementStateTableTests: XCTestCase {
    private func glance(_ id: String, opening: Bool) throws {
        let row = try MovementRow.named(id)
        let from: CGFloat = opening ? 0 : 1
        XCTAssertEqual(TEGlanceMotion.duration(opening: opening, from: from, reduceMotion: true), row.reducedSeconds,
                       accuracy: 1e-9, "\(id): Reduce Motion")
        XCTAssertEqual(TEGlanceMotion.frame(progress: 0.5, reduceMotion: true), .init(scale: 1, opacity: 0.5),
                       "\(id): Reduce Motion only fades")
        XCTExpectFailure("\(id): \(row.repair ?? "")") {
            XCTAssertEqual(TEGlanceMotion.duration(opening: opening, from: from, reduceMotion: false), row.seconds,
                           accuracy: 1e-9, id)
        }
    }

    func testGlanceOpens() throws { try glance("glance-open", opening: true) }
    func testGlanceCloses() throws { try glance("glance-close", opening: false) }

    private func strip(_ id: String, revealing: Bool) throws {
        let row = try MovementRow.named(id)
        for edge in [DockEdge.left, .right] {
            let moving = DockRevealMotion.animations(revealing: revealing, edge: edge, flipped: true, reduceMotion: false)
            XCTAssertEqual(moving["dock.reveal.opacity"]?.duration ?? 0, row.seconds, accuracy: 1e-9, id)
            XCTAssertEqual(moving["dock.reveal.slide"]?.duration ?? 0, row.seconds, accuracy: 1e-9, id)
            let still = DockRevealMotion.animations(revealing: revealing, edge: edge, flipped: true, reduceMotion: true)
            XCTAssertNil(still["dock.reveal.slide"], "\(id): Reduce Motion does not slide")
            XCTAssertEqual(still["dock.reveal.opacity"]?.duration ?? 0, row.reducedSeconds, accuracy: 1e-9, id)
        }
    }

    /// The pointer on its way to the card across another cell, on what the host drives: the safe area asks for the
    /// longer wait, and the card interaction keeps the shown card for it.
    func testCardTowardsKeepsTheCard() throws {
        var area = DockHoverSafeArea()
        area.sample(CGPoint(x: 1405, y: 598)); area.sample(CGPoint(x: 1395, y: 585))
        XCTAssertTrue(area.protects(card: CGRect(x: 1100, y: 456, width: 282, height: 200)), "heading for the card")

        var cards = DockCardInteraction()
        func step(_ hovered: String, wait: TimeInterval, at time: TimeInterval) throws -> String? {
            try cards.step(catalogue: ["a", "b"], hoveredID: hovered, insideShared: true, parentOwnsHide: true,
                           parentExpanded: true, menuActuallyOpen: false, hoverDelay: wait, at: time)
            return cards.visibility.subscriptionID
        }
        _ = try step("a", wait: DockWidgetSpec.hoverOpen, at: 1)
        XCTAssertEqual(try step("a", wait: DockWidgetSpec.hoverOpen, at: 1.31), "a")
        XCTAssertEqual(try step("b", wait: DockWidgetSpec.triangleMax, at: 2), "a")
        XCTAssertEqual(try step("b", wait: DockWidgetSpec.triangleMax, at: 2.21), "a", "the same card stays")
        XCTAssertEqual(try step("b", wait: DockWidgetSpec.triangleMax, at: 2.23), "b", "at most 220 ms")
    }

    func testStripReveals() throws { try strip("widget-strip-reveal", revealing: true) }
    func testStripCollapses() throws { try strip("widget-strip-collapse", revealing: false) }
}
