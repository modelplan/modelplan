// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

/// #3272: which lines a tile has in each state and where they stand, at small, medium and large. The expected values are
/// written out here and not taken from `TEWidgetTileLayout`, so a second place that decides by size fails.
final class TEWidgetTileLayoutTests: XCTestCase {
    /// Every state at small, medium and large, from the mark down. `!` stands for the badge of a run-out or a failed read.
    /// Counted as used, paid use, the amounts and the twins of large follow the design ruling on #3331, a kept reading that
    /// counts what is used and the word under a dash or the dots its second look.
    static let lines: [(state: WireSurfaceTile, twin: Bool, counted: Bool, small: String, medium: String, large: String)] = [
        (.normal, false, false, "mark label number ! bar", "mark label number ! bar", "mark label reset number ! bar"),
        (.normal, true, false, "mark plan number ! bar", "mark plan label number ! bar", "mark plan label number ! bar"),
        (.normal, false, true, "mark label counted number ! bar", "mark label counted number ! bar", "mark label counted number ! bar"),
        (.normal, true, true, "mark plan counted number ! bar", "mark plan counted number ! bar", "mark plan counted number ! bar"),
        (.usedUp, false, false, "mark label number bar", "mark label number bar", "mark label number bar"),
        (.usedUp, true, false, "mark plan number bar", "mark plan label number bar", "mark plan label number bar"),
        (.paidUse, false, false, "mark label number under", "mark label number under", "mark label number under"),
        (.paidUse, true, false, "mark plan number under", "mark plan label number under", "mark plan label number under"),
        (.amount, false, false, "mark number under", "mark number under", "mark number under"),
        (.amount, true, false, "mark plan number under", "mark plan number under", "mark plan number under"),
        (.kept, false, false, "mark label number ! bar", "mark label number ! bar", "mark label number ! bar"),
        (.kept, true, false, "mark plan number ! bar", "mark plan label number ! bar", "mark plan label number ! bar"),
        (.kept, false, true, "mark label counted number ! bar", "mark label counted number ! bar", "mark label counted number ! bar"),
        (.kept, true, true, "mark plan counted number ! bar", "mark plan counted number ! bar", "mark plan counted number ! bar"),
        (.unreadable, false, false, "mark number ! under", "mark number ! under", "mark number ! under"),
        (.nothing, false, false, "mark number under", "mark number under", "mark number under"),
        (.reading, false, false, "mark dots under", "mark dots under", "mark dots under"),
        (.rest, false, false, "count", "count", "count"),
        (.add, false, false, "sign foot", "sign foot", "sign foot"),
    ]
    private typealias Part = TEWidgetTileLayout.Part
    private typealias Layout = TEWidgetTileLayout

    static func parts(_ list: String) -> [String] { list.split(separator: " ").map { $0 == "!" ? "badge" : String($0) } }

    /// A row with everything a tile can have, so that the state and the size alone decide what is left out.
    static func row(_ state: WireSurfaceTile, twin: Bool, counted: Bool = false, mark: WireSurfaceMark = .inverted, unit: String = "%",
                    bar: Bool = true) throws -> WireSurfaceRow {
        func text(_ en: String, _ zh: String) throws -> RowsText { try RowsText(en: en, zh: zh) }
        return try WireSurfaceRow(kind: .subscription, memberId: "a", rowId: "a", markDimmed: false, name: text("A", "A"),
            plan: twin ? text("Max", "Max") : text("", ""), label: text("wk", "周"), labelLong: text("wk", "周"),
            counted: counted ? text("used", "已用") : nil, value: text("34", "34"), unit: text(unit, unit), detail: text("Overage", "超额"), mark: mark, emphasis: .value, bar: bar ? WireSurfaceBar(lit: 5, needle: 0.5) : nil,
            tile: state, reset: text("in 4d", "4天后"), needsUser: nil, spokenPlain: nil, peak: false, spoken: text("A", "A"))
    }

    func testEveryStateHasItsListOfLinesAtTheThreeSizes() throws {
        for entry in Self.lines {
            let row = try Self.row(entry.state, twin: entry.twin, counted: entry.counted)
            for (size, list) in [(Layout.Size.small, entry.small), (.medium, entry.medium), (.large, entry.large)] {
                XCTAssertEqual(Layout.parts(row, size: size).map(\.rawValue), Self.parts(list), "\(entry.state) twin \(entry.twin) counted \(entry.counted) \(size)")
            }
        }
        let all: [WireSurfaceTile] = [.normal, .usedUp, .paidUse, .amount, .kept, .unreadable, .nothing, .reading, .rest, .add]
        for state in all { XCTAssertTrue(Self.lines.contains { $0.state == state }, "\(state) has its lists") }
    }

    /// A line goes only where the engine sent nothing for it, or where the percentages are hidden. No text's length counts.
    func testALineIsLeftOutOnlyWithItsFact() throws {
        for size in Layout.Size.allCases {
            let calm = try Self.row(.normal, twin: false, mark: .none)
            XCTAssertFalse(Layout.parts(calm, size: size).contains(.badge))
            XCTAssertFalse(Layout.parts(try Self.row(.normal, twin: false), size: size, showsNumbers: false).contains(.number))
            // Without the figure nothing says what it counts: the lines are those of a tile that counts what is left.
            for state in [WireSurfaceTile.normal, .kept] {
                for twin in [true, false] {
                    XCTAssertEqual(Layout.parts(try Self.row(state, twin: twin, counted: true), size: size, showsNumbers: false),
                                   Layout.parts(try Self.row(state, twin: twin), size: size, showsNumbers: false), "\(state) \(size)")
                }
            }
            for state in [WireSurfaceTile.unreadable, .nothing] {
                XCTAssertTrue(Layout.parts(try Self.row(state, twin: false), size: size, showsNumbers: false).contains(.number),
                              "a dash is no number")
            }
            let offline = try XCTUnwrap(WireOfflineSurfaces.loading.widget.rows.first)
            XCTAssertEqual(Layout.parts(offline, size: size), [.dots, .under], "no subscription, so no mark")
        }
    }

    /// #3744: a kept wallet has no bar, and the engine's word stands under its amount.
    func testAKeptWalletHasTheWordUnderItsAmount() throws {
        for size in Layout.Size.allCases {
            for (twin, words) in [(false, "label"), (true, size == .small ? "plan" : "plan label")] {
                for (mark, sign) in [(WireSurfaceMark.none, ""), (.question, "!")] {
                    let row = try Self.row(.kept, twin: twin, mark: mark, unit: "", bar: false)
                    XCTAssertEqual(Layout.parts(row, size: size).map(\.rawValue), Self.parts("mark \(words) number \(sign) under"),
                                   "twin \(twin) \(mark) \(size)")
                    XCTAssertEqual(Layout.parts(row, size: size, showsNumbers: false).map(\.rawValue),
                                   Self.parts("mark \(words) \(sign) under"), "hidden, twin \(twin) \(mark) \(size)")
                }
            }
        }
    }

    private func text(_ x: CGFloat, _ baseline: CGFloat, _ width: CGFloat, _ sizes: [CGFloat]) -> Layout.Text {
        .init(x: x, baseline: baseline, width: width, sizes: sizes)
    }

    /// The table of measures. Medium is the tile as drawn since #3138; small and large are it times 48/56 and 64/56, rounded.
    func testTheMeasuresOfTheThreeSizes() {
        let s = Layout.small, m = Layout.medium, l = Layout.large
        func same<T: Equatable>(_ name: String, _ of: (Layout) -> T, _ small: T, _ medium: T, _ large: T, line: UInt = #line) {
            XCTAssertEqual(of(s), small, "\(name) small", line: line)
            XCTAssertEqual(of(m), medium, "\(name) medium", line: line)
            XCTAssertEqual(of(l), large, "\(name) large", line: line)
        }
        same("mark", \.markCenter, CGPoint(x: 13, y: 12), CGPoint(x: 15, y: 14), CGPoint(x: 17, y: 16))
        same("mark side", \.markSide, 15, 18, 21)
        same("caption", \.caption, text(23, 15, 23, [9, 8]), text(27, 18, 27, [10, 9, 8]), text(31, 21, 31, [11, 10, 9]))
        same("upper caption", \.upperCaption, text(23, 10, 23, [8]), text(27, 12, 27, [9, 8]), text(31, 14, 31, [10, 9]))
        same("lower caption", \.lowerCaption, text(23, 19, 23, [8]), text(27, 22, 27, [9, 8]), text(31, 25, 31, [10, 9]))
        same("number", \.number, text(5, 35, 41, [16, 15, 13, 11]), text(6, 41, 48, [19, 17, 15, 13]), text(7, 47, 55, [22, 19, 17, 15]))
        // The three measures of the design ruling on #3331.
        same("number over a line", \.numberOverLine,
             text(5, 34, 41, [16, 15, 13, 11]), text(6, 40, 48, [19, 17, 15, 13]), text(7, 46, 55, [22, 19, 17, 15]))
        same("under", \.under, text(5, 43, 41, [8]), text(6, 50, 48, [9, 8]), text(7, 57, 55, [10, 9]))
        same("amount", \.amount, text(5, 34, 40, [13, 12, 11, 10, 9]), text(6, 40, 46, [15, 14, 13, 12, 11]), text(7, 46, 52, [17, 16, 15, 14, 13]))
        // The second design look on #3331: the foot is for the tiles without a mark.
        same("foot", \.foot, text(2, 44, 44, [9, 8]), text(2, 51, 52, [10, 9]), text(2, 58, 60, [11, 10]))
        same("plus or dash", \.sign, text(0, 28, 48, [16]), text(0, 33, 56, [19]), text(0, 38, 64, [22]))
        // The named exceptions.
        same("+N", \.count, text(0, 30, 48, [16]), text(0, 34, 56, [16]), text(0, 38, 64, [16]))
        same("unit", \.unitSize, 9, 11, 12)
        same("badge", \.badge, CGSize(width: 8, height: 10), CGSize(width: 10, height: 12), CGSize(width: 10, height: 14))
        same("bar", \.bar, CGRect(x: 5, y: 39, width: 35, height: 3), CGRect(x: 6, y: 45.5, width: 44, height: 3),
             CGRect(x: 7, y: 52, width: 47, height: 3))
        same("the upper of two captions beside a lamp", \.upperBesideLamp, 18, 21, 24)
        same("lamp", \.lampRect, CGRect(x: 41.5, y: 3.5, width: 3, height: 3), CGRect(x: 48.5, y: 4.5, width: 3, height: 3),
             CGRect(x: 55.5, y: 5.5, width: 3, height: 3))
        same("readout", \.readoutRect, CGRect(x: 5, y: 19, width: 41, height: 16), CGRect(x: 6, y: 22, width: 48, height: 19),
             CGRect(x: 7, y: 25, width: 55, height: 22))
    }

    /// Nothing under 8 points, every measure inside the tile, and the cells of the bar sharp where they are not medium's.
    func testNoTextIsUnderEightPointsAndNothingLeavesTheTile() {
        for size in Layout.Size.allCases {
            let at = Layout(size), side = CGFloat(size.rawValue), tile = CGRect(x: 0, y: 0, width: side, height: side)
            let texts = [at.caption, at.upperCaption, at.lowerCaption, at.number, at.numberOverLine, at.amount,
                         at.under, at.foot, at.count, at.sign]
            for text in texts {
                XCTAssertGreaterThanOrEqual(try XCTUnwrap(text.sizes.min()), 8, "\(size) \(text)")
                XCTAssertEqual(text.sizes, text.sizes.sorted(by: >), "\(size): the largest first")
                XCTAssertTrue(tile.contains(CGRect(x: text.x, y: text.baseline - text.sizes[0] * 0.75, width: text.width, height: text.sizes[0] * 0.75)),
                              "\(size) \(text)")
            }
            XCTAssertGreaterThanOrEqual(at.unitSize, 8)
            XCTAssertGreaterThanOrEqual(at.badgeSize, 8)
            for rect in [at.bar, at.lampRect, at.readoutRect] + at.dots { XCTAssertTrue(tile.contains(rect), "\(size) \(rect)") }
            // A running lamp: the upper of two captions ends before it, and the only one stands under it.
            XCTAssertLessThanOrEqual(at.upperCaption.x + at.upperBesideLamp, at.lampRect.minX, "\(size)")
            XCTAssertGreaterThanOrEqual(at.caption.baseline - at.caption.sizes[0] * 0.75, at.lampRect.maxY, "\(size)")
            let pitch = (at.bar.width + at.barGap) / 12
            XCTAssertEqual(pitch, size == .small ? 3 : size == .medium ? 3.75 : 4)
            if size != .medium { XCTAssertEqual(pitch, pitch.rounded()); XCTAssertEqual(at.barGap, 1) }
        }
    }
}
