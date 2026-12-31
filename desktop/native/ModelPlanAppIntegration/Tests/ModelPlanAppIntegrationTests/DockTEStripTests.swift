// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// #2859 design review: the collapsed TE strip's finish, slot, monochrome marks and spoken words.
@MainActor final class DockTEStripTests: XCTestCase {
    private let marks: [DockTEStrip.Mark] = [
        .init(subscriptionID: "a", name: "Codex", kind: .runsOut, cell: 0.2...0.4),
        .init(subscriptionID: "b", name: "Claude", kind: .usedUp, cell: 0.4...0.6),
        .init(subscriptionID: "c", name: "ZCode", kind: .unreadable, cell: 0.6...0.8),
    ]

    private func strip(dark: Bool, edge: DockEdge = .right, marked: Bool = false, unread: Int = 0) throws -> DockSliverView {
        let view = DockSliverView(frame: .zero)
        try view.apply(image: nil, logicalSize: edge.isHorizontal ? CGSize(width: 120, height: 6) : CGSize(width: 6, height: 120),
                       scale: 2, accessibilityLabel: "strip")
        view.teStrip = DockTEStrip(dark: dark, edge: edge, marks: marked ? marks : [], unread: unread)
        return view
    }

    /// The view's own drawing at four pixels a point: the sRGB context's own RGBA bytes. They are not read through
    /// `NSBitmapImageRep.colorAt`, which on hosted macOS took them for gamma 1.8 RGB and so lightened every value.
    static func pixel(_ view: NSView, _ x: CGFloat, _ y: CGFloat) throws -> [Int] {
        let width = Int(view.bounds.width * 4), height = Int(view.bounds.height * 4)
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: 4, y: -4)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        let start = Int(y * 4) * context.bytesPerRow + Int(x * 4) * 4
        return (0..<4).map { Int(bytes[start + $0]) }
    }

    private func pixel(_ view: NSView, _ x: CGFloat, _ y: CGFloat) throws -> [Int] {
        try Self.pixel(view, x, y)
    }

    private func assertColour(_ actual: [Int], _ expected: [Int], _ message: String, file: StaticString = #filePath, line: UInt = #line) {
        for (got, want) in zip(actual, expected) {
            XCTAssertLessThanOrEqual(abs(got - want), 4, "\(message): \(actual) is not \(expected)", file: file, line: line)
        }
    }

    func testSilverAndBlackAreAnEvenBodyWithAnInnerEdgeAndADarkSlot() throws {
        for (dark, body) in [(false, [213, 215, 217]), (true, [48, 49, 52])] {
            let view = try strip(dark: dark)
            assertColour(try pixel(view, 1.25, 10), body, "body, dark=\(dark)")
            assertColour(try pixel(view, 1.25, 110), body, "one even tone, dark=\(dark)")
            XCTAssertLessThan(try pixel(view, 3, 10)[0], 30, "the dark slot, dark=\(dark)")
            XCTAssertLessThan(try pixel(view, 5.75, 60)[0], body[0] - 10, "the inner edge line, dark=\(dark)")
            assertColour(try pixel(view, 3, 2), body, "the slot starts 4 pt down, dark=\(dark)")
        }
    }

    func testOnlyTheFreeSideHasRoundCorners() throws {
        let right = try strip(dark: false)
        XCTAssertLessThan(try pixel(right, 0.1, 0.1)[3], 40)
        XCTAssertLessThan(try pixel(right, 0.1, 119.9)[3], 40)
        XCTAssertGreaterThan(try pixel(right, 5.9, 0.1)[3], 220)
        XCTAssertGreaterThan(try pixel(right, 5.9, 119.9)[3], 220)
        let bottom = try strip(dark: false, edge: .bottom)
        XCTAssertLessThan(try pixel(bottom, 0.1, 0.1)[3], 40)
        XCTAssertLessThan(try pixel(bottom, 119.9, 0.1)[3], 40)
        XCTAssertGreaterThan(try pixel(bottom, 0.1, 5.9)[3], 220)
    }

    func testMarksAreMonochromeInTheSlot() throws {
        let view = try strip(dark: false, marked: true, unread: 2)
        let drawn = try XCTUnwrap(view.teStrip)
        let places = [CGRect(x: 2, y: 31.2, width: 2, height: 9.6), CGRect(x: 2, y: 55.2, width: 2, height: 9.6),
                      CGRect(x: 2, y: 83, width: 2, height: 2)]
        for (mark, expected) in zip(marks, places) {
            let place = drawn.rect(of: mark, in: view.bounds)
            XCTAssertEqual(place.minX, expected.minX, accuracy: 0.001); XCTAssertEqual(place.minY, expected.minY, accuracy: 0.001)
            XCTAssertEqual(place.width, expected.width, accuracy: 0.001); XCTAssertEqual(place.height, expected.height, accuracy: 0.001)
        }
        XCTAssertEqual(drawn.unreadRect(in: view.bounds), CGRect(x: 2, y: 6, width: 2, height: 3))
        assertColour(try pixel(view, 3, 36), [240, 240, 236], "runs out early: white")
        assertColour(try pixel(view, 3, 60), [90, 90, 87], "used up: #5a5a57")
        assertColour(try pixel(view, 3, 84), [149, 149, 146], "could not be read: #959592")
        assertColour(try pixel(view, 3, 7.5), [240, 240, 236], "unread: white at the top")
        XCTAssertLessThan(try pixel(view, 3, 20)[0], 30, "nothing else in the slot")
        // On a horizontal edge the same marks run along x.
        let bottom = try self.strip(dark: false, edge: .bottom, marked: true)
        assertColour(try pixel(bottom, 36, 3), [240, 240, 236], "horizontal")
    }

    func testUnreadMarkHasDarkSlotOnBothSides() throws {
        for dark in [false, true] {
            for edge in [DockEdge.left, .right, .top, .bottom] {
                let view = try strip(dark: dark, edge: edge, unread: 2)
                let face = try XCTUnwrap(view.teStrip)
                let expected = edge.isHorizontal ? CGRect(x: 6, y: 2, width: 3, height: 2)
                                                 : CGRect(x: 2, y: 6, width: 2, height: 3)
                XCTAssertEqual(face.unreadRect(in: view.bounds), expected)
                func sample(_ distance: CGFloat) throws -> [Int] {
                    try pixel(view, edge.isHorizontal ? distance : 3, edge.isHorizontal ? 3 : distance)
                }
                XCTAssertLessThan(try sample(5.5)[0], 30, "dark slot before the mark")
                assertColour(try sample(7.5), [240, 240, 236], "white unread mark")
                XCTAssertLessThan(try sample(9.5)[0], 30, "dark slot after the mark")
            }
        }
    }

    func testTuckedRefillLightsOnlyItsCellForOneSecondOnceInBothFinishes() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        for dark in [false, true] {
            let edge: DockEdge = dark ? .bottom : .right
            let strip = try strip(dark: dark, edge: edge)
            let widget = DockInstrumentView(frame: .zero)
            defer { widget.dispose(); strip.dispose() }
            var clock: TimeInterval = 10
            strip.stripClockForChecks = { clock }
            func deliver(_ seconds: TimeInterval, tucked: Bool = true, reset: Bool = false,
                         reduceMotion: Bool = false, playsRefills: Bool = false) throws {
                let rows = try ["a", "b"].map { id in
                    var input = DockInstrumentInput(id: id, name: id, windows: [
                        DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: 100,
                                             resetsAt: now.addingTimeInterval(86_400), durationSeconds: nil)
                    ])
                    input.dataState = .fresh
                    return try DockInstrumentProjection.evaluate(input, now: now)
                }
                let face = TEWidgetTileFace(try TEWidgetRowsForChecks.surface(rows), chinese: false, zaiMarkEnabled: false)
                let layout = TEWidgetLayout(side: 56, count: rows.count, horizontal: edge.isHorizontal)
                let fact = TEWidgetRefillFact(windowID: "week", at: now.addingTimeInterval(seconds), fromEmpty: reset)
                try widget.applyTEWidget(face.tiles, rows: rows, layout: layout, dark: dark, locale: "en",
                                         topMark: nil, now: now, deckOpen: false, reduceMotion: reduceMotion,
                                         refills: ["b": fact], playsRefills: playsRefills,
                                         refillStrip: tucked ? strip : nil)
                strip.teStrip = DockTEStrip(dark: dark, edge: edge, marks: widget.teStripMarks(), unread: 0,
                                            cells: widget.teStripCells())
            }
            func slot(_ id: String) throws -> [Int] {
                let cell = try XCTUnwrap(widget.teStripCells()[id])
                let center = CGFloat(cell.lowerBound + cell.upperBound) * 60
                return try edge.isHorizontal ? pixel(strip, center, 3) : pixel(strip, 3, center)
            }

            try deliver(0)
            XCTAssertLessThan(try slot("b")[0], 30, "first snapshot")
            try deliver(1)
            assertColour(try slot("b"), [240, 240, 236], "refill")
            XCTAssertLessThan(try slot("a")[0], 30, "neighbour")
            clock = 10.999
            try deliver(1)
            assertColour(try slot("b"), [240, 240, 236], "still lit")
            clock = 11
            XCTAssertLessThan(try slot("b")[0], 30, "one second, even after redelivery")
            try deliver(2, reset: true)
            assertColour(try slot("b"), [240, 240, 236], "reset at the same amount")
            strip.clearStripRefills()
            XCTAssertLessThan(try slot("b")[0], 30, "leaving the strip cancels the flash")
            try deliver(3, tucked: false)
            XCTAssertLessThan(try slot("b")[0], 30, "hidden")
            try deliver(3)
            XCTAssertLessThan(try slot("b")[0], 30, "no delayed flash on return")

            // Offer a reset that would fill all twelve segments if the bar replay were allowed.
            try deliver(4, reset: true, reduceMotion: true, playsRefills: true)
            assertColour(try slot("b"), [240, 240, 236], "Reduce Motion still lights the strip")
            XCTAssertLessThan(try slot("a")[0], 30, "Reduce Motion leaves the neighbour dark")
            XCTAssertNil(widget.teRefillIDForChecks)
            XCTAssertFalse(widget.teRefillTimerRunsForChecks)
            clock += 1
            XCTAssertLessThan(try slot("b")[0], 30, "Reduce Motion flash ends after one second")
        }
    }

    func testTheSpokenLabelUsesTheStateTableWords() {
        let table = DockTEStrip(dark: true, edge: .right, marks: Array(marks.prefix(2)), unread: 2)
        XCTAssertEqual(table.spokenLabel(chinese: true), "额度条（已收起）：2 条未读；Codex 会提前用完；Claude 已用完")
        XCTAssertEqual(table.spokenLabel(chinese: false), "Quota Bar (tucked away): 2 unread; Codex runs out early; Claude used up")
        let failed = DockTEStrip(dark: true, edge: .right, marks: [marks[2]], unread: 0)
        XCTAssertEqual(failed.spokenLabel(chinese: true), "额度条（已收起）：ZCode 读不到")
        XCTAssertEqual(failed.spokenLabel(chinese: false), "Quota Bar (tucked away): ZCode unreadable")
        let quiet = DockTEStrip(dark: true, edge: .right, marks: [], unread: 0)
        XCTAssertEqual(quiet.spokenLabel(chinese: true), "额度条（已收起）")
        XCTAssertEqual(quiet.spokenLabel(chinese: false), "Quota Bar (tucked away)")
    }

    /// The marks come from the state each cell draws: a "?" only where the user must act, nothing while reading.
    func testCellsGiveTheirOwnMarks() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func reading(_ id: String, remaining: Double?) throws -> DockInstrumentReading {
            var input = DockInstrumentInput(id: id, name: id, windows: remaining.map {
                [DockQuotaWindowInput(id: "session", period: .fiveHour, label: "5h", remainingPercent: $0,
                                      resetsAt: now.addingTimeInterval(7_200), durationSeconds: 18_000)]
            } ?? [])
            if remaining != nil { input.dataState = .fresh }
            return try DockInstrumentProjection.evaluate(input, now: now)
        }
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let readings = [try reading("empty", remaining: 0), try reading("failed", remaining: nil),
                        try reading("reading", remaining: nil), try reading("fine", remaining: 60)]
        /// Which causes the user can act on is the engine's answer (cli/internal/surfaces, #3272).
        func marks(mustAct: Bool) throws -> [DockTEStrip.Mark] {
            try view.applyTEReadings(readings, layout: TEWidgetLayout(side: 56, count: readings.count), dark: true, now: now) { rows in
                rows[1]["needsUser"] = mustAct
                rows[2]["tile"] = "reading"
                rows[2]["needsUser"] = mustAct
                rows[3]["needsUser"] = mustAct
            }
            return view.teStripMarks()
        }
        XCTAssertEqual(try marks(mustAct: false).map(\.kind), [.usedUp], "a failure with nothing to do has no mark")
        let marked = try marks(mustAct: true)
        XCTAssertEqual(marked.map(\.subscriptionID), ["empty", "failed"])
        XCTAssertEqual(marked.map(\.kind), [.usedUp, .unreadable])
        XCTAssertLessThan(try XCTUnwrap(marked.first).cell.upperBound, try XCTUnwrap(marked.last).cell.lowerBound)
    }
}
