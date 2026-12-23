// SPDX-License-Identifier: MIT
// Temporary copy: proves on a Mac that the harness compiles against main. Removed by the next commit.
// The TE widget as the hosted app draws it, headless: its top lamp off, unread and with the Deck open (#2776), and at rest
// on an edge and away from every edge (#2794). The engine's rows are synthetic. Staged by the Design-captures registry
// into the integration target. It compiles against main; the one call that only #2776 has is behind a flag of that scenario.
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
    private static let finishes: [(name: String, appearance: SettingsTheme)] = [("silver", .day), ("black", .night)]

    /// The lamp's three states, at 1x and 3x. A picture is written only when the lamp's pixels show the state it is named for.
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

    private func output() throws -> URL {
        let out = URL(fileURLWithPath: ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"] ?? (NSTemporaryDirectory() + "design-proof-" + UUID().uuidString),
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

    private func capture(_ dock: StaticDockPreviewHost, _ desk: Desk, _ state: String, _ finish: String, to out: URL) throws {
        let frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame), image = try draw(dock.dockView, scale: 2)
        XCTAssertEqual(dock.dockView.bounds.size.width, frame.width, accuracy: 1, "The view and its place differ in size")
        XCTAssertEqual(dock.dockView.bounds.size.height, frame.height, accuracy: 1, "The view and its place differ in size")
        try write(image, to: out.appendingPathComponent("widget-\(state)-\(finish)-2x.png"))
        // A plain desktop: the menu bar and Dock areas are darker than the part a window may use.
        let area = desk.display.frame
        let context = try bitmap(area.size, scale: 1)
        context.setFillColor(CGColor(gray: 0.36, alpha: 1)); context.fill(area)
        context.setFillColor(CGColor(gray: 0.52, alpha: 1)); context.fill(desk.display.usableFrame)
        context.draw(image, in: frame)
        try write(try XCTUnwrap(context.makeImage()), to: out.appendingPathComponent("widget-\(state)-\(finish)-display.png"))
    }

    private func bitmap(_ size: CGSize, scale: CGFloat) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    private func draw(_ view: DockInstrumentView, scale: CGFloat) throws -> CGImage {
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
