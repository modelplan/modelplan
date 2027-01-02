// SPDX-License-Identifier: MIT
// The pictures of Find during a pause (#4671): a locked screen takes the Quota Bar off screen, and the "Find Quota Bar"
// line of the menu bar icon's menu brings it back. The display while Find dims it, the display after the dimming, and the
// bar close up with the card that says why it shows no reading. The app runs through its normal entry without windows, so
// the bar's view, its card and the spotlight's view are drawn at their places on a plain desktop. Staged by the
// Design-captures registry into the integration target.
import AppKit
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanShell
import ModelPlanTEShell
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor final class DesignCapture4671: XCTestCase {
    private struct Shown {
        let name: String, language: SettingsLanguage
    }
    private static let finishes: [(name: String, appearance: SettingsTheme)] = [("silver", .day), ("black", .night)]
    private static let locales = [
        Shown(name: "en", language: .english), Shown(name: "zh", language: .chinese),
    ]
    private static let display = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
                                                 visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)

    func testHostedDesignCapture4671FindPausedBar() async throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        for finish in Self.finishes {
            for locale in Self.locales {
                try await withPausedBar(finish.appearance, locale) { app in
                    try await self.take(app, locale, suffix: "\(finish.name)-\(locale.name).png", to: out)
                }
            }
        }
    }

    /// The app with one subscription's bar on the right edge, drawn with its reading, then taken off screen by a locked
    /// screen.
    private func withPausedBar(_ appearance: SettingsTheme, _ locale: Shown,
                               _ body: @MainActor (EngineDockMenuApplication) async throws -> Void) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-4671-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = locale.language
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let wall = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
        let (rows, tiles) = try WidgetTableRow.live(WidgetTableRow.scene("widget-one"), at: wall)
        let area = Self.display
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [area], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            deadlineNow: { wall }, makeClient: { _, store in WP15Engine(store: store, rows: rows, finished: tiles) },
            activateSettings: {})
        app.composition.dock.teStatedRowsForChecks = nil
        await app.prepare()
        let locks = NotificationCenter(), dock = app.composition.dock
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: locks,
                           displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        var failure: Error?
        do {
            try await wait("the bar drew its reading") {
                !app.lifecyclePaused && dock.edgePresentation?.paintedFrame != nil && dock.dockView.teTilesForChecks.first?.number != nil
            }
            locks.post(name: SystemEvents.screenLockedNotification, object: nil)
            try await wait("the pause took the bar off screen") {
                app.lifecyclePaused && !dock.presentationPermittedForChecks && !dock.presentationSuspendedForChecks
            }
            try await body(app)
        } catch { failure = error }
        await app.stopLifecycle()
        dock.close()
        if let failure { throw failure }
    }

    private func take(_ app: EngineDockMenuApplication, _ locale: Shown, suffix: String, to out: URL) async throws {
        let dock = app.composition.dock, view = dock.dockView
        // The dimming is ended by an input below, never by its timer while a picture is drawn.
        app.spotlight.timing.hold = 60
        try await wait("the Find line") { self.findLine(app)?.isEnabled == true }
        let menu = try XCTUnwrap(app.liveStatusMenu), item = try XCTUnwrap(findLine(app))
        XCTAssertEqual(item.title, EngineRowsText.findQuotaWidget.value(locale.language))
        menu.performActionForItem(at: menu.index(of: item))
        try await wait("the dimming") { app.spotlight.phase == .shown }
        XCTAssertTrue(dock.presentationSuspendedForChecks, "the bar is back, still held by the pause")
        try assertPausedFace(view, locale.language)

        var frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
        let dimmed = try desktop(try draw(view), at: frame)
        dimmed.draw(try overlay(try XCTUnwrap(app.spotlight.lastTarget)), in: Self.display.frame)
        try write(try XCTUnwrap(dimmed.makeImage()), to: out.appendingPathComponent("find-paused-dimmed-\(suffix)"))

        // Any click or key ends the dimming.
        try XCTUnwrap(app.spotlight.inputForChecks as? DetachedQuotaWidgetSpotlightInput).send()
        try await wait("the end of the dimming") { app.spotlight.phase == .idle }
        XCTAssertTrue(dock.presentationSuspendedForChecks, "the bar stays on screen")
        XCTAssertEqual(dock.edgePresentation?.state, .expanded)
        try assertPausedFace(view, locale.language)
        frame = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
        let after = try desktop(try draw(view), at: frame)
        try write(try XCTUnwrap(after.makeImage()), to: out.appendingPathComponent("find-paused-after-\(suffix)"))

        let station = try XCTUnwrap(view.emptyStationRectForChecks)
        view.hoverEmptyStationForChecks(atLocal: CGPoint(x: station.midX, y: station.midY))
        XCTAssertTrue(dock.emptyCardShownForChecks, "the card that says why there is no reading")
        XCTAssertEqual(try XCTUnwrap(try dock.emptyCardContent()).rows.map(\.value), [EngineRowsText.paused.value(locale.language)])
        try write(try closeUp(view, card: dock.card, at: frame), to: out.appendingPathComponent("find-paused-bar-\(suffix)"))
    }

    private func findLine(_ app: EngineDockMenuApplication) -> NSMenuItem? {
        app.liveStatusMenu?.items.first { $0.accessibilityIdentifier() == "status.findQuotaWidget" }
    }

    /// The bar states the pause and nothing else: its one tile has no number and no word, VoiceOver says the pause,
    /// and nothing it paints has a digit or the word of a first read.
    private func assertPausedFace(_ view: DockInstrumentView, _ language: SettingsLanguage) throws {
        XCTAssertEqual(view.teTilesForChecks.map(\.tile), [.empty])
        XCTAssertNil(view.teTilesForChecks.first?.number)
        XCTAssertEqual(view.teTilesForChecks.map(\.word), [""])
        XCTAssertEqual(view.teTilesForChecks.map(\.spoken), [EngineRowsText.paused.value(language)])
        let image = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        let painted = view.teStringsPaintedForChecks { view.cacheDisplay(in: view.bounds, to: image) }
        XCTAssertEqual(painted.filter { $0.rangeOfCharacter(from: .decimalDigits) != nil }, [])
        XCTAssertEqual(painted.filter { $0.contains("Reading") || $0.contains("读取中") }, [])
    }

    /// The spotlight's own view with the geometry the app gave its surface, drawn alone so it can lie on the desktop.
    private func overlay(_ target: QuotaWidgetSpotlightTarget) throws -> CGImage {
        let canvas = NSView(frame: CGRect(origin: .zero, size: target.display.size))
        canvas.wantsLayer = true
        let view = QuotaWidgetSpotlightView(frame: canvas.bounds)
        canvas.addSubview(view)
        let shift = CGPoint(x: -target.display.minX, y: -target.display.minY)
        view.setGeometry(frame: canvas.bounds,
                         hole: QuotaWidgetSpotlightStyle.hole(for: target).offsetBy(dx: shift.x, dy: shift.y),
                         silhouette: target.silhouette?.offsetBy(dx: shift.x, dy: shift.y))
        let pixels = try XCTUnwrap(canvas.bitmapImageRepForCachingDisplay(in: canvas.bounds))
        canvas.cacheDisplay(in: canvas.bounds, to: pixels)
        let corner = try XCTUnwrap(pixels.colorAt(x: 0, y: 0))
        XCTAssertEqual(corner.alphaComponent, QuotaWidgetSpotlightStyle.dimAlpha, accuracy: 0.02, "the display is dimmed")
        return try XCTUnwrap(pixels.cgImage)
    }

    /// The bar and its card where the host places them, at 2x.
    private func closeUp(_ view: DockInstrumentView, card: DockCardView, at frame: CGRect) throws -> CGImage {
        let local = try XCTUnwrap(view.emptyStationAnchor)
        let up = view.isFlipped ? view.bounds.height - local.maxY : local.minY
        // The TE card of a side edge sits 6 points above its cell.
        let anchor = CGRect(x: frame.minX + view.frame.minX + local.minX, y: frame.minY + view.frame.minY + up + 6,
                            width: local.width, height: local.height)
        let face = try DesignCapture3051.cardImage(card)
        let place = try XCTUnwrap(DockCardPlacement.frame(anchor: anchor, size: card.bounds.size, edge: .right,
                                                          usable: Self.display.visibleFrame, gap: 2, alignTop: true))
        let around = frame.union(place).insetBy(dx: -12, dy: -12)
        let context = try bitmap(around.size, scale: 2)
        context.scaleBy(x: 2, y: 2)
        context.setFillColor(CGColor(gray: 0.52, alpha: 1))
        context.fill(CGRect(origin: .zero, size: around.size))
        context.draw(try draw(view), in: frame.offsetBy(dx: -around.minX, dy: -around.minY))
        context.draw(face, in: place.offsetBy(dx: -around.minX, dy: -around.minY))
        return try XCTUnwrap(context.makeImage())
    }

    /// The plain desktop of the widget captures, with the bar's picture at its place: the menu bar and Dock areas are
    /// darker than the part a window may use.
    private func desktop(_ bar: CGImage, at frame: CGRect) throws -> CGContext {
        let area = Self.display.frame
        let context = try bitmap(area.size, scale: 1)
        context.setFillColor(CGColor(gray: 0.36, alpha: 1)); context.fill(area)
        context.setFillColor(CGColor(gray: 0.52, alpha: 1)); context.fill(Self.display.usableFrame)
        context.draw(bar, in: frame)
        return context
    }

    private func bitmap(_ size: CGSize, scale: CGFloat) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    private func draw(_ view: NSView) throws -> CGImage {
        let context = try bitmap(view.bounds.size, scale: 2)
        context.translateBy(x: 0, y: view.bounds.height * 2)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
        return try XCTUnwrap(context.makeImage())
    }

    private func write(_ image: CGImage, to file: URL) throws {
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(writer, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
    }

    private func wait(_ what: String, _ done: @MainActor () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(20)
        while !done() && ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(done(), "Timed out: \(what)")
    }
}
