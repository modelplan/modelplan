// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

/// The native Glance face over the scenes Go wrote for it (schema/app-cli/surfaces/scenes.json), at 368 x 424.
/// Set MODELPLAN_GLANCE_SCENE_OUTPUT to a folder to keep the pictures.
@MainActor final class TEGlanceFaceTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }
        let now: Date
        let scenes: [Scene]
    }
    private struct Picture { let lines: [TEQuotaInk.Line]; let bitmap: NSBitmapImageRep }

    private static func read(_ path: String) throws -> Data {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return try Data(contentsOf: root.appendingPathComponent(path))
    }

    private static func fixture() throws -> Fixture {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(Fixture.self, from: read("schema/app-cli/surfaces/scenes.json"))
    }

    /// The Glance of the scene that shows a row of desktop/tests/shared/states/glance.json. Go holds each row's scene to
    /// what the row needs (cli/internal/surfaces); the pictures of the capture run are taken from the same list.
    private static func shows(_ row: String) throws -> (WireSurface, Date) {
        struct Reference: Decodable { let id: String; let scene: String }
        let all = try JSONDecoder().decode([Reference].self, from: read("desktop/tests/shared/glance-scenes.json"))
        return try glance(XCTUnwrap(all.first { $0.id == row }, row).scene)
    }

    /// `top-key-full-panel` in desktop/tests/shared/states/glance.json.
    private static func panelWord(_ chinese: Bool) -> String { chinese ? "完整面板" : "Full panel" }

    private static func glance(_ name: String) throws -> (WireSurface, Date) {
        let all = try Self.fixture()
        return (try XCTUnwrap(all.scenes.first { $0.name == name }, name).surfaces.glance, all.now)
    }

    /// A scene with rows changed as another state of the engine would have them.
    private static func edited(_ surface: WireSurface, _ edit: (inout [[String: Any]]) throws -> Void) throws -> WireSurface {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(surface)) as? [String: Any])
        var rows = try XCTUnwrap(object["rows"] as? [[String: Any]])
        try edit(&rows)
        object["rows"] = rows
        return try JSONDecoder().decode(WireSurface.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private static func text(_ en: String, _ zh: String) -> [String: Any] { ["en": en, "zh": zh] }

    /// Greys a whole row, as the engine does with a kept reading, and writes `plan` in the place of the plan.
    private static func keep(_ row: inout [String: Any], plan: [String: Any]) {
        row["emphasis"] = "none"
        row["plan"] = plan
        for key in ["short", "long"] {
            guard var cell = row[key] as? [String: Any] else { continue }
            cell["emphasis"] = "none"
            row[key] = cell
        }
    }

    private static func picture(_ surface: WireSurface, now: Date, chinese: Bool, dark: Bool = true, unread: Bool = false,
                                file name: String, into folder: URL? = nil) throws -> Picture {
        let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: dark, zaiMarkEnabled: true,
                                panelWord: Self.panelWord(chinese), unread: unread)
        let context = try XCTUnwrap(CGContext(data: nil, width: 736, height: 848, bitsPerComponent: 8, bytesPerRow: 0,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: 848)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        let lines = face.draw(plate: TECompactPlate(), scale: 2)
        let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        let kept = ProcessInfo.processInfo.environment["MODELPLAN_GLANCE_SCENE_OUTPUT"].map { URL(fileURLWithPath: $0, isDirectory: true) }
        if let folder = folder ?? kept {
            let file = folder.appendingPathComponent("\(name)-\(dark ? "black" : "silver")-\(chinese ? "zh" : "en").png")
            try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: file)
        }
        return Picture(lines: lines, bitmap: bitmap)
    }

    /// `failed-reading-user-must-act` in desktop/tests/shared/states/glance.json, for the first row of a scene.
    private static func mustAct(_ surface: WireSurface) throws -> WireSurface {
        try edited(surface) { rows in
            rows[0]["mark"] = "question"
            keep(&rows[0], plan: text("Sign-in expired", "登录过期"))
        }
    }

    /// The twenty pictures of the design capture scenario `glance-face`
    /// (desktop/native/tools/ci/design-capture-registry.json), from the scenes the state table names.
    static func drawCaptureScenes(into folder: URL) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let now = try fixture().now
        let states: [(String, WireSurface)] = [
            ("one", try shows("rows-1").0),
            ("four", try shows("conclusion-run-out").0),
            ("eight", try shows("prepaid-balance").0),
            // The engine does not deliver the "?" of this row yet (#2990), so it is put on the scene here.
            ("kept", try mustAct(shows("failed-reading-user-must-act").0)),
            ("used-up", try shows("used-up").0),
        ]
        for (state, surface) in states {
            for dark in [false, true] {
                for chinese in [false, true] {
                    _ = try picture(surface, now: now, chinese: chinese, dark: dark, file: "glance-face-\(state)", into: folder)
                }
            }
        }
    }

    /// Every word the display object holds for the Glance, in one language.
    private func words(_ surface: WireSurface, chinese: Bool) -> Set<String> {
        var all = [surface.title, surface.range, surface.sentence, surface.note]
        all += [surface.columns?.short, surface.columns?.long].compactMap { $0 }
        all += surface.days.map(\.label)
        for row in surface.rows {
            all += [row.name, row.plan, row.label, row.value, row.unit, row.detail]
            for cell in [row.short, row.long].compactMap({ $0 }) { all += [cell.value, cell.unit, cell.detail, cell.detailShort] }
        }
        let said = Set(all.map { chinese ? $0.zh : $0.en })
        // #3192: a forecast too long for the line is drawn without what it assumes.
        return said.union(said.map { $0.replacingOccurrences(of: chinese ? "按当前速度，" : "At this pace, ", with: "") })
    }

    private func texts(_ picture: Picture) -> [String] { picture.lines.map(\.text) }

    /// The stored sRGB bytes of the pixel at a point of the approved screen. Not `colorAt`: it names another
    /// colour space for them, and converting that back to sRGB makes a dark grey lighter than it was drawn.
    private func channels(_ picture: Picture, _ x: CGFloat, _ y: CGFloat) -> [Int] {
        var samples = [Int](repeating: 0, count: max(4, picture.bitmap.samplesPerPixel))
        picture.bitmap.getPixel(&samples, atX: Int((x + TEGlanceFace.screen.minX) * 2), y: Int((y + TEGlanceFace.screen.minY) * 2))
        return Array(samples.prefix(3))
    }

    private func red(_ picture: Picture, _ x: CGFloat, _ y: CGFloat) -> Int { channels(picture, x, y)[0] }

    func testEverySceneDrawsOnlyTheObjectsWordsInsideTheApprovedSize() throws {
        XCTAssertEqual(TEGlanceFace.size, CGSize(width: 368, height: 424))
        let all = try Self.fixture()
        XCTAssertFalse(all.scenes.isEmpty)
        for scene in all.scenes {
            let surface = scene.surfaces.glance
            for chinese in [true, false] {
                for dark in [false, true] {
                    let drawn = try Self.picture(surface, now: all.now, chinese: chinese, dark: dark, file: scene.name)
                    let place = "\(scene.name), \(chinese ? "zh" : "en")"
                    let own: Set<String> = ["ModelPlan", chinese ? "提醒" : "Alerts", Self.panelWord(chinese), "!", "?"]
                    XCTAssertEqual(Set(texts(drawn)).subtracting(words(surface, chinese: chinese)).subtracting(own), [], place)
                    // The two keys and the product name stand on the hull; the rest is in the points of the screen.
                    let header = drawn.lines.prefix(3), body = Array(drawn.lines.dropFirst(3))
                    XCTAssertEqual(header.map(\.text), ["ModelPlan", chinese ? "提醒" : "Alerts", Self.panelWord(chinese)], place)
                    XCTAssertTrue(TEGlanceFace.keys[1].contains(header[2].frame) && !header[2].cut, place)
                    let screen = CGRect(origin: .zero, size: TEGlanceFace.screen.size)
                    for (index, line) in body.enumerated() {
                        XCTAssertTrue(screen.contains(line.frame), "\(place): \(line)")
                        for other in body[(index + 1)...] {
                            XCTAssertFalse(line.frame.insetBy(dx: 0.2, dy: 0.2).intersects(other.frame), "\(place): \(line) and \(other)")
                        }
                    }
                    // Numbers and times are never cut.
                    for row in surface.rows {
                        for cell in [row.short, row.long].compactMap({ $0 }) {
                            let kept = Set([cell.value, cell.detail, cell.detailShort].map { chinese ? $0.zh : $0.en })
                            XCTAssertEqual(body.filter { kept.contains($0.text) && $0.cut }, [], place)
                        }
                    }
                }
            }
            let face = TEGlanceFace(surface: surface, now: all.now, chinese: false, dark: true, zaiMarkEnabled: true,
                                    panelWord: Self.panelWord(false))
            XCTAssertEqual(face.spoken, surface.rows.map(\.spoken.en), scene.name)
        }
    }

    func testNormalShowsTwoColumnsOneWhiteNumberEachAndTheStrip() throws {
        let (surface, now) = try Self.glance("normal")
        let drawn = try Self.picture(surface, now: now, chinese: false, file: "normal")
        let columns = try XCTUnwrap(surface.columns)
        let short = try XCTUnwrap(drawn.lines.first { $0.text == columns.short.en }), long = try XCTUnwrap(drawn.lines.first { $0.text == columns.long.en })
        XCTAssertEqual(short.frame.minX, 150)
        XCTAssertEqual(long.frame.minX, 246)
        for (index, row) in surface.rows.enumerated() {
            let baseline = 40 + CGFloat(index) * 48 + 20
            for (cell, x) in [(row.short, CGFloat(150)), (row.long, CGFloat(246))] {
                guard let cell else { continue }
                let number = try XCTUnwrap(drawn.lines.first { $0.text == cell.value.en && $0.frame.minX == x && abs($0.frame.minY + 0.8 * $0.size - baseline) < 0.01 })
                XCTAssertEqual(number.white, cell.emphasis == .value, row.name.en)
                XCTAssertEqual(number.size, cell.emphasis == .value ? 19 : 14, row.name.en)
            }
        }
        XCTAssertEqual(texts(drawn).filter { $0 == "!" }.count, surface.rows.filter { $0.mark == .warning }.count)
        // The English forecast is wider than the line, so it is drawn without what it assumes (#3192).
        XCTAssertTrue(surface.sentence.en.hasPrefix("At this pace, "))
        XCTAssertTrue(texts(drawn).contains(String(surface.sentence.en.dropFirst("At this pace, ".count))))
        for day in surface.days { XCTAssertTrue(texts(drawn).contains(day.label.en), day.label.en) }
        // The first segment of a white number's bar is lit, the last one is not.
        XCTAssertGreaterThan(red(drawn, 151, 67), 200)
        XCTAssertLessThan(red(drawn, 228, 67), 90)
        // The first lane starts usable, right of the line of now.
        XCTAssertGreaterThan(red(drawn, 110, 292.5), 200)
    }

    func testUsedUpSaysWhenItReturnsAndWarnsOfNothing() throws {
        let (surface, now) = try Self.glance("used_up")
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "used-up")
            let used = surface.rows.flatMap { [$0.short, $0.long].compactMap { $0 } }.filter { $0.bar?.lit == 0 }
            XCTAssertFalse(used.isEmpty)
            for cell in used {
                let long = chinese ? cell.detail.zh : cell.detail.en, brief = chinese ? cell.detailShort.zh : cell.detailShort.en
                let time = try XCTUnwrap(drawn.lines.first { $0.text == long || $0.text == brief }, long)
                XCTAssertEqual(time.white, cell.emphasis == .detail, long)
            }
            XCTAssertFalse(texts(drawn).contains("!"))
            XCTAssertFalse(texts(drawn).contains("?"))
            // No lit segment in the first row's week.
            XCTAssertLessThan(red(drawn, 247, 67), 90)
        }
    }

    func testUnreadableKeepsTheOldNumbersGrey() throws {
        let (surface, now) = try Self.glance("unreadable")
        let drawn = try Self.picture(surface, now: now, chinese: false, file: "unreadable")
        for row in surface.rows {
            XCTAssertTrue(texts(drawn).contains(row.plan.en), "when it was last read")
            for cell in [row.short, row.long].compactMap({ $0 }) {
                let numbers = drawn.lines.filter { $0.text == cell.value.en }
                XCTAssertFalse(numbers.isEmpty)
                XCTAssertTrue(numbers.allSatisfy { !$0.white }, cell.value.en)
            }
        }
        XCTAssertFalse(texts(drawn).contains("?"))
        let lane = channels(drawn, 110, 292.5)
        XCTAssertTrue(zip(lane, [106, 106, 102]).allSatisfy { abs($0 - $1) <= 2 }, "a kept lane is grey, not \(lane)")
    }

    /// With two rows and with eight.
    func testARowTheUserMustActOnKeepsItsGreyNumbersBehindAQuestionMark() throws {
        for (name, baseline, laneY) in [("unreadable", CGFloat(82.25), CGFloat(292.5)), ("eight", CGFloat(54), CGFloat(288.5))] {
            let (scene, now) = try Self.glance(name)
            let surface = try Self.mustAct(scene)
            let row = surface.rows[0]
            for chinese in [true, false] {
                let place = "\(name), \(chinese ? "zh" : "en")"
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "must-act-\(name)")
                XCTAssertEqual(texts(drawn).filter { $0 == "?" }.count, 1, place)
                let mark = try XCTUnwrap(drawn.lines.first { $0.text == "?" }, place)
                let cause = try XCTUnwrap(drawn.lines.first { $0.text == (chinese ? row.plan.zh : row.plan.en) }, place)
                XCTAssertEqual(mark.frame.minY + 0.8 * mark.size, baseline, accuracy: 0.01, place)
                XCTAssertEqual(cause.frame.minY + 0.8 * cause.size, baseline, accuracy: 0.01, place)
                XCTAssertLessThan(mark.frame.maxX, cause.frame.minX, place)
                XCTAssertLessThanOrEqual(cause.frame.maxX, 148.1, place)
                for (cell, x) in [(row.short, CGFloat(150)), (row.long, CGFloat(246))] {
                    let value = try XCTUnwrap(cell).value
                    let number = try XCTUnwrap(drawn.lines.first {
                        $0.text == (chinese ? value.zh : value.en) && $0.frame.minX == x && $0.frame.minY < 60
                    }, place)
                    XCTAssertFalse(number.white, place)
                }
                let lane = channels(drawn, 110, laneY)
                XCTAssertTrue(zip(lane, [106, 106, 102]).allSatisfy { abs($0 - $1) <= 2 }, "\(place): a kept lane is grey, not \(lane)")
            }
        }
    }

    /// Up to four rows: the shorter form of a time that is too long, and no line when that is too long as well.
    func testATimeThatDoesNotFitIsShortenedOrLeftOutButNeverCut() throws {
        let (scene, now) = try Self.glance("unreadable")
        let long = Self.text("a month after that in 28d 23h", "再过一个月之后的28天23时后"), brief = Self.text("in 29d", "29天后")
        for (short, expected) in [(brief, true), (long, false)] {
            let surface = try Self.edited(scene) { rows in
                var cell = try XCTUnwrap(rows[0]["short"] as? [String: Any])
                cell["detail"] = long
                cell["detailShort"] = short
                rows[0]["short"] = cell
            }
            for chinese in [true, false] {
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "long-time")
                let language = chinese ? "zh" : "en"
                XCTAssertFalse(texts(drawn).contains(try XCTUnwrap(long[language] as? String)), language)
                let line = drawn.lines.first { $0.text == brief[language] as? String }
                XCTAssertEqual(line != nil, expected, language)
                XCTAssertNotEqual(line?.cut, true, language)
            }
        }
    }

    /// Two old subscriptions of one tool, read at the same time, in rows without a second line.
    func testOldTwinsStayApartInDenseRows() throws {
        let (scene, now) = try Self.glance("eight")
        func twins(_ first: String, _ second: String, _ age: [String: Any]) throws -> Picture {
            let surface = try Self.edited(scene) { rows in
                rows[1]["rowId"] = rows[0]["rowId"]
                rows[1]["vendorKey"] = rows[0]["vendorKey"]
                for (index, name) in [first, second].enumerated() {
                    rows[index]["name"] = Self.text(name, name)
                    Self.keep(&rows[index], plan: age)
                }
            }
            return try Self.picture(surface, now: now, chinese: false, file: "old-twins")
        }
        // The engine numbers the second one. The number is written in full, between the name and the age.
        let numbered = try twins("Claude Code", "Claude Code · 2", Self.text("failed yesterday 23:30", "读不到 · 昨天 23:30"))
        let number = try XCTUnwrap(numbered.lines.first { $0.text == "· 2" })
        XCTAssertFalse(number.cut)
        XCTAssertEqual(number.frame.minY + 0.8 * number.size, 78, accuracy: 0.01)
        let ages = numbered.lines.filter { $0.text == "failed yesterday 23:30" }
        XCTAssertEqual(ages.count, 2)
        XCTAssertLessThan(number.frame.maxX, try XCTUnwrap(ages.last).frame.minX)
        XCTAssertLessThanOrEqual(try XCTUnwrap(ages.last).frame.maxX, 148.1)

        // Names of the user's own that differ only at the end: the pictures of the two names differ as well.
        func difference(_ picture: Picture) -> Int {
            var count = 0
            for x in stride(from: CGFloat(30), to: 91, by: 0.5) {
                for y in stride(from: CGFloat(42), to: 57, by: 0.5) where (red(picture, x, y) > 128) != (red(picture, x, y + 24) > 128) {
                    count += 1
                }
            }
            return count
        }
        let age = Self.text("last 09:20", "上次 09:20")
        let same = difference(try twins("Claude Code home", "Claude Code home", age))
        XCTAssertGreaterThan(difference(try twins("Claude Code home", "Claude Code work", age)), same + 10)
    }

    /// Without an engine there are no numbers: the cause stands beside "?".
    func testNoEngineShowsTheCauseAndNoStrip() throws {
        let surface = WireOfflineSurfaces.unreadable.glance
        let row = try XCTUnwrap(surface.rows.first)
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: Date(timeIntervalSince1970: 0), chinese: chinese, file: "no-engine")
            let cause = try XCTUnwrap(drawn.lines.first { $0.text == (chinese ? row.value.zh : row.value.en) })
            XCTAssertFalse(cause.cut)
            XCTAssertTrue(texts(drawn).contains("?"))
            XCTAssertTrue(texts(drawn).contains(chinese ? surface.sentence.zh : surface.sentence.en))
        }
    }

    func testWaitingForConsentShowsNoNumberAndNoStrip() throws {
        let (surface, now) = try Self.glance("waiting")
        XCTAssertEqual(surface.state, .consent)
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "waiting")
            func said(_ text: RowsText) -> TEQuotaInk.Line? { drawn.lines.first { $0.text == (chinese ? text.zh : text.en) } }
            for row in surface.rows {
                XCTAssertEqual(try XCTUnwrap(said(row.value)).cut, false, "the status is written in full")
                XCTAssertNotNil(said(row.plan))
            }
            XCTAssertNotNil(said(surface.sentence))
            XCTAssertNotNil(said(surface.note))
            for day in surface.days { XCTAssertNil(said(day.label), day.label.en) }
            XCTAssertFalse(texts(drawn).contains("%"))
        }
    }

    func testEmptyOffersToAddOneAndDrawsNoStrip() throws {
        let (surface, now) = try Self.glance("empty")
        let row = try XCTUnwrap(surface.rows.first)
        // Row `no-tool` of the state table: the add row alone, with no conclusion and no note.
        XCTAssertEqual([surface.sentence.en, surface.sentence.zh, surface.note.en, surface.note.zh], ["", "", "", ""])
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "empty")
            for text in [row.name, row.plan, row.value] {
                let line = try XCTUnwrap(drawn.lines.first { $0.text == (chinese ? text.zh : text.en) }, text.en)
                XCTAssertFalse(line.cut, text.en)
            }
            for day in surface.days { XCTAssertFalse(texts(drawn).contains(chinese ? day.label.zh : day.label.en), day.label.en) }
            // Row `no-tool` of desktop/tests/shared/states/glance.json. `visible_facts`: "Row link to add a tool". `zh`
            // and `en`: that link and one second line. `hidden_elements`: "strip, columns". So these are all the words:
            // the product name and the two keys on the hull, the title line, the row's add mark and its two lines. There
            // is no conclusion, note, day or column word.
            let words: [String] = [
                "ModelPlan", chinese ? "提醒" : "Alerts", Self.panelWord(chinese),
                chinese ? surface.title.zh : surface.title.en, chinese ? surface.range.zh : surface.range.en,
                "+",
                chinese ? "接入一个工具" : "Add a tool",
                chinese ? "这台 Mac 上没有找到能读的工具" : "No tool that can be read was found on this Mac",
            ]
            XCTAssertEqual(texts(drawn), words)
        }
    }

    func testEightRowsFitAndTheLastOfNineNamesTheOthers() throws {
        let (eight, now) = try Self.glance("eight")
        let full = try Self.picture(eight, now: now, chinese: false, file: "eight")
        for (index, row) in eight.rows.enumerated() {
            let baseline = 40 + CGFloat(index) * 24 + 14
            XCTAssertTrue(full.lines.contains { $0.text == row.name.en && abs($0.frame.minY + 0.8 * $0.size - baseline) < 0.01 }, row.name.en)
        }
        let (nine, later) = try Self.glance("nine")
        let drawn = try Self.picture(nine, now: later, chinese: false, file: "nine")
        let rest = try XCTUnwrap(nine.rows.last)
        XCTAssertEqual(rest.kind, .rest)
        XCTAssertTrue(texts(drawn).contains(rest.name.en))
        XCTAssertTrue(texts(drawn).contains(rest.plan.en))
    }

    /// The strip is as wide as the range of the object: thirty days for plans with monthly quotas only.
    func testTheStripFollowsTheRangeOfTheObject() throws {
        let (surface, now) = try Self.glance("months")
        XCTAssertEqual(surface.rangeDays, 30)
        let drawn = try Self.picture(surface, now: now, chinese: true, file: "months")
        let day = try XCTUnwrap(surface.days.first { $0.at != nil })
        let at = try XCTUnwrap(EngineResetTimestampContract.date(day.at))
        let line = try XCTUnwrap(drawn.lines.first { $0.text == day.label.zh })
        XCTAssertEqual(line.frame.midX, 104 + CGFloat(at.timeIntervalSince(now) / (30 * 86_400)) * 234, accuracy: 0.1)
    }

    func testTheAlertsLampIsLitOnlyWithUnreadAlerts() throws {
        let (surface, now) = try Self.glance("normal")
        let center = (x: Int((TEGlanceFace.keys[0].maxX - 7.5) * 2), y: Int((TEGlanceFace.keys[0].minY + 7.5) * 2))
        func lamp(_ unread: Bool) throws -> CGFloat {
            let drawn = try Self.picture(surface, now: now, chinese: true, unread: unread, file: unread ? "unread" : "read")
            return try XCTUnwrap(drawn.bitmap.colorAt(x: center.x, y: center.y)?.usingColorSpace(.sRGB)).redComponent
        }
        XCTAssertGreaterThan(try lamp(true), 0.85)
        XCTAssertLessThan(try lamp(false), 0.6)
    }
}
