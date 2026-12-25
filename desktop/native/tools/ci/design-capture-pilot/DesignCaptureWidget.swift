// SPDX-License-Identifier: MIT
// The TE widget as the hosted app draws it, headless: its top lamp off, unread and with the Deck open (#2776), at rest
// on an edge and away from every edge (#2794), its auto-hide strip at rest, with the keyboard, under the pointer and opened
// (#2848), its face with 1, 3 and 8 subscriptions (#2088), and its used-up tile with and without the engine's return time
// (#2850), and its hover card beside the first and the second cell (#3048). The engine's rows are synthetic. Staged by the Design-captures registry into the integration target. It compiles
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
                        XCTAssertLessThan(core.redComponent, 0.28, name)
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
                               clock: clock, desk: desk) { dock in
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

    /// The widget's face with 1, 3 and 8 subscriptions: S, M and L, silver and black, en and zh-CN, at 2x. The engine of
    /// these gives no return time. Then, black only, the used-up tile with the engine's time of a quota that returns in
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
                                           language: language, desk: Desk()) { dock in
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
                                   language: language, returnTimeFor: ref, desk: Desk()) { dock in
                    let time = language == .chinese ? "5.9天" : "in 5.9d"
                    // The app asks the engine after the rows arrive.
                    for _ in 0..<500 where !help(ref, dock).contains(time) { try await Task.sleep(for: .milliseconds(10)) }
                    XCTAssertTrue(help(ref, dock).contains(time), "The widget never showed the engine's return time")
                    try write(try draw(dock.dockView, scale: 2),
                              to: out.appendingPathComponent("widget-face-engine140h-black-\(sizeName)-\(locale).png"))
                    dock.setTETapePreview(wall.addingTimeInterval(3600))
                    XCTAssertNotNil(dock.dockView.teTapeTimeForChecks, "No time-strip preview")
                    let later = language == .chinese ? "5.8天" : "in 5.8d"
                    for _ in 0..<500 where !help(ref, dock).contains(later) { try await Task.sleep(for: .milliseconds(10)) }
                    XCTAssertTrue(help(ref, dock).contains(later), "The preview never showed the time from its instant")
                    try write(try draw(dock.dockView, scale: 2),
                              to: out.appendingPathComponent("widget-face-preview-black-\(sizeName)-\(locale).png"))
                }
            }
        }
    }

    /// #3048: the hover card beside the cell it is open for, first and after it has gone to the next one. The host is
    /// headless, so the card is drawn as the host laid it out, beside the widget with its top level with the cell's.
    func testHostedDesignCapture3048WidgetCard() async throws {
        let out = try output()
        let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
        let rows = try syntheticRows(Tile.three, base: wall)
        for finish in Self.finishes {
            for (locale, language) in Self.locales {
                let desk = Desk()
                try await withRows(rows, count: Tile.three.count, wall: wall, appearance: finish.appearance,
                                   language: language, desk: desk) { dock in
                    let view = dock.dockView
                    let frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
                    let ids = view.interactionTargets(edge: .right).map(\.id)
                    XCTAssertEqual(ids.count, Tile.three.count, "No three cells")
                    for (name, id) in zip(["first", "second"], ids) {
                        let cell = try XCTUnwrap(view.interactionAnchor(id))
                        desk.pointer = CGPoint(x: frame.minX + cell.midX, y: frame.maxY - cell.midY)
                        let events = try XCTUnwrap(view.nozzleEventDelegate)
                        for _ in 0..<200 where dock.card.isHidden
                            || dock.interactionControllerForChecks?.presentation?.card.subscriptionID != id {
                            events.hoverNozzle(id)
                            try await Task.sleep(for: .milliseconds(20))
                            dock.interactionControllerForChecks?.refresh()
                        }
                        XCTAssertEqual(dock.interactionControllerForChecks?.presentation?.card.subscriptionID, id, "No card")
                        try write(try beside(dock.card, view, cell: cell),
                                  to: out.appendingPathComponent("widget-card-\(name)-\(finish.name)-\(locale).png"))
                    }
                }
            }
        }
    }

    /// The widget on a plain ground with the card at its left, 2 pt apart, the card's top level with the cell's, 2x.
    private func beside(_ card: DockCardView, _ widget: NSView, cell: CGRect) throws -> CGImage {
        card.layoutSubtreeIfNeeded()
        let size = card.bounds.size
        let rep = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = size
        card.cacheDisplay(in: card.bounds, to: rep)
        let plate = try XCTUnwrap(rep.cgImage), face = try draw(widget, scale: 2)
        let ground = CGSize(width: size.width + 2 + widget.bounds.width,
                            height: max(widget.bounds.height, cell.minY + size.height))
        let context = try bitmap(ground, scale: 2)
        context.scaleBy(x: 2, y: 2)
        context.setFillColor(CGColor(gray: 0.52, alpha: 1)); context.fill(CGRect(origin: .zero, size: ground))
        context.draw(plate, in: CGRect(x: 0, y: ground.height - cell.minY - size.height, width: size.width, height: size.height))
        context.draw(face, in: CGRect(x: size.width + 2, y: ground.height - widget.bounds.height,
                                      width: widget.bounds.width, height: widget.bounds.height))
        return try XCTUnwrap(context.makeImage())
    }

    /// What the widget says of one subscription.
    private func help(_ id: String, _ dock: StaticDockPreviewHost) -> String {
        (dock.dockView.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            .first { $0.accessibilityIdentifier() == "dock.subscription." + id }?.accessibilityHelp() ?? ""
    }

    private func output() throws -> URL {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    /// One subscription on the right edge, through the app's normal entry.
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
    /// readings. `returnTimeFor` names the used-up account whose return time the engine gives.
    private func withRows(_ rows: WireRowsSnapshot, count: Int, wall: Date, appearance: SettingsTheme,
                          size: SettingsSize = .medium, language: SettingsLanguage = .english, autoHide: Bool = false,
                          clock: StripClock? = nil, returnTimeFor: String? = nil, desk: Desk,
                          _ body: @MainActor (StaticDockPreviewHost) async throws -> Void) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-widget-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = size; p.language = language; p.autoHide = autoHide
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { desk.environment }, deadlineNow: { wall },
            makeClient: { _, store in
                let engine = WP15Engine(store: store, rows: rows)
                guard let returnTimeFor else { return engine }
                return ReturnTimeEngine(engine: engine, store: store, ref: returnTimeFor)
            }, activateSettings: {})
        #if DEBUG
        if let clock {
            EngineRowsEntry.installDockVisibilityTimingForChecks(on: app, clock: { clock.now }, scheduler: clock)
        }
        #endif
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let dock = app.composition.dock
        for _ in 0..<1000 where dock.dockView.presentedReadingsForChecks.count != count {
            try await Task.sleep(for: .milliseconds(10))
        }
        let shown = dock.dockView.presentedReadingsForChecks.count
        var failure: Error?
        if shown != count {
            XCTFail("The widget drew \(shown) of \(count) subscriptions")
        } else {
            do { try await body(dock) } catch { failure = error }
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
    private func syntheticRows(_ tiles: [Tile], base: Date, usedUpHours: Double = 26.5) throws -> WireRowsSnapshot {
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
            case .normal: account["windows"] = [read("session", 71, 3.5), read("weekly", 58, 100)]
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

    private func draw(_ view: NSView, scale: CGFloat) throws -> CGImage {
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

/// The WP-15 engine, which here also answers `surfaces/query` with the widget form of one used-up account whose quota
/// returns in 140 hours: 5.9 days, as the engine rounds it up, and 5.8 from a previewed instant one hour on. Everything
/// else is the WP-15 engine's.
private actor ReturnTimeEngine: EngineClient {
    let engine: WP15Engine, store: EngineStore, ref: String
    private var surfaceQueries = 0
    init(engine: WP15Engine, store: EngineStore, ref: String) {
        self.engine = engine; self.store = store; self.ref = ref
    }
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { engine.isCurrent(context) }
    func surfaces(_ query: WireSurfacesQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        let context = engine.context
        let empty = try RowsText(en: "", zh: ""), back = try RowsText(en: "back", zh: "恢复")
        let days = try RowsText(en: "d", zh: "天")
        // A preview's query names its instant. Read and written as JSON, so this file also builds without the field.
        let at = (try JSONSerialization.jsonObject(with: JSONEncoder().encode(query)) as? [String: Any])?["at"] as? String
        let value = at == nil ? "5.9" : "5.8"
        let row = try WireSurfaceRow(kind: .subscription, memberId: ref, rowId: ref, markDimmed: true,
            name: empty, plan: empty, label: back, labelLong: back, value: RowsText(en: value, zh: value),
            unit: days, detail: empty, mark: .none, emphasis: .value,
            bar: WireSurfaceBar(lit: 0), peak: false, spoken: back)
        let widget = try WireSurface(state: .ready, title: empty, range: empty, sentence: empty, note: empty,
                                     rows: [row], restRows: [], days: [])
        surfaceQueries += 1
        let id = WireRequestID.string("capture-surfaces-\(surfaceQueries)")
        var data = try WireSurfaces(glance: widget, widget: widget)
        if let at, var object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(data)) as? [String: Any] {
            object["at"] = at
            data = try WireDecoder.decode(WireSurfaces.self, from: JSONSerialization.data(withJSONObject: object))
        }
        let reply = try EngineReply(envelope: .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 1, data: data), delivery: context)
        await store.consume(.response(requestID: id, .surfaces(reply)))
        return .init(requestID: id)
    }
    func start() async throws -> EngineDeliveryContext { try await engine.start() }
    func retry() async throws -> EngineDeliveryContext { try await engine.retry() }
    func stop() async { await engine.stop() }
    func subscribeRows(timeout: Duration?) async throws -> EngineRequestCompletion { try await engine.subscribeRows(timeout: timeout) }
    func consent(timeout: Duration?) async throws -> EngineRequestCompletion { try await engine.consent(timeout: timeout) }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
        try await engine.grant(request, userAction: userAction, timeout: timeout)
    }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        try await engine.refresh(request, timeout: timeout)
    }
    func history(_ request: WireHistoryQueryParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        try await engine.history(request, timeout: timeout)
    }
    func cockpit(timeout: Duration?) async throws -> EngineRequestCompletion { try await engine.cockpit(timeout: timeout) }
    func publication(timeout: Duration?) async throws -> EngineRequestCompletion { try await engine.publication(timeout: timeout) }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) async throws -> EngineRequestCompletion {
        try await engine.pluginInstall(request, timeout: timeout)
    }
    func diagnostics(timeout: Duration?) async throws -> EngineRequestCompletion { try await engine.diagnostics(timeout: timeout) }
}
