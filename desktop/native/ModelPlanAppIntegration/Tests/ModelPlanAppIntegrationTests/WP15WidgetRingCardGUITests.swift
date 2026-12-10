// SPDX-License-Identifier: MIT
import AppKit
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor private final class WP15NoWindowSurface: SettingsWindowSurface {
    func prepare() async {}
    func show(paneID: String?) {}
    func hide() {}
}

/// WP-15 GUI leg: the real Dock view paints the ring states and the host presents the hovered card (V1-FINAL §1, §2;
/// DOCK-3.2-50, DOCK-3.8-50…53) and G3-136's empty ring (owner 11-18). Reference: Pulse (qunqin24/Pulse v1.12.4)
/// `UsageRingView` and its hover card. Images go to $RUNNER_TEMP/dock-instrument-checks/dock-visual/wp15 for the
/// owner's confirm page.
@MainActor final class WP15WidgetRingCardGUITests: XCTestCase {
    private let base = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))

    private func launch(_ members: [WP15Rows.Member], language: SettingsLanguage = .chinese, skin: SettingsSkin = .graphite) async throws -> (EngineDockMenuApplication, DockInstrumentView) {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("wp15-gui-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in
            p.showDock = true; p.autoHide = false; p.dockEdge = .right; p.size = .medium; p.showPercentages = true; p.language = language; p.skin = skin
            for _ in 0..<16 { p.onboarding.next() }
        }
        let snapshot = try WP15Rows.snapshot(members, base: base)
        let wall = base
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            deadlineNow: { wall },
            makeClient: { _, target in WP15Engine(store: target, rows: snapshot) }, makeSettingsSurface: { _ in WP15NoWindowSurface() },
            isolatedResetNotificationLedger: profile.appendingPathComponent("reset-notifications.json"), activateSettings: {})
        app.makeFirstRunSurface = { _ in WP15NoWindowSurface() }
        app.makeFirstRunSurfaceWithConsent = { _, _ in WP15NoWindowSurface() }
        addTeardownBlock { @MainActor in await app.stopLifecycle(); app.composition.dock.close() }
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        let view = app.composition.dock.dockView
        for _ in 0..<1000 {
            if !app.lifecyclePaused, view.presentedReadingsForChecks.count == members.count, (skin != .graphite || view.presentedImageForChecks != nil) { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        return (app, view)
    }
    private func write(_ image: CGImage, _ name: String) throws {
        let root = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.temporaryDirectory
        let out = root.appendingPathComponent("dock-instrument-checks/dock-visual/wp15", isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let destination = out.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let writer = CGImageDestinationCreateWithURL(destination as CFURL, "public.png" as CFString, 1, nil) {
            CGImageDestinationAddImage(writer, image, nil); CGImageDestinationFinalize(writer)
        }
    }
    private func write(card view: DockCardView, _ name: String) throws {
        view.appearance = NSAppearance(named: .darkAqua)
        guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        if let image = rep.cgImage { try write(image, name) }
    }

    func testD678CaptureRocketAndTESizesAt1x() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let ids = ["codex", "claude", "zai", "kimi", "gemini"]
        let readings = try ids.enumerated().map { index, id in
            let window = DockQuotaWindowInput(id: "week", period: .week, label: "Week",
                remainingPercent: Double(82 - 16 * index), resetsAt: now.addingTimeInterval(5 * 86_400), durationSeconds: 604_800)
            var input = DockInstrumentInput(id: id, name: id.capitalized, windows: [window])
            input.dataState = .fresh
            return try DockInstrumentProjection.evaluate(input, now: now)
        }
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.presentationBackingScale = 1
        view.appearanceDisplaySize = CGSize(width: 1440, height: 1000)
        let face = T2ProductionAppearance()
        for (size, side) in [(SettingsSize.small, 48), (.medium, 56), (.large, 64)] {
            var prefs = SettingsPreferences()
            prefs.dockEdge = .right
            prefs.size = size
            _ = try face.apply(view, readings, prefs)
            try write(try XCTUnwrap(view.presentedImageForChecks), "te-widget-before-rocket-\(side)-1x.png")
            for dark in [false, true] {
                let layout = TEWidgetLayout(side: CGFloat(side), count: readings.count)
                try view.applyTEWidget(readings, layout: layout, dark: dark, locale: "en", marks: [:],
                    topMark: CockpitEntryGlyph.image, peakIDs: ["zai"], failedIDs: [], consentIDs: [], now: now, deckOpen: true)
                XCTAssertEqual(view.interactionTargets(edge: .right).map(\.id), ids)
                let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width),
                    height: Int(view.bounds.height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                context.translateBy(x: 0, y: view.bounds.height)
                context.scaleBy(x: 1, y: -1)
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
                view.draw(view.bounds)
                NSGraphicsContext.restoreGraphicsState()
                let finish = dark ? "black" : "silver"
                try write(try XCTUnwrap(context.makeImage()), "te-widget-after-\(finish)-\(side)-1x.png")
            }
            view.retireOfficialPresentation()
            XCTAssertTrue(view.interactionTargets(edge: .right).isEmpty)
        }
    }


    /// D703 evidence-only harness. The PR renderer, pointer dispatcher and card controller are unchanged.
    func testD703CaptureNativeWidgetDesignEvidence() async throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let idItems: [(String, String, Double, Double)] = [
            ("codex", "Codex", 0, 0), ("zai", "ZCode", 56, 53), ("antigravity", "Antigravity", 0, 0),
            ("claude", "Claude", 71, 62), ("kimi", "Kimi", 66, 0), ("gemini", "Gemini", 81, 90),
            ("copilot", "Copilot", 75, 0), ("qwen", "Qwen", 64, 0), ("minimax", "MiniMax", 45, 0)
        ]
        let resource = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../desktop/third-party/dock-resources/Resources/Marks").standardizedFileURL
        let markNames = ["codex": "openai.svg", "zai": "zai-white.svg", "antigravity": "antigravity.png",
                         "claude": "claude.svg", "kimi": "kimi.svg", "gemini": "gemini.svg"]
        let marks = markNames.compactMapValues { NSImage(contentsOf: resource.appendingPathComponent($0)) }
        let panel = DockInstrumentView(frame: .zero)
        defer { panel.dispose() }
        panel.presentationBackingScale = 1
        panel.appearanceDisplaySize = CGSize(width: 1440, height: 1000)

        for (finish, dark, skin) in [("silver", false, SettingsSkin.teSilver), ("black", true, .teBlack)] {
            for side in [48, 56, 64] {
                for state in ["normal", "peaks", "stale", "cant-read", "consent", "many", "overflow"] {
                    let readings = try idItems.prefix(state == "overflow" ? 9 : state == "many" ? 6 : 4).map { id, name, week, session in
                        let weekRemaining = state == "normal" && id == "codex" ? 34 :
                            state == "normal" && id == "zai" ? 78 :
                            state == "normal" && id == "antigravity" ? 88 : week
                        var windows = [DockQuotaWindowInput(id: "week", period: .week, label: "周",
                            remainingPercent: weekRemaining, resetsAt: now.addingTimeInterval(5 * 86_400), durationSeconds: 604_800)]
                        if session > 0 {
                            windows.append(.init(id: "session", period: .fiveHour, label: "5时",
                                remainingPercent: session, resetsAt: now.addingTimeInterval(2 * 3600), durationSeconds: 18_000))
                        }
                        var input = DockInstrumentInput(id: id, name: name, windows: windows)
                        input.dataState = .fresh
                        var reading = try DockInstrumentProjection.evaluate(input, now: now)
                        reading.readoutDimmed = (state == "stale" && ["zai", "claude"].contains(id)) || (state == "cant-read" && id == "claude")
                        return reading
                    }
                    try panel.applyTEWidget(readings, layout: .init(side: CGFloat(side), count: readings.count),
                        dark: dark, locale: "zh", marks: marks, topMark: CockpitEntryGlyph.image,
                        peakIDs: state == "peaks" ? ["zai"] : [], failedIDs: state == "cant-read" ? ["claude"] : [],
                        consentIDs: state == "consent" ? ["codex", "claude"] : [], now: now, deckOpen: false)
                    try write(try d703Widget(panel), "d703/\(finish)-\(side)-\(state).png")
                }
            }

            let members: [WP15Rows.Member] = [.tight, .keptRecent, .keptOld, .unread]
            let (app, view) = try await launch(members, skin: skin)
            let host = app.composition.dock
            host.cockpitEntryEnabled = true
            for (member, name) in [(WP15Rows.Member.tight, "fresh"), (.keptRecent, "stale"), (.unread, "cant-read")] {
                try presentSyntheticHostCard(host, id: member.ref)
                let card = try d703Card(host.card)
                try write(card, "d703/\(finish)-hover-\(name).png")
                let anchor = try XCTUnwrap(view.interactionAnchor(member.ref))
                try write(try d703Composite(widget: d703Widget(view), card: card, at: anchor.minY),
                    "d703/\(finish)-hover-\(name)-paired.png")
            }

            let scope = WP15Rows.Member.tight.ref
            let anchor = try XCTUnwrap(view.interactionAnchor(scope))
            let content = try XCTUnwrap(host.cardContent(for: scope, at: base))
            var hovered: String?
            let start = ProcessInfo.processInfo.systemUptime
            let clock = { ProcessInfo.processInfo.systemUptime - start }
            let controller = DockInteractionController(clock: clock, scheduler: DockCommonModeScheduler(clock: clock)) {
                var result = DockInteractionEnvironment(catalogue: [scope], preferences: .init(),
                    targets: view.interactionTargets(edge: .right), hoveredID: hovered,
                    insideShared: hovered != nil, parentExpanded: true, active: true, contents: [scope: content])
                result.hoverDelay = 0.3
                return result
            }
            controller.onActivate = { [weak host] id in _ = host?.activateTETile(id) }
            host.installInteraction(controller)
            controller.start()
            defer { host.subscriptionCockpitRequested = nil; controller.stop() }
            var delivered: [String] = []
            host.subscriptionCockpitRequested = { id in
                delivered.append(id)
                host.ignitionCockpitState = .dockedOpen
            }
            let topKey = view.superview?.subviews.compactMap { $0 as? NSButton }
                .first { $0.accessibilityIdentifier() == "dock.ignition" }
            for frame in 0..<76 {
                if frame == 10 { hovered = scope }
                if frame == 32 { hovered = nil }
                if frame == 44 { _ = view.performPointerPress(atLocal: CGPoint(x: anchor.midX, y: anchor.midY)) }
                if frame == 52 { host.ignitionCockpitState = .closed }
                if frame == 61 { topKey?.performClick(nil) }
                controller.refresh()
                let card = host.card.isHidden ? nil : try? d703Card(host.card)
                try write(try d703Composite(widget: d703Widget(view), card: card, at: anchor.minY),
                    "d703/frames-\(finish)/\(String(format: "%04d", frame)).png")
                try await Task.sleep(for: .milliseconds(33))
            }
            let env = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0) } ?? FileManager.default.temporaryDirectory
            try Data((delivered.joined(separator: "\n") + "\n").utf8)
                .write(to: env.appendingPathComponent("dock-instrument-checks/dock-visual/wp15/d703/\(finish)-tile-scope.txt"))
            XCTAssertEqual(delivered, [scope, "all"], "Capture both production Deck routes")
        }
    }

    private func d703Widget(_ view: DockInstrumentView) throws -> CGImage {
        let context = try d703Context(width: Int(view.bounds.width), height: Int(view.bounds.height))
        context.translateBy(x: 0, y: view.bounds.height)
        context.scaleBy(x: 1, y: -1)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        NSGraphicsContext.restoreGraphicsState()
        return try XCTUnwrap(context.makeImage())
    }

    private func d703Card(_ view: DockCardView) throws -> CGImage {
        let bounds = view.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(ceil(bounds.width)),
            pixelsHigh: Int(ceil(bounds.height)), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        view.cacheDisplay(in: bounds, to: bitmap)
        return try XCTUnwrap(bitmap.cgImage)
    }

    private func d703Context(width: Int, height: Int) throws -> CGContext {
        try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    private func d703Composite(widget: CGImage, card: CGImage?, at rowTop: CGFloat) throws -> CGImage {
        let width = 320, height = 480
        let context = try d703Context(width: width, height: height)
        let x = width - widget.width - 6, top = 6
        context.setFillColor(CGColor(gray: 0.19, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.draw(widget, in: CGRect(x: x, y: height - top - widget.height, width: widget.width, height: widget.height))
        if let card {
            context.draw(card, in: CGRect(x: x - card.width - 2, y: height - top - Int(rowTop) - card.height,
                                            width: card.width, height: card.height))
        }
        return try XCTUnwrap(context.makeImage())
    }

    /// DOCK-3.2-50 / -51 on the painted Dock: a kept reading keeps its number (dim after an hour), an unreadable one keeps
    /// its ring with "--", a reset window is "--", and the tight one is red.
    func testPaintedRingsForTightKeptResetAndUnreadable() async throws {
        let members: [WP15Rows.Member] = [.tight, .keptRecent, .keptOld, .keptReset, .unread]
        let (_, view) = try await launch(members)
        let readings = view.presentedReadingsForChecks
        XCTAssertEqual(readings[WP15Rows.Member.tight.ref]?.status, .critical)
        XCTAssertEqual(readings[WP15Rows.Member.keptRecent.ref]?.readout, "63%")
        XCTAssertEqual(readings[WP15Rows.Member.keptRecent.ref]?.readoutDimmed, false)
        XCTAssertEqual(readings[WP15Rows.Member.keptOld.ref]?.readout, "63%")
        XCTAssertEqual(readings[WP15Rows.Member.keptOld.ref]?.readoutDimmed, true)
        XCTAssertEqual(readings[WP15Rows.Member.keptReset.ref]?.readout, "--")
        XCTAssertEqual(readings[WP15Rows.Member.unread.ref]?.readout, "--", "an unreadable subscription keeps its ring")
        XCTAssertEqual(readings[WP15Rows.Member.unread.ref]?.status, .unknown)
        try write(try XCTUnwrap(view.presentedImageForChecks), "after-widget-ring-states-M.png")
    }

    /// DOCK-3.8-50…53: hovering a ring presents the v1 final card; the unreadable card carries "重新读取".
    func testHoverPresentsTheV1FinalCardForTightKeptAndUnreadable() async throws {
        let (app, _) = try await launch([.tight, .keptOld, .unread])
        let host = app.composition.dock
        var style = StaticDockPreviewHost.prototypeCardStyle; style.showsActions = false
        for (member, file) in [(WP15Rows.Member.tight, "after-card-tight-zh.png"), (.keptOld, "after-card-kept-3h-zh.png"), (.unread, "after-card-unread-zh.png")] {
            try presentSyntheticHostCard(host, id: member.ref)
            let content = try XCTUnwrap(host.cardContent(for: member.ref, at: base))
            let view = DockCardView(frame: .zero)
            try view.apply(content, style: style)
            let texts = view.subviews.flatMap { [$0] + $0.subviews }.compactMap { ($0 as? NSTextField)?.stringValue }
            switch member {
            case .tight:
                XCTAssertTrue(texts.contains("2 分钟前更新")); XCTAssertTrue(texts.contains("预计 40m 后用完"))
                XCTAssertFalse(texts.contains { $0.contains("Tight 5小时 9%") }, "D514: no bottom alert sentence is painted")
            case .keptOld:
                XCTAssertTrue(texts.contains("3 小时前更新")); XCTAssertTrue(texts.contains("63%"))
            default:
                // Master spec §3.4 (D474): one reading ladder, the rung then the one step (as WP15WidgetCardStateTests).
                XCTAssertTrue(texts.contains("读不到 · 需要登录"), "\(texts)"); XCTAssertTrue(texts.contains("打开 Unread"), "\(texts)")
                let buttons = view.subviews.compactMap { $0 as? NSButton }.map(\.title)
                XCTAssertEqual(buttons, ["重新读取"])
            }
            XCTAssertFalse(texts.contains { $0.contains("-- · -- t/s") })
            try write(card: view, file)
            view.dispose()
        }
    }

    /// G3-136 (owner 11-18): with nothing to read the widget stays on screen as an empty ring on the regular nozzle
    /// backdrop with the menu-bar rocket in its centre; no "?" anywhere; the reason is one line.
    func testEmptyWidgetIsAnEmptyRingWithTheRocketMarkAndNoQuestionMark() async throws {
        let (app, view) = try await launch([], language: .english)
        let host = app.composition.dock
        var skin: DockInstrumentSkin?
        for _ in 0..<500 {
            skin = view.presentedSkinForChecks
            if skin?.stations.contains(where: { $0.emptyRing == true }) == true, view.presentedImageForChecks != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let painted = try XCTUnwrap(skin)
        let empty = try XCTUnwrap(painted.stations.first { $0.emptyRing == true }, "the widget is never hidden for this")
        XCTAssertFalse(painted.stations.contains { $0.placeholderLabel == "?" }, "no question mark")
        XCTAssertFalse(empty.layers.isEmpty, "the regular nozzle backdrop")
        XCTAssertNotNil(view.emptyStationRectForChecks)
        XCTAssertNotNil(T2ProductionAppearance.emptyMark, "the status item's rocket template is the mark")
        let image = try XCTUnwrap(view.presentedImageForChecks)
        // The rocket is painted in the glyph box: some pixels there are the light mark ink, unlike a bare face.
        let pixels = CGFloat(image.width) / painted.bounds.width
        let c = try XCTUnwrap(CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue))
        c.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let bytes = try XCTUnwrap(c.data).assumingMemoryBound(to: UInt8.self)
        var light = 0
        let box = empty.glyphRect
        for dy in stride(from: box.minY, to: box.maxY, by: 0.5) {
            for dx in stride(from: box.minX, to: box.maxX, by: 0.5) {
                let x = Int(((dx - painted.bounds.minX) * pixels).rounded(.down)), y = Int(((dy - painted.bounds.minY) * pixels).rounded(.down))
                guard x >= 0, y >= 0, x < image.width, y < image.height else { continue }
                let i = (y * image.width + x) * 4
                if Int(bytes[i]) > 110 && Int(bytes[i + 1]) > 110 && Int(bytes[i + 2]) > 110 { light += 1 }
            }
        }
        XCTAssertGreaterThan(light, 4, "the rocket mark is painted in the centre")
        let card = try XCTUnwrap(host.emptyCardContent())
        XCTAssertEqual(card.rows.map(\.value), ["No subscriptions yet"])
        XCTAssertFalse(card.rows.contains { $0.value.contains("?") })
        try write(image, "after-widget-empty-M.png")
        // Hover (the view's own mouseMoved/mouseExited path): the pointer on the empty ring shows the reason card; leaving hides it.
        let rect = try XCTUnwrap(view.emptyStationRectForChecks)
        XCTAssertFalse(host.emptyCardShownForChecks)
        view.hoverEmptyStationForChecks(atLocal: CGPoint(x: rect.midX, y: rect.midY))
        XCTAssertTrue(host.emptyCardShownForChecks, "hovering the empty widget explains why there is no data")
        let shown = host.card.subviews.flatMap { [$0] + $0.subviews }.compactMap { ($0 as? NSTextField)?.stringValue }
        XCTAssertTrue(shown.contains("No subscriptions yet"), "the hovered card shows the cause line: \(shown)")
        XCTAssertFalse(shown.contains { $0.contains("?") })
        try write(card: host.card, "after-card-empty-en.png")
        view.hoverEmptyStationForChecks(atLocal: nil)
        XCTAssertFalse(host.emptyCardShownForChecks, "leaving the empty widget hides the reason card")
        // Click: the real pointer dispatcher shows the same reason card while Settings opens.
        var opened = 0; host.showSettings = { opened += 1 }
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertTrue(view.performPointerPress(atLocal: CGPoint(x: rect.midX, y: rect.midY)))
        XCTAssertEqual(opened, 1)
        XCTAssertTrue(host.emptyCardShownForChecks, "clicking the empty widget also explains why there is no data")
    }
}
