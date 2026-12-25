// SPDX-License-Identifier: MIT
import AppKit
import Metal
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// #2971: the medium widget drawn from the scenes Go wrote for it (schema/app-cli/surfaces/scenes.json), and its slots
/// under the pointer and VoiceOver. Headless: no window.
@MainActor final class TEWidgetMediumFaceTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }
        let now: Date
        let scenes: [Scene]
    }

    private static func fixture() throws -> Fixture {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(Fixture.self, from: Data(contentsOf: root.appendingPathComponent("schema/app-cli/surfaces/scenes.json")))
    }

    private static func widget(_ name: String) throws -> (WireSurface, Date) {
        let all = try fixture()
        return (try XCTUnwrap(all.scenes.first { $0.name == name }, name).surfaces.widget, all.now)
    }

    /// A scene with rows changed as another state of the engine would have them.
    private static func edited(_ surface: WireSurface, _ edit: (inout [[String: Any]]) throws -> Void) throws -> WireSurface {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(surface)) as? [String: Any])
        var rows = try XCTUnwrap(object["rows"] as? [[String: Any]])
        try edit(&rows)
        object["rows"] = rows
        return try JSONDecoder().decode(WireSurface.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func reading(_ id: String, left: Double = 34, stale: Bool = false, usedPercent: Bool = false,
                         now: Date) throws -> DockInstrumentReading {
        var input = DockInstrumentInput(id: id, name: id, windows: [
            DockQuotaWindowInput(id: "week", period: .week, label: "Week", remainingPercent: left,
                                 resetsAt: now.addingTimeInterval(86_400), durationSeconds: nil),
        ])
        input.dataState = stale ? .stale : .fresh
        input.showUsedPercent = usedPercent
        return try DockInstrumentProjection.evaluate(input, now: now)
    }

    /// The readings a widget has for a scene: one for each tile, and as many more as its last tile counts.
    private func readings(_ surface: WireSurface, now: Date) throws -> [DockInstrumentReading] {
        let shown = surface.rows.filter { $0.kind == .subscription }.map(\.memberId).filter { !$0.isEmpty }
        let hidden = surface.rows.first { $0.kind == .rest }.flatMap { Int($0.value.en.dropFirst()) } ?? 0
        return try (shown + (0..<hidden).map { "hidden-\($0)" }).map { try reading($0, now: now) }
    }

    private func layout(_ readings: [DockInstrumentReading], horizontal: Bool = false) -> TEWidgetLayout {
        TEWidgetLayout(side: 56, count: readings.count, horizontal: horizontal)
    }

    private func face(_ surface: WireSurface, now: Date, chinese: Bool, needsUserIDs: Set<String> = [],
                      keptAt: [String: Date] = [:], planWords: [String: String] = [:]) throws -> TEWidgetMediumFace? {
        let readings = try readings(surface, now: now)
        return TEWidgetMediumFace(surface: surface, readings: readings, layout: layout(readings), empty: .noSubscriptions, now: now,
                                  chinese: chinese, zaiMarkEnabled: true, retainedFailureReadAt: keptAt,
                                  needsUserIDs: needsUserIDs, planWords: planWords)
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
    private func picture(_ face: TEWidgetMediumFace, _ tile: TEWidgetTiles.Tile,
                         moment: TEWidgetTiles.Moment = .init()) throws -> Picture {
        let context = try XCTUnwrap(CGContext(data: nil, width: 112, height: 112, bitsPerComponent: 8, bytesPerRow: 0,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(gray: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 112, height: 112))
        context.translateBy(x: 0, y: 112)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        let lines = face.draw(tile, in: Self.tile, moment: moment)
        return Picture(lines: lines, bitmap: NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage())))
    }
    private static let tile = CGRect(x: 0, y: 0, width: 56, height: 56)

    private func tiles(_ surface: WireSurface) -> [TEWidgetTiles.Tile] {
        surface.rows.map { $0.kind == .rest ? .rest : $0.kind == .add ? .add : .subscription($0.memberId) }
    }

    /// Nothing is cut, leaves the tile or lies on something else.
    private func assertLaidOut(_ picture: Picture, _ place: String, file: StaticString = #filePath, line: UInt = #line) {
        for (index, text) in picture.lines.enumerated() {
            XCTAssertFalse(text.cut, "\(place): \(text)", file: file, line: line)
            XCTAssertTrue(Self.tile.insetBy(dx: -0.1, dy: -0.1).contains(text.frame), "\(place): \(text)", file: file, line: line)
            for other in picture.lines[(index + 1)...] {
                XCTAssertFalse(text.frame.insetBy(dx: 0.2, dy: 0.2).intersects(other.frame), "\(place): \(text) and \(other)",
                               file: file, line: line)
            }
        }
    }

    /// The mark's box, left of the words and over the number.
    private func inked(_ picture: Picture) -> CGRect {
        var found = CGRect.null
        for x in stride(from: CGFloat(0.25), to: 26, by: 0.5) {
            for y in stride(from: CGFloat(0.25), to: 25, by: 0.5) where picture.red(x, y) > 60 {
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

    /// The approved widget at M: marks of 18 pt, the word at 27, the number's baseline at 41 (the bar's centre, 47, is
    /// held by the tick's test).
    func testTheMarkAndTheLinesStandWhereTheApprovedWidgetHasThem() throws {
        let (surface, now) = try Self.widget("normal")
        let face = try XCTUnwrap(try face(surface, now: now, chinese: false))
        for row in surface.rows {
            let picture = try picture(face, .subscription(row.memberId)), mark = inked(picture)
            XCTAssertEqual(max(mark.width, mark.height), 18, accuracy: 1, "\(row.name.en): \(mark)")
            let word = try XCTUnwrap(picture.lines.first { $0.text == row.label.en }, row.name.en)
            XCTAssertEqual(word.frame.minX, 27, accuracy: 0.5, row.name.en)
            let number = try XCTUnwrap(picture.lines.first { $0.text == row.value.en }, row.name.en)
            XCTAssertEqual(number.frame.minY + 0.8 * number.size, 41, accuracy: 0.5, row.name.en)
        }
    }

    /// `tile-used-up`: the mark is not dimmed.
    func testAUsedUpTileKeepsItsMarkWhite() throws {
        let (surface, now) = try Self.widget("used_up")
        let face = try XCTUnwrap(try face(surface, now: now, chinese: false))
        for row in surface.rows {
            XCTAssertGreaterThan(brightestMark(try picture(face, .subscription(row.memberId))), 230, row.name.en)
        }
    }

    /// Today's spend is drawn by the host's figure, so VoiceOver names that amount and not "no reading yet".
    func testATileWithTodaysSpendSaysThatAmount() throws {
        for chinese in [true, false] {
            let old = try Self.oldWallet(stale: false)
            let face = try XCTUnwrap(TEWidgetMediumFace(surface: old.surface, readings: old.readings,
                layout: TEWidgetLayout(side: 56, count: old.readings.count), empty: .noSubscriptions, now: old.now,
                chinese: chinese, zaiMarkEnabled: true, paidToday: [old.id: "$1.20"]))
            let row = try XCTUnwrap(old.surface.rows.first { $0.memberId == old.id })
            XCTAssertEqual(face.tiles.spoken[.subscription(old.id)],
                           chinese ? "\(row.name.zh)，按量付费，今天 $1.20" : "\(row.name.en), pay as you go, today $1.20")
        }
    }

    /// `tile-old` for a wallet whose last read failed, through the app: the amount stays beside "old", and "?" asks only
    /// where the user must act.
    func testAWalletWithAFailedReadKeepsItsAmountThroughTheApp() async throws {
        for (code, asks) in [("network", false), ("login_expired", true)] {
            for language in [SettingsLanguage.english, .chinese] {
                let root = FileManager.default.temporaryDirectory.appendingPathComponent("medium-wallet-" + UUID().uuidString)
                addTeardownBlock { try? FileManager.default.removeItem(at: root) }
                let (app, view) = try await Self.launched("eight", root: root, appearance: .day, language: language,
                                                          edit: Self.failedWallet(code))
                var failure: Error?
                let strings = view.teStringsPaintedForChecks { do { _ = try Self.rendered(view) } catch { failure = error } }
                if let failure { throw failure }
                XCTAssertTrue(strings.contains { $0.contains("18.46") }, "\(code): \(strings)")
                XCTAssertTrue(strings.contains(language == .english ? "old" : "旧"), "\(code): \(strings)")
                XCTAssertEqual(strings.contains("?"), asks, "\(code): \(strings)")
                XCTAssertFalse(strings.contains(language == .english ? "No data" : "读不到"), "\(code): \(strings)")
                app.composition.dock.close()
                await app.composition.stop()
            }
        }
    }

    /// The wallet of a scene as a failed read with `code` leaves it: the rows keep the balance, and the engine's tile
    /// is "?" with no amount.
    private static func failedWallet(_ code: String) -> (inout [String: Any]) throws -> Void {
        { scene in
            var projection = try XCTUnwrap(scene["projection"] as? [String: Any])
            var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
            let index = try XCTUnwrap(rows.firstIndex { row in
                (row["accounts"] as? [[String: Any]])?.contains { $0["credits"] is [String: Any] && $0["kind"] as? String == "api" } == true
            })
            var row = rows[index]
            var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
            let ref = try XCTUnwrap(account["subscriptionRef"] as? String)
            row["state"] = "stale"
            row["reason"] = ["code": "stale_reading", "text": ["en": "A retained reading is shown", "zh": "正在显示保留的旧读数"]]
            row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull(); row["nextStep"] = NSNull()
            account["valueState"] = "retained"
            account["lastFailure"] = ["code": code, "at": try XCTUnwrap(account["observedAt"] as? String)]
            var credits = try XCTUnwrap(account["credits"] as? [String: Any])
            credits.removeValue(forKey: "displayUntil")
            account["credits"] = credits
            row["accounts"] = [account]; rows[index] = row; projection["rows"] = rows; scene["projection"] = projection
            var surfaces = try XCTUnwrap(scene["surfaces"] as? [String: Any])
            var widget = try XCTUnwrap(surfaces["widget"] as? [String: Any])
            var tiles = try XCTUnwrap(widget["rows"] as? [[String: Any]])
            let tile = try XCTUnwrap(tiles.firstIndex { $0["memberId"] as? String == ref })
            tiles[tile]["mark"] = "question"; tiles[tile]["markDimmed"] = true
            tiles[tile]["value"] = ["en": "", "zh": ""]; tiles[tile]["label"] = ["en": "", "zh": ""]
            widget["rows"] = tiles; surfaces["widget"] = widget; scene["surfaces"] = surfaces
        }
    }

    // MARK: The scenes

    func testEverySceneDrawsOnlyTheEnginesWordsInsideItsTiles() throws {
        XCTAssertTrue(StaticDockPreviewHost.hasTEFont, "The words are measured in the widget's own face")
        let all = try Self.fixture()
        XCTAssertGreaterThanOrEqual(all.scenes.count, 9)
        for scene in all.scenes {
            let surface = scene.surfaces.widget
            for chinese in [true, false] {
                let place = "\(scene.name), \(chinese ? "zh" : "en")"
                let drawn = try face(surface, now: all.now, chinese: chinese)
                if surface.state == .loading || surface.rows.contains(where: { $0.kind == .subscription && $0.memberId.isEmpty }) {
                    // Rows without a subscription have no reading here, so the widget keeps its own face.
                    XCTAssertNil(drawn, place)
                    continue
                }
                let face = try XCTUnwrap(drawn, place)
                for (tile, row) in zip(tiles(surface), surface.rows) {
                    let picture = try picture(face, tile)
                    XCTAssertFalse(picture.lines.isEmpty, place)
                    assertLaidOut(picture, place)
                    func words(_ text: RowsText) -> String { chinese ? text.zh : text.en }
                    var allowed: Set<String> = [words(row.value), words(row.unit), words(row.label)]
                    allowed.formUnion(words(row.detail).split(separator: " ").map(String.init))
                    allowed.formUnion([words(row.detail)])
                    if row.mark == .question { allowed.formUnion(["—", "?", chinese ? "读不到" : "No data"]) }
                    if row.mark == .inverted { allowed.insert("!") }
                    if row.kind == .subscription, !words(row.detail).isEmpty {
                        allowed.formUnion(chinese ? ["超额", words(row.detail) + "后恢复"] : ["Overage", "in " + words(row.detail)])
                    }
                    XCTAssertEqual(Set(picture.texts).subtracting(allowed), [], place)
                    if row.kind == .rest { XCTAssertEqual(picture.texts, [words(row.value)], place) }
                }
            }
        }
    }

    /// #2088: the engine's own words are the decided ones, so the face has none to replace.
    func testTheEngineSendsTheDecidedWords() throws {
        // A tool that waits for permission has no tile (D943), so the waiting scene holds the add tile alone.
        for (scene, state, period) in [("waiting", .empty, nil), ("empty", .empty, nil), ("used_up", .usedUp, nil),
                                       ("months", .ready, .month)] as [(String, TEWidgetCaption.State, DockQuotaPeriod?)] {
            let row = try XCTUnwrap(try Self.widget(scene).0.rows.first)
            XCTAssertEqual(row.label.zh, TEWidgetCaption.text(state, period: period, chinese: true), scene)
            XCTAssertEqual(row.label.en, TEWidgetCaption.text(state, period: period, chinese: false), scene)
        }
        for row in try Self.widget("normal").0.rows {
            XCTAssertTrue(["5时", "周"].contains(row.label.zh) && ["5h", "wk"].contains(row.label.en), row.name.en)
        }
    }

    /// The strings the widget reports as painted are the medium face's, a number together with its unit.
    func testTheWidgetReportsWhatTheMediumFacePaints() throws {
        for (scene, expected) in [("nine", ["64%", "周", "+2"]), ("used_up", ["5.9天", "恢复"]), ("paid_use", ["0%", "超额", "5.9天后恢复"])] {
            let (surface, now) = try Self.widget(scene), view = DockInstrumentView(frame: .zero)
            defer { view.dispose() }
            try apply(surface, to: view, now: now, chinese: true)
            var failure: Error?
            let strings = view.teStringsPaintedForChecks { do { _ = try rendered(view) } catch { failure = error } }
            if let failure { throw failure }
            for text in expected { XCTAssertTrue(strings.contains(text), "\(scene): \(text) in \(strings)") }
            XCTAssertFalse(strings.contains("%"), scene)
            XCTAssertFalse(strings.contains("其余"), "+N stands alone")
        }
    }

    /// A run-out keeps its white number on black and gets a "!"; there is no inverted band. The pace tick crosses the bar
    /// with a dark gap on each side.
    func testARunOutIsABadgeAndThePaceTickCrossesTheBar() throws {
        let (surface, now) = try Self.widget("normal")
        let face = try XCTUnwrap(try face(surface, now: now, chinese: false))
        XCTAssertTrue(surface.rows.contains { $0.mark == .inverted })
        for row in surface.rows {
            let picture = try picture(face, .subscription(row.memberId)), bar = try XCTUnwrap(row.bar), needle = try XCTUnwrap(bar.needle)
            XCTAssertEqual(picture.texts.contains("!"), row.mark == .inverted, row.name.en)
            XCTAssertEqual(picture.lines.first { $0.text == row.value.en }?.white, true, row.name.en)
            XCTAssertLessThan(picture.red(3, 30), 20, "\(row.name.en): the tile stays black beside the number")
            let tick = 6 + 44 * CGFloat(needle)
            for cell in 0..<12 {
                let x = 6 + CGFloat(cell) * 3.75 + 1
                if abs(x - tick) < 2.5 { continue }
                let level = picture.red(x, 47)
                if cell < bar.lit { XCTAssertGreaterThan(level, 200, "\(row.name.en) cell \(cell)") }
                else { XCTAssertLessThan(level, 90, "\(row.name.en) cell \(cell)") }
            }
            for y: CGFloat in [44.75, 47, 49.25] { XCTAssertGreaterThan(picture.red(tick, y), 150, "\(row.name.en) at \(y)") }
            for side: CGFloat in [-1.25, 1.25] { XCTAssertLessThan(picture.red(tick + side, 47), 60, "\(row.name.en): the gap") }
        }
    }

    /// `tile-peak`: the unlit cells are hatched, the lit ones are not, and nothing stands beside the bar.
    func testAPeakHatchesTheUnlitCellsOnly() throws {
        let (scene, now) = try Self.widget("normal")
        let peaking = try Self.edited(scene) { rows in rows[0]["peak"] = true }
        let id = peaking.rows[0].memberId, bar = try XCTUnwrap(peaking.rows[0].bar)
        func brightest(_ picture: Picture, cell: Int) -> Int {
            let left = 6 + CGFloat(cell) * 3.75
            return stride(from: left + 0.5, to: left + 2.5, by: 0.5).flatMap { x in
                stride(from: CGFloat(46), to: 48.5, by: 0.5).map { y in picture.red(x, y) }
            }.max() ?? 0
        }
        let hatched = try picture(try XCTUnwrap(try face(peaking, now: now, chinese: false)), .subscription(id))
        let plain = try picture(try XCTUnwrap(try face(scene, now: now, chinese: false)), .subscription(id))
        XCTAssertLessThan(bar.lit, 12)
        for cell in bar.lit..<12 {
            XCTAssertGreaterThan(brightest(hatched, cell: cell), 100, "cell \(cell)")
            XCTAssertLessThan(brightest(plain, cell: cell), 90, "cell \(cell)")
        }
        for x: CGFloat in [51, 52.5, 54] { XCTAssertLessThan(hatched.red(x, 47), 20, "nothing right of the bar") }
    }

    /// The scene "eight" with its wallet read long ago, and the widget's readings for it.
    private static func oldWallet(stale: Bool = true) throws
        -> (surface: WireSurface, readings: [DockInstrumentReading], id: String, now: Date) {
        let (scene, now) = try widget("eight")
        let surface = try edited(scene) { rows in
            let wallet = try XCTUnwrap(rows.firstIndex { ($0["label"] as? [String: String])?["en"] == "Balance" })
            rows[wallet]["label"] = ["en": "old", "zh": "旧"]
            rows[wallet]["emphasis"] = "none"
        }
        let id = try XCTUnwrap(surface.rows.first { $0.label.en == "old" }).memberId
        let readings = try surface.rows.filter { $0.kind == .subscription }.map { row -> DockInstrumentReading in
            var input = DockInstrumentInput(id: row.memberId, name: row.name.en, windows: [])
            input.dataState = row.memberId == id && stale ? .stale : .fresh
            return try DockInstrumentProjection.evaluate(input, now: now)
        }
        return (surface, readings, id, now)
    }

    private static func oldWalletFace(chinese: Bool) throws -> (TEWidgetMediumFace, TEWidgetLayout) {
        let old = try oldWallet(), layout = TEWidgetLayout(side: 56, count: old.readings.count)
        return (try XCTUnwrap(TEWidgetMediumFace(surface: old.surface, readings: old.readings, layout: layout,
            empty: .noSubscriptions, now: old.now, chinese: chinese, zaiMarkEnabled: true, paidToday: [old.id: "$1.20"])), layout)
    }

    /// `tile-old` for a pay-as-you-go account: grey and "old", never today's spend.
    func testAnOldPayAsYouGoTileSaysOldAndShowsNoSpendForToday() throws {
        let old = try Self.oldWallet()
        let row = try XCTUnwrap(old.surface.rows.first { $0.memberId == old.id })
        for chinese in [true, false] {
            let picture = try picture(try Self.oldWalletFace(chinese: chinese).0, .subscription(old.id))
            XCTAssertTrue(picture.texts.contains(chinese ? "旧" : "old"), "\(picture.texts)")
            XCTAssertFalse(picture.texts.contains(chinese ? "今天" : "today"))
            XCTAssertFalse(picture.texts.contains("$1.20"))
            XCTAssertEqual(picture.lines.first { $0.text == row.value.en }?.white, false)
        }
    }

    /// Counted as used, the kept number turns and its bar still shows what is left (#2971).
    func testCountedAsUsedAKeptNumberTurnsAndItsBarDoesNot() throws {
        let (surface, now) = try Self.widget("unreadable")
        let id = try XCTUnwrap(surface.rows.first { $0.mark == .question }).memberId
        let readings = try readings(surface, now: now).map { try reading($0.subscriptionID, usedPercent: true, now: now) }
        let face = try XCTUnwrap(TEWidgetMediumFace(surface: surface, readings: readings, layout: layout(readings),
            empty: .noSubscriptions, now: now, chinese: false, zaiMarkEnabled: true,
            retainedFailureReadAt: [id: now.addingTimeInterval(-3600)]))
        let picture = try picture(face, .subscription(id))
        XCTAssertTrue(picture.texts.contains("66"), "34 % left reads 66 % used: \(picture.texts)")
        // 34 % left lights five of the twelve cells.
        XCTAssertGreaterThan(picture.red(6 + 4 * 3.75 + 1, 47), 100)
        XCTAssertLessThan(picture.red(6 + 5 * 3.75 + 1, 47), 90)
    }

    /// `tile-failed-must-act-kept-reading` and its sibling with nothing to do (desktop/tests/shared/states/widget.json).
    func testAKeptReadingIsGreyAndAsksOnlyWhereTheUserMustAct() throws {
        let (surface, now) = try Self.widget("unreadable")
        let id = try XCTUnwrap(surface.rows.first { $0.mark == .question }).memberId
        for chinese in [true, false] {
            for asks in [true, false] {
                let face = try XCTUnwrap(try face(surface, now: now, chinese: chinese, needsUserIDs: asks ? [id] : [],
                                                  keptAt: [id: now.addingTimeInterval(-86_400)]))
                let picture = try picture(face, .subscription(id)), place = "zh \(chinese), asks \(asks)"
                assertLaidOut(picture, place)
                XCTAssertEqual(picture.lines.first { $0.text == "34" }?.white, false, place)
                XCTAssertEqual(picture.texts.contains("?"), asks, place)
                XCTAssertTrue(picture.texts.contains(chinese ? "旧" : "old"), "\(place): \(picture.texts)")
                XCTAssertFalse(picture.texts.contains(chinese ? "昨天" : "yesterday"), place)
                XCTAssertGreaterThan(brightestMark(picture), 230, "\(place): the mark stays white")
                XCTAssertFalse(picture.texts.contains("!"), place)
            }
        }
    }

    func testAnOldReadingIsGreyBesideItsWord() throws {
        let (surface, now) = try Self.widget("old")
        let face = try XCTUnwrap(try face(surface, now: now, chinese: true))
        for row in surface.rows {
            let picture = try picture(face, .subscription(row.memberId))
            XCTAssertEqual(picture.lines.first { $0.text == row.value.zh }?.white, row.emphasis == .value)
            XCTAssertEqual(picture.texts.contains("旧"), row.emphasis == .none)
            XCTAssertFalse(picture.texts.contains("?"))
        }
    }

    /// Two subscriptions of one provider, running, and one in paid use: all their words fit.
    func testTwinsAndPaidUseFitTheTile() throws {
        let (scene, now) = try Self.widget("normal")
        let surface = try Self.edited(scene) { rows in
            rows[1]["value"] = ["en": "0", "zh": "0"]
            rows[1]["detail"] = ["en": "29.9d", "zh": "29.9天"]
            rows[1]["mark"] = "none"
        }
        let twin = surface.rows[0].memberId, paid = surface.rows[1].memberId
        for chinese in [true, false] {
            let face = try XCTUnwrap(try face(surface, now: now, chinese: chinese, planWords: [twin: "Max 20x", paid: "Pro"]))
            let first = try picture(face, .subscription(twin), moment: .init(lamp: 1))
            assertLaidOut(first, "twin")
            XCTAssertTrue(first.texts.contains("Max 20x"))
            XCTAssertTrue(first.texts.contains(chinese ? "5时" : "5h"))
            XCTAssertGreaterThan(first.red(50, 6), 200, "the running lamp")
            let second = try picture(face, .subscription(paid))
            assertLaidOut(second, "paid use")
            XCTAssertTrue(second.texts.contains(chinese ? "超额" : "Overage"))
            XCTAssertTrue(second.texts.contains(chinese ? "29.9天后恢复" : "in 29.9d"))
            XCTAssertTrue(second.texts.contains("Pro"), "a twin in paid use keeps its plan word")
            XCTAssertLessThan(second.red(49, 47), 20, "no bar in paid use")
            XCTAssertLessThan(second.red(50, 6), 20, "no lamp without activity")
        }
    }

    /// The fill after a confirmed reset (#2392) replaces the lit segments while it runs.
    func testABarFillsFromTheMomentItIsGiven() throws {
        let (surface, now) = try Self.widget("normal")
        let face = try XCTUnwrap(try face(surface, now: now, chinese: false)), tile = tiles(surface)[0]
        let filling = try picture(face, tile, moment: .init(fill: [1, 0.5] + [Double](repeating: 0, count: 10)))
        XCTAssertGreaterThan(filling.red(7, 47), 200)
        XCTAssertGreaterThan(filling.red(10.75, 47), 100)
        XCTAssertLessThan(filling.red(10.75, 47), 200)
        XCTAssertLessThan(filling.red(14.5, 47), 90)
    }

    /// Rows that describe other tiles are not drawn: the widget keeps its own face until both agree.
    func testRowsThatDoNotDescribeTheTilesAreRefused() throws {
        let (surface, now) = try Self.widget("nine")
        let readings = try readings(surface, now: now)
        func made(_ surface: WireSurface, _ readings: [DockInstrumentReading], empty: TEWidgetEmpty = .noSubscriptions) -> Bool {
            TEWidgetMediumFace(surface: surface, readings: readings, layout: layout(readings), empty: empty, now: now,
                               chinese: false, zaiMarkEnabled: true) != nil
        }
        XCTAssertEqual(readings.count, 9)
        XCTAssertTrue(made(surface, readings))
        XCTAssertTrue(made(surface, Array(readings.prefix(7).reversed()) + Array(readings.suffix(2))), "the order is the widget's own")
        XCTAssertFalse(made(surface, Array(readings.prefix(7))), "the engine counts two more")
        XCTAssertFalse(made(surface, readings + [try reading("another", now: now)]), "the engine counts one less")
        XCTAssertFalse(made(surface, [try reading("another", now: now)] + Array(readings.dropFirst())), "a tile without a row")
        let empty = try Self.widget("empty").0
        XCTAssertTrue(made(empty, []))
        XCTAssertFalse(made(empty, [], empty: .reading), "nothing to add while it still reads")
        XCTAssertFalse(made(WireOfflineSurfaces.unreadable.widget, []))
        XCTAssertFalse(made(WireOfflineSurfaces.loading.widget, []))
    }

    // MARK: On the widget

    private func apply(_ surface: WireSurface, to view: DockInstrumentView, now: Date, chinese: Bool = false, dark: Bool = true,
                       horizontal: Bool = false, deckOpen: Bool = false, unread: Bool = false, hovered: String? = nil) throws {
        let readings = try readings(surface, now: now), layout = layout(readings, horizontal: horizontal)
        let face = try XCTUnwrap(TEWidgetMediumFace(surface: surface, readings: readings, layout: layout, empty: .noSubscriptions,
                                                    now: now, chinese: chinese, zaiMarkEnabled: true))
        try view.applyTEWidget(readings, layout: layout, dark: dark, locale: chinese ? "zh-Hans" : "en", marks: [:], topMark: nil,
                               peakIDs: [], failedIDs: [], consentIDs: [], now: now, deckOpen: deckOpen, unread: unread,
                               hoveredID: hovered, font: StaticDockPreviewHost.teWidgetFont, tiles: face.tiles)
    }

    private func nodes(_ view: DockInstrumentView) -> [String: NSAccessibilityElement] {
        let all = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
        return Dictionary(uniqueKeysWithValues: all.map { ($0.accessibilityIdentifier() ?? "", $0) })
    }

    private func rendered(_ view: DockInstrumentView) throws -> NSBitmapImageRep { try Self.rendered(view) }
    private static func rendered(_ view: DockInstrumentView, scale: CGFloat = 1) throws -> NSBitmapImageRep {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width * scale), height: Int(view.bounds.height * scale),
            bitsPerComponent: 8, bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height * scale)
        context.scaleBy(x: scale, y: -scale)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        return NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
    }

    /// New numbers, another language, the lamp and the hover reuse the shell; only its geometry or finish draws a new one.
    func testTheShellIsDrawnAgainOnlyForAnotherGeometryOrFinish() throws {
        guard MTLCreateSystemDefaultDevice() != nil else { throw XCTSkip("No Metal device") }
        let (normal, now) = try Self.widget("normal"), used = try Self.widget("old").0
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        func shell() throws -> NSImage {
            _ = try rendered(view)
            return try XCTUnwrap(view.tePlateForChecks, "the shell is rendered")
        }
        try apply(normal, to: view, now: now)
        let first = try shell()
        let changed = try Self.edited(normal) { rows in rows[0]["value"] = ["en": "12", "zh": "12"] }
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

    /// The one orange line and the lit cell of #2645 belong to the widget, whoever draws the tile.
    func testTheOrangeLineAndTheLitCellStayOnTheMediumFace() throws {
        let (surface, now) = try Self.widget("normal")
        let view = DockInstrumentView(frame: .zero), id = surface.rows[1].memberId
        defer { view.dispose() }
        try apply(surface, to: view, now: now)
        XCTAssertTrue(view.teDrawsFinishedTilesForChecks)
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
        let (surface, now) = try Self.widget("nine")
        for chinese in [true, false] {
            let view = DockInstrumentView(frame: .zero)
            defer { view.dispose() }
            var actions: [DockInstrumentAction] = [], deck: [CGRect] = []
            view.onAction = { actions.append($0) }
            view.teRestRequested = { deck.append($0); return true }
            try apply(surface, to: view, now: now, chinese: chinese)
            let tiles = TEWidgetLayout(side: 56, count: 9).tiles, nodes = nodes(view)
            XCTAssertEqual(tiles.count, surface.rows.count)
            for (row, tile) in zip(surface.rows, tiles) {
                let rest = row.kind == .rest, key = rest ? "dock.overflow" : "dock.subscription." + row.memberId
                let node = try XCTUnwrap(nodes[key], key)
                XCTAssertEqual(node.accessibilityLabel(), chinese ? row.spoken.zh : row.spoken.en)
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
        let (surface, now) = try Self.widget("empty")
        let row = try XCTUnwrap(surface.rows.first)
        for chinese in [true, false] {
            let view = DockInstrumentView(frame: .zero)
            defer { view.dispose() }
            var added = 0
            view.onEmptyAction = { added += 1; return true }
            try apply(surface, to: view, now: now, chinese: chinese)
            let node = try XCTUnwrap(nodes(view)["dock.empty"]), tile = try XCTUnwrap(TEWidgetLayout(side: 56, count: 0).tiles.first)
            XCTAssertEqual(node.accessibilityLabel(), chinese ? row.spoken.zh : row.spoken.en)
            XCTAssertTrue(view.performPointerPress(atLocal: CGPoint(x: tile.midX, y: tile.midY)))
            XCTAssertTrue(node.accessibilityPerformPress())
            XCTAssertEqual(added, 2)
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

    private func nineAccounts() throws -> (WireRowsSnapshot, [String]) {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("schema/app-cli/captures/WireRowsSnapshot.json"))
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        let ids = (0..<9).map { String(format: "%016x", $0 + 1) }
        row["surfaces"] = ["dock", "menu"]
        row["expiresAt"] = "2099-01-01T00:00:00Z"
        row["accounts"] = ids.map { id in account.merging(["subscriptionRef": id]) { _, new in new } }
        projection["rows"] = [row]
        json["projection"] = projection
        return (try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json)), ids)
    }

    /// "+N" opens the Deck with every subscription (#2624), pressed or with VoiceOver, through the real host with its card
    /// controller. Without `teRestRequested` the press only opened the list of the hidden subscriptions.
    func testTheRestTileOpensTheDeck() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("medium-face-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { $0.size = .medium; $0.showDock = true; $0.dockEdge = .right }
        let (rows, ids) = try nineAccounts()
        // A row for each account, so the test does not depend on which two of them are behind "+2".
        let scene = try Self.fixture().scenes
        let nine = try XCTUnwrap(scene.first { $0.name == "nine" }).surfaces
        let widget = try Self.edited(nine.widget) { rows in
            let template = rows[0], rest = try XCTUnwrap(rows.last)
            rows = ids.map { id in template.merging(["memberId": id]) { _, new in new } } + [rest]
        }
        let finished = try WireSurfaces(glance: nine.glance, widget: widget), desk = Desk()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: settings,
            createsNativePanels: false, dockEnvironment: { desk.read() },
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        addTeardownBlock { @MainActor in app.composition.dock.close(); await app.composition.stop() }
        await app.prepare()
        let dock = app.composition.dock, view = dock.dockView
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
        try await until("the engine's rows are on the widget") { view.teDrawsFinishedTilesForChecks }
        XCTAssertEqual(view.presentedReadingsForChecks.count, 7)

        let tile = try XCTUnwrap(TEWidgetLayout(side: 56, count: 9).tiles.last)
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

        // With percentages hidden the engine's numbers may not be drawn, so the widget draws its own face.
        _ = try await app.settingsHost.application.editor.commit(SettingsB20Edit.showPercentages(false))
        try await until("the engine's tiles leave") { !view.teDrawsFinishedTilesForChecks }
    }

    /// The path through the app for the scene "unreadable": both rows are stale with a kept reading. The engine marks "?"
    /// on the one whose sign-in expired, which asks the user; the network failure has none (D943).
    func testAKeptReadingReachesTheWidgetThroughTheApp() async throws {
        for language in [SettingsLanguage.english, .chinese] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("medium-kept-" + UUID().uuidString)
            addTeardownBlock { try? FileManager.default.removeItem(at: root) }
            let (app, view) = try await Self.launched("unreadable", root: root, appearance: .day, language: language)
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
            app.composition.dock.close()
            await app.composition.stop()
        }
    }

    // MARK: The pictures

    /// Every state of size M that an engine scene holds. The names are the scenes' own (schema/app-cli/surfaces/scenes.json).
    private static let captureScenes = ["normal", "used_up", "used_up_unknown", "paid_use", "unreadable", "old", "months", "twins",
                                        "eight", "nine", "empty", "peak", "counted_used"]

    /// The pictures of the design capture scenario `widget-medium-face` (desktop/native/tools/ci/design-capture-registry.json).
    /// The app gets one scene's readings and its finished rows through its normal entry, so what the host adds to a row (the
    /// plan word of a twin, a kept number, the running lamp) comes from the same scene.
    static func drawCaptureScenes(into folder: URL) async throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for name in captureScenes {
            for (finish, appearance) in [("silver", SettingsTheme.day), ("black", .night)] {
                for (locale, language) in [("en", SettingsLanguage.english), ("zh", .chinese)] {
                    let bitmap = try await captured(name, appearance: appearance, language: language)
                    let file = "widget-medium-\(name.replacingOccurrences(of: "_", with: "-"))-\(finish)-\(locale).png"
                    try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: folder.appendingPathComponent(file))
                }
            }
        }
        for (code, state) in [("network", "wallet-failed"), ("login_expired", "wallet-failed-asks")] {
            for (finish, appearance) in [("silver", SettingsTheme.day), ("black", .night)] {
                for (locale, language) in [("en", SettingsLanguage.english), ("zh", .chinese)] {
                    let root = FileManager.default.temporaryDirectory.appendingPathComponent("medium-capture-" + UUID().uuidString)
                    defer { try? FileManager.default.removeItem(at: root) }
                    let (app, view) = try await launched("eight", root: root, appearance: appearance, language: language,
                                                         edit: failedWallet(code))
                    let drawn = Result { try rendered(view, scale: 2) }
                    app.composition.dock.close()
                    await app.composition.stop()
                    try XCTUnwrap(try drawn.get().representation(using: .png, properties: [:]))
                        .write(to: folder.appendingPathComponent("widget-medium-\(state)-\(finish)-\(locale).png"))
                }
            }
        }
        // Today's spend comes from the host's own history, which the app's synthetic entry has none of: this state is drawn
        // by the widget with the face it would get.
        for (finish, dark) in [("silver", false), ("black", true)] {
            for (locale, chinese) in [("en", false), ("zh", true)] {
                let old = try oldWallet(), (face, layout) = try oldWalletFace(chinese: chinese)
                let view = DockInstrumentView(frame: .zero)
                defer { view.dispose() }
                try view.applyTEWidget(old.readings, layout: layout, dark: dark, locale: chinese ? "zh-Hans" : "en", marks: [:],
                                       topMark: StaticDockPreviewHost.teWidgetTopMark, peakIDs: [], failedIDs: [], consentIDs: [],
                                       now: old.now, deckOpen: false, font: StaticDockPreviewHost.teWidgetFont, tiles: face.tiles)
                let bitmap = try rendered(view, scale: 2)
                try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
                    .write(to: folder.appendingPathComponent("widget-medium-old-paid-\(finish)-\(locale).png"))
            }
        }
    }

    /// The app with one scene's readings and its finished rows, once the widget draws them.
    private static func launched(_ name: String, root: URL, appearance: SettingsTheme, language: SettingsLanguage,
                                 edit: ((inout [String: Any]) throws -> Void)? = nil) async throws
        -> (EngineDockMenuApplication, DockInstrumentView) {
        let (rows, finished) = try live(name, edit: edit), shown = finished.widget.rows.filter { $0.kind == .subscription }.map(\.memberId)
        let hidden = rows.projection.rows.flatMap(\.accounts).compactMap(\.subscriptionRef).filter { !shown.contains($0) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: root, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = language
            p.te.appearance = appearance; p.showPercentages = true
            if name == "counted_used" { p.percentageMode = .used }
            // The engine's own order, so the tiles stand as in the scene and the same ones are behind "+N".
            p.subscriptions = DockSubscriptionPreferences(order: shown + hidden)
            for _ in 0..<16 { p.onboarding.next() }
        }
        let desk = Desk()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: root.appendingPathComponent("not-launched"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true), settingsStore: settings,
            createsNativePanels: false, dockEnvironment: { desk.read() },
            makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: finished) }, activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        let view = app.composition.dock.dockView, end = ContinuousClock.now + .seconds(10)
        func ready() -> Bool { view.teDrawsFinishedTilesForChecks && view.presentedReadingsForChecks.count == shown.count }
        while !ready(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
        // A picture of the widget's own face would show the wrong thing without a word.
        XCTAssertTrue(ready(), "\(name): the engine's rows never reached the widget")
        return (app, view)
    }

    private static func captured(_ name: String, appearance: SettingsTheme, language: SettingsLanguage) async throws -> NSBitmapImageRep {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("medium-capture-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let (app, view) = try await launched(name, root: root, appearance: appearance, language: language)
        let drawn = Result { try rendered(view, scale: 2) }
        app.composition.dock.close()
        await app.composition.stop()
        return try drawn.get()
    }

    /// One scene's readings and finished rows, moved in time so that the scene's instant is now.
    private static func live(_ name: String, edit: ((inout [String: Any]) throws -> Void)? = nil) throws
        -> (WireRowsSnapshot, WireSurfaces) {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        func object(_ path: String) throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent(path))) as? [String: Any])
        }
        let whole = ISO8601DateFormatter(), fraction = ISO8601DateFormatter()
        fraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let all = try object("schema/app-cli/surfaces/scenes.json")
        let then = try XCTUnwrap((all["now"] as? String).flatMap { whole.date(from: $0) })
        let seconds = floor(Date().timeIntervalSince(then))
        func moved(_ value: Any) -> Any {
            if let list = value as? [Any] { return list.map(moved) }
            if let object = value as? [String: Any] { return object.mapValues(moved) }
            guard let text = value as? String else { return value }
            for format in [whole, fraction] {
                if let date = format.date(from: text) { return format.string(from: date.addingTimeInterval(seconds)) }
            }
            return value
        }
        let scenes = try XCTUnwrap(all["scenes"] as? [[String: Any]])
        var scene = try XCTUnwrap(moved(try XCTUnwrap(scenes.first { $0["name"] as? String == name }, name)) as? [String: Any])
        try edit?(&scene)
        var snapshot = try object("schema/app-cli/captures/WireRowsSnapshot.json")
        var projection = try XCTUnwrap(snapshot["projection"] as? [String: Any])
        let read = try XCTUnwrap(scene["projection"] as? [String: Any])
        for key in ["rows", "rowsSummary"] { projection[key] = read[key] }
        for key in ["resetEvents", "forecasts"] { projection[key] = [Any]() }
        snapshot["projection"] = projection
        return (try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: snapshot)),
                try WireDecoder.decode(WireSurfaces.self, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(scene["surfaces"]))))
    }
}
