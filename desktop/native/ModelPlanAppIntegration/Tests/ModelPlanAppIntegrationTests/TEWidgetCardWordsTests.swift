// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
@_spi(DockResourceChecks) @testable import ModelPlanDock
@testable import ModelPlanAppIntegration

/// Issue #2088 (with #2645): the hover card's lines that are built from readings, the one marked cell and the pointed one.
/// What a tile says and draws is in TEWidgetTileFaceTests.
@MainActor final class TEWidgetCardWordsTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func reading(_ id: String) throws -> DockInstrumentReading {
        let window = DockQuotaWindowInput(id: "window", period: .week, label: "Window", remainingPercent: 34,
                                          resetsAt: now.addingTimeInterval(4 * 86_400), durationSeconds: 604_800)
        var input = DockInstrumentInput(id: id, name: id, windows: [window])
        input.dataState = .fresh
        return try DockInstrumentProjection.evaluate(input, now: now)
    }

    private func pixels(_ view: DockInstrumentView, scale: CGFloat = 1) throws -> NSBitmapImageRep {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width * scale),
            height: Int(view.bounds.height * scale), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height * scale)
        context.scaleBy(x: scale, y: -scale)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        return NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
    }

    private func colour(_ image: NSBitmapImageRep, _ point: CGPoint) throws -> NSColor {
        try XCTUnwrap(image.colorAt(x: Int(point.x), y: Int(point.y))?.usingColorSpace(.sRGB))
    }

    /// #2645: at most one cell carries the orange line, and pointing at a cell lights it.
    func testOnlyOneCellIsMarkedAndThePointedCellLights() throws {
        XCTAssertEqual(TEWidgetLayout.markedSubscriptionID(deckShowing: true, deckSubscriptionID: "a", cardID: "b"), "a")
        XCTAssertNil(TEWidgetLayout.markedSubscriptionID(deckShowing: true, deckSubscriptionID: nil, cardID: "b"))
        XCTAssertEqual(TEWidgetLayout.markedSubscriptionID(deckShowing: false, deckSubscriptionID: "a", cardID: "b"), "b")
        for locale in ["en", "zh-Hans"] {
            try checkCellLightsAndLine(locale: locale)
        }
    }

    private func checkCellLightsAndLine(locale: String) throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let tiles = TEWidgetLayout(side: 56, count: 2).tiles
        func orange() throws -> [Bool] {
            let image = try pixels(view)
            return try tiles.map { tile in
                let ink = try colour(image, CGPoint(x: tile.minX + 1, y: tile.midY))
                return ink.redComponent > 0.6 && ink.greenComponent < 0.55
            }
        }
        try view.applyTEReadings([reading("a"), reading("b")], layout: TEWidgetLayout(side: 56, count: 2), dark: true,
                                 locale: locale, now: now, hoveredID: "b")
        XCTAssertEqual(try orange(), [false, true], "with the Deck closed: the cell whose card is open")
        view.setTEWidgetDeck(showing: true, subscriptionID: "a")
        XCTAssertEqual(try orange(), [true, false], "with the Deck showing one subscription: that one only")
        view.setTEWidgetDeck(showing: true, subscriptionID: nil)
        XCTAssertEqual(try orange(), [false, false], "a Deck showing all marks none")

        let edge = CGPoint(x: tiles[0].maxX - 2, y: tiles[0].midY), other = CGPoint(x: tiles[1].maxX - 2, y: tiles[1].midY)
        let before = try pixels(view)
        view.setTEWidgetPointed("a")
        XCTAssertEqual(view.tePointedIDForChecks, "a")
        let after = try pixels(view)
        XCTAssertGreaterThan(try colour(after, edge).redComponent, try colour(before, edge).redComponent + 0.04)
        XCTAssertEqual(try colour(after, other).redComponent, try colour(before, other).redComponent, accuracy: 1.0 / 255)
        view.setTEWidgetDeck(showing: true, subscriptionID: "a")
        XCTAssertEqual(try orange(), [true, false])
        view.setTEWidgetPointed(nil)
        XCTAssertEqual(try colour(pixels(view), edge).redComponent, try colour(before, edge).redComponent, accuracy: 1.0 / 255)
        view.setTEWidgetDeck(showing: false, subscriptionID: nil)
        XCTAssertEqual(try orange(), [false, true])
        view.setHotNozzle(nil)
        XCTAssertEqual(try orange(), [false, false])
    }

    func testMonthlyCardWordsUseTheLocalResetDate() throws {
        let utc = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        let reset = try XCTUnwrap(calendar.date(from: DateComponents(year: 2037, month: 12, day: 28, hour: 10)))
        let start = reset.addingTimeInterval(-12 * 86_400)
        XCTAssertEqual(TEWidgetCardWords.monthlyReset(reset, now: start, chinese: false, timeZone: utc),
                       "resets in 12d · Dec 28 10:00")
        XCTAssertEqual(TEWidgetCardWords.monthlyReset(reset, now: start, chinese: true, timeZone: utc),
                       "12天后恢复 · 12/28 10:00")
        XCTAssertNil(TEWidgetCardWords.monthlyReset(reset, now: reset, chinese: false, timeZone: utc))
    }

    /// The card's lines that are built from readings.
    func testCardWordsForQuotaTimeAndPeak() {
        XCTAssertEqual(TEWidgetCardWords.quotaAndTime(period: .week, label: "Week", remainingPercent: 34, timeLeft: 0.61, chinese: true),
                       "周额度剩 34%，本周期时间还剩 61%")
        XCTAssertEqual(TEWidgetCardWords.quotaAndTime(period: .week, label: "Week", remainingPercent: 34, timeLeft: 0.61, chinese: false),
                       "Week: 34% left, 61% of the time left")
        XCTAssertNil(TEWidgetCardWords.quotaAndTime(period: .week, label: "Week", remainingPercent: 34, timeLeft: nil, chinese: false))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let six = Date(timeIntervalSince1970: 18 * 3600)
        XCTAssertEqual(TEWidgetCardWords.peakNow(until: six, chinese: true, calendar: calendar), "现在，到 18:00")
        XCTAssertEqual(TEWidgetCardWords.peakNow(until: six, chinese: false, calendar: calendar), "now, until 18:00")
    }

    /// The words the widget state table gives for the bar's legend and a failed read.
    func testWordsFromTheWidgetStateTable() {
        XCTAssertEqual(TEWidgetCardWords.quotaLeftAndTimeLeft(remainingPercent: 34, timeLeft: 0.61, chinese: true),
                       "额度剩 34%，本周期时间剩 61%")
        XCTAssertEqual(TEWidgetCardWords.quotaLeftAndTimeLeft(remainingPercent: 34, timeLeft: 0.61, chinese: false),
                       "quota left 34%, time left 61%")
        XCTAssertNil(TEWidgetCardWords.quotaLeftAndTimeLeft(remainingPercent: nil, timeLeft: 0.61, chinese: false))
        let now = Date(timeIntervalSince1970: 18 * 3600)
        XCTAssertEqual(TEWidgetTime.cannotRead(lastReadAt: now, now: now, chinese: true),
                       "读不到 · 上次成功 " + TEWidgetTime.lastRead(now, now: now, chinese: true))
        XCTAssertEqual(TEWidgetTime.cannotRead(lastReadAt: now, now: now, chinese: false),
                       "Can't read · last ok " + TEWidgetTime.lastRead(now, now: now, chinese: false))
    }
}
