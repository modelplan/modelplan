// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) @testable import ModelPlanDock
@testable import ModelPlanAppIntegration

/// Issue #2088 (with #2645 and #2392): the widget's words and the few marks it draws, at S, M and L.
@MainActor final class TEWidgetCaptionTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let sides: [CGFloat] = [48, 56, 64]

    func testCaptionsUseTheDecidedWords() {
        let cases: [(TEWidgetCaption.State, DockQuotaPeriod?, String, String)] = [
            (.ready, .week, "周", "wk"),
            (.ready, .fiveHour, "5时", "5h"),
            (.ready, .month, "月", "mo"),
            (.ready, .day, "日", "day"),
            (.usedUp, .week, "恢复", "back"),
            (.usedUp, .fiveHour, "恢复", "back"),
            (.stale, .week, "旧", "old"),
            (.consent, nil, "待同意", "Allow?"),
            (.reading, nil, "读取中", "Reading"),
            (.unreadable, nil, "读不到", "No data"),
            (.paidToday, nil, "今天", "today"),
            (.empty, nil, "接入", "Add"),
        ]
        for (state, period, chinese, english) in cases {
            XCTAssertEqual(TEWidgetCaption.text(state, period: period, chinese: true), chinese, "\(state) \(String(describing: period))")
            XCTAssertEqual(TEWidgetCaption.text(state, period: period, chinese: false), english, "\(state) \(String(describing: period))")
        }
        XCTAssertNil(TEWidgetCaption.text(.ready, period: .other, chinese: false), "another window keeps its own label")
    }

    private func reading(_ id: String, _ period: DockQuotaPeriod = .week, remaining: Double = 34, resetsIn: TimeInterval = 4 * 86_400,
                         runsOut: Bool = false, state: DockDataState = .fresh) throws -> DockInstrumentReading {
        let reset = now.addingTimeInterval(resetsIn)
        var window = DockQuotaWindowInput(id: "window", period: period, label: "Window", remainingPercent: remaining,
                                          resetsAt: reset, durationSeconds: 30 * 86_400)
        if runsOut { window.runOutAt = now.addingTimeInterval(3600) }
        if state == .stale { window.validity = .retained(observedAt: now.addingTimeInterval(-3900), until: reset) }
        var input = DockInstrumentInput(id: id, name: id, windows: state == .fresh || state == .stale ? [window] : [])
        input.dataState = state
        return try DockInstrumentProjection.evaluate(input, now: now)
    }

    private func apply(_ view: DockInstrumentView, _ rows: [DockInstrumentReading], side: CGFloat, chinese: Bool,
                       hoveredID: String? = nil, deckOpen: Bool = false, reduceMotion: Bool = false,
                       failed: Set<String> = [], consent: Set<String> = [], waiting: Set<String> = [],
                       paidToday: [String: String] = [:], planWords: [String: String] = [:]) throws {
        try view.applyTEWidget(rows, layout: TEWidgetLayout(side: side, count: rows.count), dark: true,
                               locale: chinese ? "zh" : "en", marks: [:], topMark: nil, peakIDs: [], failedIDs: failed,
                               consentIDs: consent, waitingIDs: waiting, now: now, deckOpen: deckOpen,
                               reduceMotion: reduceMotion, hoveredID: hoveredID, paidToday: paidToday,
                               planWords: planWords)
    }

    /// Every state of the issue's table. The large tile adds the reset below the window, in one unit.
    func testTilesSayTheDecidedWordsAtEverySize() throws {
        let rows = try [
            reading("week"), reading("five", .fiveHour, resetsIn: 2 * 3600), reading("month", .month, resetsIn: 12 * 86_400),
            reading("out", runsOut: true), reading("used", remaining: 0, resetsIn: 26 * 3600), reading("stale", state: .stale),
            reading("consent", state: .unavailable), reading("reading", state: .loading), reading("failed", state: .unavailable),
            reading("paid"),
        ]
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        for side in sides {
            for chinese in [true, false] {
                try apply(view, rows, side: side, chinese: chinese, failed: ["failed"], consent: ["consent"],
                          waiting: ["reading"], paidToday: ["paid": "$3.4"])
                func words(_ id: String) -> [String]? { view.teTileWordsForChecks(id) }
                func window(_ short: (String, String), _ reset: (String, String)) -> [String] {
                    let word = chinese ? short.0 : short.1
                    return side > 56 ? [word, chinese ? reset.0 : reset.1] : [word]
                }
                let message = "\(side) \(chinese ? "zh" : "en")"
                XCTAssertEqual(words("week"), window(("周", "wk"), ("4天后", "in 4d")), message)
                XCTAssertEqual(words("five"), window(("5时", "5h"), ("2小时后", "in 2h")), message)
                XCTAssertEqual(words("month"), window(("月", "mo"), ("12天后", "in 12d")), message)
                XCTAssertEqual(words("out"), window(("周", "wk"), ("4天后", "in 4d")), "as normal; \(message)")
                XCTAssertEqual(words("used"), [chinese ? "恢复" : "back"], message)
                XCTAssertEqual(words("stale"), [chinese ? "旧" : "old"], message)
                XCTAssertEqual(words("consent"), [chinese ? "待同意" : "Allow?"], message)
                XCTAssertEqual(words("reading"), [chinese ? "读取中" : "Reading"], message)
                XCTAssertEqual(words("failed"), [chinese ? "读不到" : "No data"], message)
                XCTAssertEqual(words("paid"), [chinese ? "今天" : "today"], message)
            }
        }
    }

    /// Two subscriptions of one provider: the plan word stands beside the mark, and the small tile drops the window word.
    func testPlanWordTellsTwoSubscriptionsOfOneProviderApart() throws {
        XCTAssertEqual(TEWidgetCaption.planWords([(id: "a", provider: "openai", plan: "Pro"), (id: "b", provider: "openai", plan: "Plus"),
                                                  (id: "c", provider: "claude", plan: "Max")]), ["a": "Pro", "b": "Plus"])
        XCTAssertEqual(TEWidgetCaption.planWords([(id: "a", provider: "openai", plan: " "), (id: "b", provider: nil, plan: "Plus")]), [:])
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        for side in sides {
            try apply(view, [reading("a"), reading("b")], side: side, chinese: false, planWords: ["a": "Pro"])
            let expected = side <= 48 ? ["Pro"] : side <= 56 ? ["Pro", "wk"] : ["Pro", "wk in 4d"]
            XCTAssertEqual(view.teTileWordsForChecks("a"), expected, "\(side)")
        }
    }

    func testEveryCaptionFitsItsTileAtElevenPoints() {
        let font = StaticDockPreviewHost.teWidgetFont(TEWidgetFace.captionSize, .medium)
        XCTAssertEqual(TEWidgetFace.captionSize, 11)
        for side in sides {
            let tile = CGRect(x: 0, y: 0, width: side, height: side)
            let beside = TEWidgetFace.captionRect(in: tile), below = TEWidgetFace.bottomWordRect(in: tile)
            XCTAssertTrue(tile.contains(beside))
            XCTAssertTrue(tile.contains(below))
            for (rect, list) in [(beside, ["周", "wk", "5时", "5h", "月", "mo", "日", "day", "恢复", "back", "旧", "old", "今天", "today"]),
                                 (below, ["待同意", "Allow?", "读取中", "Reading", "读不到", "No data", "接入", "Add"])] {
                for words in list {
                    let kern = TEWidgetFace.captionKern(words, font: font, width: rect.width)
                    let width = (words as NSString).size(withAttributes: [.font: font, .kern: kern]).width
                    XCTAssertLessThanOrEqual(width, rect.width, "\(words) at \(side)")
                    XCTAssertGreaterThan(kern, -1.5, "\(words) at \(side) stays readable")
                }
            }
        }
        // At size S these stand in full, with their normal spacing.
        let small = TEWidgetFace.captionRect(in: CGRect(x: 0, y: 0, width: 48, height: 48))
        for words in ["5时", "back"] {
            XCTAssertEqual(TEWidgetFace.captionKern(words, font: font, width: small.width), 0, words)
        }
    }

    private func pixels(_ view: DockInstrumentView) throws -> NSBitmapImageRep {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width), height: Int(view.bounds.height),
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height)
        context.scaleBy(x: 1, y: -1)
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
        try apply(view, [reading("a"), reading("b")], side: 56, chinese: false, hoveredID: "b")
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
    }

    /// The card's lines that are built from readings.
    func testCardWordsForQuotaTimeAndPeak() {
        XCTAssertEqual(TEWidgetCardWords.quotaAndTime(period: .week, label: "Week", remainingPercent: 34, timeLeft: 0.61, chinese: true),
                       "周额剩 34%，时间还剩 61%")
        XCTAssertEqual(TEWidgetCardWords.quotaAndTime(period: .week, label: "Week", remainingPercent: 34, timeLeft: 0.61, chinese: false),
                       "Week: 34% left, 61% of the time left")
        XCTAssertNil(TEWidgetCardWords.quotaAndTime(period: .week, label: "Week", remainingPercent: 34, timeLeft: nil, chinese: false))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let six = Date(timeIntervalSince1970: 18 * 3600)
        XCTAssertEqual(TEWidgetCardWords.peakNow(until: six, chinese: true, calendar: calendar), "现在，到 18:00")
        XCTAssertEqual(TEWidgetCardWords.peakNow(until: six, chinese: false, calendar: calendar), "now, until 18:00")
    }

    /// The words the widget state table gives for the bar's legend, the overage cell and a failed read.
    func testWordsFromTheWidgetStateTable() {
        XCTAssertEqual(TEWidgetCardWords.quotaLeftAndTimeLeft(remainingPercent: 34, timeLeft: 0.61, chinese: true),
                       "额度剩 34%，时间剩 61%")
        XCTAssertEqual(TEWidgetCardWords.quotaLeftAndTimeLeft(remainingPercent: 34, timeLeft: 0.61, chinese: false),
                       "quota left 34%, time left 61%")
        XCTAssertNil(TEWidgetCardWords.quotaLeftAndTimeLeft(remainingPercent: nil, timeLeft: 0.61, chinese: false))
        XCTAssertEqual(TEWidgetOverage.tileLabel(chinese: true), "超额")
        XCTAssertEqual(TEWidgetOverage.tileLabel(chinese: false), "Overage")
        let now = Date(timeIntervalSince1970: 18 * 3600)
        XCTAssertEqual(TEWidgetTime.cannotRead(lastReadAt: now, now: now, chinese: true),
                       "读不到 · 上次成功 " + TEWidgetTime.lastRead(now, now: now, chinese: true))
        XCTAssertEqual(TEWidgetTime.cannotRead(lastReadAt: now, now: now, chinese: false),
                       "Can't read · last ok " + TEWidgetTime.lastRead(now, now: now, chinese: false))
    }
}
