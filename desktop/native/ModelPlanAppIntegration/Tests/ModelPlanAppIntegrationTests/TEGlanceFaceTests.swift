// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanDock
import ModelPlanTEShell
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

/// The native Glance face over the scenes Go wrote for it (schema/app-cli/surfaces/scenes/), at 368 x 424.
/// Set MODELPLAN_GLANCE_SCENE_OUTPUT to a folder to keep the pictures.
@MainActor final class TEGlanceFaceTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }
        let now: Date
        let scenes: [Scene]
        let glanceExpiry: WireSurfaces
        let glanceExpiryPictures: [String: WireSurfaceGlanceExpiry]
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
        return try decoder.decode(Fixture.self, from: SurfaceScenes.data())
    }

    /// The Glance of the scene that shows a row of desktop/tests/shared/states/glance.json. Go holds each row's scene to
    /// what the row needs (cli/internal/surfaces); the pictures of the capture run are taken from the same list.
    private static func references() throws -> [String: String] {
        struct Reference: Decodable {
            let id: String
            let scene: String

            enum CodingKeys: String, CodingKey { case id, scene }

            init(from decoder: Decoder) throws {
                let fields = try decoder.container(keyedBy: CodingKeys.self)
                let row = try fields.decode(String.self, forKey: .id)
                id = row
                // The capture takes one picture per row. Go checks every listed scene.
                if let name = try? fields.decode(String.self, forKey: .scene) {
                    scene = name
                } else {
                    let names = try fields.decode([String].self, forKey: .scene)
                    scene = try XCTUnwrap(names.first, row)
                }
            }
        }
        let all = try JSONDecoder().decode([Reference].self, from: read("desktop/tests/shared/glance-scenes.json"))
        return Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0.scene) })
    }

    private static func shows(_ row: String) throws -> (WireSurface, Date) {
        try glance(XCTUnwrap(references()[row], row))
    }

    /// The word the app puts on the second key.
    private static func panelWord(_ chinese: Bool) -> String { TEGlanceNativeContent.panelWord(chinese: chinese) }

    /// The scenes are of a Mac in UTC+8.
    private static func calendar() throws -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 8 * 3600))
        return calendar
    }

    static func glance(_ name: String) throws -> (WireSurface, Date) {
        let all = try Self.fixture()
        return (try XCTUnwrap(all.scenes.first { $0.name == name }, name).surfaces.glance, all.now)
    }

    func testGlanceChecksOnlyTheAnnouncementNamedByTheEngine() throws {
        XCTAssertEqual(try XCTUnwrap(WireCatalogue.sentence("glance.extraReset", locale: "en")), " extra reset ")
        XCTAssertEqual(try XCTUnwrap(WireCatalogue.sentence("glance.extraReset", locale: "zh-CN")), " 额外重置")
        let (surface, now) = try Self.glance("announced")
        let subject = try XCTUnwrap(surface.subject)
        let id = try XCTUnwrap(subject.resetEventId)
        let clock = DockNewsClockStore()
        func event(_ id: String) -> EngineResetEvent {
            EngineResetEvent(id: id, rowID: "tool", provider: "tool", status: "announced",
                             publishedAt: now, expiresAt: now.addingTimeInterval(86400),
                             planIDs: nil, confirms: nil, scheduledFrom: now.addingTimeInterval(7200),
                             scheduledThrough: now.addingTimeInterval(7200))
        }
        let events = [event("other"), event(id)]
        let later = now.addingTimeInterval(1800)
        clock.look([DockNewsClock.key(eventID: "other", status: "announced")], at: now)
        XCTAssertFalse(TEGlanceFace.isRetiredReset(subject, events: events, clock: clock, now: later))
        let selected = DockNewsClockStore()
        selected.look([DockNewsClock.key(eventID: id, status: "announced")], at: now)
        for chinese in [false, true] {
            var face = TEGlanceFace(surface: surface, now: later, chinese: chinese, dark: false,
                                    zaiMarkEnabled: false, panelWord: Self.panelWord(chinese))
            face.retiredReset = TEGlanceFace.isRetiredReset(subject, events: events, clock: selected, now: later)
            XCTAssertTrue(face.retiredReset)
            XCTAssertFalse(face.summary.contains(chinese ? surface.sentence.zh : surface.sentence.en))
            XCTAssertFalse(face.elements.contains { $0.target == .conclusion })
        }
    }

    func testLegacyAnnouncementStaysVisibleUntilAllMatchesRetire() throws {
        let (surface, now) = try Self.glance("announced")
        let subject = try XCTUnwrap(surface.subject)
        let legacy = try WireSurfaceSubject(memberId: subject.memberId, name: subject.name, rest: subject.rest,
                                            mark: subject.mark, spoken: subject.spoken)
        XCTAssertNil(legacy.resetEventId)
        let events = ["first", "second"].map { id in
            EngineResetEvent(id: id, rowID: "tool", provider: "tool", status: "announced",
                             publishedAt: now, expiresAt: now.addingTimeInterval(86400),
                             planIDs: nil, confirms: nil, scheduledFrom: now.addingTimeInterval(7200),
                             scheduledThrough: now.addingTimeInterval(7200))
        }
        let clock = DockNewsClockStore()
        let later = now.addingTimeInterval(1800)
        clock.look([DockNewsClock.key(eventID: events[0].id, status: "announced")], at: now)
        XCTAssertFalse(TEGlanceFace.isRetiredReset(legacy, events: events, clock: clock, now: later))
        clock.look([DockNewsClock.key(eventID: events[1].id, status: "announced")], at: now)
        XCTAssertTrue(TEGlanceFace.isRetiredReset(legacy, events: events, clock: clock, now: later))
        XCTAssertFalse(TEGlanceFace.isRetiredReset(legacy, events: [], clock: clock, now: later))
    }

    /// The strip ends a used-up wait at the time these words name, so a look does not take them away.
    func testAUsedUpReturnKeepsItsAnnouncedTimeAfterALook() throws {
        for name in ["used_up_announced", "used_up_announced_later"] {
            let (surface, now) = try Self.glance(name)
            let subject = try XCTUnwrap(surface.subject)
            let id = try XCTUnwrap(subject.resetEventId)
            let event = EngineResetEvent(id: id, rowID: "tool", provider: "tool", status: "announced",
                                         publishedAt: now, expiresAt: now.addingTimeInterval(86400),
                                         planIDs: nil, confirms: nil, scheduledFrom: now.addingTimeInterval(7200),
                                         scheduledThrough: now.addingTimeInterval(7200))
            let clock = DockNewsClockStore()
            clock.look([DockNewsClock.key(eventID: id, status: "announced")], at: now)
            XCTAssertFalse(TEGlanceFace.isRetiredReset(subject, events: [event], clock: clock, now: now.addingTimeInterval(1800)), name)
        }
    }

    func testUntimedConfirmationRetiresAfterTheNewsGracePeriod() throws {
        let (surface, now) = try Self.glance("confirmed_reset_untimed")
        let subject = try XCTUnwrap(surface.subject)
        let event = EngineResetEvent(id: "reset", rowID: "codex", provider: "codex", status: "confirmed",
                                     publishedAt: now, expiresAt: now.addingTimeInterval(86400),
                                     planIDs: nil, confirms: "announcement")
        XCTAssertNil(event.confirmedAt)
        let clock = DockNewsClockStore()
        clock.look([DockNewsClock.key(eventID: event.id, status: event.status)], at: now)
        XCTAssertFalse(TEGlanceFace.isRetiredReset(subject, events: [event], clock: clock, now: now.addingTimeInterval(1799)))
        XCTAssertTrue(TEGlanceFace.isRetiredReset(subject, events: [event], clock: clock, now: now.addingTimeInterval(1800)))
    }

    func testRetiredResetStaysOutOfGlanceOnTheNextAnswer() throws {
        let clock = DockNewsClockStore()
        let (surface, now) = try Self.glance("confirmed_reset")
        let event = EngineResetEvent(id: "reset", rowID: "tool", provider: "tool", status: "confirmed",
                                     publishedAt: now, expiresAt: now.addingTimeInterval(86400),
                                     planIDs: nil, confirms: "announcement", confirmedAt: now)
        let subject = try XCTUnwrap(surface.subject)
        XCTAssertFalse(TEGlanceFace.isRetiredReset(subject, events: [event], clock: clock, now: now))
        clock.look([DockNewsClock.key(eventID: event.id, status: event.status)], at: now)
        let later = now.addingTimeInterval(1800)
        for chinese in [false, true] {
            var face = TEGlanceFace(surface: surface, now: later, chinese: chinese, dark: false,
                                    zaiMarkEnabled: false, panelWord: Self.panelWord(chinese))
            let notice = chinese ? surface.sentence.zh : surface.sentence.en
            XCTAssertTrue(face.summary.contains(notice))
            face.retiredReset = TEGlanceFace.isRetiredReset(subject, events: [event], clock: clock, now: later)
            XCTAssertFalse(face.summary.contains(notice))
            XCTAssertNil(face.conclusionTip)
            XCTAssertFalse(face.elements.contains { $0.target == .conclusion })
            XCTAssertTrue(face.elements.contains { $0.target == .panelKey })
        }
    }

    /// The six calm subscriptions have three lanes. Remove the last unlaned row for the five-row capture.
    private static func fiveSubscriptions() throws -> WireSurface {
        let six = try shows("rows-5-8").0
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(six)) as? [String: Any])
        object["rows"] = Array(try XCTUnwrap(object["rows"] as? [[String: Any]]).prefix(5))
        object["title"] = text("Quota · All 5", "额度 · 全部 5 个")
        object["lanesRest"] = text("The other 2 last to their reset", "其余 2 个都够用到下次重置")
        return try JSONDecoder().decode(WireSurface.self, from: JSONSerialization.data(withJSONObject: object))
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

    private static func expiryPictures(_ fixture: Fixture) throws -> [String: WireSurfaceGlanceExpiry] {
        var pictures = fixture.glanceExpiryPictures
        pictures["expired-four"] = try XCTUnwrap(fixture.glanceExpiry.glanceExpiries?.first)
        return pictures
    }

    func testExpiredReadingLeavesThePictureAndSpeech() throws {
        let fixture = try Self.fixture()
        let reply = fixture.glanceExpiry
        let expiry = try XCTUnwrap(reply.glanceExpiries?.first)
        let before = try Self.picture(reply.glance, now: fixture.now, chinese: false, file: "before-expiry")
        let after = try Self.picture(expiry.glance, now: fixture.now.addingTimeInterval(60), chinese: false, file: "expiry") {
            XCTAssertTrue($0.elements[1].spoken.contains("out of date"))
            XCTAssertFalse($0.elements[1].spoken.contains("42%"))
        }
        XCTAssertTrue(before.lines.contains { $0.text == "42" && $0.white })
        XCTAssertFalse(after.lines.contains { $0.text == "42" })
        let valid = try XCTUnwrap(before.lines.first { $0.text == "62" && $0.white })
        XCTAssertTrue(after.lines.contains(valid))
    }

    func testExpiryPicturesKeepTheReadTimeInTheHeaderAndInEachWindowsSpeech() throws {
        let pictures = try Self.expiryPictures(Self.fixture())
        XCTAssertEqual(Set(pictures.keys), ["expired-four", "expired-one-old", "expired-one-reset", "expired-nine"])
        for (name, expiry) in pictures {
            let now = try XCTUnwrap(ISO8601DateFormatter().date(from: expiry.at.rawValue))
            for chinese in [false, true] {
                for dark in [false, true] {
                    let drawn = try Self.picture(expiry.glance, now: now, chinese: chinese, dark: dark, file: name) { face in
                        if let single = face.surface.single {
                            let read = chinese ? "上次成功 02:29" : "last read 02:29"
                            for element in face.elements.prefix(single.windows.count) {
                                XCTAssertTrue(element.spoken.contains(read), element.spoken)
                            }
                        }
                    }
                    let body = Array(drawn.lines.dropFirst(3))
                    for (index, line) in body.enumerated() {
                        XCTAssertFalse(line.cut, "\(name): \(line)")
                        for other in body[(index + 1)...] {
                            XCTAssertFalse(line.frame.insetBy(dx: 0.2, dy: 0.2).intersects(other.frame), "\(name): \(line) and \(other)")
                        }
                    }
                    if name == "expired-one-old" {
                        let plan = chinese ? "上次 02:29" : "last 02:29"
                        XCTAssertEqual(body.filter { $0.text == plan }.count, 1)
                    } else {
                        XCTAssertFalse(body.contains { $0.text == "42" }, name)
                    }
                }
            }
        }
    }

    private static func picture(_ surface: WireSurface, now: Date, chinese: Bool, dark: Bool = true, unread: Bool = false,
                                file name: String, into folder: URL? = nil,
                                change: (inout TEGlanceFace) -> Void = { _ in }) throws -> Picture {
        var face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: dark, zaiMarkEnabled: true,
                                panelWord: Self.panelWord(chinese), unread: unread)
        face.calendar = try calendar()
        change(&face)
        let context = try XCTUnwrap(CGContext(data: nil, width: 736, height: 848, bitsPerComponent: 8, bytesPerRow: 0,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: 848)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        let lines = TECompactPlate.withFinishedPictures { face.draw(plate: TECompactPlate(), scale: 2) }
        let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        let kept = ProcessInfo.processInfo.environment["MODELPLAN_GLANCE_SCENE_OUTPUT"].map { URL(fileURLWithPath: $0, isDirectory: true) }
        if let folder = folder ?? kept {
            let file = folder.appendingPathComponent("\(name)-\(dark ? "black" : "silver")-\(chinese ? "zh" : "en").png")
            try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: file)
        }
        return Picture(lines: lines, bitmap: bitmap)
    }

    /// `failed-reading-user-must-act` in desktop/tests/shared/states/glance.json, for the first rows of a scene.
    /// The tooltip is the engine's for a sign-in that expired beside a kept reading.
    private static func denseMustAct(_ surface: WireSurface, rows count: Int = 1,
                                     plan: [String: Any] = ["en": "old 09:20", "zh": "旧 09:20"]) throws -> WireSurface {
        try edited(surface) { rows in
            for index in 0..<count {
                rows[index]["mark"] = "question"
                keep(&rows[index], plan: plan)
                rows[index]["tooltip"] = text("Sign-in expired · last ok 09:20", "登录过期 · 上次成功 09:20")
            }
        }
    }

    /// The Glance fixture has no unread records (#2972). The key's scene supplies the unread count and the
    /// two windows of its single subscription. For the overflow layout use seven windows of the dense scene.
    private static func alerts(_ widget: WireSurface, count: Int, chinese: Bool) -> TEGlanceAlerts {
        let rows = widget.rows.flatMap { row in
            (row.card?.windows ?? []).map { window in
                let name = chinese ? row.name.zh : row.name.en
                let label = chinese ? window.name.zh : window.name.en
                let value = chinese ? window.value.zh : window.value.en
                let unit = chinese ? window.unit.zh : window.unit.en
                return TEGlanceAlerts.Row(id: row.memberId + label, memberID: row.memberId, name: name,
                                          message: "\(label) \(value)\(unit)", time: chinese ? window.detail.zh : window.detail.en)
            }
        }
        let selected = rows.prefix(count)
        let limit = count > TEGlanceAlerts.most ? TEGlanceAlerts.most - 1 : TEGlanceAlerts.most
        return TEGlanceAlerts(rows: Array(selected.prefix(limit)), ids: selected.map(\.id), update: nil, chinese: chinese)
    }

    /// Both four-row scenes have the same weekly warning with 56% left.
    private static func weeklyAlert(_ surface: WireSurface, now: Date, chinese: Bool, countsUsed: Bool,
                                    runOut: Date? = nil) throws -> TEGlanceAlerts {
        let row = try XCTUnwrap(surface.rows.first { $0.long?.mark == .warning })
        let record = try WireUnreadRecord(id: String(repeating: "1", count: 32), source: "quota", subscriptionRef: row.memberId,
                                          windowId: "weekly", severity: .warning, expiresAt: WireTimestamp("2026-12-30T20:00:00Z"))
        let window = DockQuotaWindowInput(id: record.windowId, period: .week, label: chinese ? "周" : "Week", remainingPercent: 56,
                                          resetsAt: now.addingTimeInterval(5 * 86400), durationSeconds: 7 * 86400)
        var input = DockInstrumentInput(id: row.memberId, name: chinese ? row.name.zh : row.name.en, windows: [window])
        input.dataState = .fresh
        let runOuts = runOut.map { [row.memberId: [record.windowId: $0]] } ?? [:]
        return TEGlanceAlerts(records: [record], hidden: [], update: nil, inputs: [input], runOuts: runOuts, names: [:],
                              now: now, chinese: chinese, countsUsed: countsUsed)
    }

    private static func alertScene() throws -> WireSurface {
        try teWidgetScene(WidgetTableRow.scene("key-unread"))
    }

    /// One alert, on a subscription that cannot be read now.
    private static func unreadableAlert(_ row: WireSurfaceRow, chinese: Bool) -> TEGlanceAlerts {
        TEGlanceAlerts(rows: [.init(id: "a", memberID: row.memberId, name: chinese ? row.name.zh : row.name.en,
                                    message: TEGlanceAlerts.unreadable(chinese: chinese), time: "")], ids: ["a"], update: nil, chinese: chinese)
    }

    /// Where the small screen on the second key has its block in a picture: the app's own placement on a display with
    /// 1440 x 875 pt of usable room. The Deck was last dragged to `corner` (0 or 1 across, 0 or 1 down), or never.
    private static func deckPlace(rememberedAt corner: CGPoint? = nil) throws -> CGPoint {
        let display = CockpitScreen(frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
                                    visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 875))
        let mark = CGRect(x: 1200, y: 875, width: 28, height: 24)
        let session = CockpitShellSession()
        if let corner {
            let deck = try XCTUnwrap(CockpitShellLayout.fit(usable: display.visibleFrame, anchor: mark,
                                                            basis: CockpitSizeBasis(screens: [display]))).frame.size
            session.remember(CGPoint(x: corner.x * (display.visibleFrame.width - deck.width),
                                     y: (1 - corner.y) * (display.visibleFrame.height - deck.height)),
                             arrangement: CockpitDeckPlacement.key(for: display), on: display.frame)
        }
        // The Glance as it hangs under the mark.
        return try XCTUnwrap(session.deckPlace(fromGlance: CGRect(x: 1030, y: 445, width: 368, height: 424), size: .automatic,
                                               anchor: mark, screens: { [display] }))
    }

    /// The pictures of the design capture scenario `glance-face`
    /// (desktop/native/tools/ci/design-captures.d/glance-face.json), from the scenes the state table names.
    private static let picturesByRow = [
        "one": "rows-1", "four": "current", "six": "rows-5-8", "eight": "prepaid-balance",
        "kept": "failed-reading-user-must-act", "used-up": "used-up", "nine": "rows-9-plus",
        "dense-kept": "kept-dense-old", "no-reading": "failed-cause-texts",
        "causes": "failed-no-valid-reading-must-act", "long-name": "long-name",
        "monthly": "monthly-column-only", "announced": "announced-reset", "all-kept": "all-failed-kept",
        "run-out-announced": "run-out-announced-reset", "tight-announced": "tight-announced-reset",
        "peak-one": "peak-known-one", "peak-many": "peak-known-many", "peak-tentative": "peak-tentative",
        "peak-unavailable": "peak-unavailable", "empty": "no-tool", "reading": "reading", "consent": "consent-first-run",
    ]

    static func drawCaptureScenes(into folder: URL) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let fixture = try Self.fixture()
        let now = fixture.now
        let expiries = try expiryPictures(fixture)
        var states = try picturesByRow.map { (picture, row) in (picture, try shows(row).0) }
        states += [
            // With five or more rows the mark and read time share the line with the name.
            ("dense-must-act", try glance("dense_earlier_day").0),
            // Read on earlier days, from the engine's own rows.
            ("dense-earlier-day", try glance("dense_earlier_day").0),
            // The longest cause on a kept row, from the engine's own rows.
            ("kept-keychain", try glance("kept_keychain").0),
            // What the 5-hour cell keeps under that cause: a return time, paid use, a window of another length.
            ("kept-keychain-used-up", try glance("kept_keychain_used_up").0),
            ("kept-keychain-overage", try glance("kept_keychain_overage").0),
            ("kept-keychain-day-window", try glance("kept_keychain_day_window").0),
            ("dense-kept-week", try glance("dense_kept_week").0),
            ("dense-kept-twin", try denseKeptTwin()),
            ("dense-used-up-month", try glance("dense_used_up_month").0),
            ("dense-used-up-unknown", try glance("dense_used_up_unknown").0),
            ("used-up-unknown-named", try glance("used_up_unknown_named").0),
            ("kept-week-three", try glance("kept_week_three").0),
            ("announced-longer", try glance("announced_claude").0),
            ("run-out-long-name", try glance("run_out_long_name").0),
            // A used-up wait ends at an announced time only under the sentence that names it, within hours and days ahead.
            ("used-up-announced", try glance("used_up_announced").0),
            ("used-up-announced-later", try glance("used_up_announced_later").0),
            // A run-out beside an announced reset: a wide wait, a day alone, the latest moment of a range.
            ("run-out-announced-gap", try glance("run_out_announced_gap").0),
            ("run-out-announced-date", try glance("run_out_announced_date").0),
            ("run-out-announced-window", try glance("run_out_announced_window").0),
            ("tight-announced-today", try glance("tight_announced_today").0),
        ]
        let unread = try shows("failed-no-valid-reading-must-act").0
        let four = try shows("top-key-full-panel").0, second = TEGlanceTarget.row(four.rows[1].memberId)
        let panel = try shows("top-key-alerts").0
        let key = try alertScene(), dense = try teWidgetScene(WidgetTableRow.scene("widget-many"))
        let count = try XCTUnwrap(key.unread)
        let used = try shows("glance-counted-used").0
        let usedAlerts = try [false, true].map { try weeklyAlert(used, now: now, chinese: $0, countsUsed: true) }
        let forecast = try XCTUnwrap(four.lanes?.first { $0.memberId == four.subject?.memberId })
        let runOut = try XCTUnwrap(EngineResetTimestampContract.date(forecast.lane.bands.first?.until))
        let runOutAlerts = try [false, true].map { try weeklyAlert(four, now: now, chinese: $0, countsUsed: false, runOut: runOut) }
        let eight = try glance("eight").0
        let touched: [(String, WireSurface, (inout TEGlanceFace) -> Void)] = [
            ("counted-used-alerts", used, {
                $0.countsUsed = true
                $0.unread = true
                $0.alerts = usedAlerts[$0.chinese ? 1 : 0]
            }),
            ("alerts", panel, { $0.unread = count > 0; $0.alerts = alerts(key, count: count, chinese: $0.chinese) }),
            ("alerts-run-out", four, {
                $0.unread = true
                $0.alerts = runOutAlerts[$0.chinese ? 1 : 0]
            }),
            ("alerts-newer", panel, {
                $0.unread = true
                var list = alerts(key, count: count, chinese: $0.chinese)
                list.hasNewerAlerts = true
                $0.alerts = list
            }),
            ("alerts-seven", panel, { $0.unread = true; $0.alerts = alerts(dense, count: 7, chinese: $0.chinese) }),
            ("alerts-unreadable", unread, { $0.unread = true; $0.alerts = unreadableAlert(unread.rows[0], chinese: $0.chinese) }),
            ("conclusion-focus", four, { $0.focused = .conclusion }),
            ("conclusion-focus-long", try glance("run_out_long_name").0, { $0.focused = .conclusion }),
            ("no-alerts", panel, { $0.alerts = alerts(key, count: 0, chinese: $0.chinese) }),
            ("pressed", four, { $0.pressed = second }),
            ("hover", four, { $0.hovered = second }),
            ("focus", four, { $0.focused = second }),
            ("focus-dense", eight, { $0.focused = .row(eight.rows[0].memberId) }),
            ("key-pressed", four, { $0.pressed = .panelKey }),
            ("key-focus", four, { $0.focused = .panelKey }),
        ]
        var pictures: [(String, WireSurface, CGPoint, (inout TEGlanceFace) -> Void)] = []
        let home = try deckPlace()
        for (state, surface) in states { pictures.append((state, surface, home, { _ in })) }
        for size in ["one", "four", "eight"] {
            let surface = try glance("glance_used_" + size).0
            pictures.append(("counted-used-" + size, surface, home, { $0.countsUsed = true }))
        }
        for (state, surface, change) in touched { pictures.append((state, surface, home, change)) }
        // The block in the key's small screen, for a Deck last dragged into each corner of the display.
        for (state, corner) in [("deck-top-right", CGPoint(x: 1, y: 0)), ("deck-bottom-right", CGPoint(x: 1, y: 1)),
                                ("deck-top-left", CGPoint(x: 0, y: 0)), ("deck-bottom-left", CGPoint(x: 0, y: 1))] {
            let place = try deckPlace(rememberedAt: corner)
            pictures.append((state, four, place, { _ in }))
        }
        for (state, surface, place, change) in pictures {
            for dark in [false, true] {
                for chinese in [false, true] {
                    _ = try picture(surface, now: now, chinese: chinese, dark: dark, file: "glance-face-\(state)", into: folder) {
                        $0.deckPlace = place
                        change(&$0)
                    }
                }
            }
        }
        for (state, expiry) in expiries {
            let instant = try XCTUnwrap(ISO8601DateFormatter().date(from: expiry.at.rawValue))
            for dark in [false, true] {
                for chinese in [false, true] {
                    _ = try picture(expiry.glance, now: instant, chinese: chinese, dark: dark, file: "glance-face-\(state)", into: folder) {
                        $0.deckPlace = home
                    }
                }
            }
        }
        for (state, surface) in states where ["all-kept", "peak-one", "empty", "dense-kept-week", "dense-used-up-unknown"].contains(state) {
            for dark in [false, true] {
                for chinese in [false, true] {
                    try tooltipPicture(surface, now: now, chinese: chinese, dark: dark, state: state, into: folder)
                }
            }
        }
    }

    /// The face with the tooltip of its conclusion or row written beside it. A drawn face has no system tooltip window, so the
    /// picture holds the string the app registers over the dashed area, and says that the test wrote it there.
    private static func tooltipPicture(_ surface: WireSurface, now: Date, chinese: Bool, dark: Bool, state: String,
                                       into folder: URL) throws {
        let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: dark, zaiMarkEnabled: true,
                                panelWord: Self.panelWord(chinese))
        let drawn = try picture(surface, now: now, chinese: chinese, dark: dark, file: "glance-face-\(state)")
        let size = CGSize(width: TEGlanceFace.size.width * 2, height: TEGlanceFace.size.height)
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width) * 2, height: Int(size.height) * 2, bitsPerComponent: 8,
            bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: size.height * 2)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        NSColor(white: 0.9, alpha: 1).setFill()
        CGRect(origin: .zero, size: size).fill()
        drawn.bitmap.draw(in: CGRect(origin: .zero, size: TEGlanceFace.size), from: .zero, operation: .sourceOver, fraction: 1,
                          respectFlipped: true, hints: nil)
        let frame: CGRect
        let tip: String?
        var hovered: WireSurfaceRow?
        if state == "dense-kept-week" {
            hovered = try XCTUnwrap(surface.rows.first { $0.planIsAge == true && $0.emphasis == .value })
        } else if state == "dense-used-up-unknown" {
            hovered = try XCTUnwrap(surface.rows.first { $0.rowId == "grok" })
        }
        if let row = hovered {
            let element = try XCTUnwrap(face.elements.first { $0.target == .row(row.memberId) })
            frame = element.frame
            tip = try XCTUnwrap(element.tooltip)
        } else {
            frame = TEGlanceFace.summaryFrame
            tip = face.conclusionTip
        }
        let area = NSBezierPath(rect: frame)
        area.setLineDash([3, 2], count: 2, phase: 0)
        NSColor.systemPink.setStroke()
        area.stroke()
        func write(_ text: String, y: CGFloat, size: CGFloat) {
            (text as NSString).draw(in: CGRect(x: TEGlanceFace.size.width + 16, y: y, width: TEGlanceFace.size.width - 32, height: 60),
                                    withAttributes: [.font: NSFont.systemFont(ofSize: size), .foregroundColor: NSColor.black])
        }
        write("Written by the test, not the system tooltip window. Tooltip over the dashed area:", y: 200, size: 11)
        write(tip ?? "(none: no tooltip is registered there)", y: 250, size: 13)
        let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        let file = folder.appendingPathComponent("glance-face-\(state)-tooltip-\(dark ? "black" : "silver")-\(chinese ? "zh" : "en").png")
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: file)
    }

    /// The Deck review uses the same native face, plate and scale as the Glance captures.
    static func countedUsedPNG(_ size: String, chinese: Bool, dark: Bool) throws -> Data {
        try capturePNG("glance_used_" + size, chinese: chinese, dark: dark)
    }

    func testOnlyTheListedUpdateHasTheUpdateAction() throws {
        let (surface, now) = try Self.glance("glance_used_four")
        let id = UUID()
        var face = TEGlanceFace(surface: surface, now: now, chinese: false, dark: false, zaiMarkEnabled: true,
                                panelWord: Self.panelWord(false), unread: false)
        let rows = [TEGlanceAlerts.Row(id: "other", memberID: "", name: "", message: "Other", time: ""),
                    TEGlanceAlerts.Row(id: id.uuidString, memberID: "", name: "", message: "Update", time: "")]
        face.alerts = TEGlanceAlerts(rows: rows, ids: [], update: nil, listedUpdate: id, chinese: false)
        XCTAssertNil(face.elements.first { $0.target == .alert("other") }?.action)
        XCTAssertEqual(face.elements.first { $0.target == .alert(id.uuidString) }?.action, .viewUpdate(id))
    }

    static func updatePicture(_ offer: TEUpdateAlert, chinese: Bool, dark: Bool, focused: Bool) throws -> Data {
        let (surface, now) = try glance("glance_used_four")
        let drawn = try picture(surface, now: now, chinese: chinese, dark: dark, unread: !offer.read, file: "update") {
            $0.alerts = TEGlanceAlerts(records: [], hidden: [], update: offer, inputs: [], runOuts: [:],
                                       names: [:], now: now, chinese: chinese)
            if focused { $0.focused = .alert(offer.id.uuidString) }
            XCTAssertEqual($0.elements.first { $0.target == .alert(offer.id.uuidString) }?.action, .viewUpdate(offer.id))
        }
        return try XCTUnwrap(drawn.bitmap.representation(using: .png, properties: [:]))
    }

    static func capturePNG(_ scene: String, chinese: Bool, dark: Bool, countsUsed: Bool = true) throws -> Data {
        let (surface, now) = try glance(scene)
        let place = try deckPlace()
        let drawn = try picture(surface, now: now, chinese: chinese, dark: dark, file: scene) {
            $0.deckPlace = place
            $0.countsUsed = countsUsed
        }
        return try XCTUnwrap(drawn.bitmap.representation(using: .png, properties: [:]))
    }

    /// The Design-captures scenario `3313-te-cause-words`: a refused saved key beside a kept reading and without one.
    static func drawSavedKeyScenes(into folder: URL, dark: Bool, locale: String) throws {
        let now = try fixture().now
        for (name, scene) in [("kept", "saved_key_kept"), ("no-reading", "saved_key_lost")] {
            let drawn = try picture(glance(scene).0, now: now, chinese: locale == "zh-CN", dark: dark, file: scene)
            let file = "glance-cause-saved-key-\(name)-\(dark ? "black" : "silver")-\(locale).png"
            try XCTUnwrap(drawn.bitmap.representation(using: .png, properties: [:])).write(to: folder.appendingPathComponent(file))
        }
    }

    /// Draw the engine's finished row, including the step beside the cause.
    static func drawRemovalStopped(_ scene: String, into file: URL, dark: Bool, locale: String) throws {
        let (surface, now) = try glance(scene)
        let chinese = locale == "zh-CN"
        let drawn = try picture(surface, now: now, chinese: chinese, dark: dark, file: scene)
        try checkRemovalWords(drawn, surface: surface, chinese: chinese, scene: scene)
        try XCTUnwrap(drawn.bitmap.representation(using: .png, properties: [:])).write(to: file)
    }

    /// The kept removal row of a plan with a 5-hour and a weekly window. The 5-hour cell is the one the engine makes
    /// for a kept reading of both.
    private static func removalWithBothWindows() throws -> (WireSurface, Date) {
        let (kept, now) = try glance("key_removal_kept")
        let donor = try XCTUnwrap(glance("kept_keychain").0.rows.first { $0.mark == .question })
        let five = try JSONSerialization.jsonObject(with: JSONEncoder().encode(XCTUnwrap(donor.short)))
        let surface = try edited(kept) { rows in
            let index = try XCTUnwrap(rows.firstIndex { $0["mark"] as? String == "question" })
            rows[index]["short"] = five
        }
        return (surface, now)
    }

    static func drawRemovalStoppedWithBothWindows(into file: URL, dark: Bool, locale: String) throws {
        let (surface, now) = try removalWithBothWindows()
        let chinese = locale == "zh-CN"
        let drawn = try picture(surface, now: now, chinese: chinese, dark: dark, file: "key_removal_kept_two_windows")
        try checkRemovalWords(drawn, surface: surface, chinese: chinese, scene: "key_removal_kept_two_windows")
        try XCTUnwrap(drawn.bitmap.representation(using: .png, properties: [:])).write(to: file)
    }

    func testAStoppedRemovalBesideBothWindowsIsSaidWhole() throws {
        let (surface, now) = try Self.removalWithBothWindows()
        let row = try XCTUnwrap(surface.rows.first { $0.mark == .question })
        let cells = [try XCTUnwrap(row.short), try XCTUnwrap(row.long)]
        for cell in cells { XCTAssertEqual(cell.emphasis, WireSurfaceEmphasis.none) }
        for chinese in [true, false] {
            for dark in [false, true] {
                let place = "\(chinese ? "zh" : "en"), \(dark ? "black" : "silver")"
                let drawn = try Self.picture(surface, now: now, chinese: chinese, dark: dark, file: "key_removal_kept_two_windows")
                try Self.checkRemovalWords(drawn, surface: surface, chinese: chinese, scene: place)
                for cell in cells {
                    let number = chinese ? cell.value.zh : cell.value.en
                    let line = try XCTUnwrap(drawn.lines.first { $0.text == number }, place)
                    XCTAssertFalse(line.cut, number)
                }
                // The two keys and the product name stand on the hull.
                let body = Array(drawn.lines.dropFirst(3))
                for (index, line) in body.enumerated() {
                    for other in body[(index + 1)...] {
                        XCTAssertFalse(line.frame.insetBy(dx: 0.2, dy: 0.2).intersects(other.frame), "\(place): \(line) and \(other)")
                    }
                }
            }
        }
    }

    private static func checkRemovalWords(_ drawn: Picture, surface: WireSurface, chinese: Bool, scene: String) throws {
        let row = try XCTUnwrap(surface.rows.first { $0.mark == .question })
        let cause = row.plan.en.isEmpty ? row.value : row.plan
        let step = try XCTUnwrap(row.recovery)
        let date = chinese ? row.detail.zh : row.detail.en
        let words = [chinese ? cause.zh : cause.en, chinese ? step.zh : step.en, "?", date]
        for word in words where !word.isEmpty {
            let line = try XCTUnwrap(drawn.lines.first { $0.text == word }, scene)
            XCTAssertFalse(line.cut, word)
        }
        XCTAssertFalse(drawn.lines.contains { $0.text == "!" })
    }

    /// The Design-captures scenario `te-saved-key-waits`: OpenCode Go was read before and its older saved key waits (#4291).
    static func drawSavedKeyWaits(into folder: URL, dark: Bool, locale: String) throws {
        let (surface, now) = try glance("saved_key_waits")
        let drawn = try picture(surface, now: now, chinese: locale == "zh-CN", dark: dark, file: "saved_key_waits")
        let file = "glance-\(dark ? "black" : "silver")-\(locale).png"
        try XCTUnwrap(drawn.bitmap.representation(using: .png, properties: [:])).write(to: folder.appendingPathComponent(file))
    }

    /// #4291: the row of a waiting saved key says the whole cause and the date of the last read, and shows no number.
    func testAWaitingSavedKeyIsSaidWhole() throws {
        let (surface, now) = try Self.glance("saved_key_waits")
        let row = try XCTUnwrap(surface.rows.first { $0.mark == .question })
        XCTAssertNil(row.short); XCTAssertNil(row.long); XCTAssertNil(row.bar)
        for chinese in [true, false] {
            let cause = chinese ? row.value.zh : row.value.en, read = chinese ? row.detail.zh : row.detail.en
            XCTAssertEqual(cause, chinese ? "保存的密钥需要授权" : "Saved key needs permission")
            XCTAssertTrue(read.hasPrefix(chinese ? "上次成功 " : "last ok "), read)
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "saved_key_waits")
            for word in ["?", cause, read] {
                let line = try XCTUnwrap(drawn.lines.first { $0.text == word }, "\(word): \(drawn.lines.map(\.text))")
                XCTAssertFalse(line.cut, word)
            }
        }
    }

    /// #3313: the engine's sentence for a refused saved key is whole, in the plan line of a kept reading and in the cells
    /// of a row without one. The rows are the engine's own.
    func testARefusedSavedKeyIsSaidWhole() throws {
        for (name, kept) in [("saved_key_kept", true), ("saved_key_lost", false)] {
            let (surface, now) = try Self.glance(name)
            let row = try XCTUnwrap(surface.rows.first { $0.mark == .question }, name)
            for chinese in [true, false] {
                let said = kept ? row.plan : row.value
                let word = chinese ? said.zh : said.en
                XCTAssertEqual(word, chinese ? "密钥已失效" : "Key no longer works", name)
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: name)
                let line = try XCTUnwrap(drawn.lines.first { $0.text == word }, "\(name): \(drawn.lines.map(\.text))")
                XCTAssertFalse(line.cut, name)
            }
        }
    }

    /// Every word the display object holds for the Glance, in one language.
    private func words(_ surface: WireSurface, chinese: Bool) -> Set<String> {
        var all = [surface.title, surface.range, surface.sentence, surface.note]
        all += [surface.columns?.short, surface.columns?.long].compactMap { $0 }
        all += surface.days.map(\.label)
        all += [surface.lanesRest, surface.peakLegend, surface.subject?.name].compactMap { $0 }
        var times: [String] = []
        for lane in surface.lanes ?? [] {
            all.append(lane.name)
            for band in lane.lane.bands {
                times += [band.time, band.timeShort].compactMap { $0 }.map { TEGlanceFace.stripTime($0, chinese: chinese) }
            }
        }
        if let single = surface.single {
            all.append(single.plan)
            for window in single.windows { all += [window.name, window.value, window.unit, window.detail, window.period, window.pace, window.paceBasis] }
            if let reserve = single.reserve { all += [reserve.name, reserve.value, reserve.expiry] }
        }
        for row in surface.rows {
            all += [row.name, row.plan, row.label, row.value, row.unit, row.detail]
            if let recovery = row.recovery { all.append(recovery) }
            let plan = chinese ? row.plan.zh : row.plan.en
            if row.emphasis == .none, row.mark == .none, let separator = plan.range(of: " · ") {
                times.append(String(plan[separator.upperBound...]))
            }
            for cell in [row.short, row.long].compactMap({ $0 }) { all += [cell.value, cell.unit, cell.detail, cell.detailShort] }
        }
        // #3192: what a forecast assumes stands before the name where the line has room for it.
        let said = surface.subject.map { [Self.said($0, chinese), chinese ? "按当前速度，" : "At this pace, "] } ?? []
        return Set(all.map { chinese ? $0.zh : $0.en } + said + times)
    }

    /// What is said of a subscription stands behind its name and arrow, without the space of the sentence.
    private static func said(_ subject: WireSurfaceSubject, _ chinese: Bool) -> String {
        (chinese ? subject.rest.zh : subject.rest.en).trimmingCharacters(in: .whitespaces)
    }

    private func texts(_ picture: Picture) -> [String] { picture.lines.map(\.text) }

    /// A single window's pace can wrap in the last column. Check the two lines in their own row
    /// before treating them as one field for the comparison with the engine's words.
    private func sceneTexts(_ picture: Picture, surface: WireSurface, chinese: Bool, place: String) -> [String] {
        var result = texts(picture)
        guard let single = surface.single else { return result }
        let ink = TEQuotaInk()
        // Work upwards so a replacement cannot move the indices of a row still to be checked.
        for (index, window) in single.windows.enumerated().reversed() {
            let pace = chinese ? window.pace.zh : window.pace.en
            let expected = TEGlanceFace.split(pace) { ink.width($0, size: 11) <= 338 - 246 }
            guard expected.count == 2 else { continue }
            let top = CGFloat(40 + index * 48)
            let indices = picture.lines.indices.filter {
                let frame = picture.lines[$0].frame
                return frame.minX == 246 && frame.midY > top && frame.midY < top + 48
            }
            let lines = indices.map { picture.lines[$0] }
            XCTAssertEqual(lines.map(\.text), expected, place)
            guard let first = indices.first, indices == [first, first + 1] else {
                XCTFail("\(place): expected two consecutive pace lines for \(pace)")
                continue
            }
            XCTAssertLessThan(lines[0].frame.minY, lines[1].frame.minY, place)
            XCTAssertFalse(lines.contains(where: \.cut), place)
            if lines.map(\.text) == expected {
                result.replaceSubrange(first...first + 1, with: [pace])
            }
        }
        return result
    }

    /// The stored sRGB bytes of the pixel at a point of the window. Not `colorAt`: it names another
    /// colour space for them, and converting that back to sRGB makes a dark grey lighter than it was drawn.
    private func windowPixel(_ picture: Picture, x: Int, y: Int) -> [Int] {
        var samples = [Int](repeating: 0, count: max(4, picture.bitmap.samplesPerPixel))
        picture.bitmap.getPixel(&samples, atX: x, y: y)
        return Array(samples.prefix(3))
    }

    private func channels(_ picture: Picture, _ x: CGFloat, _ y: CGFloat) -> [Int] {
        windowPixel(picture, x: Int((x + TEGlanceFace.screen.minX) * 2), y: Int((y + TEGlanceFace.screen.minY) * 2))
    }

    private func red(_ picture: Picture, _ x: CGFloat, _ y: CGFloat) -> Int { channels(picture, x, y)[0] }

    func testEverySceneDrawsOnlyTheObjectsWordsInsideTheApprovedSize() throws {
        XCTAssertEqual(TEGlanceFace.size, CGSize(width: 368, height: 424))
        let all = try Self.fixture()
        let refs = try Self.references()
        let pictured = Set(Self.picturesByRow.values).union(["top-key-full-panel", "top-key-alerts", "glance-counted-used"])
        let withoutPicture: Set<String> = [
            "rows-2-4", "lanes-rest", "second-column-mixed", "monthly-mcp", "old", "failed-reading-no-action",
            "failed-reading-earlier-day", "failed-without-last-reading", "failed-no-information-no-action",
            "some-unreadable-rest-last", "one-readable-rest-last",
            "conclusion-calm", "conclusion-run-out", "used-up-unknown-return", "everything-used-up",
            "everything-used-up-unknown", "paid-use-api", "paid-use-overage", "confirmed-reset", "strip",
            "running", "hidden-one", "all-hidden", "some-hidden-rest-empty", "nothing-readable-none-has-information",
            "readers-off", "consent-later",
        ]
        XCTAssertEqual(Set(refs.keys).subtracting(pictured), withoutPicture)
        for name in refs.values { _ = try Self.glance(name) }
        XCTAssertFalse(all.scenes.isEmpty)
        for scene in all.scenes {
            let surface = scene.surfaces.glance
            for chinese in [true, false] {
                for dark in [false, true] {
                    let drawn = try Self.picture(surface, now: all.now, chinese: chinese, dark: dark, file: scene.name)
                    let place = "\(scene.name), \(chinese ? "zh" : "en")"
                    let own: Set<String> = ["ModelPlan", chinese ? "提醒" : "Alerts", Self.panelWord(chinese), "!", "?"]
                    let actual = sceneTexts(drawn, surface: surface, chinese: chinese, place: place)
                    XCTAssertEqual(Set(actual).subtracting(words(surface, chinese: chinese)).subtracting(own), [], place)
                    if surface.rows.contains(where: { $0.recovery != nil }) {
                        try Self.checkRemovalWords(drawn, surface: surface, chinese: chinese, scene: place)
                    }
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
            guard surface.single == nil else { continue }
            XCTAssertEqual(face.elements.filter { !$0.target.isKey }.map(\.spoken),
                           surface.rows.map(\.spoken.en) + [surface.subject?.spoken.en].compactMap { $0 }, scene.name)
        }
    }

    /// The header lies outside the screen. Use the solid stroke pixels at 2x, since antialiased edges blend into the body.
    private func headerContrast(_ picture: Picture, label: CGRect, dark: Bool) -> Double {
        func luminance(_ x: Int, _ y: Int) -> Double {
            let rgb = windowPixel(picture, x: x, y: y).map { byte in
                let value = Double(byte) / 255
                return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
        }
        let pixels = label.applying(CGAffineTransform(scaleX: 2, y: 2)).integral
        var ink = dark ? 0.0 : 1.0
        var body = 0.0
        for y in Int(pixels.minY)..<Int(pixels.maxY) {
            for x in Int(pixels.minX)..<Int(pixels.maxX) {
                let value = luminance(x, y)
                ink = dark ? max(ink, value) : min(ink, value)
            }
            // The bare strip two points to the right of the label, before the Alerts key.
            body += luminance(Int(pixels.maxX) + 4, y)
        }
        body /= Double(pixels.height)
        return dark ? (ink + 0.05) / (body + 0.05) : (body + 0.05) / (ink + 0.05)
    }

    func testCountedUsedHeaderLabel() throws {
        struct Row: Decodable {
            let id: String
            let en: String
            let zh: String
        }
        let table = try JSONDecoder().decode([Row].self, from: Self.read("desktop/tests/shared/states/glance.json"))
        let row = try XCTUnwrap(table.first { $0.id == "glance-counted-used" })
        let (surface, now) = try Self.shows(row.id)
        XCTAssertEqual(surface.rows.count, 4)
        for chinese in [false, true] {
            let label = chinese ? row.zh : row.en
            for dark in [false, true] {
                let drawn = try Self.picture(surface, now: now, chinese: chinese, dark: dark, file: row.id) {
                    $0.countsUsed = true
                }
                let labels = drawn.lines.filter { $0.text == label }
                XCTAssertEqual(labels.count, 1, label)
                let heading = try XCTUnwrap(labels.first)
                XCTAssertFalse(heading.cut)
                XCTAssertGreaterThanOrEqual(heading.frame.minX, 131.95)
                XCTAssertEqual(heading.frame.maxX, 184, accuracy: 0.05)
                XCTAssertLessThan(heading.frame.maxY, TEGlanceFace.screen.minY)
                XCTAssertGreaterThanOrEqual(headerContrast(drawn, label: heading.frame, dark: dark), 4.5,
                                            "\(label) on \(dark ? "black" : "silver")")
                let left = try Self.picture(surface, now: now, chinese: chinese, dark: dark, file: "left-" + row.id)
                XCTAssertFalse(texts(left).contains(label))
                let usedBody = drawn.lines.dropFirst(4)
                let leftBody = left.lines.dropFirst(3)
                XCTAssertEqual(usedBody.count, leftBody.count)
                // Core Text can vary the last digits of a measured width between drawings.
                for (index, pair) in zip(usedBody, leftBody).enumerated() {
                    let (used, remaining) = pair
                    let place = "\(label), \(dark ? "black" : "silver"), line \(index): \(used.text)"
                    XCTAssertEqual(used.text, remaining.text, place)
                    XCTAssertEqual(used.size, remaining.size, place)
                    XCTAssertEqual(used.white, remaining.white, place)
                    XCTAssertEqual(used.cut, remaining.cut, place)
                    XCTAssertEqual(used.frame.origin.x, remaining.frame.origin.x, accuracy: 0.001, place)
                    XCTAssertEqual(used.frame.origin.y, remaining.frame.origin.y, accuracy: 0.001, place)
                    XCTAssertEqual(used.frame.width, remaining.frame.width, accuracy: 0.001, place)
                    XCTAssertEqual(used.frame.height, remaining.frame.height, accuracy: 0.001, place)
                }
            }
        }
    }

    func testCountedUsedGlanceKeepsTheNumbersAndWarningsInsideTheirCells() throws {
        for (size, count) in [("four", 4), ("eight", 8)] {
            let (surface, now) = try Self.glance("glance_used_" + size)
            XCTAssertEqual(surface.rows.count, count)
            let pitch: CGFloat = count == 4 ? 48 : 24
            let barTop: CGFloat = count == 4 ? 25 : 18
            for chinese in [false, true] {
                for dark in [false, true] {
                    let drawn = try Self.picture(surface, now: now, chinese: chinese, dark: dark, file: "glance-used-" + size) {
                        $0.countsUsed = true
                    }
                    let columns = try XCTUnwrap(surface.columns)
                    for word in [columns.short, columns.long] {
                        let title = chinese ? word.zh : word.en
                        XCTAssertTrue(drawn.lines.contains { $0.text == title && !$0.cut && $0.frame.maxY < 40 }, title)
                    }
                    for (index, row) in surface.rows.enumerated() {
                        let top = 40 + CGFloat(index) * pitch
                        for (cell, x) in [(row.short, CGFloat(150)), (row.long, CGFloat(246))] {
                            guard let cell else { continue }
                            let lines = drawn.lines.filter {
                                $0.frame.minX >= x && $0.frame.minX < x + 80 && $0.frame.midY >= top && $0.frame.midY < top + pitch
                            }
                            let value = chinese ? cell.value.zh : cell.value.en
                            let unit = chinese ? cell.unit.zh : cell.unit.en
                            let expected = unit.isEmpty ? [value] : [value, unit]
                            XCTAssertEqual(lines.prefix(expected.count).map(\.text), expected)
                            if unit.isEmpty {
                                XCTAssertEqual(value, chinese ? "用完" : "Used")
                                XCTAssertFalse(lines.contains { $0.text == "%" })
                                if count == 8 {
                                    XCTAssertEqual(cell.detail.en, "back in 2d")
                                    XCTAssertEqual(cell.detailShort.en, "2d")
                                    XCTAssertTrue(lines.contains { $0.text == (chinese ? "2天后恢复" : "2d") })
                                }
                            }
                            XCTAssertEqual(lines.first?.white, cell.emphasis == .value)
                            XCTAssertEqual(lines.contains { $0.text == "!" }, cell.mark == .warning)
                            XCTAssertTrue(lines.allSatisfy { !$0.cut && $0.frame.maxX <= x + 80 }, row.name.en)
                            if !cell.detail.en.isEmpty {
                                let details = [cell.detail, cell.detailShort].map { chinese ? $0.zh : $0.en }
                                XCTAssertTrue(lines.contains { details.contains($0.text) }, row.name.en)
                            }
                            let bar = try XCTUnwrap(cell.bar)
                            // Sample the left edge of each segment, clear of the time needle.
                            for segment in 0..<12 {
                                let pixel = red(drawn, x + 1 + CGFloat(segment) * 6.8, top + barTop + 2)
                                XCTAssertEqual(pixel > 90, segment < bar.lit, row.name.en)
                            }
                        }
                    }
                }
            }
        }
    }

    func testNormalShowsTwoColumnsOneWhiteNumberEachAndTheStrip() throws {
        let (surface, now) = try Self.shows("current")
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
        XCTAssertEqual(texts(drawn).filter { $0 == "!" }.count, surface.rows.filter { $0.mark == .warning }.count + 1, "and one before the conclusion")
        // The English forecast is wider than the line, so it is drawn without what it assumes (#3192).
        let subject = try XCTUnwrap(surface.subject)
        XCTAssertTrue(surface.sentence.en.hasPrefix("At this pace, "))
        XCTAssertFalse(texts(drawn).contains { $0.hasPrefix("At this pace") })
        XCTAssertTrue(texts(drawn).contains(subject.name.en) && texts(drawn).contains(Self.said(subject, false)))
        for day in surface.days { XCTAssertTrue(texts(drawn).contains(day.label.en), day.label.en) }
        // The first segment of a white number's bar is lit, the last one is not.
        XCTAssertGreaterThan(red(drawn, 151, 67), 200)
        XCTAssertLessThan(red(drawn, 228, 67), 90)
        // The first lane starts usable, right of the line of now.
        XCTAssertGreaterThan(red(drawn, 110, 292.5), 200)
    }

    func testUsedUpSaysWhenItReturnsAndWarnsOfNothing() throws {
        let (surface, now) = try Self.shows("used-up")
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

    /// The first row could only not be read, which asks for nothing (D943); the second row's sign-in expired, and it
    /// asks with "?" (`failed-reading-user-must-act`).
    func testUnreadableKeepsTheOldNumbersGrey() throws {
        let (surface, now) = try Self.shows("failed-reading-user-must-act")
        let drawn = try Self.picture(surface, now: now, chinese: false, file: "unreadable")
        for row in surface.rows {
            let plan = try XCTUnwrap(drawn.lines.first { $0.text == row.plan.en }, "when it was last read, or why it cannot be")
            XCTAssertFalse(plan.cut)
            for cell in [row.short, row.long].compactMap({ $0 }) {
                let numbers = drawn.lines.filter { $0.text == cell.value.en }
                XCTAssertFalse(numbers.isEmpty)
                XCTAssertTrue(numbers.allSatisfy { !$0.white }, cell.value.en)
            }
        }
        XCTAssertEqual(surface.rows.map { $0.mark == .question }, [false, true])
        XCTAssertEqual(texts(drawn).filter { $0 == "?" }.count, 1)
        XCTAssertEqual(surface.rows.filter { $0.mark == .question }.map { $0.plan.en }, ["Sign-in expired"])
        XCTAssertEqual(surface.rows.filter { $0.mark == .none }.map { $0.plan.en }, ["Can't read · last 12/14"])
        let chinese = try Self.picture(surface, now: now, chinese: true, file: "unreadable")
        let stamp = try XCTUnwrap(chinese.lines.first { $0.text == "读不到 · 上次 12/14" })
        XCTAssertFalse(stamp.cut)
        let lane = channels(drawn, 110, 292.5)
        XCTAssertTrue(zip(lane, [106, 106, 102]).allSatisfy { abs($0 - $1) <= 2 }, "a kept lane is grey, not \(lane)")
    }

    func testFailedReadShortensTheCauseBeforeTheClock() throws {
        let (scene, now) = try Self.shows("failed-reading-earlier-day")
        let index = try XCTUnwrap(scene.rows.firstIndex { $0.mark == .none })
        let surface = try Self.edited(scene) { rows in
            rows[index]["plan"] = Self.text("Can't read · last yesterday 23:30", "读不到 · 上次 昨天 23:30")
        }
        for chinese in [false, true] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "failed-clock")
            let stamp = chinese ? "上次 昨天 23:30" : "last yesterday 23:30"
            let time = try XCTUnwrap(drawn.lines.first { $0.text == stamp })
            XCTAssertFalse(time.cut)
            XCTAssertLessThanOrEqual(time.frame.maxX, 148.1)
            XCTAssertFalse(drawn.lines.contains { $0.text == (chinese ? "读不到" : "Can't read") })
        }
    }

    /// With two rows and with eight. The engine asks on the second of the two; no row of the eight asks, so one is made to.
    func testARowTheUserMustActOnKeepsItsGreyNumbersBehindAQuestionMark() throws {
        for (name, index, baseline) in [("failed-reading-user-must-act", 1, CGFloat(130.25)), ("prepaid-balance", 0, CGFloat(52.5))] {
            let (scene, now) = try Self.shows(name)
            let surface = name == "prepaid-balance" ? try Self.denseMustAct(scene) : scene
            let row = surface.rows[index]
            XCTAssertEqual(row.mark, .question, name)
            let top = 40 + CGFloat(index) * 48
            let lane = try XCTUnwrap(surface.lanes?.firstIndex { $0.memberId == row.memberId })
            let laneY = 292.5 + CGFloat(lane) * 16
            for chinese in [true, false] {
                let place = "\(name), \(chinese ? "zh" : "en")"
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "must-act-\(name)")
                XCTAssertEqual(texts(drawn).filter { $0 == "?" }.count, 1, place)
                let mark = try XCTUnwrap(drawn.lines.first { $0.text == "?" }, place)
                XCTAssertEqual(mark.frame.minY + 0.8 * mark.size, baseline, accuracy: 0.01, place)
                let plan = try XCTUnwrap(drawn.lines.first { $0.text == (chinese ? row.plan.zh : row.plan.en) }, place)
                XCTAssertEqual(plan.frame.minY + 0.8 * plan.size, baseline, accuracy: 0.01, place)
                XCTAssertLessThan(mark.frame.maxX, plan.frame.minX, place)
                XCTAssertLessThanOrEqual(plan.frame.maxX, 148.1, place)
                if name == "prepaid-balance" {
                    let title = try XCTUnwrap(drawn.lines.first { $0.text == (chinese ? row.name.zh : row.name.en) }, place)
                    XCTAssertLessThan(title.frame.maxX, mark.frame.minX, place)
                    XCTAssertFalse(plan.cut, place)
                    XCTAssertEqual(plan.text, chinese ? "旧 09:20" : "old 09:20", place)
                    XCTAssertFalse(texts(drawn).contains(chinese ? "登录过期" : "Sign-in expired"), place)
                }
                for (cell, x) in [(row.short, CGFloat(150)), (row.long, CGFloat(246))] {
                    let value = try XCTUnwrap(cell).value
                    let number = try XCTUnwrap(drawn.lines.first {
                        $0.text == (chinese ? value.zh : value.en) && $0.frame.minX == x && $0.frame.minY > top && $0.frame.minY < top + 20
                    }, place)
                    XCTAssertFalse(number.white, place)
                }
                let lane = channels(drawn, 110, laneY)
                XCTAssertTrue(zip(lane, [106, 106, 102]).allSatisfy { abs($0 - $1) <= 2 }, "\(place): a kept lane is grey, not \(lane)")
            }
        }
    }

    /// The wider of the two cause strings decides for both languages (#3320): the 5-hour reset time is drawn in both or in
    /// neither, and a drawn one stands at least 12 pt right of the cause.
    func testKeptCausesFitWithoutOverlappingTheResetTimes() throws {
        // Each pair stands on the first two rows. The last value: whether the reset time stays.
        let pairs = [[("Keychain access needed", "需要钥匙串访问权限", false), ("No permission to read", "没有读取权限", false)],
                     [("Key no longer works", "密钥已失效", false), ("Sign-in expired", "登录过期", true)]]
        for name in ["failed-reading-user-must-act", "current"] {
            let (scene, now) = try Self.shows(name)
            for causes in pairs {
                let surface = try Self.edited(scene) { rows in
                    for (index, cause) in causes.enumerated() {
                        rows[index]["mark"] = "question"
                        Self.keep(&rows[index], plan: Self.text(cause.0, cause.1))
                    }
                }
                for chinese in [true, false] {
                    let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "kept-causes-\(name)")
                    for (index, cause) in causes.enumerated() {
                        let word = chinese ? cause.1 : cause.0
                        let own = drawn.lines.filter { $0.frame.midY > 40 + CGFloat(index) * 48 && $0.frame.midY < 88 + CGFloat(index) * 48 }
                        let line = try XCTUnwrap(own.first { $0.text == word }, word)
                        XCTAssertFalse(line.cut, word)
                        XCTAssertLessThanOrEqual(line.frame.maxX, 246, word)
                        for other in drawn.lines where other != line {
                            XCTAssertFalse(line.frame.intersects(other.frame), "\(word) overlaps \(other.text)")
                        }
                        let row = surface.rows[index]
                        let short = try XCTUnwrap(row.short)
                        let long = try XCTUnwrap(row.long)
                        let time = own.first { $0.text == (chinese ? short.detail.zh : short.detail.en) }
                        XCTAssertEqual(time != nil, cause.2, word)
                        if let time { XCTAssertGreaterThanOrEqual(time.frame.minX - line.frame.maxX, 12, word) }
                        XCTAssertTrue(own.contains { $0.text == (chinese ? long.detail.zh : long.detail.en) }, word)
                    }
                }
            }
        }
        // Where the 5-hour cell says more than a countdown, both cells keep their small text and the cause ends before the
        // 5-hour column with an ellipsis. The rows are the engine's own.
        for name in ["kept_keychain_used_up", "kept_keychain_overage", "kept_keychain_day_window"] {
            let (surface, now) = try Self.glance(name)
            let index = try XCTUnwrap(surface.rows.firstIndex { $0.mark == .question }, name)
            let row = surface.rows[index]
            let short = try XCTUnwrap(row.short, name), long = try XCTUnwrap(row.long, name)
            XCTAssertEqual(row.plan.en, "Keychain access needed", name)
            for chinese in [true, false] {
                let place = "\(name), \(chinese ? "zh" : "en")"
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: name)
                let baseline = 40 + CGFloat(index) * 48 + 42.25
                let own = drawn.lines.filter { abs($0.frame.minY + 0.8 * $0.size - baseline) < 0.01 }
                let cause = try XCTUnwrap(own.first { $0.text == (chinese ? row.plan.zh : row.plan.en) }, place)
                XCTAssertTrue(cause.cut, place)
                for (cell, x) in [(short, CGFloat(150)), (long, CGFloat(246))] {
                    let words = chinese ? [cell.detail.zh, cell.detailShort.zh] : [cell.detail.en, cell.detailShort.en]
                    let small = try XCTUnwrap(own.first { $0.frame.minX == x && words.contains($0.text) }, "\(place): \(words)")
                    XCTAssertFalse(small.cut, place)
                    XCTAssertGreaterThanOrEqual(small.frame.minX - cause.frame.maxX, 12, place)
                }
                let body = Array(drawn.lines.dropFirst(3))
                for (first, line) in body.enumerated() {
                    for other in body[(first + 1)...] {
                        XCTAssertFalse(line.frame.insetBy(dx: 0.2, dy: 0.2).intersects(other.frame), "\(place): \(line.text) and \(other.text)")
                    }
                }
            }
        }
    }

    func testDenseRowShowsKeptWeekAgeBesideCurrentFiveHours() throws {
        let (surface, now) = try Self.glance("dense_kept_week")
        XCTAssertEqual(surface.rows.count, 6)
        let index = try XCTUnwrap(surface.rows.firstIndex { $0.rowId == "antigravity" })
        let oldIndex = try XCTUnwrap(surface.rows.firstIndex { $0.rowId == "claude" })
        let row = surface.rows[index]
        XCTAssertEqual(row.emphasis, .value)
        XCTAssertEqual(row.short?.emphasis, .value)
        XCTAssertEqual(row.long?.emphasis, WireSurfaceEmphasis.none)
        XCTAssertEqual(surface.rows[oldIndex].emphasis, .none)
        XCTAssertEqual(surface.rows[oldIndex].short?.emphasis, WireSurfaceEmphasis.none)
        for dark in [false, true] {
            for chinese in [false, true] {
                let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: dark, zaiMarkEnabled: true,
                                        panelWord: Self.panelWord(chinese))
                XCTAssertEqual(face.elements[index].tooltip, chinese ? "Antigravity · 上次成功 10:29 · 周额度上次读到 09:20"
                                                                     : "Antigravity · last ok 10:29 · week last read 09:20")
                let drawn = try Self.picture(surface, now: now, chinese: chinese, dark: dark, file: "dense-kept-week")
                let age = chinese ? "旧 09:20" : "old 09:20"
                for position in [index, oldIndex] {
                    let subscription = surface.rows[position]
                    let text = chinese ? subscription.name.zh : subscription.name.en
                    let baseline = 58.5 + CGFloat(position) * 32
                    let own = drawn.lines.filter { abs($0.frame.minY + 0.8 * $0.size - baseline) < 0.01 }
                    let name = try XCTUnwrap(own.first { $0.text == text }, text)
                    let tag = try XCTUnwrap(own.first { $0.text == age }, text)
                    let short = try XCTUnwrap(subscription.short)
                    let number = try XCTUnwrap(own.first { $0.text == (chinese ? short.value.zh : short.value.en) }, text)
                    XCTAssertFalse(tag.cut, text)
                    XCTAssertFalse(tag.white, text)
                    XCTAssertEqual(tag.frame.minY + 0.8 * tag.size, baseline, accuracy: 0.01)
                    let four = TEQuotaInk().width(String(text.prefix(4)) + "…", size: 14, bold: true)
                    XCTAssertTrue(!name.cut || name.frame.width >= four - 0.5, text)
                    XCTAssertLessThan(name.frame.maxX, tag.frame.minX, text)
                    XCTAssertLessThan(tag.frame.maxX, number.frame.minX, text)
                    XCTAssertEqual(number.white, position == index, text)
                }
            }
        }
    }

    /// Behind a dense name an earlier day is its date alone (#3320), so the tag is whole beside its "?" and the name keeps
    /// at least four letters. The rows are the engine's own.
    func testADenseRowReadOnAnEarlierDayKeepsItsDateAndFourLettersOfItsName() throws {
        let (surface, now) = try Self.glance("dense_earlier_day")
        let asking = surface.rows.enumerated().filter { $0.element.mark == .question }
        XCTAssertEqual(asking.map { $0.element.plan.en }.sorted(), ["old 12/14", "old 12/5"])
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "dense-earlier-day")
            for (index, row) in asking {
                let text = chinese ? row.name.zh : row.name.en, plan = chinese ? row.plan.zh : row.plan.en
                let baseline = 52.5 + CGFloat(index) * 24
                let own = drawn.lines.filter { abs($0.frame.minY + 0.8 * $0.size - baseline) < 0.01 }
                let name = try XCTUnwrap(own.first { $0.text == text }, text)
                let mark = try XCTUnwrap(own.first { $0.text == "?" }, text)
                let tag = try XCTUnwrap(own.first { $0.text == plan }, plan)
                XCTAssertFalse(tag.cut, plan)
                let four = TEQuotaInk().width(String(text.prefix(4)) + "…", size: 14, bold: true)
                XCTAssertTrue(!name.cut || name.frame.width >= four - 0.5, "\(text) is left \(name.frame.width) pt")
                XCTAssertLessThan(name.frame.maxX, mark.frame.minX, text)
                XCTAssertLessThan(mark.frame.maxX, tag.frame.minX, text)
                XCTAssertLessThanOrEqual(tag.frame.maxX, 148.1, text)
            }
        }
    }

    /// With no time to place beside the name, the name and "?" are whole, and the tooltip says the cause.
    func testADenseRowTheUserMustActOnKeepsItsWholeName() throws {
        let (scene, now) = try Self.glance("eight")
        let subscriptions = 7 // the eighth row is a wallet
        let surface = try Self.denseMustAct(scene, rows: subscriptions, plan: Self.text("", ""))
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "dense-must-act")
            let marks = drawn.lines.filter { $0.text == "?" }
            XCTAssertEqual(marks.count, subscriptions)
            let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: true, zaiMarkEnabled: true, panelWord: "")
            for (index, row) in surface.rows.prefix(subscriptions).enumerated() {
                let text = chinese ? row.name.zh : row.name.en
                let name = try XCTUnwrap(drawn.lines.first { $0.text == text && $0.frame.minY < 232 }, text)
                XCTAssertFalse(name.cut, text)
                XCTAssertGreaterThan(marks[index].frame.minX, name.frame.maxX, text)
                XCTAssertLessThanOrEqual(marks[index].frame.maxX, 148.1, text)
                XCTAssertEqual(face.elements[index].tooltip, chinese ? "登录过期 · 上次成功 09:20" : "Sign-in expired · last ok 09:20", text)
            }
        }
    }

    /// Up to four rows: the shorter form of a time that is too long, and no line when that is too long as well.
    func testATimeThatDoesNotFitIsShortenedOrLeftOutButNeverCut() throws {
        let (scene, now) = try Self.shows("failed-reading-user-must-act")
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

    private static func denseKeptTwin() throws -> WireSurface {
        let scene = try glance("eight").0
        return try edited(scene) { rows in
            rows[1]["rowId"] = rows[0]["rowId"]
            rows[1]["vendorKey"] = rows[0]["vendorKey"]
            rows[1]["name"] = Self.text("A very long subscription name · 2", "很长的订阅名称需要缩短 · 2")
            rows[1]["plan"] = Self.text("old 09:20", "旧 09:20")
            rows[1]["planIsAge"] = true
            rows[1]["emphasis"] = "value"
            var week = try XCTUnwrap(rows[1]["long"] as? [String: Any])
            week["emphasis"] = "none"
            rows[1]["long"] = week
        }
    }

    func testEightRowsKeepTheNumberAndAgeBeforeTheArrowBesideATwin() throws {
        let surface = try Self.denseKeptTwin()
        let now = try Self.fixture().now
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "eight-kept-twin")
            let lines = drawn.lines.filter { $0.frame.midY > 64 && $0.frame.midY < 88 && $0.frame.minX < 148 }
            let name = try XCTUnwrap(lines.first)
            XCTAssertTrue(name.cut)
            XCTAssertGreaterThan(name.frame.width, TEQuotaInk().width("…", size: 14, bold: true))
            let number = try XCTUnwrap(lines.first { $0.text == "· 2" })
            let age = try XCTUnwrap(lines.first { $0.text == (chinese ? "旧 09:20" : "old 09:20") })
            XCTAssertFalse(number.cut || age.cut)
            XCTAssertLessThan(name.frame.maxX, number.frame.minX)
            XCTAssertLessThan(number.frame.maxX, age.frame.minX)
            XCTAssertLessThanOrEqual(age.frame.maxX, 148.1)
            let tip = stride(from: age.frame.maxX + 6, through: min(148, age.frame.maxX + 8), by: 0.5).map { x in
                red(drawn, x, 76.5 - 4.8)
            }
            XCTAssertLessThanOrEqual(tip.max() ?? 0, 90)
            let short = try Self.edited(surface) { rows in
                rows[1]["name"] = Self.text("A · 2", "甲 · 2")
            }
            let whole = try Self.picture(short, now: now, chinese: chinese, file: "eight-whole-twin")
            let fullAge = try XCTUnwrap(whole.lines.first { $0.text == age.text && $0.frame.midY > 64 && $0.frame.midY < 88 })
            let arrow = stride(from: fullAge.frame.maxX + 6, through: fullAge.frame.maxX + 8, by: 0.5).map { x in
                red(whole, x, 76.5 - 4.8)
            }
            XCTAssertGreaterThan(arrow.max() ?? 0, 90)
        }
    }

    func testNamedUnknownReturnsFitInThreeRows() throws {
        let (surface, now) = try Self.glance("used_up_unknown_named")
        XCTAssertEqual(surface.rows.count, 3)
        for chinese in [false, true] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "used-up-unknown-named")
            for (tool, x, detail) in [
                ("gemini", CGFloat(150), chinese ? "24时 · 未知" : "24h · unknown"),
                ("grok", CGFloat(246), chinese ? "月 · 未知" : "mo · unknown"),
            ] {
                let index = try XCTUnwrap(surface.rows.firstIndex { $0.rowId == tool })
                let top = 40 + CGFloat(index) * 48
                let lines = drawn.lines.filter {
                    $0.frame.midY >= top && $0.frame.midY < top + 48 && $0.frame.minX >= x && $0.frame.minX < x + 80
                }
                XCTAssertEqual(lines.map(\.text), [chinese ? "用完" : "Used", detail])
                XCTAssertTrue(lines.allSatisfy { !$0.cut && $0.frame.maxX <= x + 80 })
            }
        }
    }

    func testDenseUsedUpCellsKeepTheWindowAndReturnTime() throws {
        for (scene, tool, x, en, zh) in [
            ("dense_used_up_month", "grok", CGFloat(246), "mo 13d", "月 13天"),
            ("dense_used_up_unknown", "codex", CGFloat(150), "unknown", "未知"),
            ("dense_used_up_unknown", "grok", CGFloat(246), "mo —", "月 · 未知"),
        ] {
            let (surface, now) = try Self.glance(scene)
            XCTAssertEqual(surface.rows.count, 6)
            let index = try XCTUnwrap(surface.rows.firstIndex { $0.rowId == tool })
            let top = 40 + CGFloat(index) * 32
            for chinese in [false, true] {
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: scene)
                let lines = drawn.lines.filter {
                    $0.frame.midY >= top && $0.frame.midY < top + 32 && $0.frame.minX >= x && $0.frame.minX < x + 80
                }
                XCTAssertEqual(lines.map(\.text), chinese ? ["用完", zh] : ["Used", en])
                XCTAssertTrue(lines.allSatisfy { !$0.cut && $0.frame.maxX <= x + 80 })
                if scene == "dense_used_up_unknown" && tool == "grok" {
                    let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: true,
                                            zaiMarkEnabled: true, panelWord: Self.panelWord(chinese))
                    let element = face.elements[index]
                    XCTAssertEqual(element.tooltip, chinese ? "Grok Build，月额度用完，时间未知 · 上次成功 10:29"
                                                            : "Grok Build, monthly quota used up, time unknown · last ok 10:29")
                    XCTAssertEqual(element.spoken, chinese ? "Grok Build，月额度用完，时间未知，按回车打开完整面板并选中"
                                                           : "Grok Build, monthly quota used up, time unknown, Return opens the Deck on it")
                }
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
        XCTAssertEqual(number.frame.minY + 0.8 * number.size, 76.5, accuracy: 0.01)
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
        let (surface, now) = try Self.shows("consent-first-run")
        XCTAssertEqual(surface.state, .consent)
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "waiting")
            func said(_ text: RowsText) -> TEQuotaInk.Line? { drawn.lines.first { $0.text == (chinese ? text.zh : text.en) } }
            for row in surface.rows {
                XCTAssertEqual(try XCTUnwrap(said(row.value)).cut, false, "the status is written in full")
                XCTAssertNotNil(said(row.plan))
            }
            // Row `consent-first-run`: one line with the number of the rows, no second one, no strip and no days.
            let line = chinese ? "找到 \(surface.rows.count) 个订阅的登录，读之前先逐个问你" : "\(surface.rows.count) sign-ins found; we ask first"
            XCTAssertEqual(drawn.lines.filter { $0.frame.minY > 232 }.map(\.text), [line])
            XCTAssertFalse(try XCTUnwrap(drawn.lines.last).cut)
            XCTAssertFalse(texts(drawn).contains("%"))
        }
    }

    func testEmptyOffersToAddOneAndDrawsNoStrip() throws {
        let (surface, now) = try Self.shows("no-tool")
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
                chinese ? surface.title.zh : surface.title.en,
                "+",
                chinese ? "接入一个工具" : "Add a tool",
                chinese ? "这台 Mac 上没有找到能读的工具" : "No tool that can be read was found on this Mac",
            ]
            XCTAssertEqual(texts(drawn), words)
            XCTAssertLessThan(red(drawn, 200, 232.5), 60, "no divider above an empty conclusion")
        }
    }

    func testEightRowsFitAndTheLastOfNineNamesTheOthers() throws {
        let (eight, now) = try Self.shows("prepaid-balance")
        let full = try Self.picture(eight, now: now, chinese: false, file: "eight")
        for (index, row) in eight.rows.enumerated() {
            let baseline = 40 + CGFloat(index) * 24 + 12.5
            XCTAssertTrue(full.lines.contains { $0.text == row.name.en && abs($0.frame.minY + 0.8 * $0.size - baseline) < 0.01 }, row.name.en)
        }
        let (nine, later) = try Self.shows("rows-9-plus")
        let drawn = try Self.picture(nine, now: later, chinese: false, file: "nine")
        let rest = try XCTUnwrap(nine.rows.last)
        XCTAssertEqual(rest.kind, .rest)
        XCTAssertTrue(texts(drawn).contains(rest.name.en))
        XCTAssertTrue(texts(drawn).contains(rest.plan.en))
    }

    func testDenseRowsKeepTheMainTimeAndTheLineAboutTheOthers() throws {
        let (six, now) = try Self.shows("rows-5-8")
        for surface in [try Self.fiveSubscriptions(), six] {
            for chinese in [true, false] {
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "dense")
                let rest = try XCTUnwrap(surface.lanesRest)
                XCTAssertTrue(drawn.lines.contains { $0.text == (chinese ? rest.zh : rest.en) && !$0.cut })
                XCTAssertEqual(surface.lanes?.count, 3)
                for (index, row) in surface.rows.enumerated() {
                    let cell = try XCTUnwrap(row.short)
                    let time = chinese ? cell.detail.zh : cell.detail.en
                    let top = 40 + CGFloat(index) * 32
                    XCTAssertTrue(drawn.lines.contains { $0.text == time && !$0.cut && $0.frame.midY > top && $0.frame.midY < top + 32 })
                }
            }
        }
    }

    func testApprovedGlanceWordsAreVisibleInTheirScenes() throws {
        let cases = [
            ("second-column-mixed", "周 / 月", "Week / Month"),
            ("old", "12 分钟前", "12m ago"),
            ("kept-dense-old", "旧 09:20", "old 09:20"),
            ("some-unreadable-rest-last", "读得到的 2 个都够用到下次重置", "The 2 that can be read last"),
            ("conclusion-calm", "都够用到下次重置", "All last to their reset"),
            ("conclusion-run-out", "每周额度约 周五 15:30 用完", "weekly runs out ~Fri 15:30"),
            ("everything-used-up", "周四 12:42 恢复", "back Thu 12:42"),
            ("used-up-unknown-return", "恢复时间未知", "unknown"),
            ("everything-used-up-unknown", "现在都用不了 · 恢复时间未知", "Nothing available · return unknown"),
            ("paid-use-api", "今天", "today"),
            ("paid-use-overage", "超额 · 2时后", "Overage · 2h"),
            ("prepaid-balance", "余额", "balance"),
            ("all-hidden", "订阅已全部隐藏", "All subscriptions are hidden"),
            ("some-hidden-rest-empty", "有订阅已隐藏，到订阅管理里查看", "Some are hidden. Check Subscriptions"),
            ("nothing-readable-none-has-information", "没有额度可以显示", "No quota to show"),
        ]
        for (id, zh, en) in cases {
            let (surface, now) = try Self.shows(id)
            for chinese in [true, false] {
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: id)
                XCTAssertTrue(drawn.lines.contains { $0.text == (chinese ? zh : en) && !$0.cut }, id)
            }
        }
    }

    /// The strip is as wide as the range of the object: thirty days for plans with monthly quotas only.
    func testTheStripFollowsTheRangeOfTheObject() throws {
        let (surface, now) = try Self.shows("monthly-column-only")
        XCTAssertEqual(surface.rangeDays, 30)
        let drawn = try Self.picture(surface, now: now, chinese: true, file: "months")
        let day = try XCTUnwrap(surface.days.first { $0.at != nil })
        let at = try XCTUnwrap(EngineResetTimestampContract.date(day.at))
        let line = try XCTUnwrap(drawn.lines.first { $0.text == day.label.zh })
        XCTAssertEqual(line.frame.midX, 104 + CGFloat(at.timeIntervalSince(now) / (30 * 86_400)) * 234, accuracy: 0.1)
    }

    func testTheAlertsLampIsLitOnlyWithUnreadAlerts() throws {
        let (surface, now) = try Self.shows("top-key-alerts")
        let center = (x: Int((TEGlanceFace.keys[0].maxX - 7.5) * 2), y: Int((TEGlanceFace.keys[0].minY + 7.5) * 2))
        func lamp(_ unread: Bool, open: Bool = false) throws -> CGFloat {
            let drawn = try Self.picture(surface, now: now, chinese: true, unread: unread, file: unread ? "unread" : "read") {
                if open { $0.alerts = TEGlanceAlerts(rows: [], ids: [], update: nil, chinese: true) }
            }
            return try XCTUnwrap(drawn.bitmap.colorAt(x: center.x, y: center.y)?.usingColorSpace(.sRGB)).redComponent
        }
        let count = try XCTUnwrap(Self.alertScene().unread)
        XCTAssertGreaterThan(try lamp(count > 0), 0.85)
        XCTAssertLessThan(try lamp(false), 0.6)
        XCTAssertLessThan(try lamp(false, open: true), 0.6)
    }

    func testFullPanelWordAndScreenFitInBothFinishes() throws {
        let (surface, now) = try Self.shows("top-key-full-panel")
        let key = TEGlanceFace.keys[1]
        for chinese in [false, true] {
            let word = chinese ? "完整面板" : "Full panel"
            XCTAssertEqual(Self.panelWord(chinese), word)
            for dark in [false, true] {
                for place in [CGPoint(x: 1, y: 0), CGPoint(x: 0, y: 1)] {
                    let drawn = try Self.picture(surface, now: now, chinese: chinese, dark: dark, file: "panel-key") {
                        $0.deckPlace = place
                        XCTAssertEqual($0.elements.last?.spoken, word)
                    }
                    let line = drawn.lines[2]
                    XCTAssertEqual(line.text, word)
                    XCTAssertFalse(line.cut)
                    XCTAssertTrue(key.insetBy(dx: 2, dy: 2).contains(line.frame))
                    XCTAssertEqual(line.frame.midX - 8, key.midX, accuracy: 0.1)
                    let mark = line.frame.minX - 16 - TEGlanceFace.screen.minX
                    let middle = key.midY - TEGlanceFace.screen.minY
                    let upperRight = red(drawn, mark + 8.5, middle - 1.5)
                    let lowerLeft = red(drawn, mark + 3.5, middle + 1.5)
                    let filled = place.x == 1 ? upperRight : lowerLeft
                    let empty = place.x == 1 ? lowerLeft : upperRight
                    XCTAssertGreaterThan(filled - empty, 40)
                    XCTAssertGreaterThan(red(drawn, mark + 0.6, middle) - empty, 40)
                }
            }
        }
    }

    // MARK: One subscription

    func testASingleSubscriptionHasARowForEachWindowAndItsReserve() throws {
        let (surface, now) = try Self.shows("rows-1")
        let single = try XCTUnwrap(surface.single), reserve = try XCTUnwrap(single.reserve)
        for chinese in [true, false] {
            func say(_ text: RowsText) -> String { chinese ? text.zh : text.en }
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "single")
            func line(_ text: String, x: CGFloat, row: Int) -> TEQuotaInk.Line? {
                drawn.lines.first { $0.text == text && $0.frame.minX == x && $0.frame.midY > 40 + CGFloat(row) * 48 && $0.frame.midY < 88 + CGFloat(row) * 48 }
            }
            for (index, window) in single.windows.enumerated() {
                for (text, x) in [(window.name, CGFloat(30)), (window.period, 30), (window.value, 150), (window.detail, 150), (window.pace, 246)] {
                    XCTAssertEqual(try XCTUnwrap(line(say(text), x: x, row: index), say(text)).cut, false, say(text))
                }
            }
            for (text, x) in [(reserve.name, CGFloat(30)), (reserve.value, 150), (reserve.expiry, 150)] {
                XCTAssertEqual(try XCTUnwrap(line(say(text), x: x, row: single.windows.count), say(text)).cut, false, say(text))
            }
            let plan = try XCTUnwrap(drawn.lines.first { $0.text == say(single.plan) })
            XCTAssertEqual(plan.frame.maxX, 338, accuracy: 0.1, "the plan stands at the right of the title")
        }
        // Every row opens the Deck on the one subscription.
        let face = TEGlanceFace(surface: surface, now: now, chinese: false, dark: true, zaiMarkEnabled: true, panelWord: "")
        let rows = face.elements.filter { !$0.target.isKey }
        XCTAssertEqual(rows.count, single.windows.count + 1)
        XCTAssertEqual(Set(rows.map(\.target)).count, rows.count)
        XCTAssertTrue(rows.allSatisfy { $0.action == .route(.glanceOpenMember(single.memberId)) })
    }

    func testALongPaceTakesTwoLinesAtASpaceOrBetweenCharacters() {
        func split(_ text: String) -> [String] { TEGlanceFace.split(text) { $0.count <= 8 } }
        XCTAssertEqual(split(""), [])
        XCTAssertEqual(split("on pace"), ["on pace"])
        XCTAssertEqual(split("faster than time"), ["faster", "than time"])
        XCTAssertEqual(split("用得比时间快很多很多"), ["用得比时间快很多", "很多"])
    }

    // MARK: The strip

    /// Three named lanes and one line about the others; a prepaid balance has none.
    func testTheStripHasTheLanesTheEngineChose() throws {
        for name in ["rows-5-8", "prepaid-balance", "strip"] {
            let (surface, now) = try Self.shows(name)
            let lanes = try XCTUnwrap(surface.lanes)
            let drawn = try Self.picture(surface, now: now, chinese: false, file: "lanes")
            let labels = drawn.lines.filter { $0.frame.minX == 30 && $0.size == 11 && $0.frame.minY > 280 }.map(\.text)
            XCTAssertEqual(labels, lanes.map(\.name.en) + [surface.lanesRest?.en].compactMap { $0 }, name)
        }
        let (eight, _) = try Self.shows("prepaid-balance")
        let wallet = try XCTUnwrap(eight.rows.first { $0.bar == nil && $0.short == nil && $0.long == nil })
        XCTAssertFalse(try XCTUnwrap(eight.lanes).contains { $0.memberId == wallet.memberId })
    }

    func testDaysBeginAtMidnightAndTheirNamesStandAtNoon() throws {
        let (surface, now) = try Self.shows("used-up-unknown-return")
        let drawn = try Self.picture(surface, now: now, chinese: false, file: "ticks")
        let noon = try XCTUnwrap(EngineResetTimestampContract.date(try XCTUnwrap(surface.days.first { $0.at != nil }).at))
        func x(_ date: Date) -> CGFloat { 104 + CGFloat(date.timeIntervalSince(now) / (7 * 86_400)) * 234 }
        // Between the first two lanes, where nothing else is drawn.
        XCTAssertGreaterThan(red(drawn, x(noon.addingTimeInterval(-12 * 3600)), 300.5), 40)
        XCTAssertLessThan(red(drawn, x(noon), 300.5), 30)
    }

    func testALaneSaysWhenItEndsAndWhenItIsBack() throws {
        let (surface, now) = try Self.shows("monthly-column-only")
        let lanes = try XCTUnwrap(surface.lanes)
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "lane-times")
            // The second one is used up now: its return is what the reader waits for.
            for (index, white) in [(0, false), (1, true)] {
                let band = try XCTUnwrap(lanes[index].lane.bands.first { !$0.usable })
                let forms = [band.time, band.timeShort].compactMap { $0 }.map { TEGlanceFace.stripTime($0, chinese: chinese) }
                let time = try XCTUnwrap(drawn.lines.first { forms.contains($0.text) && abs($0.frame.midY - (292.5 + CGFloat(index) * 16)) < 8 })
                XCTAssertFalse(time.cut)
                XCTAssertEqual(time.white, white)
            }
        }
    }

    func testDateOnlyResetAtTheStartOfTheGlanceLane() throws {
        let (surface, _) = try Self.shows("announced-reset")
        let lanes = try XCTUnwrap(surface.lanes)
        let index = try XCTUnwrap(lanes.firstIndex { $0.lane.announced?.isEmpty == false })
        let at = try XCTUnwrap(EngineResetTimestampContract.date(lanes[index].lane.announced?.first))
        // A date-only reset for today is at now. Compare the full outline to the same
        // diamond farther down the lane, clear of the now line.
        let drawn = try Self.picture(surface, now: at, chinese: false, file: "date-reset-today")
        let y = 292.5 + CGFloat(index) * 16
        let rows = try JSONSerialization.jsonObject(with: Self.read("desktop/tests/shared/states/glance.json"))
        let table = try XCTUnwrap(rows as? [[String: Any]])
        let row = try XCTUnwrap(table.first { $0["id"] as? String == "date-reset-today" })
        let marked = (row["code_differs"] as? String)?.hasSuffix("[differs: native]") == true
        // The now line is at 104. Find the hollow centre and four light points to its right.
        let complete = (110...118).contains { x in
            let centre = CGFloat(x)
            return red(drawn, centre, y) < 60 &&
                [(-3.5, 0.0), (3.5, 0.0), (0.0, -3.5), (0.0, 3.5)].allSatisfy { dx, dy in
                    red(drawn, centre + CGFloat(dx), y + CGFloat(dy)) > 180
                }
        }
        XCTAssertEqual(complete, !marked, "date-reset-today: the whole diamond must clear the now line")
    }

    func testAnAnnouncedResetIsAHollowDiamondOnItsLane() throws {
        let (surface, now) = try Self.shows("announced-reset")
        let lanes = try XCTUnwrap(surface.lanes), index = try XCTUnwrap(lanes.firstIndex { $0.lane.announced?.isEmpty == false })
        let at = try XCTUnwrap(EngineResetTimestampContract.date(lanes[index].lane.announced?.first))
        let drawn = try Self.picture(surface, now: now, chinese: false, file: "announced")
        let x = 104 + CGFloat(at.timeIntervalSince(now) / (7 * 86_400)) * 234, y = 292.5 + CGFloat(index) * 16
        XCTAssertLessThan(red(drawn, x, y), 60, "hollow while it is not confirmed")
        XCTAssertLessThan(red(drawn, x + 4.5, y), 120, "a dark gap outside the outline")
        XCTAssertGreaterThan(red(drawn, x - 8, y), 200, "the lane goes on beside it")
    }

    /// #4288: a day-only reset of today began before now. Its mark stands whole beside the now line, not half under it.
    func testTodaysResetMarkStandsWholeBesideTheNowLine() throws {
        let (surface, now) = try Self.glance("glance_date_reset_today")
        let lanes = try XCTUnwrap(surface.lanes)
        XCTAssertEqual(lanes.first?.lane.announced?.count, 1)
        let at = try XCTUnwrap(EngineResetTimestampContract.date(lanes.first?.lane.announced?.first))
        XCTAssertLessThan(at, now, "the mark is the day, which has begun")
        let drawn = try Self.picture(surface, now: now, chinese: false, file: "announced-today")
        let x = TEGlanceFace.laneLeft + 8, y = TEGlanceFace.laneMiddle(0)
        // At 2x the pixel centres are a quarter point past the sample coordinates. Stay inside the
        // hollow centre and outside the dark gap that #3337 added around the outline.
        for offset: CGFloat in [-1.5, 0, 1.5] {
            XCTAssertLessThan(red(drawn, x + offset, y), 60, "inside the diamond at \(x + offset)")
        }
        for offset: CGFloat in [-3.5, 3] {
            XCTAssertGreaterThan(red(drawn, x + offset, y), 200, "horizontal tip at \(x + offset)")
            XCTAssertGreaterThan(red(drawn, x, y + offset), 200, "vertical tip at \(y + offset)")
        }
        for offset: CGFloat in [-6.5, 6.5] {
            XCTAssertGreaterThan(red(drawn, x + offset, y), 200, "the lane beside it at \(x + offset)")
        }
    }

    func testTheNeedleOfADenseRowStaysClearOfTheTime() throws {
        for (name, pitch, needle) in [("prepaid-balance", CGFloat(24), CGFloat(17)), ("rows-5-8", 32, 23)] {
            let (surface, now) = try Self.shows(name)
            for chinese in [true, false] {
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "dense-\(name)")
                for (index, row) in surface.rows.enumerated() {
                    for cell in [row.short, row.long].compactMap({ $0 }) where cell.bar?.needle != nil {
                        let forms = [cell.detail, cell.detailShort].map { chinese ? $0.zh : $0.en }
                        let top = 40 + CGFloat(index) * pitch
                        for line in drawn.lines where forms.contains(line.text) && line.frame.midY > top && line.frame.midY < top + pitch {
                            XCTAssertGreaterThanOrEqual(top + needle - line.frame.maxY, 2, "\(name), \(line.text)")
                        }
                    }
                }
            }
        }
    }

    // MARK: Alerts, hover, press and focus

    func testTheOpenAlertMatchesItsWeeklyRowInBothPercentageModes() throws {
        for countsUsed in [false, true] {
            let (surface, now) = try Self.glance(countsUsed ? "counted_used" : "normal")
            let index = try XCTUnwrap(surface.rows.firstIndex { $0.long?.mark == .warning })
            let cell = try XCTUnwrap(surface.rows[index].long)
            for chinese in [false, true] {
                let alerts = try Self.weeklyAlert(surface, now: now, chinese: chinese, countsUsed: countsUsed)
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "weekly-alert") {
                    $0.countsUsed = countsUsed
                    $0.unread = true
                    $0.alerts = alerts
                }
                let top = 40 + CGFloat(index) * 48
                let number = try XCTUnwrap(drawn.lines.first {
                    $0.frame.minX == 246 && $0.frame.midY >= top && $0.frame.midY < top + 24
                })
                XCTAssertEqual(number.text, chinese ? cell.value.zh : cell.value.en)
                let message = try XCTUnwrap(drawn.lines.first { $0.frame.minX == 108 && $0.frame.minY > 264 })
                XCTAssertEqual(message.text, (chinese ? "周 " : "Week ") + number.text + "%")
                XCTAssertFalse(message.cut)
            }
        }
    }

    func testTheAlertsStandInPlaceOfTheConclusionAndTheStrip() throws {
        let (surface, now) = try Self.shows("top-key-alerts")
        let key = try Self.alertScene()
        let count = try XCTUnwrap(key.unread)
        for chinese in [true, false] {
            let alerts = Self.alerts(key, count: count, chinese: chinese)
            XCTAssertEqual(alerts.count, count)
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "alerts") { $0.alerts = alerts }
            let shown = texts(drawn)
            for text in [alerts.heading, alerts.hint] + alerts.rows.flatMap({ [$0.name, $0.message, $0.time] }) where !text.isEmpty {
                XCTAssertTrue(shown.contains(text), text)
            }
            XCTAssertFalse(shown.contains(Self.said(try XCTUnwrap(surface.subject), chinese)))
            for day in surface.days { XCTAssertFalse(shown.contains(chinese ? day.label.zh : day.label.en), day.label.en) }
            let lower = drawn.lines.dropFirst(3).filter { $0.frame.minY > 232 }
            for (index, line) in lower.enumerated() {
                XCTAssertTrue(CGRect(x: 30, y: 232, width: 308.1, height: 128).contains(line.frame), line.text)
                for other in lower.dropFirst(index + 1) { XCTAssertFalse(line.frame.intersects(other.frame), "\(line.text), \(other.text)") }
            }
            XCTAssertFalse(lower.contains { line in line.cut && alerts.rows.contains { $0.time == line.text } }, "a time is never cut")
        }
    }

    func testARowUnderThePointerIsLighterAndAPressedOneLighterStill() throws {
        let (surface, now) = try Self.glance("normal")
        let target = TEGlanceTarget.row(surface.rows[1].memberId)
        func shade(_ change: (inout TEGlanceFace) -> Void) throws -> Int {
            // Right of the name in the second row.
            red(try Self.picture(surface, now: now, chinese: false, file: "touch", change: change), 143, 125)
        }
        let rest = try shade { _ in }, hover = try shade { $0.hovered = target }, press = try shade { $0.pressed = target }
        XCTAssertGreaterThan(hover, rest + 10)
        XCTAssertGreaterThan(press, hover + 10)
        // The ring of the keyboard runs along the edge of the row.
        let focus = try Self.picture(surface, now: now, chinese: false, file: "focus") { $0.focused = target }
        XCTAssertGreaterThan(red(focus, 200, 89.5), 180)
        XCTAssertGreaterThan(red(focus, 7, 104), 180)
        XCTAssertLessThan(red(focus, 8, 104), 120, "a dark column between the ring and the mark")
        let without = try Self.picture(surface, now: now, chinese: false, file: "no-focus")
        XCTAssertLessThan(red(without, 200, 89.5), 60)
    }

    func testWhatEachRowDoes() throws {
        func actions(_ name: String) throws -> [TEGlanceAction?] {
            let (surface, now) = try Self.shows(name)
            return TEGlanceFace(surface: surface, now: now, chinese: false, dark: true, zaiMarkEnabled: true, panelWord: "")
                .elements.filter { !$0.target.isKey && $0.target != .conclusion }.map(\.action)
        }
        let normal = try Self.shows("current").0
        XCTAssertEqual(try actions("current"), normal.rows.map { .route(.glanceOpenMember($0.memberId)) })
        XCTAssertEqual(try actions("rows-9-plus").last, .route(.glanceMore(7)), "the others are on the Deck")
        XCTAssertEqual(try actions("no-tool"), [.addSubscription])
        for scene in ["nothing-readable-none-has-information", "all-hidden", "some-hidden-rest-empty"] {
            XCTAssertEqual(try actions(scene), [.manageSubscriptions], scene)
        }
        XCTAssertEqual(try actions("consent-first-run"), try Self.shows("consent-first-run").0.rows.map { .reviewConsent(tool: $0.rowId) })
        XCTAssertEqual(try actions("reading"), [])
        XCTAssertEqual(try Self.shows("failed-cause-texts").0.note.en, "")
    }

    /// `failed-no-valid-reading-must-act`: "Row opens the Deck on that subscription".
    func testARowWithoutAReadingOpensItsSubscriptionAndHasTheArrow() throws {
        let (surface, now) = try Self.shows("failed-no-valid-reading-must-act")
        XCTAssertEqual(surface.rows.count, 4)
        for chinese in [true, false] {
            let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: true, zaiMarkEnabled: true, panelWord: "")
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "causes-arrow")
            for (index, row) in surface.rows.enumerated() {
                XCTAssertFalse(row.memberId.isEmpty, row.name.en)
                XCTAssertEqual(face.elements[index].action, .route(.glanceOpenMember(row.memberId)), row.name.en)
                XCTAssertTrue(face.elements[index].spoken.hasSuffix(chinese ? "按回车打开完整面板并选中" : "Return opens the Deck on it"), row.name.en)
                let name = try XCTUnwrap(drawn.lines.first { $0.text == (chinese ? row.name.zh : row.name.en) && $0.frame.minY < 232 })
                // The tip of the arrow, 4.8 points above the baseline of the name.
                let tip = stride(from: name.frame.maxX + 4, through: name.frame.maxX + 9, by: 0.5).map { x in
                    (0...12).map { red(drawn, x, 41 + CGFloat(index) * 48 + 6 + CGFloat($0)) }.max() ?? 0
                }
                XCTAssertGreaterThan(tip.max() ?? 0, 90, "\(row.name.en) has no arrow")
            }
        }
    }

    // MARK: The conclusion

    private func isName(_ line: TEQuotaInk.Line, of subject: WireSurfaceSubject, _ chinese: Bool) -> Bool {
        line.text == (chinese ? subject.name.zh : subject.name.en) && line.frame.minY > 232 && line.size > 11
    }

    /// Whatever the name is: what is said of it, with its time, is whole, and so is each note but the basis of a forecast.
    func testTheConclusionLosesNoWordInEitherLanguage() throws {
        let all = try Self.fixture()
        for scene in all.scenes {
            let surface = scene.surfaces.glance
            for chinese in [true, false] {
                let drawn = try Self.picture(surface, now: all.now, chinese: chinese, file: "conclusion-\(scene.name)")
                let lower = drawn.lines.filter { $0.frame.minY > 232 }, place = "\(scene.name), \(chinese ? "zh" : "en")"
                func whole(_ text: String) -> Bool { lower.contains { $0.text == text && !$0.cut } }
                if let subject = surface.subject {
                    XCTAssertTrue(whole(Self.said(subject, chinese)), place)
                    let name = try XCTUnwrap(lower.first { isName($0, of: subject, chinese) }, place)
                    XCTAssertLessThanOrEqual(name.frame.width, 140.1, place)
                    XCTAssertEqual(lower.contains { $0.text == "!" }, subject.mark == .warning, place)
                } else if !surface.sentence.en.isEmpty {
                    XCTAssertTrue(whole(chinese ? surface.sentence.zh : surface.sentence.en), place)
                }
                if surface.noteDrops != true, !surface.note.en.isEmpty { XCTAssertTrue(whole(chinese ? surface.note.zh : surface.note.en), place) }
            }
        }
        // The two the review found: "(unconfirmed)" beside a longer name, and why an old reading has no number.
        XCTAssertEqual(try Self.glance("announced_claude").0.note.en, "(unconfirmed)")
        XCTAssertNil(try Self.glance("announced_claude").0.noteDrops)
        XCTAssertNil(try Self.glance("dense_old").0.noteDrops)
        XCTAssertNil(try Self.glance("normal").0.noteDrops, "a forecast says its pace in the sentence")
        XCTAssertEqual(try Self.glance("calm").0.noteDrops, true)
    }

    func testConclusionFocusFollowsTheDrawnNameAndClearsTheArrow() throws {
        for scene in ["normal", "run_out_long_name"] {
            let (surface, now) = try Self.glance(scene), subject = try XCTUnwrap(surface.subject)
            for chinese in [false, true] {
                let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "conclusion-focus-\(scene)") {
                    $0.focused = .conclusion
                }
                let name = try XCTUnwrap(drawn.lines.first { isName($0, of: subject, chinese) })
                let x = name.frame.maxX, y = name.frame.minY + 0.8 * name.size - 4.8
                XCTAssertLessThan(red(drawn, x + 8.5, y), 120, "gap after the arrow")
                XCTAssertGreaterThan(red(drawn, x + 10.5, y), 180, "right edge of the focus ring")
                XCTAssertLessThan(red(drawn, x + 12, y), 120, "gap before the next word")
                let plain = try Self.picture(surface, now: now, chinese: chinese, file: "conclusion-plain-\(scene)")
                XCTAssertEqual(channels(drawn, x + 12.5, y), channels(plain, x + 12.5, y), "plain glass before the next word")
                let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: true, zaiMarkEnabled: true, panelWord: "")
                let control = try XCTUnwrap(face.elements.first { $0.target == .conclusion })
                XCTAssertEqual(control.frame.maxX - TEGlanceFace.screen.minX, x + 12, accuracy: 0.01)
            }
        }
    }

    func testALongNameIsCutAtItsEndBeforeTheWindowAndTheTime() throws {
        let (surface, now) = try Self.glance("run_out_long_name"), subject = try XCTUnwrap(surface.subject)
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "run-out-long-name")
            let name = try XCTUnwrap(drawn.lines.first { isName($0, of: subject, chinese) })
            let rest = try XCTUnwrap(drawn.lines.first { $0.text == (chinese ? "每周额度约 周四 15:30 用完" : "weekly runs out ~Thu 15:30") })
            XCTAssertTrue(name.cut)
            XCTAssertFalse(rest.cut)
            XCTAssertGreaterThan(name.frame.width, 50)
            XCTAssertGreaterThan(rest.frame.minX, name.frame.maxX + 7, "the arrow stands between them")
            XCTAssertLessThanOrEqual(rest.frame.maxX, 338.1)
        }
    }

    func testTheNameInTheConclusionOpensItsSubscription() throws {
        for name in ["current", "prepaid-balance", "rows-9-plus", "monthly-column-only", "announced-reset", "used-up"] {
            let (surface, now) = try Self.shows(name), subject = try XCTUnwrap(surface.subject, name)
            var face = TEGlanceFace(surface: surface, now: now, chinese: false, dark: true, zaiMarkEnabled: true, panelWord: "")
            let control = try XCTUnwrap(face.elements.first { $0.target == .conclusion }, name)
            XCTAssertEqual(control.action, .route(.glanceOpenMember(subject.memberId)), name)
            XCTAssertEqual(control.spoken, subject.name.en + ", Return opens the Deck on it")
            // It covers the name as drawn, and Tab reaches it after the rows.
            let drawn = try Self.picture(surface, now: now, chinese: false, file: "conclusion")
            let line = try XCTUnwrap(drawn.lines.first { isName($0, of: subject, false) }, name)
            XCTAssertTrue(control.frame.contains(line.frame.offsetBy(dx: TEGlanceFace.screen.minX, dy: TEGlanceFace.screen.minY)), name)
            XCTAssertEqual(face.elements.map(\.target).firstIndex(of: .conclusion), surface.rows.count, name)
            let key = try Self.alertScene()
            face.alerts = try Self.alerts(key, count: XCTUnwrap(key.unread), chinese: false)
            XCTAssertFalse(face.elements.contains { $0.target == .conclusion }, "the alerts stand there")
        }
        let calm = try Self.shows("conclusion-calm").0
        XCTAssertNil(calm.subject, "about all of them")
    }

    // MARK: Causes, tooltips and peaks

    func testAnUnreadableSubscriptionSaysItsCauseInFullAndWhenItWasLastRead() throws {
        let (surface, now) = try Self.shows("failed-cause-texts")
        let causes: [(String, String, String)] = [("No permission to read", "没有读取权限", "12/11"), ("Sign-in expired", "登录过期", "12/12"),
                                                  ("Keychain access needed", "需要钥匙串访问权限", "12/10"), ("Sign-in expired", "登录过期", "12/12")]
        XCTAssertEqual(surface.rows.map(\.value.en), causes.map(\.0))
        for chinese in [true, false] {
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "causes")
            for (index, cause) in causes.enumerated() {
                let row = drawn.lines.filter { $0.frame.minX >= 150 && $0.frame.minY > 40 + CGFloat(index) * 48 && $0.frame.maxY < 88 + CGFloat(index) * 48 }
                XCTAssertEqual(row.map(\.text), ["?", chinese ? cause.1 : cause.0, (chinese ? "上次成功 " : "last ok ") + cause.2])
                XCTAssertFalse(row.contains(where: \.cut), cause.0)
            }
        }
    }

    func testEveryRowHasTheTooltipOfTheEngine() throws {
        for name in ["failed-reading-user-must-act", "all-failed-kept", "prepaid-balance", "used-up", "rows-1"] {
            let (surface, now) = try Self.shows(name)
            for chinese in [true, false] {
                let face = TEGlanceFace(surface: surface, now: now, chinese: chinese, dark: true, zaiMarkEnabled: true, panelWord: "")
                let said = surface.single.map { $0.windows.map(\.tooltip) } ?? surface.rows.map(\.tooltip)
                XCTAssertFalse(said.contains { $0 == nil }, name)
                XCTAssertEqual(face.elements.prefix(said.count).map(\.tooltip), said.map { chinese ? $0?.zh : $0?.en }, name)
            }
        }
        XCTAssertEqual(try Self.shows("all-failed-kept").0.rows.first?.tooltip?.en, "Can't reach the service · last ok 09:20")
        XCTAssertEqual(try Self.shows("failed-reading-user-must-act").0.rows.first?.tooltip?.en, "Can't reach the service · last ok 12/14 23:30")
        XCTAssertEqual(try Self.shows("prepaid-balance").0.rows.last?.tooltip?.zh, "钱包余额")
        XCTAssertEqual(try Self.shows("paid-use-overage").0.rows.last?.tooltip?.en, "Overage · resets in 2h")
    }

    /// The darkest and the lightest point of a lane between two times.
    private func shades(_ drawn: Picture, _ surface: WireSurface, _ now: Date, lane: Int, _ from: String, hours: Double) throws -> (Int, Int) {
        let start = try XCTUnwrap(ISO8601DateFormatter().date(from: from))
        func x(_ date: Date) -> CGFloat { 104 + CGFloat(date.timeIntervalSince(now) / (Double(surface.rangeDays ?? 7) * 86_400)) * 234 }
        let points = stride(from: x(start) + 0.5, to: x(start.addingTimeInterval(hours * 3600)) - 0.5, by: 0.5).map { red(drawn, $0, 292.5 + CGFloat(lane) * 16) }
        return (try XCTUnwrap(points.min()), try XCTUnwrap(points.max()))
    }

    func testPeakHoursAreHatchedOnTheirLaneAndNamedForOneSubscription() throws {
        for (name, english, chinese) in [("peak-known-one", "Hatching = peak, weekdays 10–18", "斜线 = 高峰 工作日 10–18"),
                                         ("peak-tentative", "Hatching = peak, weekdays 10–18 (tentative)", "斜线 = 高峰 工作日 10–18（暂定）"),
                                         ("peak-unavailable", "Peak rules unavailable", "读不到高峰规则")] {
            let (surface, now) = try Self.shows(name)
            for zh in [true, false] {
                let drawn = try Self.picture(surface, now: now, chinese: zh, file: name)
                let legend = try XCTUnwrap(drawn.lines.first { $0.text == (zh ? chinese : english) }, name)
                XCTAssertFalse(legend.cut, name)
                XCTAssertLessThanOrEqual(legend.frame.minX, 112, name)
                // Wednesday 10 to 18, and the evening after it.
                let peak = try shades(drawn, surface, now, lane: 0, "2026-12-16T02:00:00Z", hours: 8)
                let after = try shades(drawn, surface, now, lane: 0, "2026-12-16T11:00:00Z", hours: 3)
                XCTAssertGreaterThan(after.0, 200, name)
                if name == "peak-unavailable" { XCTAssertGreaterThan(peak.0, 200) } else {
                    XCTAssertLessThan(peak.0, 120, name)
                    XCTAssertGreaterThan(peak.1, 200, name)
                }
            }
        }
    }

    /// With several there is no legend, and only the lane with peak hours is hatched. An old lane keeps its hatching.
    func testOnlyThePeakedOfSeveralLanesIsHatchedAlsoWhenItIsOld() throws {
        let (scene, now) = try Self.shows("peak-known-many")
        let old = try Self.edited(scene) { rows in for index in rows.indices { Self.keep(&rows[index], plan: Self.text("old 09:20", "旧 09:20")) } }
        for (surface, most, least) in [(scene, 120, 200), (old, 60, 90)] {
            XCTAssertNil(surface.peakLegend)
            let peaked = try XCTUnwrap(surface.lanes?.firstIndex { $0.lane.peaks?.isEmpty == false })
            let drawn = try Self.picture(surface, now: now, chinese: false, file: "peak-many")
            for lane in 0..<2 {
                let shown = try shades(drawn, surface, now, lane: lane, "2026-12-15T02:40:00Z", hours: 2.8)
                if lane == peaked { XCTAssertLessThan(shown.0, most) } else { XCTAssertGreaterThan(shown.0, least) }
            }
        }
    }

    func testAPressedKeyIsClearlyDarkerInBothFinishes() throws {
        let (surface, now) = try Self.glance("normal")
        let key = TEGlanceFace.keys[1].offsetBy(dx: -TEGlanceFace.screen.minX, dy: -TEGlanceFace.screen.minY)
        for dark in [false, true] {
            func shade(_ change: (inout TEGlanceFace) -> Void) throws -> Int {
                red(try Self.picture(surface, now: now, chinese: false, dark: dark, file: "key", change: change), key.minX + 4, key.maxY - 5)
            }
            XCTAssertLessThan(try shade { $0.pressed = .panelKey }, try shade { _ in } - 15, dark ? "black" : "silver")
        }
    }

    /// The days of the strip stand above it, and a clock alone would read as today.
    func testATimeOnTheStripNamesItsDay() throws {
        for scene in try Self.fixture().scenes {
            for band in (scene.surfaces.glance.lanes ?? []).flatMap(\.lane.bands) {
                for form in [band.time, band.timeShort].compactMap({ $0 }) where form.en.range(of: "^[0-9:]+$", options: .regularExpression) != nil {
                    let end = try XCTUnwrap(EngineResetTimestampContract.date(band.until))
                    XCTAssertTrue(try Self.calendar().isDate(end, inSameDayAs: Self.fixture().now), "\(scene.name): \(form.en)")
                }
            }
        }
        let (surface, now) = try Self.glance("normal")
        let drawn = try Self.picture(surface, now: now, chinese: false, file: "strip-days")
        XCTAssertTrue(texts(drawn).contains("Sun 15:30"))
        XCTAssertFalse(texts(drawn).contains("Thu 15:30"))
        XCTAssertFalse(texts(drawn).contains("15:30"))
        let chinese = try Self.picture(surface, now: now, chinese: true, file: "strip-days")
        XCTAssertTrue(texts(chinese).contains("周日 15:30"))
        XCTAssertFalse(texts(chinese).contains("周四 15:30"))
        let used = try Self.glance("used_up")
        let monday = try Self.picture(used.0, now: used.1, chinese: true, file: "strip-monday")
        XCTAssertTrue(texts(monday).contains("周一 06:30"))
    }

    func testMoreSubscriptionsThanLanesHaveALineThatAddsUp() throws {
        for (name, count) in [("prepaid-balance", 8), ("rows-9-plus", 9)] {
            let (surface, now) = try Self.shows(name)
            let rest = try XCTUnwrap(surface.lanesRest, name), lanes = try XCTUnwrap(surface.lanes)
            XCTAssertEqual(rest.en, "No early run-out known for the other \(count - lanes.count)")
            for chinese in [true, false] {
                let line = try XCTUnwrap(Self.picture(surface, now: now, chinese: chinese, file: "lanes-rest").lines.first {
                    $0.text == (chinese ? rest.zh : rest.en)
                }, name)
                XCTAssertFalse(line.cut, name)
            }
        }
    }

    func testTheAlertsWithoutALineAreCountedInTheLastOne() throws {
        let (surface, now) = try Self.shows("top-key-alerts")
        let dense = try teWidgetScene(WidgetTableRow.scene("widget-many"))
        for chinese in [true, false] {
            let alerts = Self.alerts(dense, count: 7, chinese: chinese)
            let drawn = try Self.picture(surface, now: now, chinese: chinese, file: "alerts-seven") { $0.alerts = alerts }
            XCTAssertTrue(texts(drawn).contains(chinese ? "7 条未读提醒" : "7 unread alerts"))
            XCTAssertEqual(drawn.lines.last?.text, chinese ? "另外 4 条" : "+4 more")
            XCTAssertLessThanOrEqual(try XCTUnwrap(drawn.lines.last).frame.maxY, TEGlanceFace.screen.height)
        }
    }

    func testTheRowsKeysAndAlertsDoNotCoverEachOther() throws {
        for scene in try Self.fixture().scenes {
            var face = TEGlanceFace(surface: scene.surfaces.glance, now: Date(), chinese: true, dark: true, zaiMarkEnabled: true, panelWord: "")
            let dense = try teWidgetScene(WidgetTableRow.scene("widget-many"))
            for alerts in [nil, Self.alerts(dense, count: 7, chinese: true)] {
                face.alerts = alerts
                let all = face.elements
                XCTAssertEqual(Set(all.map(\.target)).count, all.count, scene.name)
                for (index, element) in all.enumerated() {
                    XCTAssertTrue(CGRect(origin: .zero, size: TEGlanceFace.size).contains(element.frame), scene.name)
                    for other in all.dropFirst(index + 1) { XCTAssertFalse(element.frame.insetBy(dx: 0.2, dy: 0.2).intersects(other.frame), scene.name) }
                }
            }
        }
    }
}
