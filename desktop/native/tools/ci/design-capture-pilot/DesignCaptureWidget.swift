// SPDX-License-Identifier: MIT
// The TE widget as the hosted app draws it, headless: its top lamp off, unread and with the Deck open (#2776), at rest
// on an edge and away from every edge (#2794), its auto-hide strip at rest, with the keyboard, under the pointer and opened
// (#2848), its face with 1, 3 and 8 subscriptions (#2088), and its used-up tile with and without the engine's return time
// (#2850). The engine's rows are synthetic. Staged by the Design-captures registry into the integration target. It compiles
// against main; the one call that only #2776 has is behind a flag of that scenario.
import AppKit
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor final class DesignCaptureWidget: XCTestCase {
    /// What the widget's host reads about the display and the mouse; a drag moves it.
    @MainActor private final class Desk {
        let display = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        var pointer = CGPoint(x: 600, y: 450), presence = DockPresence()
        var environment: DockEdgeEnvironment {
            .init(displays: [display], layouts: [], primaryDisplayID: display.id, pointer: pointer, presence: presence)
        }
    }
    /// The visibility clock of the strip capture: the 150 ms dwell passes only when the test says so.
    @MainActor private final class StripClock: DockEdgeScheduling {
        var now: TimeInterval = 0
        func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
        func cancel() {}
    }
    /// One subscription of the synthetic rows, named for the state the widget shows for it (#2088).
    private enum Tile {
        case normal, secondPlan, runsOut, usedUp, stale, monthly, reading, unreadable, signedOut
        /// One early run-out, one used-up and one "?" the user has to act on: every mark of the collapsed strip.
        static let marked: [Tile] = [.normal, .runsOut, .usedUp, .signedOut]
        static let three: [Tile] = [.normal, .runsOut, .usedUp]
        static let eight: [Tile] = [.normal, .secondPlan, .runsOut, .usedUp, .stale, .monthly, .reading, .unreadable]
    }
    /// Key without a window server, so the strip in it draws the focus line it has with the keyboard.
    private final class KeyWindow: NSWindow {
        override var isKeyWindow: Bool { true }
    }
    private static let finishes: [(name: String, appearance: SettingsTheme)] = [("silver", .day), ("black", .night)]
    private static let sizes: [(name: String, size: SettingsSize)] = [("small", .small), ("medium", .medium), ("large", .large)]
    private static let locales: [(name: String, language: SettingsLanguage)] = [("en-US", .english), ("zh-CN", .chinese)]

    /// The lamp's three states, at 1x and 3x. The scenario fails unless the lamp's pixels show the state
    /// each picture is named for.
    func testHostedDesignCapture2776WidgetLamp() async throws {
        let out = try output()
        for finish in Self.finishes {
            try await withWidget(finish.appearance) { app, _ in
                let view = app.composition.dock.dockView
                for state in ["off", "unread", "deck-open"] {
                    #if MODELPLAN_WIDGET_UNREAD
                    view.setTEWidgetUnread(state == "unread")
                    #endif
                    view.setTEWidgetDeckOpen(state == "deck-open")
                    let large = try draw(view, scale: 3)
                    let key = TEWidgetLayout(side: view.bounds.width, count: 1).topKey
                    let lamp = CGPoint(x: key.maxX - 7.5, y: key.minY + 9)
                    let core = try colour(large, lamp, scale: 3)
                    let bloom = try colour(large, CGPoint(x: lamp.x - 2.5, y: lamp.y), scale: 3)
                    let cap = try colour(large, CGPoint(x: key.minX + 6, y: lamp.y), scale: 3)
                    let name = "\(finish.name) \(state)"
                    switch state {
                    case "off":
                        // The unlit lens is pale on the silver widget, but never as bright as a lit lamp.
                        XCTAssertLessThan(core.greenComponent, 0.75, name)
                        XCTAssertEqual(bloom.greenComponent, cap.greenComponent, accuracy: 0.01, name)
                    case "unread":
                        XCTAssertGreaterThan(core.greenComponent, 0.85, name)
                        XCTAssertGreaterThan(bloom.greenComponent, cap.greenComponent + 0.02, name)
                    default:
                        XCTAssertGreaterThan(core.redComponent, core.blueComponent + 0.2, name)
                    }
                    try write(large, to: out.appendingPathComponent("widget-lamp-\(state)-\(finish.name)-3x.png"))
                    try write(try draw(view, scale: 1), to: out.appendingPathComponent("widget-lamp-\(state)-\(finish.name)-1x.png"))
                }
            }
        }
    }

    /// The widget on the right edge, then carried away from every edge and released: the whole display at 1x, the widget
    /// at 2x, and the words of the position line in Settings.
    func testHostedDesignCapture2794WidgetFloat() async throws {
        let out = try output()
        for finish in Self.finishes {
            try await withWidget(finish.appearance) { app, desk in
                let dock = app.composition.dock
                try capture(dock, desk, "docked", finish.name, to: out)

                let placement = try XCTUnwrap(dock.edgePresentation?.placement)
                let view = dock.dockView, handler = try XCTUnwrap(view.backgroundDragDelegate)
                var grab: CGPoint?
                for y in 0..<Int(view.bounds.height) where grab == nil {
                    grab = (0..<Int(view.bounds.width)).lazy.map { CGPoint(x: CGFloat($0) + 0.5, y: CGFloat(y) + 0.5) }
                        .first { handler.backgroundCanDrag(local: $0) && view.isPainted(atLocal: $0) }
                }
                let local = try XCTUnwrap(grab, "The widget has no place to drag it by")
                desk.pointer = CGPoint(x: placement.frame.minX + local.x, y: placement.frame.maxY - local.y)
                desk.presence.mouseButtonDown = true
                XCTAssertTrue(handler.beginBackgroundMove(local: local, global: desk.pointer))
                // Nearest to the right edge, so the widget stays upright, and well past the distance at which it lets go.
                let drop = CGPoint(x: 1090, y: 478)
                desk.pointer = drop
                handler.updateBackgroundMove(global: drop)
                let carried = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
                desk.presence.mouseButtonDown = false
                handler.endBackgroundMove(global: drop)
                // The save is asynchronous, and nothing after it may move the widget back.
                for _ in 0..<150 {
                    try await Task.sleep(for: .milliseconds(10))
                    dock.refreshPresence()
                }
                let rested = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
                XCTAssertEqual(rested.minX, carried.minX, accuracy: 1, "The widget did not stay where it was released")
                XCTAssertEqual(rested.minY, carried.minY, accuracy: 1, "The widget did not stay where it was released")
                try capture(dock, desk, "floating", finish.name, to: out)

                let editor = app.settingsHost.application.editor
                let preferences = try XCTUnwrap(editor.snapshot?.preferences)
                let row = try XCTUnwrap(try SettingsCatalogue.rows(preferences: preferences, context: editor.context).first { $0.key == .dockEdge })
                XCTAssertTrue(row.subtitle.english.contains("floating"), row.subtitle.english)
                XCTAssertTrue(row.subtitle.chinese.contains("悬浮"), row.subtitle.chinese)
                try Data("en: \(row.subtitle.english)\nzh-CN: \(row.subtitle.chinese)\n".utf8)
                    .write(to: out.appendingPathComponent("position-line.txt"))
            }
        }
    }

    #if DEBUG
    /// The auto-hidden widget's strip at rest, with keyboard focus, with the pointer on it before the dwell ends, and the
    /// widget the dwell then opens: the whole display at 1x, and the strip or widget at 2x.
    func testHostedDesignCapture2848WidgetStrip() async throws {
        let out = try output()
        let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
        let rows = try syntheticRows(Tile.marked, base: wall)
        for finish in Self.finishes {
            let desk = Desk(), clock = StripClock()
            try await withRows(rows, count: Tile.marked.count, wall: wall, appearance: finish.appearance, autoHide: true,
                               clock: clock, finished: { try self.finished(Tile.marked, rows, back: "1.2") }, desk: desk) { dock, _ in
                XCTAssertEqual(dock.edgePresentation?.state, .sliver)
                let frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
                let strip = try dock.prepareSliver(size: frame.size)
                // The pictures are evidence only when the strip holds the three marks they are taken for.
                let spoken = strip.accessibilityLabel() ?? ""
                for words in ["runs out early", "used up", "unreadable"] { XCTAssertTrue(spoken.contains(words), spoken) }
                try capture(dock, desk, "rest", finish.name, to: out, view: strip, prefix: "strip")
                let window = KeyWindow(contentRect: CGRect(origin: .zero, size: frame.size), styleMask: .borderless,
                                       backing: .buffered, defer: true)
                window.isReleasedWhenClosed = false
                window.contentView = strip
                XCTAssertTrue(window.makeFirstResponder(strip), "The strip took no focus")
                XCTAssertTrue(strip.hasKeyboardFocus)
                try capture(dock, desk, "focus", finish.name, to: out, view: strip, prefix: "strip")
                window.makeFirstResponder(nil)
                window.contentView = nil
                desk.pointer = CGPoint(x: frame.midX, y: frame.midY)
                dock.refreshPresence()
                XCTAssertEqual(dock.edgePresentation?.state, .sliver, "The widget opened before its dwell")
                try capture(dock, desk, "hover", finish.name, to: out, view: dock.prepareSliver(size: frame.size), prefix: "strip")
                clock.now += 0.2
                dock.refreshPresence()
                XCTAssertEqual(dock.edgePresentation?.state, .expanded, "The pointer on the strip did not open the widget")
                try capture(dock, desk, "open", finish.name, to: out, prefix: "strip")
            }
        }
    }
    #endif

    /// The widget's face with 1, 3 and 8 subscriptions: S, M and L, silver and black, en and zh-CN, at 2x. Then, black only, the used-up tile with the engine's time of a quota that returns in
    /// 140 hours, and the same widget in a time-strip preview one hour on, where the engine counts from then.
    func testHostedDesignCapture2088WidgetFace() async throws {
        let out = try output()
        let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
        for tiles in [[Tile.normal], Tile.three, Tile.eight] {
            let rows = try syntheticRows(tiles, base: wall)
            for finish in Self.finishes {
                for (sizeName, size) in Self.sizes {
                    for (locale, language) in Self.locales {
                        try await withRows(rows, count: tiles.count, wall: wall, appearance: finish.appearance, size: size,
                                           language: language, finished: { try self.finished(tiles, rows, back: "1.2") },
                                           desk: Desk()) { dock, _ in
                            // The pictures are evidence only when the widget holds the states they are taken for.
                            let readings = dock.dockView.presentedReadingsForChecks.values
                            if tiles.contains(.runsOut) {
                                XCTAssertEqual(readings.filter { $0.widgetRunOutAt != nil }.count, 1, "No early run-out")
                            }
                            if tiles.contains(.stale) { XCTAssertTrue(readings.contains { $0.readoutDimmed }, "No old reading") }
                            try write(try draw(dock.dockView, scale: 2), to: out.appendingPathComponent(
                                "widget-face-\(tiles.count)-\(finish.name)-\(sizeName)-\(locale).png"))
                        }
                    }
                }
            }
        }
        // `syntheticRows` names each account by its place: the used-up tile is the third of the three.
        let rows = try syntheticRows(Tile.three, base: wall, usedUpHours: 140), ref = String(format: "%016x", 3)
        for (sizeName, size) in Self.sizes {
            for (locale, language) in Self.locales {
                try await withRows(rows, count: Tile.three.count, wall: wall, appearance: .night, size: size,
                                   language: language, finished: { try self.finished(Tile.three, rows, back: "5.9") },
                                   previewed: { try self.finished(Tile.three, rows, back: "5.8") }, desk: Desk()) { dock, _ in
                    // The app asks the engine after the rows arrive.
                    let time = language == .chinese ? "5.9天" : "5.9d"
                    for _ in 0..<500 where !words(ref, dock).contains(time) { try await Task.sleep(for: .milliseconds(10)) }
                    XCTAssertTrue(words(ref, dock).contains(time), "The widget never showed the engine's return time")
                    try write(try draw(dock.dockView, scale: 2),
                              to: out.appendingPathComponent("widget-face-engine140h-black-\(sizeName)-\(locale).png"))
                    dock.setTETapePreview(wall.addingTimeInterval(3600))
                    XCTAssertNotNil(dock.dockView.teTapeTimeForChecks, "No time-strip preview")
                    let later = language == .chinese ? "5.8天" : "5.8d"
                    for _ in 0..<500 where !words(ref, dock).contains(later) { try await Task.sleep(for: .milliseconds(10)) }
                    XCTAssertTrue(words(ref, dock).contains(later), "The preview never showed the time from its instant")
                    try write(try draw(dock.dockView, scale: 2),
                              to: out.appendingPathComponent("widget-face-preview-black-\(sizeName)-\(locale).png"))
                }
            }
        }
    }

    private actor FeedTimer {
        private var pending: CheckedContinuation<Void, Never>?
        private(set) var delay: Duration?
        func wait(_ duration: Duration) async {
            delay = duration
            await withCheckedContinuation { pending = $0 }
        }
        func fire() {
            pending?.resume()
            pending = nil
        }
    }

    private final class PreviewClock: @unchecked Sendable {
        private let lock = NSLock()
        private var value: Date
        init(_ start: Date) { value = start }
        var now: Date { lock.withLock { value } }
        func advance(to date: Date) { lock.withLock { value = date } }
    }

    /// Keep the real Deck strip at the same instant while the engine answers the widget's clock deadline.
    func heldPreview(suffix: String, dark: Bool, locale: String, out: URL, noon: Date,
                     hold: @MainActor (StaticDockPreviewHost, TEEngineSurfaces) async throws -> Void,
                     display: @MainActor (CGImage) async throws -> CGImage) async throws {
        let ref = String(format: "%016x", 1)
        let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
        let deadline = noon.addingTimeInterval(600)
        let instant = noon.addingTimeInterval(3600)
        let formatter = ISO8601DateFormatter()
        let stamp = try WireTimestamp(formatter.string(from: deadline))
        let later = try WireTimestamp(formatter.string(from: instant))
        let rows = try syntheticRows([.normal], base: noon, heldPreview: true)
        let initial = try engineWidget([engineTile(ref, .normal, label: ("周", "wk"), value: ("60", "60"),
            unit: ("%", "%"), reset: ("4天后", "in 4d"), lit: 8, spoken: ("now", "now"))])
        let fresh = try WireSurfaces(glance: initial.glance, widget: initial.widget, nextChangeAt: stamp)
        let preview = try engineWidget([engineTile(ref, .normal, label: ("周", "wk"), value: ("40", "40"),
            unit: ("%", "%"), reset: ("4天后", "in 4d"), lit: 5, spoken: ("later", "later"))], at: later)
        let old = try engineWidget([engineTile(ref, .kept, label: ("旧", "old"), value: ("60", "60"),
            unit: ("%", "%"), lit: 8, spoken: ("old", "old"))])
        for (sizeName, size) in Self.sizes {
            for fail in [false, true] {
                let clock = PreviewClock(noon)
                let timer = FeedTimer()
                let answer: @Sendable (WireSurfacesQueryParams) throws -> WireSurfaces = { _ in
                    clock.now >= deadline ? old : fresh
                }
                let previewed: @Sendable (WireTimestamp) throws -> WireSurfaces = { at in
                    guard at == later else { throw EngineClientError.protocolViolation }
                    if clock.now < deadline { return preview }
                    if fail { throw EngineClientError.notReady }
                    return try WireSurfaces(glance: old.glance, widget: old.widget, at: at)
                }
                try await withRows(rows, count: 1, wall: noon, appearance: dark ? .night : .day, size: size,
                                   language: language, finished: { fresh }, desk: Desk(), answer: answer,
                                   previewAnswer: previewed, clockNow: { clock.now }) { dock, app in
                    let composition = app.composition
                    let engine = try XCTUnwrap(composition.client as? WP15Engine)
                    let preferences = try XCTUnwrap(composition.latestSettings?.snapshot.preferences)
                    composition.teSurfaces.stop()
                    let feed = TEEngineSurfaces(store: composition.store, client: engine, seen: { [ref] },
                                               now: { clock.now }, sleep: { await timer.wait($0) })
                    defer { feed.stop() }
                    feed.onChange = { [weak dock] in dock?.refreshDockContent() }
                    dock.teSurface = { at in
                        feed.preview(at: at)
                        return feed.widget
                    }
                    #if DEBUG
                    dock.teStatedRowsForChecks = nil
                    #endif
                    feed.configure(preferences)
                    feed.setWidget(wanted: true)
                    feed.apply(composition.store.snapshot)
                    try await g1Wait("the 12:10 deadline is armed") { await timer.delay == .seconds(600) }
                    let view = dock.dockView
                    try await hold(dock, feed)
                    try await g1Wait("the 13:00 projection") { view.teTilesForChecks.first?.spoken == "later" }
                    XCTAssertEqual(view.teTapeTimeForChecks, instant)
                    let held = await engine.previewedAt
                    XCTAssertEqual(held, [later])
                    XCTAssertNotNil(view.presentedReadingsForChecks[ref])
                    XCTAssertEqual(feed.widget.rows.first?.bar?.lit, 5)
                    XCTAssertEqual(view.teTilesForChecks.first?.cells, 5)
                    XCTAssertTrue(words(ref, dock).contains("40%"))
                    @MainActor func save(_ name: String, _ image: CGImage) throws {
                        let file = "widget-held-preview-\(name)-\(suffix)-\(sizeName).png"
                        try write(image, to: out.appendingPathComponent(file))
                    }
                    clock.advance(to: deadline.addingTimeInterval(-1))
                    if !fail { try save("before", draw(view, scale: 2)) }
                    let requests = await engine.asked.count
                    clock.advance(to: deadline)
                    await timer.fire()
                    try await g1Wait("the current reading was requested again") { await engine.asked.count > requests }
                    // On main the deadline only asks for now. Replay the same held instant through
                    // the feed if the tree has left the first projection in place.
                    if await engine.previewedAt.count == 1 && feed.widget.rows.first?.spoken.en == "later" {
                        feed.preview(at: nil)
                        feed.preview(at: instant)
                        dock.refreshDockContent()
                    }
                    try await g1Wait("the old 60% reading and the second preview request") {
                        let previews = await engine.previewedAt
                        return previews.count == 2 && view.teTilesForChecks.first?.spoken == "old"
                    }
                    XCTAssertNotNil(view.presentedReadingsForChecks[ref])
                    XCTAssertEqual(feed.widget.rows.first?.bar?.lit, 8)
                    XCTAssertTrue(words(ref, dock).contains("60%"))
                    XCTAssertTrue(words(ref, dock).contains(language == .chinese ? "旧" : "old"))
                    if !fail { XCTAssertEqual(view.teTapeTimeForChecks, instant) }
                    // The failed answer can arrive after the current rows do.
                    else { try await g1Wait("the failed preview has ended") { view.teTapeTimeForChecks == nil } }
                    let image = try draw(view, scale: 2)
                    try save(fail ? "dropped" : "refreshed", image)
                    if fail {
                        let combined = try await display(image)
                        try save("dropped-display", combined)
                    }
                }
            }
        }
    }

    /// The words of one subscription's tile.
    private func words(_ id: String, _ dock: StaticDockPreviewHost) -> [String] { dock.dockView.teTileWordsForChecks(id) ?? [] }

    /// The engine's finished tiles for these rows (`cli/internal/surfaces` states them in the app). `back` is the return
    /// time of the used-up one, in days.
    private func finished(_ tiles: [Tile], _ rows: WireRowsSnapshot, back: String) throws -> WireSurfaces {
        let vendors = Dictionary(rows.projection.rows.flatMap { row in
            row.accounts.compactMap { account in account.subscriptionRef.map { ($0, row.vendorKey) } }
        }, uniquingKeysWith: { first, _ in first })
        let twins = tiles.firstIndex(of: .secondPlan)
        return try engineWidget(tiles.enumerated().compactMap { index, tile in
            let ref = String(format: "%016x", index + 1), vendor = vendors[ref] ?? nil, name = "tile \(index + 1)"
            let plan = tile == .secondPlan ? ("Max", "Max") : index + 1 == twins ? ("Pro", "Pro") : ("", "")
            func quota(_ left: Int, _ word: (String, String), _ days: (String, String), _ mark: WireSurfaceMark = .none) throws -> WireSurfaceRow {
                try engineTile(ref, .normal, vendor: vendor, plan: plan, label: word, value: ("\(left)", "\(left)"), unit: ("%", "%"),
                               reset: days, mark: mark, lit: Int((Double(left) / 100 * 12).rounded(.up)), spoken: (name, name))
            }
            switch tile {
            case .normal: return try quota(58, ("周", "wk"), ("5天后", "in 5d"))
            case .secondPlan: return try quota(82, ("周", "wk"), ("6天后", "in 6d"))
            case .runsOut: return try quota(34, ("周", "wk"), ("5天后", "in 5d"), .inverted)
            case .monthly: return try quota(47, ("月", "mo"), ("13天后", "in 13d"))
            case .usedUp: return try engineTile(ref, .usedUp, vendor: vendor, plan: plan, label: ("恢复", "back"), value: (back, back),
                                                unit: ("天", "d"), lit: 0, spoken: (name, name))
            case .stale: return try engineTile(ref, .kept, vendor: vendor, plan: plan, label: ("旧", "old"), value: ("53", "53"),
                                               unit: ("%", "%"), lit: 7, spoken: (name, name))
            case .reading: return try engineTile(ref, .reading, vendor: vendor, label: ("读取中", "Reading"), value: ("", ""),
                                                 spoken: (name, name))
            case .signedOut: return try engineTile(ref, .unreadable, vendor: vendor, label: ("读不到", "No data"), value: ("—", "—"),
                                                   mark: .question, needsUser: true, spoken: (name, name))
            case .unreadable: return nil
            }
        })
    }

    private func output() throws -> URL {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    /// One subscription on the right edge, through the app's normal entry.
    /// The same native widget as the lamp and float scenes, with its real ignition button.
    func withPlaceWidget(_ body: @MainActor (StaticDockPreviewHost, NSButton) async throws -> Void) async throws {
        try await withWidget(.day) { app, _ in
            let dock = app.composition.dock
            let container = try XCTUnwrap(dock.dockView.superview)
            let button = try XCTUnwrap(container.subviews.compactMap { $0 as? NSButton }.first)
            try await body(dock, button)
        }
    }

    private func withWidget(_ appearance: SettingsTheme,
                            _ body: @MainActor (EngineDockMenuApplication, Desk) async throws -> Void) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-widget-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = .english
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970)), member = WP15Rows.Member.tight
        let rows = try WP15Rows.snapshot([member], base: wall, sessionForecastKnown: false)
        let desk = Desk()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { desk.environment }, deadlineNow: { wall },
            makeClient: { _, store in WP15Engine(store: store, rows: rows) }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock
        for _ in 0..<1000 where dock.dockView.presentedReadingsForChecks[member.ref] == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        // Past the short guard in which a widget that has just arrived takes no press.
        try await Task.sleep(for: .milliseconds(600))
        dock.refreshPresence()
        var failure: Error?
        if dock.dockView.presentedReadingsForChecks[member.ref] == nil {
            XCTFail("The widget never drew its reading")
        } else {
            do { try await body(app, desk) } catch { failure = error }
        }
        dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }

    /// The app with these rows on the right edge, through its normal entry. `body` runs once the widget holds `count`
    /// readings. `finished` are the engine's tiles, `previewed` those of a time-strip preview; without them plain tiles
    /// stand for the readings.
    private func withRows(_ rows: WireRowsSnapshot, count: Int, wall: Date, appearance: SettingsTheme,
                          size: SettingsSize = .medium, language: SettingsLanguage = .english, autoHide: Bool = false,
                          clock: StripClock? = nil, finished: (() throws -> WireSurfaces)? = nil,
                          previewed: (() throws -> WireSurfaces)? = nil, desk: Desk,
                          answer: (@Sendable (WireSurfacesQueryParams) throws -> WireSurfaces)? = nil,
                          previewAnswer: (@Sendable (WireTimestamp) throws -> WireSurfaces)? = nil,
                          clockNow: (@MainActor () -> Date)? = nil,
                          _ body: @MainActor (StaticDockPreviewHost, EngineDockMenuApplication) async throws -> Void) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-widget-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = size; p.language = language; p.autoHide = autoHide
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let tiles = try finished?(), later = try previewed?()
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { desk.environment }, deadlineNow: { wall },
            makeClient: { _, store in
                WP15Engine(store: store, rows: rows, finished: tiles, previewed: previewAnswer ?? later.map { later in { _ in later } }, answer: answer)
            }, activateSettings: {})
        #if DEBUG
        if let clock {
            EngineRowsEntry.installDockVisibilityTimingForChecks(on: app, clock: { clock.now }, scheduler: clock)
        }
        #endif
        if let clockNow { app.composition.currentDate = clockNow }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock
        for _ in 0..<1000 where dock.dockView.presentedReadingsForChecks.count != count {
            try await Task.sleep(for: .milliseconds(10))
        }
        let shown = dock.dockView.presentedReadingsForChecks.count
        var failure: Error?
        if let tiles {
            let expected = tiles.widget.rows.map { language == .chinese ? $0.spoken.zh : $0.spoken.en }
            for _ in 0..<1000 where dock.dockView.teTilesForChecks.map(\.spoken) != expected {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(dock.dockView.teTilesForChecks.map(\.spoken), expected, "the engine's tiles")
        }
        if shown != count {
            XCTFail("The widget drew \(shown) of \(count) subscriptions")
        } else {
            do { try await body(dock, app) } catch { failure = error }
        }
        dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }

    /// One object of a checked-in file, by its path from the repository root.
    private func object(_ path: String) throws -> Any {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../" + path).standardizedFileURL
        return try JSONSerialization.jsonObject(with: Data(contentsOf: file))
    }

    /// Synthetic engine rows: one row per provider of the public fixture, except that `secondPlan` is a second account
    /// of the row before it. `unreadable` and `signedOut` use the one kind of subscription the widget keeps without any
    /// reading, so only one of them fits in a set.
    private func syntheticRows(_ tiles: [Tile], base: Date, usedUpHours: Double = 26.5, heldPreview: Bool = false) throws -> WireRowsSnapshot {
        let descriptors = try XCTUnwrap(object("schema/app-cli/provider-descriptors.json") as? [String: Any])
        let scopes = try XCTUnwrap(descriptors["scopes"] as? [[String: Any]])
        let placeholder = try XCTUnwrap(scopes.first { $0["id"] as? String == "zai.account_usage.api_key" }?["owner"] as? String)
        let surfaces = try XCTUnwrap(object("desktop/tests/cockpit/fidelity/provider-surfaces.json") as? [[String: Any]])
        let kept = try XCTUnwrap(surfaces.first { $0["id"] as? String == placeholder })
        var others = surfaces.filter { $0["id"] as? String != placeholder }.makeIterator()

        var root = try XCTUnwrap(object("schema/app-cli/captures/WireRowsSnapshot.json") as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        let accountTemplate = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
        let windowTemplate = try XCTUnwrap((accountTemplate["windows"] as? [[String: Any]])?.first)
        let stamp = { (date: Date) in ISO8601DateFormatter().string(from: date) }
        let far = "2099-01-01T00:00:00Z"
        /// A window that resets `hours` from now; without figures it is a window not read yet.
        func window(_ role: String, remaining: Int?, hours: Double?, observed: Date?, current: Bool) -> [String: Any] {
            let seconds = role == "session" ? 18_000 : role == "weekly" ? 604_800 : 2_592_000
            let label: [String: String] = role == "session" ? ["en": "5 hours", "zh": "5小时"]
                : role == "weekly" ? ["en": "Weekly", "zh": "每周"] : ["en": "Monthly", "zh": "每月"]
            var value = windowTemplate
            for key in ["modelScope", "displayUntil", "displayEnds", "nextChangeAt", "full"] { value.removeValue(forKey: key) }
            value["id"] = "\(role):\(seconds):main:main"; value["role"] = role; value["durationSeconds"] = seconds
            value["label"] = label; value["limitKey"] = "main"; value["poolKey"] = "main"; value["current"] = current
            if let remaining { value["remainingPercent"] = remaining } else { value.removeValue(forKey: "remainingPercent") }
            if let hours {
                let reset = stamp(base.addingTimeInterval(hours * 3600))
                value["resetsAt"] = reset; value["validUntil"] = reset
            } else {
                value.removeValue(forKey: "resetsAt"); value.removeValue(forKey: "validUntil")
            }
            if let observed { value["observedAt"] = stamp(observed) } else { value.removeValue(forKey: "observedAt") }
            return value
        }

        var rows: [[String: Any]] = [], forecasts: [[String: Any]] = []
        for (index, tile) in tiles.enumerated() {
            var provider = kept
            if tile != .unreadable, tile != .signedOut, tile != .secondPlan { provider = try XCTUnwrap(others.next()) }
            let ref = String(format: "%016x", index + 1)
            let observed = base.addingTimeInterval(tile == .stale ? -25 * 60 : -120)
            let plan = tile == .secondPlan ? "Max" : "Pro"
            var account = accountTemplate
            for key in ["quotaDisplay", "activity", "resetCards", "credits", "today", "nextChangeAt"] {
                account.removeValue(forKey: key)
            }
            account["subscriptionRef"] = ref; account["accountLocator"] = ref; account["route"] = "runtime_rpc"
            account["lastFailure"] = NSNull(); account["plan"] = ["id": plan.lowercased(), "name": ["en": plan, "zh": plan]]
            account["valueState"] = "current"; account["freshUntil"] = far; account["observedAt"] = stamp(observed)
            func read(_ role: String, _ remaining: Int, _ hours: Double) -> [String: Any] {
                window(role, remaining: remaining, hours: hours, observed: observed, current: tile != .stale)
            }
            switch tile {
            case .normal:
                account["windows"] = heldPreview ? [read("weekly", 60, 100)] : [read("session", 71, 3.5), read("weekly", 58, 100)]
                if heldPreview { account["freshUntil"] = stamp(base.addingTimeInterval(600)) }
            case .secondPlan: account["windows"] = [read("weekly", 82, 130)]
            case .runsOut: account["windows"] = [read("weekly", 34, 100)]
            case .usedUp: account["windows"] = [read("weekly", 0, usedUpHours)]
            case .stale:
                account["valueState"] = "retained"; account["freshUntil"] = stamp(base.addingTimeInterval(125 * 3600))
                account["windows"] = [read("weekly", 53, 125)]
            case .monthly: account["windows"] = [read("monthly", 47, 290)]
            case .reading:
                account["valueState"] = "none"; account.removeValue(forKey: "observedAt"); account["freshUntil"] = NSNull()
                account["windows"] = [window("session", remaining: nil, hours: nil, observed: nil, current: false)]
            case .unreadable, .signedOut:
                account = ["route": "unknown", "plan": ["id": "unknown"], "beta": false, "valueState": "none",
                           "windows": [[String: Any]]()]
            }
            if tile == .secondPlan {
                let last = rows.count - 1
                rows[last]["accounts"] = try XCTUnwrap(rows[last]["accounts"] as? [[String: Any]]) + [account]
                continue
            }
            let id = try XCTUnwrap(provider["id"] as? String), name = try XCTUnwrap(provider["name"] as? String)
            var row = template
            row.removeValue(forKey: "quotaDisplay")
            row["id"] = id; row["order"] = rows.count + 1; row["name"] = ["en": name, "zh": name]
            row["vendorKey"] = try XCTUnwrap(provider["vendorKey"] as? String)
            row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["state"] = "fresh"; row["expiresAt"] = far
            func reason(_ code: String, _ en: String, _ zh: String) {
                row["reason"] = ["code": code, "text": ["en": en, "zh": zh]]
                row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
            }
            switch tile {
            case .stale:
                row["state"] = "stale"; reason("stale_reading", "A retained reading is shown", "正在显示保留的旧读数")
                row["nextStep"] = ["action": "refresh", "text": ["en": "Refresh when permitted", "zh": "在允许时刷新"],
                                   "availableAt": NSNull(), "disabledReason": NSNull()]
            case .reading:
                row["state"] = "pending"; reason("not_read_yet", "Not read yet", "尚未读取")
            case .unreadable:
                row["state"] = "failed"; reason("timeout", "Reading unavailable", "读数不可用")
                row.removeValue(forKey: "expiresAt"); row.removeValue(forKey: "stateAfterExpiry")
            case .signedOut:
                row["state"] = "needs_action"; reason("login_expired", "The saved sign-in has expired", "已保存的登录已过期")
                row.removeValue(forKey: "expiresAt"); row.removeValue(forKey: "stateAfterExpiry")
            case .runsOut:
                forecasts.append(["source": id, "subscriptionRef": ref, "windowId": "weekly:604800:main:main",
                                  "runsOutAt": stamp(base.addingTimeInterval(86_400)), "pace": "tight",
                                  "basis": "recent-rate", "observedAt": stamp(observed)])
            default: break
            }
            if heldPreview {
                forecasts.append(["source": id, "subscriptionRef": ref, "windowId": "weekly:604800:main:main",
                                  "runsOutAt": stamp(base.addingTimeInterval(3 * 3600)), "pace": "tight",
                                  "basis": "recent-rate", "observedAt": stamp(observed)])
            }
            row["accounts"] = [account]
            rows.append(row)
        }
        projection["rows"] = rows; projection["resetEvents"] = []; projection["forecasts"] = forecasts
        root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }

    private func capture(_ dock: StaticDockPreviewHost, _ desk: Desk, _ state: String, _ finish: String, to out: URL,
                         view: NSView? = nil, prefix: String = "widget") throws {
        let view = view ?? dock.dockView
        let frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame), image = try draw(view, scale: 2)
        XCTAssertEqual(view.bounds.size.width, frame.width, accuracy: 1, "The view and its place differ in size")
        XCTAssertEqual(view.bounds.size.height, frame.height, accuracy: 1, "The view and its place differ in size")
        try write(image, to: out.appendingPathComponent("\(prefix)-\(state)-\(finish)-2x.png"))
        // A plain desktop: the menu bar and Dock areas are darker than the part a window may use.
        let area = desk.display.frame
        let context = try bitmap(area.size, scale: 1)
        context.setFillColor(CGColor(gray: 0.36, alpha: 1)); context.fill(area)
        context.setFillColor(CGColor(gray: 0.52, alpha: 1)); context.fill(desk.display.usableFrame)
        context.draw(image, in: frame)
        try write(try XCTUnwrap(context.makeImage()), to: out.appendingPathComponent("\(prefix)-\(state)-\(finish)-display.png"))
    }

    private func bitmap(_ size: CGSize, scale: CGFloat) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    func draw(_ view: NSView, scale: CGFloat) throws -> CGImage {
        let context = try bitmap(view.bounds.size, scale: scale)
        context.translateBy(x: 0, y: view.bounds.height * scale)
        context.scaleBy(x: scale, y: -scale)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        return try XCTUnwrap(context.makeImage())
    }

    private func colour(_ image: CGImage, _ point: CGPoint, scale: CGFloat) throws -> NSColor {
        try XCTUnwrap(NSBitmapImageRep(cgImage: image).colorAt(x: Int(point.x * scale), y: Int(point.y * scale))?.usingColorSpace(.sRGB))
    }

    private func write(_ image: CGImage, to file: URL) throws {
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(writer, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
    }
}
