// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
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
                       paidToday: [String: String] = [:], planWords: [String: String] = [:], marks: [String: NSImage] = [:],
                       retainedFailureReadAt: [String: Date] = [:], returnTimes: [String: TEWidgetReturnTime] = [:],
                       empty: TEWidgetEmpty = .noSubscriptions) throws {
        try view.applyTEWidget(rows, layout: TEWidgetLayout(side: side, count: rows.count), dark: true,
                               locale: chinese ? "zh" : "en", marks: marks, topMark: nil, peakIDs: [], failedIDs: failed,
                               consentIDs: consent, waitingIDs: waiting, now: now, deckOpen: deckOpen,
                               reduceMotion: reduceMotion, hoveredID: hoveredID, retainedFailureReadAt: retainedFailureReadAt,
                               paidToday: paidToday, planWords: planWords, returnTimes: returnTimes, empty: empty)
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
                // The widget draws at most eight tiles, so the ten states go on in two passes of five.
                var drawn: [String: [String]] = [:]
                for pass in [rows.prefix(5), rows.suffix(5)] {
                    try apply(view, Array(pass), side: side, chinese: chinese, failed: ["failed"], consent: ["consent"],
                              waiting: ["reading"], paidToday: ["paid": "$3.4"])
                    for row in pass { drawn[row.subscriptionID] = view.teTileWordsForChecks(row.subscriptionID) }
                }
                func words(_ id: String) -> [String]? { drawn[id] }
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
        XCTAssertEqual(small.minX, 4 + 11 + 2, "2 pt after the mark")
        for words in ["5时", "back"] {
            XCTAssertEqual(TEWidgetFace.captionKern(words, font: font, width: small.width), 0, words)
        }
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

    /// Whether a pixel is a word, a number or a mark rather than the black tile.
    private func inked(_ image: NSBitmapImageRep, _ x: Int, _ y: Int) -> Bool {
        guard let ink = image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { return false }
        return max(ink.redComponent, ink.greenComponent, ink.blueComponent) > 0.3
    }

    /// The runs of inked pixel rows of one tile above its bar, at 2x.
    private func inkRows(_ image: NSBitmapImageRep, _ tile: CGRect) -> [ClosedRange<Int>] {
        let columns = Int((tile.minX + 4) * 2)..<Int((tile.maxX - 4) * 2)
        let bar = tile.maxY - (tile.width > 56 ? 13 : 8)
        var runs: [ClosedRange<Int>] = []
        for y in Int((tile.minY + 3) * 2)..<Int(bar * 2) where columns.contains(where: { inked(image, $0, y) }) {
            if let last = runs.last, last.upperBound == y - 1 {
                runs[runs.count - 1] = last.lowerBound...y
            } else {
                runs.append(y...y)
            }
        }
        return runs
    }

    private let noMark = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in true }

    /// Two caption lines and the number never touch: three separate runs of ink with at least 2 empty pixel rows between.
    func testTwoCaptionLinesStandClearOfEachOtherAndOfTheNumber() throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let back = TEWidgetReturnTime(valueZH: "26", unitZH: "时", valueEN: "26", unitEN: "h")
        let cases: [(side: CGFloat, row: DockInstrumentReading, plan: String?)] = try [
            (64, reading("week"), nil),
            (64, reading("five", .fiveHour, resetsIn: 2 * 3600), nil),
            (64, reading("month", .month, resetsIn: 12 * 86_400), nil),
            (64, reading("out", runsOut: true), nil),
            (56, reading("week"), "Max"),
            (56, reading("used", remaining: 0, resetsIn: 26 * 3600), "Pro"),
            (56, reading("stale", state: .stale), "Pro"),
        ]
        for (side, row, plan) in cases {
            for chinese in [true, false] {
                let id = row.subscriptionID
                try apply(view, [row], side: side, chinese: chinese, planWords: plan.map { [id: $0] } ?? [:], marks: [id: noMark], returnTimes: [id: back])
                let tile = TEWidgetLayout(side: side, count: 1).tiles[0]
                let runs = inkRows(try pixels(view, scale: 2), tile)
                let message = "\(id) \(side) \(chinese ? "zh" : "en") \(runs)"
                XCTAssertEqual(runs.count, 3, "line, line, number: \(message)")
                for (above, below) in zip(runs, runs.dropFirst()) {
                    XCTAssertGreaterThanOrEqual(below.lowerBound - above.upperBound - 1, 2, message)
                }
            }
        }
    }

    /// The small tile's word stands clear of its mark: at least 4 empty pixel columns at 2x, as at M and L.
    func testTheSmallCaptionStandsClearOfTheMark() throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let square = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { rect in
            NSColor.white.setFill(); rect.fill(); return true
        }
        let tile = TEWidgetLayout(side: 48, count: 1).tiles[0]
        let rows = try [reading("week"), reading("five", .fiveHour), reading("used", remaining: 0), reading("stale", state: .stale)]
        for row in rows {
            for chinese in [true, false] {
                for plan in [nil, "Pro"] as [String?] {
                    let id = row.subscriptionID
                    try apply(view, [row], side: 48, chinese: chinese, planWords: plan.map { [id: $0] } ?? [:], marks: [id: square])
                    let image = try pixels(view, scale: 2)
                    let mark = Int((tile.minX + 15) * 2), lines = Int((tile.minY + 3) * 2)..<Int((tile.minY + 14) * 2)
                    let word = (mark..<Int(tile.maxX * 2)).first { x in lines.contains { inked(image, x, $0) } }
                    XCTAssertGreaterThanOrEqual(try XCTUnwrap(word) - mark, 4, "\(id) \(chinese) \(plan ?? "")")
                }
            }
        }
    }

    /// A reading kept after a failed refresh says "old" on the small tile; the larger ones say when it was read.
    func testAKeptReadingAfterAFailedRefreshSaysOldOnTheSmallTile() throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let read = now.addingTimeInterval(-3900)
        for chinese in [true, false] {
            for side in sides {
                try apply(view, [reading("kept")], side: side, chinese: chinese, failed: ["kept"],
                          retainedFailureReadAt: ["kept": read])
                XCTAssertEqual(view.teTileWordsForChecks("kept"),
                               side <= 48 ? [chinese ? "旧" : "old"] : [TEWidgetTime.lastRead(read, now: now, chinese: chinese)],
                               "\(side)")
            }
            try apply(view, [reading("kept")], side: 48, chinese: chinese, failed: ["kept"], planWords: ["kept": "Pro"],
                      retainedFailureReadAt: ["kept": read])
            XCTAssertEqual(view.teTileWordsForChecks("kept"), ["Pro"], "a plan word still wins")
        }
    }

    /// D943: a kept reading whose failure the user has to act on says "old" at every size, and the strip marks it.
    func testAKeptReadingTheUserMustActOnSaysOldAtEverySizeAndIsMarkedOnTheStrip() throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        for chinese in [true, false] {
            for side in sides {
                try view.applyTEWidget([reading("kept")], layout: TEWidgetLayout(side: side, count: 1), dark: true,
                                       locale: chinese ? "zh" : "en", marks: [:], topMark: nil, peakIDs: [],
                                       failedIDs: ["kept"], consentIDs: [], now: now, deckOpen: false,
                                       retainedFailureReadAt: ["kept": now.addingTimeInterval(-3900)],
                                       needsUserIDs: ["kept"])
                XCTAssertEqual(view.teTileWordsForChecks("kept"), [chinese ? "旧" : "old"], "\(side)")
            }
        }
        XCTAssertEqual(view.teStripMarks(mustAct: ["kept"]).map(\.kind), [.unreadable])
        XCTAssertEqual(view.teStripMarks(mustAct: []), [], "a failure with nothing to do has no mark")
    }

    /// The widget with no subscription: only "no subscriptions" offers to add one.
    func testAnEmptyWidgetOffersToAddOnlyWithoutSubscriptions() throws {
        let cases: [(SettingsText, TEWidgetEmpty)] = [
            (WidgetCardText.noSubscriptions, .noSubscriptions), (WidgetCardText.stillReading, .reading),
            (WidgetCardText.noReadingYet, .held), (EngineRowsText.paused, .held),
        ]
        for (reason, expected) in cases {
            for language in [SettingsLanguage.english, .chinese] {
                XCTAssertEqual(StaticDockPreviewHost.teEmpty(reason.value(language)), expected, reason.english)
            }
        }
        XCTAssertEqual(StaticDockPreviewHost.teEmpty(nil), .held)
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        for side in sides {
            let tile = TEWidgetLayout(side: side, count: 0).tiles[0]
            var drawn: [Data] = []
            for empty in [TEWidgetEmpty.noSubscriptions, .reading, .held] {
                try apply(view, [], side: side, chinese: false, empty: empty)
                XCTAssertEqual(view.teEmptyForChecks, empty)
                let image = try pixels(view, scale: 2)
                let word = (Int((tile.maxY - 14) * 2)..<Int((tile.maxY - 2) * 2)).contains { y in
                    (Int((tile.minX + 4) * 2)..<Int((tile.maxX - 4) * 2)).contains { inked(image, $0, y) }
                }
                XCTAssertEqual(word, empty != .held, "\(side) \(empty): a held widget says no word")
                drawn.append(try XCTUnwrap(image.representation(using: .png, properties: [:])))
            }
            XCTAssertEqual(Set(drawn).count, 3, "\(side)")
        }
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

    /// The words the widget state table gives for the bar's legend, the overage cell and a failed read.
    func testWordsFromTheWidgetStateTable() {
        XCTAssertEqual(TEWidgetCardWords.quotaLeftAndTimeLeft(remainingPercent: 34, timeLeft: 0.61, chinese: true),
                       "额度剩 34%，本周期时间剩 61%")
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
