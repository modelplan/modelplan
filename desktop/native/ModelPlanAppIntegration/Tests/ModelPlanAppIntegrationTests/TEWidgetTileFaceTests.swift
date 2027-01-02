// SPDX-License-Identifier: MIT
import AppKit
import Metal
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanShellInterface
@_spi(DockResourceChecks) import ModelPlanTEShell
import ModelPlanWire
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanCockpitWeb
@testable import ModelPlanAppIntegration

/// #2971, #3272: the widget at small, medium and large, drawn from the scenes Go wrote for it
/// (schema/app-cli/surfaces/scenes/), and its slots under the pointer and VoiceOver. Headless: no window.
@MainActor final class TEWidgetTileFaceTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }
        let now: Date
        let scenes: [Scene]
    }

    private static func fixture() throws -> Fixture {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(Fixture.self, from: SurfaceScenes.data())
    }

    private static func widget(_ id: String) throws -> (WireSurface, Date) {
        let name = try WidgetTableRow.scene(id)
        let all = try fixture()
        return (try XCTUnwrap(all.scenes.first { $0.name == name }, name).surfaces.widget, all.now)
    }

    /// The native readings beside a scene's rows, which only bring the card, the lamp and the window of a refill: one for
    /// each tile, and as many more as its last tile counts.
    private static func readings(_ surface: WireSurface, now: Date, working: Bool = false) throws -> [DockInstrumentReading] {
        let shown = surface.rows.map(\.memberId).filter { !$0.isEmpty }
        let hidden = surface.rows.first { $0.kind == .rest }.flatMap { Int($0.value.en.dropFirst()) } ?? 0
        return try (shown + (0..<hidden).map { "hidden-\($0)" }).map { id in
            var input = DockInstrumentInput(id: id, name: id, windows: [
                DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: 34,
                                     resetsAt: now.addingTimeInterval(86_400), durationSeconds: nil),
            ])
            if working {
                input.dataState = .fresh
                input.working = .init(subscriptionID: id, bindingVerified: true, fresh: true, observedOutput: true,
                                      expiresAt: now.addingTimeInterval(60))
            }
            return try DockInstrumentProjection.evaluate(input, now: now)
        }
    }

    private static let sides: [CGFloat] = [48, 56, 64]

    private func face(_ surface: WireSurface, chinese: Bool = false, showsPercentages: Bool = true) -> TEWidgetTileFace {
        TEWidgetTileFace(surface, chinese: chinese, zaiMarkEnabled: true, showsPercentages: showsPercentages)
    }

    private struct Picture {
        let lines: [TEQuotaInk.Line]
        let bitmap: NSBitmapImageRep
        var texts: [String] { lines.map(\.text) }
        /// The red byte at a point of the tile. The tiles have no colour of their own.
        @MainActor func red(_ x: CGFloat, _ y: CGFloat) -> Int {
            var samples = [Int](repeating: 0, count: max(4, bitmap.samplesPerPixel))
            bitmap.getPixel(&samples, atX: Int(x * 2), y: Int(y * 2))
            return samples[0]
        }
    }

    /// One tile alone on black, at 2x.
    private func picture(_ face: TEWidgetTileFace, _ row: WireSurfaceRow, side: CGFloat = 56,
                         moment: TEWidgetTiles.Moment = .init()) throws -> Picture {
        let pixels = Int(side * 2)
        let context = try XCTUnwrap(CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(gray: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: pixels, height: pixels))
        context.translateBy(x: 0, y: side * 2)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        let lines = TECompactPlate.withFinishedPictures {
            face.draw(row, in: CGRect(x: 0, y: 0, width: side, height: side), moment: moment)
        }
        return Picture(lines: lines, bitmap: NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage())))
    }

    /// Nothing leaves the tile, lies on something else or is set tighter than the face sets it, and nothing is cut but a
    /// user's own or a plan's word (`free`), which may be of any length.
    private func assertLaidOut(_ picture: Picture, _ side: CGFloat = 56, _ place: String, free: [String] = [],
                               file: StaticString = #filePath, line: UInt = #line) {
        let ink = TEQuotaInk()
        /// A figure ends on its baseline, a word has descenders.
        func box(_ text: TEQuotaInk.Line) -> CGRect {
            let figure = text.text.allSatisfy { $0.isNumber || $0 == "." || $0 == "—" }
            return CGRect(x: text.frame.minX, y: text.frame.minY, width: text.frame.width, height: text.size * (figure ? 0.82 : 1))
                .insetBy(dx: 0.2, dy: 0.2)
        }
        for (index, text) in picture.lines.enumerated() {
            XCTAssertFalse(text.cut && !free.contains(text.text), "\(place): \(text)", file: file, line: line)
            if !text.cut {
                XCTAssertTrue([false, true].contains { abs(ink.width(text.text, size: text.size, bold: $0) - text.frame.width) < 0.05 },
                              "\(place): \(text) is set tighter", file: file, line: line)
            }
            XCTAssertGreaterThanOrEqual(text.size, 8, "\(place): \(text)", file: file, line: line)
            XCTAssertTrue(CGRect(x: 0, y: 0, width: side, height: side).insetBy(dx: -0.1, dy: -0.1).contains(text.frame), "\(place): \(text)", file: file, line: line)
            for other in picture.lines[(index + 1)...] {
                XCTAssertFalse(box(text).intersects(box(other)), "\(place): \(text) and \(other)",
                               file: file, line: line)
            }
        }
    }

    /// The mark's box, left of the words and over the number.
    private func inked(_ picture: Picture, side: CGFloat = 56) -> CGRect {
        var found = CGRect.null
        let right: CGFloat = side < 50 ? 22 : side < 60 ? 26 : 30, bottom: CGFloat = side < 50 ? 21 : side < 60 ? 25 : 28
        for x in stride(from: CGFloat(0.25), to: right, by: 0.5) {
            for y in stride(from: CGFloat(0.25), to: bottom, by: 0.5) where picture.red(x, y) > 60 {
                found = found.union(CGRect(x: x - 0.25, y: y - 0.25, width: 0.5, height: 0.5))
            }
        }
        return found
    }

    private func brightestMark(_ picture: Picture) -> Int {
        stride(from: CGFloat(6.25), to: 24, by: 0.5).flatMap { x in
            stride(from: CGFloat(5.25), to: 23, by: 0.5).map { y in picture.red(x, y) }
        }.max() ?? 0
    }

    /// The approved widget: marks of 15, 18 and 21 pt, the word at 23, 27 and 31, the number's baseline at 35, 41 and 47
    /// (the bar's centre is held by the tick's test).
    func testTheMarkAndTheLinesStandWhereTheApprovedWidgetHasThem() throws {
        let (surface, _) = try Self.widget("tile-current-s-m"), face = face(surface)
        for (side, mark, word, number) in [(48, 15, 23, 35), (56, 18, 27, 41), (64, 21, 31, 47)] as [(CGFloat, CGFloat, CGFloat, CGFloat)] {
            for row in surface.rows {
                let picture = try picture(face, row, side: side), ink = inked(picture, side: side), place = "\(row.name.en) at \(side)"
                XCTAssertEqual(max(ink.width, ink.height), mark, accuracy: 1, "\(place): \(ink)")
                let label = try XCTUnwrap(picture.lines.first { $0.text == row.label.en }, place)
                XCTAssertEqual(label.frame.minX, word, accuracy: 0.5, place)
                let value = try XCTUnwrap(picture.lines.first { $0.text == row.value.en }, place)
                XCTAssertEqual(value.frame.minY + 0.8 * value.size, number, accuracy: 0.5, place)
            }
        }
    }

    /// `tile-used-up`: the mark is not dimmed.
    func testAUsedUpTileKeepsItsMarkWhite() throws {
        let (surface, _) = try Self.widget("tile-used-up"), face = face(surface)
        for row in surface.rows {
            XCTAssertGreaterThan(brightestMark(try picture(face, row)), 230, row.name.en)
        }
    }

    // MARK: The scenes

    /// A row of each state, from the engine's scenes where one has it. The rest are edits of a scene's row as
    /// `cli/internal/surfaces/widget.go` writes them.
    private static func states() throws -> [(state: WireSurfaceTile, surface: WireSurface)] {
        func only(_ scene: String, _ state: WireSurfaceTile) throws -> (WireSurfaceTile, WireSurface) {
            let surface = try editedTEWidget(widget(scene).0) { rows in
                let name = try XCTUnwrap(String(data: JSONEncoder().encode(state), encoding: .utf8)).trimmingCharacters(in: ["\""])
                rows = [try XCTUnwrap(rows.first { $0["tile"] as? String == name }, "\(scene): \(name)")]
            }
            return (state, surface)
        }
        func failed(_ state: String, _ mark: String, _ word: [String: String]) throws -> WireSurface {
            try editedTEWidget(only("tile-failed-must-act-kept-reading", .kept).1) { rows in
                for (key, value) in ["tile": state, "value": ["en": "—", "zh": "—"], "unit": ["en": "", "zh": ""], "mark": mark,
                                     "label": word, "labelLong": word] as [String: Any] { rows[0][key] = value }
                rows[0].removeValue(forKey: "bar")
            }
        }
        return try [only("tile-current-s-m", .normal), only("tile-used-up", .usedUp), only("tile-overage", .paidUse),
                    only("tile-prepaid", .amount), only("tile-failed-must-act-kept-reading", .kept),
                    only("tile-failed-must-act-no-reading", .unreadable),
                    (.nothing, failed("nothing", "none", ["en": "No quota", "zh": "无额度"])),
                    only("widget-reading", .reading), only("widget-overflow", .rest), only("widget-none", .add)]
    }

    /// #3272: every state at the three sizes, alone and as one of two of its provider, against the lists of
    /// `TEWidgetTileLayoutTests`: each line of the list is painted with the engine's words, and nothing else is.
    func testEveryStatePaintsItsListOfLinesAtTheThreeSizes() throws {
        XCTAssertTrue(StaticDockPreviewHost.hasTEFont, "The words are measured in the widget's own face")
        let states = try Self.states()
        for entry in TEWidgetTileLayoutTests.lines {
            let scene = try XCTUnwrap(states.first { $0.state == entry.state }, "\(entry.state)").surface
            let surface = try editedTEWidget(scene) { rows in
                if entry.twin { rows[0]["plan"] = ["en": "Max 20x", "zh": "Max 20x"] }
                if entry.counted { rows[0]["counted"] = ["en": "used", "zh": "已用"] }
            }
            let row = surface.rows[0]
            for (side, list) in zip(Self.sides, [entry.small, entry.medium, entry.large]) {
                for chinese in [true, false] {
                    func words(_ text: RowsText?) -> String { text.map { chinese ? $0.zh : $0.en } ?? "" }
                    let expected = TEWidgetTileLayoutTests.parts(list).flatMap { part -> [String] in
                        switch part {
                        case "plan": return [words(row.plan)]
                        case "label", "foot": return [words(row.label)]
                        case "counted": return [words(row.counted)]
                        case "under": return [words([.unreadable, .nothing, .reading].contains(entry.state) ? row.label : row.detail)]
                        case "reset": return [words(row.reset)]
                        case "number": return [words(row.value), words(row.unit)]
                        case "badge": return row.mark == .question ? ["?"] : row.mark == .inverted ? ["!"] : []
                        case "count", "sign": return [words(row.value)]
                        default: return []
                        }
                    }.filter { !$0.isEmpty }
                    let picture = try picture(face(surface, chinese: chinese), row, side: side)
                    let place = "\(entry.state), twin \(entry.twin), counted \(entry.counted), \(side), zh \(chinese)"
                    XCTAssertEqual(picture.texts.sorted(), expected.sorted(), place)
                    assertLaidOut(picture, side, place, free: ["Max 20x"])
                }
            }
        }
    }

    /// Every scene of the engine fits at the three sizes, with the running lamp and without the percentages too.
    func testEverySceneFitsItsTilesAtTheThreeSizes() throws {
        let all = try Self.fixture()
        XCTAssertGreaterThanOrEqual(all.scenes.count, 9)
        for scene in all.scenes {
            for chinese in [true, false] {
                for shows in [true, false] {
                    let face = face(scene.surfaces.widget, chinese: chinese, showsPercentages: shows)
                    for row in scene.surfaces.widget.rows {
                        for side in Self.sides {
                            let place = "\(scene.name), \(side), zh \(chinese)"
                            let picture = try picture(face, row, side: side, moment: .init(lamp: 1))
                            XCTAssertFalse(picture.lines.isEmpty, place)
                            assertLaidOut(picture, side, place, free: [row.plan.en, row.plan.zh])
                            if !shows, row.unit.en == "%" { XCTAssertFalse(picture.texts.contains("%"), place) }
                        }
                    }
                }
            }
        }
    }

    /// Design ruling on #3331: every fixed word of a tile fits its room at small at 8 points, in every language. A word that
    /// does not fit is replaced, not squeezed. The engine's scenes hold no fixed word that is missing here.
    func testEveryFixedWordFitsItsRoomAtSmallInEveryLanguage() throws {
        XCTAssertTrue(StaticDockPreviewHost.hasTEFont, "The words are measured in the widget's own face")
        let at = TEWidgetTileLayout.small
        let monthly = try ["en", "zh-CN"].map { try XCTUnwrap(WireCatalogue.sentence("widget.monthlyUsed", locale: $0)) }
        let places: [(name: String, room: CGFloat, text: TEWidgetTileLayout.Text, words: [String])] = [
            ("beside the mark", 23, at.lowerCaption, ["5h", "5时", "wk", "周", "mo", "月", "back", "恢复", "old", "旧", "used", "已用"]),
            ("under the figure", 41, at.under, ["Balance", "余额", "today", "今天", "Overage", "超额",
                                                "Reading", "读取中", "No data", "读不到"] + monthly),
            ("foot", 44, at.foot, ["Add", "接入", "Hidden", "已隐藏"]),
        ]
        let ink = TEQuotaInk()
        for place in places {
            XCTAssertEqual(place.text.width, place.room, place.name)
            XCTAssertEqual(place.text.sizes.last, 8, place.name)
            for word in place.words { XCTAssertLessThanOrEqual(ink.width(word, size: 8), place.room, "\(place.name): \(word)") }
        }
        let rows = try Self.fixture().scenes.flatMap(\.surfaces.widget.rows) + WireOfflineSurfaces.loading.widget.rows
            + WireOfflineSurfaces.unreadable.widget.rows
        for row in rows {
            for part in TEWidgetTileLayout.parts(row, size: .small) {
                let found: (Int, RowsText)?
                switch part {
                case .label: found = (0, row.label)
                case .counted: found = row.counted.map { (0, $0) }
                case .under: found = (1, TEWidgetTileLayout.under(row))
                case .foot: found = (2, row.label)
                default: found = nil
                }
                guard let (place, text) = found else { continue }
                for word in [text.en, text.zh] where !word.isEmpty {
                    XCTAssertTrue(places[place].words.contains(word), "\(places[place].name): \(word) is not measured here")
                }
            }
        }
    }

    /// Second design look on #3331: a kept reading that counts what is used says so at every size, "old" over "used", or a
    /// twin's plan word over it.
    func testAKeptReadingSaysThatItCountsWhatIsUsed() throws {
        let scene = try teWidgetScene("kept_used")
        XCTAssertEqual(scene.rows.map(\.tile), [.kept, .kept])
        // The engine's own order: Claude Code, only old, then Codex, whose sign-in the user must renew.
        XCTAssertEqual(scene.rows.map(\.mark), [.none, .question])
        let twins = try editedTEWidget(scene) { rows in for index in rows.indices { rows[index]["plan"] = ["en": "Pro", "zh": "Pro"] } }
        for (surface, first) in [(scene, ["old", "旧"]), (twins, ["Pro", "Pro"])] {
            for side in Self.sides {
                for row in surface.rows {
                    for (chinese, upper, lower) in [(false, first[0], "used"), (true, first[1], "已用")] {
                        let picture = try picture(face(surface, chinese: chinese), row, side: side), place = "\(row.name.en), \(upper), \(side)"
                        let top = try XCTUnwrap(picture.lines.first { $0.text == upper }, place)
                        let under = try XCTUnwrap(picture.lines.first { $0.text == lower }, place)
                        XCTAssertLessThanOrEqual(top.frame.minY + 0.8 * top.size, under.frame.minY + 0.2 * under.size, "\(place): \(lower) stands under it")
                        XCTAssertEqual(top.frame.minX, under.frame.minX, accuracy: 0.5, place)
                        XCTAssertEqual(picture.texts.contains("?"), row.mark == .question, place)
                        assertLaidOut(picture, side, place)
                    }
                }
            }
        }
    }

    /// At small a twin that counts what is used has 18 points for its plan word beside a running lamp: the word ends before
    /// the lamp, whole or cut, and "used" stands whole under it.
    func testATwinThatCountsWhatIsUsedLeavesTheRunningLampFreeAtSmall() throws {
        let (scene, _) = try Self.widget("tile-counted-used")
        for plan in ["Pro", "Max 20x"] {
            let surface = try editedTEWidget(scene) { rows in rows[0]["plan"] = ["en": plan, "zh": plan] }
            for (chinese, used) in [(false, "used"), (true, "已用")] {
                let picture = try picture(face(surface, chinese: chinese), surface.rows[0], side: 48, moment: .init(lamp: 1))
                let place = "\(plan), zh \(chinese)"
                let word = try XCTUnwrap(picture.lines.first { $0.text == plan }, place)
                let under = try XCTUnwrap(picture.lines.first { $0.text == used }, place)
                XCTAssertEqual(word.frame.minX, 23, accuracy: 0.5, place)
                XCTAssertLessThanOrEqual(word.frame.width, 18, place)
                XCTAssertLessThanOrEqual(word.frame.maxX, 41.5, "\(place): the lamp's left edge")
                XCTAssertEqual(word.cut, plan == "Max 20x", place)
                XCTAssertFalse(under.cut, place)
                assertLaidOut(picture, 48, place, free: [plan])
            }
        }
    }

    /// Second design look on #3331: the word under a dash or the three dots starts where the figure starts, and only the word
    /// of a tile without a mark stands in the middle.
    func testTheWordUnderAFigureStartsWithIt() throws {
        for (state, surface) in try Self.states() where [.unreadable, .nothing, .reading, .paidUse, .amount].contains(state) {
            for (side, left, baseline) in [(48, 5, 43), (56, 6, 50), (64, 7, 57)] as [(CGFloat, CGFloat, CGFloat)] {
                let row = surface.rows[0], word = try XCTUnwrap(try picture(face(surface), row, side: side).lines.first {
                    $0.text == (state == .paidUse || state == .amount ? row.detail.en : row.label.en)
                }, "\(state) \(side)")
                XCTAssertEqual(word.frame.minX, left, accuracy: 0.5, "\(state) \(side)")
                XCTAssertEqual(word.frame.minY + 0.8 * word.size, baseline, accuracy: 0.6, "\(state) \(side)")
            }
        }
        let (empty, _) = try Self.widget("widget-none")
        for side in Self.sides {
            let add = try XCTUnwrap(try picture(face(empty), empty.rows[0], side: side).lines.first { $0.text == "Add" })
            XCTAssertEqual(add.frame.midX, side / 2, accuracy: 0.5, "\(side)")
        }
    }

    /// With the percentages hidden the tile stays as it is without its number, and VoiceOver does not say it either.
    func testHiddenPercentagesLeaveTheNumberOutAndUnspoken() throws {
        let (surface, _) = try Self.widget("tile-current-s-m"), row = surface.rows[0]
        for chinese in [true, false] {
            let hidden = face(surface, chinese: chinese, showsPercentages: false), number = chinese ? row.value.zh : row.value.en
            for side in Self.sides {
                let with = try picture(face(surface, chinese: chinese), row, side: side), without = try picture(hidden, row, side: side)
                XCTAssertEqual(with.texts.filter { $0 != number && $0 != "%" }, without.texts, "\(side)")
            }
            let spoken = hidden.tiles.facts[0].spoken
            XCTAssertFalse(spoken.contains(number), spoken)
            XCTAssertFalse(spoken.contains("%"), spoken)
            XCTAssertTrue(spoken.hasPrefix(chinese ? row.name.zh : row.name.en), spoken)
        }
    }

    /// The strings the widget reports as painted are the face's, a number together with its unit.
    func testTheWidgetReportsWhatTheFacePaints() throws {
        for (scene, expected) in [("widget-overflow", ["64%", "周", "+2"]), ("tile-used-up", ["5.9天", "恢复"]), ("tile-overage", ["5.9天", "恢复", "超额"])] {
            for side in Self.sides {
                let (surface, now) = try Self.widget(scene), view = DockInstrumentView(frame: .zero)
                defer { view.dispose() }
                try apply(surface, to: view, now: now, side: side, chinese: true)
                var failure: Error?
                let strings = view.teStringsPaintedForChecks { do { _ = try rendered(view) } catch { failure = error } }
                if let failure { throw failure }
                for text in expected { XCTAssertTrue(strings.contains(text), "\(scene) \(side): \(text) in \(strings)") }
                XCTAssertFalse(strings.contains("%"), scene)
                XCTAssertFalse(strings.contains("其余"), "+N stands alone")
            }
        }
    }

    /// The bar of each size: its left edge, the pitch of its cells and its centre.
    private static let bars: [(side: CGFloat, left: CGFloat, pitch: CGFloat, width: CGFloat, middle: CGFloat)] =
        [(48, 5, 3, 35, 40.5), (56, 6, 3.75, 44, 47), (64, 7, 4, 47, 53.5)]

    /// A run-out keeps its white number on black and gets a "!"; there is no inverted band. The pace tick crosses the bar
    /// with a dark gap on each side.
    func testARunOutIsABadgeAndThePaceTickCrossesTheBar() throws {
        let (surface, _) = try Self.widget("tile-current-s-m"), face = face(surface)
        XCTAssertTrue(surface.rows.contains { $0.mark == .inverted })
        for at in Self.bars {
            for row in surface.rows {
                let picture = try picture(face, row, side: at.side), bar = try XCTUnwrap(row.bar), needle = try XCTUnwrap(bar.needle)
                let place = "\(row.name.en) at \(at.side)"
                XCTAssertEqual(picture.texts.contains("!"), row.mark == .inverted, place)
                XCTAssertEqual(picture.lines.first { $0.text == row.value.en }?.white, true, place)
                XCTAssertLessThan(picture.red(3, at.side / 2 + 2), 20, "\(place): the tile stays black beside the number")
                let tick = at.left + at.width * CGFloat(needle)
                for cell in 0..<12 {
                    let x = at.left + CGFloat(cell) * at.pitch + 1
                    if abs(x - tick) < 2.5 { continue }
                    let level = picture.red(x, at.middle)
                    if cell < bar.lit { XCTAssertGreaterThan(level, 200, "\(place) cell \(cell)") }
                    else { XCTAssertLessThan(level, 90, "\(place) cell \(cell)") }
                }
                for y: CGFloat in [-2.25, 0, 2.25] { XCTAssertGreaterThan(picture.red(tick, at.middle + y), 150, "\(place) at \(y)") }
                for side: CGFloat in [-1.25, 1.25] { XCTAssertLessThan(picture.red(tick + side, at.middle), 60, "\(place): the gap") }
            }
        }
    }

    /// `tile-peak` (#3272): with a third left the four lit cells are solid and the hatch lies on the eight empty ones, at
    /// every size, and nothing stands beside the bar.
    func testAPeakHatchesTheUnlitCellsOnly() throws {
        let (scene, _) = try Self.widget("tile-peak")
        let surface = try editedTEWidget(scene) { rows in
            var bar = try XCTUnwrap(rows[0]["bar"] as? [String: Any])
            bar.removeValue(forKey: "needle")
            rows[0]["bar"] = bar
        }
        let calm = try editedTEWidget(surface) { rows in rows[0]["peak"] = false }
        XCTAssertTrue(surface.rows[0].peak)
        XCTAssertEqual(surface.rows[0].bar?.lit, 4, "33 % left")
        for at in Self.bars {
            func levels(_ picture: Picture, cell: Int) -> [Int] {
                let left = at.left + CGFloat(cell) * at.pitch
                return stride(from: left + 0.5, to: left + at.pitch - 1, by: 0.5).flatMap { x in
                    stride(from: at.middle - 1, to: at.middle + 1.5, by: 0.5).map { y in picture.red(x, y) }
                }
            }
            /// The pixels that lie wholly inside the cell: at M a cell is 2.75 pt wide and its last half point is a blend.
            func inside(_ picture: Picture, cell: Int) -> [Int] {
                let left = at.left + CGFloat(cell) * at.pitch, right = left + at.pitch - 1
                return stride(from: (left * 2).rounded(.up) / 2, through: right - 0.5, by: 0.5).flatMap { x in
                    stride(from: at.middle - 1, to: at.middle + 1.5, by: 0.5).map { y in picture.red(x, y) }
                }
            }
            let hatched = try picture(face(surface), surface.rows[0], side: at.side), plain = try picture(face(calm), calm.rows[0], side: at.side)
            for cell in 0..<12 {
                let peak = levels(hatched, cell: cell), rest = levels(plain, cell: cell), place = "\(at.side), cell \(cell)"
                if cell < 4 {
                    XCTAssertEqual(peak, rest, "\(place): a lit cell is solid")
                    XCTAssertGreaterThan(try XCTUnwrap(inside(hatched, cell: cell).min()), 200, place)
                } else {
                    XCTAssertGreaterThan(try XCTUnwrap(peak.max()), 100, place)
                    XCTAssertLessThan(try XCTUnwrap(rest.max()), 90, place)
                }
            }
            for x in stride(from: at.left + at.width + 1, to: at.side - 2, by: 1.5) {
                XCTAssertLessThan(hatched.red(x, at.middle), 20, "\(at.side): nothing right of the bar")
            }
        }
    }

    /// `tile-old`: a kept number or wallet amount is grey beside "old", its mark stays white, and "?" stands there only
    /// where the engine says that the user has to act.
    func testAKeptReadingIsGreyBesideItsWord() throws {
        let kept = try Self.widget("tile-failed-must-act-kept-reading").0
        let current = try Self.widget("tile-prepaid").0
        let wallet = try teWidgetScene("wallet_kept")
        for surface in [current, wallet] {
            let row = try XCTUnwrap(surface.rows.first { $0.rowId == "deepseek" })
            for chinese in [true, false] {
                for side in Self.sides {
                    let drawn = try picture(face(surface, chinese: chinese), row, side: side)
                    XCTAssertTrue(drawn.texts.contains("$18.46"), "\(drawn.texts)")
                    assertLaidOut(drawn, side, "\(row.tile) \(side) zh \(chinese)")
                }
            }
        }
        XCTAssertEqual(kept.rows.filter { $0.mark == .question }.count, 1, "one of them needs the user")
        for row in kept.rows + wallet.rows {
            for chinese in [true, false] {
                for side in Self.sides {
                    let picture = try picture(face(kept, chinese: chinese), row, side: side), place = "\(row.name.en) \(side) zh \(chinese)"
                    XCTAssertEqual(picture.lines.first { $0.text == (chinese ? row.value.zh : row.value.en) }?.white, false, place)
                    XCTAssertTrue(picture.texts.contains(chinese ? "旧" : "old"), "\(place): \(picture.texts)")
                    XCTAssertEqual(picture.texts.contains("?"), row.mark == .question, place)
                    XCTAssertFalse(picture.texts.contains("!"), place)
                    if side == 56 { XCTAssertGreaterThan(brightestMark(picture), 230, "\(place): the mark stays white") }
                }
            }
        }
    }

    /// `wallet_kept` (#3744): a kept wallet keeps the word under its amount, whole and where the current tile has it.
    func testAKeptWalletKeepsItsWordWhereTheCurrentOneHasIt() throws {
        let current = try Self.widget("tile-prepaid").0, now = try XCTUnwrap(current.rows.first { $0.tile == .amount })
        let wallet = try teWidgetScene("wallet_kept")
        XCTAssertEqual(wallet.rows.map(\.tile), [.kept])
        // As after a failure that the user must act on, and as one of two of its provider.
        let asks = try ["$18.46", "$88.88", "$40.00"].map { amount in
            try editedTEWidget(wallet) { rows in
                rows[0]["mark"] = "question"
                rows[0]["needsUser"] = true
                rows[0]["value"] = ["en": amount, "zh": amount]
            }
        }
        let twin = try editedTEWidget(wallet) { rows in rows[0]["plan"] = ["en": "Pro", "zh": "Pro"] }
        for chinese in [true, false] {
            let word = chinese ? "余额" : "Balance", old = chinese ? "旧" : "old"
            for side in Self.sides {
                let there = try XCTUnwrap(try picture(face(current, chinese: chinese), now, side: side).lines.first { $0.text == word },
                                          "\(side) zh \(chinese)")
                // At small the twin's plan word takes the place of "old".
                let cases = [(wallet, true), (twin, side > 48)] + asks.map { ($0, true) }
                for (surface, saysOld) in cases {
                    let row = surface.rows[0], place = "\(side) zh \(chinese) \(row.plan.en) \(row.mark) \(row.value.en)"
                    let drawn = try picture(face(surface, chinese: chinese), row, side: side)
                    let here = try XCTUnwrap(drawn.lines.first { $0.text == word }, "\(place): \(drawn.texts)")
                    XCTAssertFalse(here.cut, place)
                    XCTAssertEqual(here.frame, there.frame, place)
                    XCTAssertEqual(drawn.texts.contains(old), saysOld, "\(place): \(drawn.texts)")
                    let amount = try XCTUnwrap(drawn.lines.first { $0.text == row.value.en }, place)
                    if let badge = drawn.lines.first(where: { $0.text == "?" }) {
                        XCTAssertLessThanOrEqual(amount.frame.maxX, badge.frame.minX, place)
                        XCTAssertFalse(badge.frame.intersects(here.frame), place)
                    }
                    assertLaidOut(drawn, side, place)
                    XCTAssertEqual(drawn.texts.contains("?"), row.mark == .question, place)
                }
            }
        }
    }

    /// The shared Glance scene has spend, but the widget has no wallet balance for this account.
    func testATileWithoutABalanceShowsADashAndOmitsSpend() throws {
        let surface = try teWidgetScene("spent_today")
        let row = try XCTUnwrap(surface.rows.first { $0.memberId == "0000000000000001" })
        XCTAssertEqual(row.tile, .nothing)
        for chinese in [true, false] {
            let face = face(surface, chinese: chinese), today = chinese ? "今天" : "today"
            for side in Self.sides {
                let texts = try picture(face, row, side: side).texts
                XCTAssertTrue(texts.contains("—"), "\(side)")
                XCTAssertFalse(texts.contains(today), "\(side)")
            }
            let spoken = try XCTUnwrap(face.tiles.facts.first { $0.tile == .subscription(row.memberId) }).spoken
            XCTAssertFalse(spoken.contains(today), spoken)
            XCTAssertFalse(spoken.contains("$"), spoken)
        }
    }

    /// The 3 pt core stays in place. Only the Deck's two glows may reach beyond it.
    func testTheRunningLampHasTheDeckGlowWithoutMovingTheWords() throws {
        for name in ["tile-running", "tile-counted-used"] {
            let (surface, _) = try Self.widget(name)
            for side in Self.sides {
                let dot = TEWidgetTileLayout.of(side: side).lampRect
                let lit = try picture(face(surface), surface.rows[0], side: side, moment: .init(lamp: 1))
                let dark = try picture(face(surface), surface.rows[0], side: side)
                assertLaidOut(lit, side, name)
                XCTAssertEqual(lit.lines, dark.lines, "\(name) \(side): the lamp moves no word")
                XCTAssertGreaterThan(lit.red(dot.midX, dot.midY), 200, "\(name) \(side)")
                for distance: CGFloat in [2, 4] {
                    XCTAssertGreaterThan(lit.red(dot.midX, dot.midY - distance), dark.red(dot.midX, dot.midY - distance))
                }
                let reach = CGFloat(try XCTUnwrap(TEDesignParams.LampInk.radii.last))
                for y in stride(from: CGFloat(0.25), to: side, by: 0.5) {
                    for x in stride(from: CGFloat(0.25), to: side, by: 0.5) where hypot(x - dot.midX, y - dot.midY) > reach && lit.red(x, y) != dark.red(x, y) {
                        return XCTFail("\(name) \(side): the lamp reaches \(x), \(y)")
                    }
                }
            }
        }
    }

    /// The lamp of a running subscription at each size, beside a plan word, and a tile in paid use.
    func testTheLampStandsBesideTheWordsAndPaidUseHasNoBar() throws {
        let (scene, _) = try Self.widget("tile-current-s-m")
        let surface = try editedTEWidget(scene) { rows in rows[0]["plan"] = ["en": "Max 20x", "zh": "Max 20x"] }
        let (paid, _) = try Self.widget("tile-overage"), index = try XCTUnwrap(paid.rows.firstIndex { $0.tile == .paidUse })
        let last = paid.rows[index]
        let barless = try editedTEWidget(paid) { rows in rows[index].removeValue(forKey: "bar") }.rows[index]
        XCTAssertNotNil(last.bar); XCTAssertNil(barless.bar)
        for (side, x, y) in [(48, 43, 5), (56, 50, 6), (64, 57, 7)] as [(CGFloat, CGFloat, CGFloat)] {
            for chinese in [true, false] {
                let first = try picture(face(surface, chinese: chinese), surface.rows[0], side: side, moment: .init(lamp: 1))
                assertLaidOut(first, side, "twin", free: ["Max 20x"])
                XCTAssertTrue(first.texts.contains("Max 20x"))
                XCTAssertEqual(first.texts.contains(chinese ? "5时" : "5h"), side > 48, "\(side)")
                XCTAssertGreaterThan(first.red(x, y), 200, "\(side): the running lamp")
                let word = try XCTUnwrap(first.lines.first { $0.text == "Max 20x" })
                // The upper of two words stops before the lamp; the only one of small has its full room and stands under it.
                let lamp = TEWidgetTileLayout.of(side: side).lampRect
                if side > 48 { XCTAssertLessThanOrEqual(word.frame.maxX, lamp.minX, "\(side)") }
                else { XCTAssertGreaterThanOrEqual(word.frame.minY, lamp.maxY, "\(side)") }
                let second = try picture(face(paid, chinese: chinese), last, side: side)
                let bar = try XCTUnwrap(Self.bars.first { $0.side == side })
                // `tile-overage`: the time until the quota is back, and a word in place of the bar (design ruling on #3331).
                let place = "paid use \(side) zh \(chinese)"
                let without = try picture(face(paid, chinese: chinese), barless, side: side)
                XCTAssertFalse(TEWidgetTileLayout.parts(last, size: TEWidgetTileLayout.of(side: side).size, showsNumbers: true).contains(.bar), place)
                XCTAssertEqual(second.texts, without.texts, place)
                XCTAssertEqual(second.texts, chinese ? ["恢复", "5.9", "天", "超额"] : ["back", "5.9", "d", "Overage"], place)
                for y in stride(from: 0, to: side, by: 0.5) {
                    for x in stride(from: 0, to: side, by: 0.5) where second.red(x, y) != without.red(x, y) {
                        return XCTFail("\(place): the bar changes the tile at \(x), \(y)")
                    }
                }
                XCTAssertLessThan(second.red(bar.left + bar.width - 1, bar.middle), 20, "no bar in paid use")
                XCTAssertLessThan(second.red(x, y), 20, "no lamp without activity")
            }
        }
    }

    /// The fill after a confirmed reset (#2392) replaces the lit segments while it runs.
    func testABarFillsFromTheMomentItIsGiven() throws {
        let (surface, _) = try Self.widget("tile-refill")
        for at in Self.bars {
            let filling = try picture(face(surface), surface.rows[0], side: at.side,
                                      moment: .init(fill: [1, 0.5] + [Double](repeating: 0, count: 10)))
            func level(_ cell: CGFloat) -> Int { filling.red(at.left + cell * at.pitch + 1, at.middle) }
            XCTAssertGreaterThan(level(0), 200, "\(at.side)")
            XCTAssertGreaterThan(level(1), 100, "\(at.side)")
            XCTAssertLessThan(level(1), 200, "\(at.side)")
            XCTAssertLessThan(level(2), 90, "\(at.side)")
        }
    }

    /// A fill ends on the cells the bar rests on.
    func testARefillAndTheRestingBarCountTheSameCells() throws {
        let (surface, _) = try Self.widget("tile-refill")
        let row = try XCTUnwrap(surface.rows.first { $0.refill != nil })
        let lit = try XCTUnwrap(row.bar?.lit)
        XCTAssertEqual(lit, 12)
        XCTAssertEqual(face(surface).tiles.facts.first { $0.tile == .subscription(row.memberId) }?.cells, lit)
    }

    /// #2777: a reading that ended while the widget is held keeps its mark and loses everything else.
    func testAnEndedReadingKeepsOnlyItsMark() throws {
        let (surface, _) = try Self.widget("tile-current-s-m")
        for side in Self.sides {
            XCTAssertEqual(try picture(face(surface), surface.rows[0], side: side, moment: .init(ended: true)).texts, [], "\(side)")
        }
    }

    // MARK: On the widget

    private func apply(_ surface: WireSurface, to view: DockInstrumentView, now: Date, side: CGFloat = 56, chinese: Bool = false,
                       dark: Bool = true, horizontal: Bool = false, deckOpen: Bool = false, unread: Bool = false,
                       hovered: String? = nil, showsPercentages: Bool = true) throws {
        try view.applyTEWidget(face(surface, chinese: chinese, showsPercentages: showsPercentages).tiles, rows: Self.readings(surface, now: now),
                               layout: TEWidgetLayout(side: side, count: surface.rows.count, horizontal: horizontal), dark: dark,
                               locale: chinese ? "zh-Hans" : "en", topMark: nil, now: now, deckOpen: deckOpen, unread: unread,
                               showsPercentages: showsPercentages, hoveredID: hovered, font: StaticDockPreviewHost.teWidgetFont)
    }

    private func nodes(_ view: DockInstrumentView) -> [String: NSAccessibilityElement] {
        let all = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
        return Dictionary(uniqueKeysWithValues: all.map { ($0.accessibilityIdentifier() ?? "", $0) })
    }

    private func rendered(_ view: DockInstrumentView) throws -> NSBitmapImageRep { try Self.rendered(view) }
    private static func rendered(_ view: DockInstrumentView, scale: CGFloat = 1, waitForPlate: Bool = true) throws -> NSBitmapImageRep {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width * scale), height: Int(view.bounds.height * scale),
            bitsPerComponent: 8, bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height * scale)
        context.scaleBy(x: scale, y: -scale)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        if waitForPlate { TECompactPlate.withFinishedPictures { view.draw(view.bounds) } }
        else { view.draw(view.bounds) }
        return NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
    }

    func testDeckPrewarmFollowsDeliveryOrFirstDrawAndKeepsAnEarlyClick() async throws {
        _ = NSApplication.shared
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let package = root.appendingPathComponent("ModelPlan.app")
        let contents = package.appendingPathComponent("Contents")
        try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        try PropertyListSerialization.data(fromPropertyList: [CommunityConsentBundleIdentity.ownerTestKey: true],
                                           format: .xml, options: 0).write(to: contents.appendingPathComponent("Info.plist"))
        let bundle = root.appendingPathComponent("page")
        try FileManager.default.createDirectory(at: bundle, withIntermediateDirectories: true)
        let html = Data("<!doctype html><title>deck</title>".utf8)
        try html.write(to: bundle.appendingPathComponent("index.html"))
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schemaVersion": 1, "edition": "community", "interfaceOnly": true,
            "files": ["index.html": VerifiedCockpitBundle.digest(html)]])
        try manifest.write(to: bundle.appendingPathComponent("bundle-manifest.json"))
        let verified = try VerifiedCockpitBundle(root: bundle, manifestSHA256: VerifiedCockpitBundle.digest(manifest))
        let settings = try SettingsStore(url: root.appendingPathComponent("settings.json"))

        for (scene, shown, click, missingDelivery) in [
            ("tile-current-s-m", false, false, false), ("widget-none", true, false, false),
            ("tile-current-s-m", true, false, false), ("tile-current-s-m", true, true, false),
            ("tile-current-s-m", true, false, true)
        ] {
            let (surface, now) = try Self.widget(scene)
            let (rows, _) = try WidgetTableRow.live(WidgetTableRow.scene(scene))
            let view = DockInstrumentView(frame: .zero)
            let owner = CockpitConsoleOwner(bundle: package, settingsStore: settings)
            XCTAssertTrue(owner.usesTE)
            owner.hasVisibleWidgetRows = { shown && view.hasTEWidgetRows }
            view.onFirstTERowsDrawn = { [weak owner] in owner?.widgetRowsDrawn() }
            let coordinator = EngineCockpitCoordinator { [weak owner] context in
                guard let owner else { throw CockpitBridgeError.unavailable }
                return owner.makePage(context: context, verified: verified)
            }
            owner.coordinator = coordinator
            let store = EngineStore()
            let client = WP15Engine(store: store, rows: rows)
            coordinator.bind(client: client)
            defer { coordinator.close(); view.dispose(); withExtendedLifetime(client) {} }
            let fanout = CockpitStoreFanout(store: store, cockpit: coordinator, owner: owner)
            let context = EngineDeliveryContext(sessionID: "s-" + UUID().uuidString.lowercased(),
                                                floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
            await fanout.consume(.context(context))
            if click {
                coordinator.open()
                XCTAssertTrue(coordinator.presented)
                XCTAssertNotNil(owner.currentPage)
            }
            owner.startPrewarm(applied: { nil })
            owner.releasePrewarm()
            let end = ContinuousClock.now + .seconds(2)
            while !owner.bundleReadyForPrewarm && ContinuousClock.now < end { await Task.yield() }
            XCTAssertTrue(owner.bundleReadyForPrewarm)
            XCTAssertFalse(coordinator.prewarmEnabled)
            if click { XCTAssertTrue(try XCTUnwrap(owner.currentPage).keepClearedPageAfterClose) }
            if missingDelivery {
                let deadline = ContinuousClock.now + .seconds(7)
                while !coordinator.prewarmEnabled && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertTrue(coordinator.prewarmEnabled)
                continue
            }
            try apply(surface, to: view, now: now)
            XCTAssertEqual(view.hasTEWidgetRows, scene != "widget-none")
            let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                                                       consentGeneration: 1, data: rows), delivery: context)
            await fanout.consume(.rowsChanged(reply, invalidRowCount: rows.projection.invalidRowCount))
            XCTAssertEqual(coordinator.prewarmEnabled, !shown || scene == "widget-none")
            if shown && scene != "widget-none" {
                view.tePlate = TECompactPlate { _, _ in }
                _ = try Self.rendered(view, waitForPlate: false)
                XCTAssertTrue(view.isWaitingForTEPlate)
                XCTAssertTrue(coordinator.prewarmEnabled)
            }
        }
    }

    func testOnlyTheCurrentPlateCanReplaceTheLastFinishedPicture() throws {
        let (surface, now) = try Self.widget("tile-current-s-m")
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        var completions: [@MainActor (NSImage?) -> Void] = []
        view.tePlate = TECompactPlate { _, completed in completions.append(completed) }
        func draw(_ side: CGFloat, dark: Bool = false, edge: DockEdge? = nil) throws -> NSImage? {
            try apply(surface, to: view, now: now, side: side, dark: dark)
            view.setTEWidgetDockedEdge(edge)
            _ = try Self.rendered(view, waitForPlate: false)
            return view.tePlateForChecks
        }
        XCTAssertNil(try draw(48))
        XCTAssertNil(try draw(48))
        XCTAssertEqual(completions.count, 1)
        let original = NSImage(size: view.bounds.size)
        completions[0](original)
        XCTAssertTrue(try draw(56) === original)
        let obsolete = NSImage(size: view.bounds.size)
        XCTAssertTrue(try draw(64) === original)
        XCTAssertTrue(try draw(64, dark: true) === original)
        XCTAssertTrue(try draw(64, dark: true, edge: .right) === original)
        XCTAssertEqual(completions.count, 5)
        view.needsDisplay = false
        completions[1](obsolete)
        completions[2](nil)
        XCTAssertFalse(view.needsDisplay)
        XCTAssertTrue(view.isWaitingForTEPlate)
        let current = NSImage(size: view.bounds.size)
        completions[4](current)
        XCTAssertTrue(view.needsDisplay)
        completions[3](original)
        XCTAssertTrue(try draw(64, dark: true, edge: .right) === current)
        XCTAssertFalse(view.isWaitingForTEPlate)
    }

    func testRowsAndInputWorkWhileTheFirstPlateNeverFinishes() throws {
        let (surface, now) = try Self.widget("tile-current-s-m")
        let row = try XCTUnwrap(surface.rows.first)
        for dark in [false, true] {
            let view = DockInstrumentView(frame: .zero)
            defer { view.dispose() }
            var requests = 0
            view.tePlate = TECompactPlate { _, _ in requests += 1 }
            var draws = 0
            view.onFirstTERowsDrawn = { draws += 1 }
            try apply(surface, to: view, now: now, dark: dark)
            var bitmap: NSBitmapImageRep?
            let words = view.teStringsPaintedForChecks {
                bitmap = try? Self.rendered(view, waitForPlate: false)
            }
            let picture = try XCTUnwrap(bitmap)
            let body = try XCTUnwrap(picture.colorAt(x: 1, y: Int(view.bounds.height) - 14)?.usingColorSpace(.sRGB))
            XCTAssertEqual(body.alphaComponent, 1)
            let flat = try XCTUnwrap(TEAluminium.finish(dark: dark).middle.usingColorSpace(.sRGB))
            XCTAssertEqual(body.redComponent, flat.redComponent, accuracy: 1 / 255)
            XCTAssertEqual(try XCTUnwrap(picture.colorAt(x: 0, y: 0)).alphaComponent, 0)
            XCTAssertTrue(words.contains(row.value.en + row.unit.en))
            XCTAssertNil(view.tePlateForChecks)
            XCTAssertTrue(view.isWaitingForTEPlate)
            XCTAssertNotNil(view.interactionAnchor(row.memberId))
            view.setTEWidgetPointed(row.memberId)
            XCTAssertEqual(view.tePointedIDForChecks, row.memberId)
            _ = try Self.rendered(view, waitForPlate: false)
            XCTAssertEqual(requests, 1)
            XCTAssertEqual(draws, 1)
        }
    }

    /// New numbers, another language, the lamp and the hover reuse the shell; only its geometry or finish draws a new one.
    func testTheShellIsDrawnAgainOnlyForAnotherGeometryOrFinish() throws {
        guard MTLCreateSystemDefaultDevice() != nil else { throw XCTSkip("No Metal device") }
        let (normal, now) = try Self.widget("tile-current-s-m"), used = try Self.widget("tile-old").0
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        func shell() throws -> NSImage {
            _ = try rendered(view)
            return try XCTUnwrap(view.tePlateForChecks, "the shell is rendered")
        }
        try apply(normal, to: view, now: now)
        let first = try shell()
        let changed = try editedTEWidget(normal) { rows in rows[0]["value"] = ["en": "12", "zh": "12"] }
        for chinese in [true, false] {
            try apply(changed, to: view, now: now, chinese: chinese, deckOpen: chinese, unread: !chinese,
                      hovered: normal.rows[0].memberId)
            XCTAssertTrue(try shell() === first, "the screens and the lamp never draw the shell again")
        }
        try apply(normal, to: view, now: now, dark: false)
        let silver = try shell()
        XCTAssertFalse(silver === first, "another finish")
        try apply(used, to: view, now: now, dark: false)
        let shorter = try shell()
        XCTAssertFalse(shorter === silver, "another number of tiles")
        try apply(used, to: view, now: now, dark: false, horizontal: true)
        XCTAssertFalse(try shell() === shorter, "another direction")
    }

    func testHorizontalWidgetShowsBothGlassEdgesOnAllThreeCells() throws {
        let (surface, now) = try Self.widget("tile-used-up")
        XCTAssertEqual(surface.rows.count, 3)
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        for dark in [false, true] {
            func plate(horizontal: Bool) throws -> NSBitmapImageRep {
                try apply(surface, to: view, now: now, dark: dark, horizontal: horizontal)
                _ = try Self.rendered(view, scale: 2)
                let image = try XCTUnwrap(view.tePlateForChecks, "The picture test requires a Metal-rendered plate")
                return NSBitmapImageRep(cgImage: try XCTUnwrap(image.cgImage(forProposedRect: nil, context: nil, hints: nil)))
            }
            func pixel(_ image: NSBitmapImageRep, _ x: Int, _ y: Int) -> [Int] {
                var rgba = [Int](repeating: 0, count: 4)
                image.getPixel(&rgba, atX: x, y: y)
                return rgba
            }
            let vertical = try plate(horizontal: false)
            let reference = TEWidgetLayout(side: 56, count: 3)
            let upper = pixel(vertical, 56, Int(reference.tiles[0].minY * 2))
            let lower = pixel(vertical, 56, Int(reference.tiles[2].maxY * 2) - 1)
            let glass = pixel(vertical, 56, Int(reference.tiles[1].midY * 2))
            XCTAssertNotEqual(upper, glass)
            XCTAssertNotEqual(lower, glass)

            let horizontal = try plate(horizontal: true)
            for cell in TEWidgetLayout(side: 56, count: 3, horizontal: true).tiles {
                let x = Int(cell.midX * 2)
                XCTAssertEqual(pixel(horizontal, x, 0), upper, "upper edge at \(x), dark=\(dark)")
                XCTAssertEqual(pixel(horizontal, x, horizontal.pixelsHigh - 1), lower, "lower edge at \(x), dark=\(dark)")
            }
        }
    }

    /// The one orange line and the lit cell of #2645 belong to the widget, whoever draws the tile.
    func testTheOrangeLineAndTheLitCellStayWithTheWidget() throws {
        let (surface, now) = try Self.widget("tile-orange-line")
        let view = DockInstrumentView(frame: .zero), id = surface.rows[1].memberId
        defer { view.dispose() }
        try apply(surface, to: view, now: now)
        XCTAssertEqual(view.teTilesForChecks.count, surface.rows.count)
        let tile = try XCTUnwrap(view.interactionAnchor(id))
        func pixel(_ x: CGFloat, _ y: CGFloat) throws -> [Int] {
            var samples = [Int](repeating: 0, count: 4)
            try rendered(view).getPixel(&samples, atX: Int(tile.minX + x), y: Int(tile.minY + y))
            return samples
        }
        let still = try pixel(4, 40)
        XCTAssertLessThan(try pixel(1, 28)[0], 90)
        view.setTEWidgetPointed(id)
        XCTAssertGreaterThan(try pixel(4, 40)[0], still[0] + 10)
        view.setTEWidgetPointed(nil)
        view.setTEWidgetDeck(showing: true, subscriptionID: id)
        let line = try pixel(1, 28)
        XCTAssertGreaterThan(line[0], 200)
        XCTAssertLessThan(line[2], 120)
    }

    /// Every slot does the same for the pointer and for VoiceOver, and VoiceOver reads the engine's sentence.
    func testEverySlotAnswersThePointerAndVoiceOver() throws {
        let (surface, now) = try Self.widget("widget-overflow")
        for (side, chinese, shows) in [(48, true, true), (48, false, false), (56, true, true), (56, false, true), (64, true, false),
                                       (64, false, true)] as [(CGFloat, Bool, Bool)] {
            let view = DockInstrumentView(frame: .zero)
            defer { view.dispose() }
            var actions: [DockInstrumentAction] = [], deck: [CGRect] = []
            view.onAction = { actions.append($0) }
            view.teRestRequested = { deck.append($0); return true }
            try apply(surface, to: view, now: now, side: side, chinese: chinese, showsPercentages: shows)
            let tiles = TEWidgetLayout(side: side, count: 8).tiles, nodes = nodes(view)
            XCTAssertEqual(tiles.count, surface.rows.count)
            for (row, tile) in zip(surface.rows, tiles) {
                let rest = row.kind == .rest, key = rest ? "dock.overflow" : "dock.subscription." + row.memberId
                let node = try XCTUnwrap(nodes[key], key), said = shows ? row.spoken : row.spokenPlain ?? row.spoken
                XCTAssertEqual(node.accessibilityLabel(), chinese ? said.zh : said.en)
                XCTAssertNil(node.accessibilityValue(), "the sentence has the number")
                XCTAssertEqual(node.accessibilityRole(), .button)
                actions = []
                deck = []
                XCTAssertTrue(view.performPointerPress(atLocal: CGPoint(x: tile.midX, y: tile.midY)), key)
                XCTAssertTrue(node.accessibilityPerformPress(), key)
                XCTAssertEqual(actions, rest ? [] : [.subscription(row.memberId), .subscription(row.memberId)])
                XCTAssertEqual(deck, rest ? [tile, tile] : [])
            }
        }
    }

    func testTheAddSlotAnswersThePointerAndVoiceOver() throws {
        let (surface, now) = try Self.widget("a11y-key-and-add")
        let row = try XCTUnwrap(surface.rows.first)
        for side in Self.sides {
            for chinese in [true, false] {
                let view = DockInstrumentView(frame: .zero)
                defer { view.dispose() }
                var added = 0
                view.onEmptyAction = { added += 1; return true }
                try apply(surface, to: view, now: now, side: side, chinese: chinese)
                let node = try XCTUnwrap(nodes(view)["dock.empty"]), tile = try XCTUnwrap(TEWidgetLayout(side: side, count: 1).tiles.first)
                XCTAssertEqual(node.accessibilityLabel(), chinese ? row.spoken.zh : row.spoken.en)
                XCTAssertTrue(view.performPointerPress(atLocal: CGPoint(x: tile.midX, y: tile.midY)))
                XCTAssertTrue(node.accessibilityPerformPress())
                XCTAssertEqual(added, 2)
            }
        }
    }

    /// The tiles, their order and their words come from the engine alone: readings that say something else change nothing,
    /// and a tile stands without a reading of its own.
    func testTheReadingsNeverDecideATile() throws {
        let (surface, now) = try Self.widget("widget-overflow")
        for rows in [[], Array(try Self.readings(surface, now: now).reversed())] {
            let view = DockInstrumentView(frame: .zero)
            defer { view.dispose() }
            let tiles = face(surface).tiles
            try view.applyTEWidget(tiles, rows: rows, layout: TEWidgetLayout(side: 56, count: 8), dark: true, locale: "en", topMark: nil,
                                   now: now, deckOpen: false, font: StaticDockPreviewHost.teWidgetFont)
            XCTAssertEqual(view.teTilesForChecks, tiles.facts)
            for (row, tile) in zip(surface.rows, TEWidgetLayout(side: 56, count: 8).tiles) where row.kind == .subscription {
                XCTAssertEqual(view.interactionAnchor(row.memberId), tile, row.name.en)
            }
        }
    }

    // MARK: In the app

    @MainActor private final class Desk {
        var pointer = CGPoint(x: 700, y: 400)
        func read() -> DockEdgeEnvironment {
            var value = normalEntryTestEnvironment()
            value.pointer = pointer
            return value
        }
    }

    /// "+N" opens the Deck with every subscription (#2624), pressed or with VoiceOver, through the real host with its card
    /// controller. Without `teRestRequested` the press only opened the list of the hidden subscriptions.
    func testTheRestTileOpensTheDeck() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("tile-face-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        // `widget-overflow` of the state table: seven tiles and one "+N", as the engine sends them.
        let (rows, finished) = try WidgetTableRow.live(WidgetTableRow.scene("widget-overflow"))
        let widget = finished.widget, desk = Desk()
        let ids = widget.rows.filter { $0.kind == .subscription }.map(\.memberId)
        XCTAssertEqual(rows.projection.rows.flatMap(\.accounts).count, 9)
        _ = try await settings.update {
            $0.size = .medium; $0.showDock = true; $0.dockEdge = .right
            $0.subscriptions = DockSubscriptionPreferences(order: ids)
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: settings,
            createsNativePanels: false, dockEnvironment: { desk.read() },
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        tearDownOnMain { app.composition.dock.close(); await app.composition.stop() }
        await app.prepare()
        let dock = app.composition.dock, view = dock.dockView
        dock.teStatedRowsForChecks = nil
        dock.cockpitEntryEnabled = true
        var requested: [String?] = []
        dock.teWidgetEntryRequested = { id, _ in requested.append(id); return true }
        app.allowDockPresentation()
        await app.composition.start()
        func until(_ message: String, _ condition: () -> Bool) async throws {
            let end = ContinuousClock.now + .seconds(10)
            while !condition(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(condition(), message)
        }
        let spoken = widget.rows.map(\.spoken.en)
        try await until("the engine's rows are on the widget") { view.teTilesForChecks.map(\.spoken) == spoken }
        XCTAssertEqual(view.presentedReadingsForChecks.count, 7)

        let tile = try XCTUnwrap(TEWidgetLayout(side: 56, count: 8).tiles.last)
        let local = CGPoint(x: tile.midX, y: tile.midY)
        let frame = try XCTUnwrap(dock.edgePresentation?.placement).frame
        let global = CGPoint(x: frame.minX + local.x, y: frame.maxY - local.y)
        desk.pointer = global
        try await until("the widget takes a press") { view.permitsAction?(.overflow, .pointer) == true }
        XCTAssertTrue(view.performPointerDown(atLocal: local, global: global))
        view.performPointerUp(atLocal: local, global: global)
        XCTAssertEqual(requested, [nil], "the pointer opens the Deck with every subscription")

        let node = try XCTUnwrap(nodes(view)["dock.overflow"])
        XCTAssertEqual(node.accessibilityLabel(), try XCTUnwrap(widget.rows.last).spoken.en)
        XCTAssertTrue(node.accessibilityPerformPress())
        XCTAssertEqual(requested, [nil, nil], "and so does VoiceOver")
        XCTAssertTrue(dock.interactionControllerForChecks?.presentation?.overflowIDs.isEmpty ?? true, "no list opens beside it")

        // With percentages hidden the same tiles stay, without their numbers.
        _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.showPercentages(false))
        try await until("the numbers leave") { view.teTilesForChecks.first?.spoken == widget.rows[0].spokenPlain?.en }
        XCTAssertEqual(view.teTilesForChecks.count, widget.rows.count)
        let words = try XCTUnwrap(view.teTileWordsForChecks(ids[0]))
        XCTAssertFalse(words.contains { $0.contains("%") }, "\(words)")
        XCTAssertTrue(words.contains(widget.rows[0].label.en), "\(words)")
    }

    /// The path through the app for the scene "unreadable": both rows are stale with a kept reading. Only the sign-in that
    /// expired asks the user.
    func testAKeptReadingReachesTheWidgetThroughTheApp() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("tile-kept-" + UUID().uuidString)
            addTeardownBlock { try? FileManager.default.removeItem(at: root) }
            let (app, view) = try await Self.launched(WidgetTableRow.scene("tile-failed-must-act-kept-reading"),
                                                      root: root, size: .medium, appearance: .day, language: language)
            var failure: Error?
            let strings = view.teStringsPaintedForChecks { do { _ = try Self.rendered(view) } catch { failure = error } }
            if let failure { throw failure }
            for id in ["0000000000000002", "0000000000000001"] {
                let left = try XCTUnwrap(view.presentedReadingsForChecks[id]?.remainingPercent, id)
                XCTAssertTrue(strings.contains("\(Int(left.rounded()))%"), "\(id): \(strings)")
            }
            XCTAssertEqual(strings.filter { $0 == "?" }.count, 1, "\(strings)")
            XCTAssertEqual(strings.filter { $0 == (language == .english ? "old" : "旧") }.count, 2, "\(strings)")
            XCTAssertFalse(strings.contains(language == .english ? "No data" : "读不到"), "\(strings)")
            // `strip-failed`: the collapsed strip marks the same one tile.
            XCTAssertEqual(view.teStripMarks().map(\.kind), [.unreadable])
            app.composition.dock.close()
            await app.composition.stop()
        }
    }

    // MARK: The pictures

    /// One engine scene and one heartbeat for all four presentations. The left crop is the actual
    /// Deck subscription key. The right side is the whole bar, including the working tile.
    static func compareLamps(into folder: URL? = nil) throws {
        let (surface, now) = try widget("tile-running")
        let rows = try readings(surface, now: now, working: true)
        let layout = TEWidgetLayout(side: 56, count: surface.rows.count)
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../desktop/shared/te/layout/deck.layout.json")
        let deck = try XCTUnwrap(TELayout.decode(Data(contentsOf: path)).surfaces.first { $0.id == "range-lever" })
        let key = try XCTUnwrap(deck.parts.first { $0.id == "key-sub-1" }).rect
        let renderer = try TEShellRenderer()
        for theme in ["silver", "black"] {
            let scene = try TEShellScene.bundled(theme)
            let origin = try XCTUnwrap(scene.uniforms["uOrigin"])
            for language in ["en", "zh"] {
                let face = TEWidgetTileFace(surface, chinese: language == "zh", zaiMarkEnabled: true)
                let view = DockInstrumentView(frame: .zero)
                defer { view.dispose() }
                try view.applyTEWidget(face.tiles, rows: rows, layout: layout, dark: theme == "black", locale: language,
                                       topMark: StaticDockPreviewHost.teWidgetTopMark, now: now, deckOpen: false)
                view.teActivityTimeForChecks = 0
                XCTAssertEqual(view.teTilesForChecks.map(\.spoken), surface.rows.map { language == "zh" ? $0.spoken.zh : $0.spoken.en })
                for (name, state) in [("off", HardwareLampState.off), ("unread", .white), ("deck-open", .orange)] {
                    view.setTEWidgetUnread(state == .white)
                    view.setTEWidgetDeckOpen(state == .orange)
                    let animator = TEShellAnimator(clock: TEManualClock())
                    animator.reduceMotion = true
                    animator.setHardwareLamps([.init(partId: "key-sub-1-lamp", state: state)], disabled: [])
                    let frame = try XCTUnwrap(animator.nextFrame())
                    for scale in [1, 2] {
                        let image = try renderer.render(scene, dpr: Double(scale), frame: frame, layout: deck).cgImage()
                        let crop = CGRect(x: (origin[0] + key.x) * Double(scale), y: (origin[1] + key.y) * Double(scale),
                                          width: key.w * Double(scale), height: key.h * Double(scale))
                        let left = try XCTUnwrap(image.cropping(to: crop))
                        let bar = try rendered(view, scale: CGFloat(scale))
                        let right = try XCTUnwrap(bar.cgImage)
                        let tile = try XCTUnwrap(layout.tiles.first)
                        let dot = TEWidgetTileLayout.of(side: tile.width).lampCenter
                        let working = try XCTUnwrap(bar.colorAt(x: Int((tile.minX + dot.x) * CGFloat(scale)),
                                                              y: Int((tile.minY + dot.y) * CGFloat(scale))))
                        XCTAssertGreaterThan(working.redComponent, 0.8, "\(theme) \(language) \(name) \(scale)x")
                        if let folder {
                            let file = "lamps-\(name)-\(theme)-\(language)-\(scale)x.png"
                            try writeComparison(left, right, to: folder.appendingPathComponent(file))
                        }
                    }
                }
            }
        }
    }

    private static func writeComparison(_ key: CGImage, _ bar: CGImage, to file: URL) throws {
        let gap = 8
        let context = try XCTUnwrap(CGContext(data: nil, width: key.width + gap + bar.width, height: bar.height,
            bitsPerComponent: 8, bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(key, in: CGRect(x: 0, y: bar.height - key.height, width: key.width, height: key.height))
        context.draw(bar, in: CGRect(x: key.width + gap, y: 0, width: bar.width, height: bar.height))
        let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: file)
    }

    func testDeckAndQuotaBarLampsAtBothScales() throws {
        try Self.compareLamps()
    }

    /// Stable picture names. The two extra pictures exercise a multiple-lane peak and a kept reading in counted mode.
    private static let captureScenes = ["normal", "used_up", "used_up_unknown", "paid_use", "unreadable", "old", "months", "twins",
                                        "eight", "nine", "empty", "peak", "counted_used", "peak_third", "spent_today", "all_hidden",
                                        "loading", "causes", "kept_used"]

    /// The pictures of the design capture scenario `widget-medium-face` (desktop/native/tools/ci/design-captures.d/widget-medium-face.json),
    /// at the three sizes. The app gets one scene's readings and its finished rows through its normal entry.
    static func drawCaptureScenes(into folder: URL) async throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        XCTAssertEqual(captureScenes.count, WidgetTableRow.captureRows.count)
        for (picture, row) in zip(captureScenes, WidgetTableRow.captureRows) {
            let name = row.isEmpty ? picture : try WidgetTableRow.scene(row)
            for (sizeName, size) in [("small", SettingsSize.small), ("medium", .medium), ("large", .large)] {
                for (finish, appearance) in [("silver", SettingsTheme.day), ("black", .night)] {
                    for (locale, language) in [("en", SettingsLanguage.english), ("zh", .chinese)] {
                        let bitmap = try await captured(name, size: size, appearance: appearance, language: language)
                        let file = "widget-\(sizeName)-\(picture.replacingOccurrences(of: "_", with: "-"))-\(finish)-\(locale).png"
                        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: folder.appendingPathComponent(file))
                    }
                }
            }
        }
    }

    /// The app with one scene's readings and its finished rows, once the widget draws them.
    private static func launched(_ name: String, root: URL, size: SettingsSize, appearance: SettingsTheme,
                                 language: SettingsLanguage) async throws
        -> (EngineDockMenuApplication, DockInstrumentView) {
        let (rows, finished) = try WidgetTableRow.live(name), shown = finished.widget.rows.filter { $0.kind == .subscription }.map(\.memberId)
        let hidden = rows.projection.rows.flatMap(\.accounts).compactMap(\.subscriptionRef).filter { !shown.contains($0) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = size; p.language = language
            p.te.appearance = appearance; p.showPercentages = true
            if ["counted_used", "kept_used"].contains(name) { p.percentageMode = .used }
            // The engine's own order, so the tiles stand as in the scene and the same ones are behind "+N".
            p.subscriptions = DockSubscriptionPreferences(order: shown + hidden)
            for _ in 0..<16 { p.onboarding.next() }
        }
        let desk = Desk()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: settings,
            createsNativePanels: false, dockEnvironment: { desk.read() },
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        // The engine's own rows and nothing else, also where it states no subscription.
        app.composition.dock.teStatedRowsForChecks = nil
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        let view = app.composition.dock.dockView, end = ContinuousClock.now + .seconds(10)
        let spoken = finished.widget.rows.map { language == .chinese ? $0.spoken.zh : $0.spoken.en }
        func ready() -> Bool { view.teTilesForChecks.map(\.spoken) == spoken }
        while !ready(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(ready(), "\(name): the engine's rows never reached the widget")
        return (app, view)
    }

    private static func captured(_ name: String, size: SettingsSize, appearance: SettingsTheme, language: SettingsLanguage) async throws -> NSBitmapImageRep {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("tile-capture-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (app, view) = try await launched(name, root: root, size: size, appearance: appearance, language: language)
        let drawn = Result { try rendered(view, scale: 2) }
        app.composition.dock.close()
        await app.composition.stop()
        return try drawn.get()
    }

}

/// The capture harness on `main` still names this class as it was called with one size (#2971).
typealias TEWidgetMediumFaceTests = TEWidgetTileFaceTests
