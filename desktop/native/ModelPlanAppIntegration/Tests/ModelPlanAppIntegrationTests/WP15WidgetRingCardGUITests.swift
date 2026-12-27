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

    private func launch(_ members: [WP15Rows.Member], language: SettingsLanguage = .chinese,
                        size: SettingsSize = .medium, appearance: NSAppearance? = nil,
                        overage: Bool = false, at date: Date? = nil) async throws -> (EngineDockMenuApplication, DockInstrumentView) {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("wp15-gui-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await store.update { p in
            p.showDock = true; p.autoHide = false; p.dockEdge = .right; p.size = size; p.showPercentages = true; p.language = language
            for _ in 0..<16 { p.onboarding.next() }
        }
        let wall = date ?? base
        let snapshot = try WP15Rows.snapshot(members, base: wall, overage: overage)
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900), visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"), applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            deadlineNow: { wall },
            makeClient: { _, target in WP15Engine(store: target, rows: snapshot) }, makeSettingsSurface: { _ in WP15NoWindowSurface() },
            isolatedResetNotificationLedger: profile.appendingPathComponent("reset-notifications.json"), activateSettings: {})
        app.makeFirstRunSurface = { _ in WP15NoWindowSurface() }
        app.makeFirstRunSurfaceWithConsent = { _, _ in WP15NoWindowSurface() }
        addTeardownBlock { @MainActor in await app.stopLifecycle(); app.composition.dock.close() }
        app.composition.dock.dockView.appearance = appearance
        await app.prepare()
        app.startLifecycle(workspace: NotificationCenter(), local: NotificationCenter(), lockEvents: NotificationCenter(), displayIDs: { [1] }, onConsole: { true }, displaysAsleep: { _ in false })
        let view = app.composition.dock.dockView
        let visible = members.filter { $0 != .unread }.count
        for _ in 0..<1000 {
            if !app.lifecyclePaused, view.presentedReadingsForChecks.count == visible, view.interactionProjectionAvailable { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        return (app, view)
    }
    private func write(_ image: CGImage, _ name: String) throws {
        let root = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.temporaryDirectory
        let out = root.appendingPathComponent("dock-instrument-checks/dock-visual/wp15", isDirectory: true)
        let file = out.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(writer, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
    }
    private func write(card view: DockCardView, _ name: String) throws {
        view.appearance = NSAppearance(named: .darkAqua)
        guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        if let image = rep.cgImage { try write(image, name) }
    }

    private func widgetImage(_ view: DockInstrumentView) throws -> CGImage {
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width),
            height: Int(view.bounds.height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height)
        context.scaleBy(x: 1, y: -1)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        return try XCTUnwrap(context.makeImage())
    }

    func testD678TapePreviewChangesTilesAndRestoresLiveReadings() async throws {
        let (app, view) = try await launch([.tight, .keptOld])
        let host = app.composition.dock
        let live = view.presentedReadingsForChecks
        let tightID = WP15Rows.Member.tight.ref
        let sessionID = "quota:" + WP15Rows.session
        func sessionValue() throws -> String? {
            try host.cardContent(for: tightID, at: base)?.rows.first(where: { $0.id == sessionID })?.value
        }
        XCTAssertEqual(try sessionValue(), "9%")
        host.setTETapePreview(base.addingTimeInterval(3600))
        XCTAssertEqual(view.presentedReadingsForChecks[tightID]?.remainingPercent, 0)
        // A used-up window row says so in words (#2088); the reading above is still 0.
        XCTAssertEqual(try sessionValue(), "用完")
        let preview = base.addingTimeInterval(6 * 3600)
        host.setTETapePreview(preview)
        XCTAssertEqual(view.teTapeTimeForChecks, preview)
        XCTAssertEqual(view.presentedReadingsForChecks[WP15Rows.Member.tight.ref]?.remainingPercent, 42)
        XCTAssertEqual(view.presentedReadingsForChecks[WP15Rows.Member.keptOld.ref]?.remainingPercent,
                       live[WP15Rows.Member.keptOld.ref]?.remainingPercent)
        host.setTETapePreview(nil)
        XCTAssertNil(view.teTapeTimeForChecks)
        XCTAssertEqual(view.presentedReadingsForChecks, live)
        XCTAssertEqual(try sessionValue(), "9%")
    }

    func testD678HoverUsesTheTECardGridAndLocalTime() async throws {
        let (app, _) = try await launch([.tight])
        let host = app.composition.dock
        let id = WP15Rows.Member.tight.ref
        try presentSyntheticHostCard(host, id: id)
        let content = try XCTUnwrap(host.cardContent(for: id, at: base))
        XCTAssertEqual(host.card.bounds.width, 240)
        let fields = host.card.subviews.flatMap { [$0] + $0.subviews }.compactMap { $0 as? NSTextField }
        let title = try XCTUnwrap(fields.first { $0.stringValue == content.name })
        XCTAssertTrue(title.font?.familyName?.hasPrefix("DM Sans") == true)
        XCTAssertFalse(host.card.subviews.contains { $0 is NSImageView })
        let quotas = content.rows.filter { $0.kind == .quota || $0.kind == .extraQuota }
        XCTAssertFalse(quotas.isEmpty)
        XCTAssertTrue(quotas.contains { $0.detail.contains("时") })
        XCTAssertFalse(quotas.contains { $0.detail.contains("h00") })
        let windowViews = host.card.subviews
        let resetMarker = try XCTUnwrap(windowViews.first {
            $0.accessibilityIdentifier() == "dock.card.reset.quota:" + WP15Rows.session
        })
        XCTAssertEqual(resetMarker.frame.width, 2)
        XCTAssertEqual(resetMarker.frame.height, 13)
        XCTAssertEqual(resetMarker.frame.midX, 14 + 212 * 0.4, accuracy: 0.01)
        XCTAssertNil(dockCardText("row.quota:" + WP15Rows.session + ".value", in: host.card))
        XCTAssertEqual(dockCardText("legend.quota", in: host.card), "额度剩 9%")
        XCTAssertEqual(dockCardText("legend.time", in: host.card), "本周期时间剩 40%")
        XCTAssertTrue(windowViews.contains { $0.frame == CGRect(x: 82, y: 125, width: 62, height: 4) })
        XCTAssertEqual(host.card.bounds.height, 160)
        XCTAssertFalse(content.rows.contains { $0.value.contains("接下来") || $0.label.contains("接下来") })
    }

    func testD716CardFitsTheConclusionReserveAndAvailabilityLabels() async throws {
        for language in [SettingsLanguage.chinese, .english] {
            let (app, _) = try await launch([.tight], language: language)
            let host = app.composition.dock
            try presentSyntheticHostCard(host, id: WP15Rows.Member.tight.ref)
            let fields = host.card.subviews.flatMap { [$0] + $0.subviews }.compactMap { $0 as? NSTextField }
            for id in ["te.conclusion", "te.basis", "legend.quota", "legend.time", "row.reserve.value", "row.reserve.detail"] {
                let label = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text." + id }, id)
                let font = try XCTUnwrap(label.font)
                let textWidth = ceil((label.stringValue as NSString).size(withAttributes: [.font: font]).width)
                XCTAssertFalse(label.cell?.wraps ?? true, id)
                XCTAssertGreaterThanOrEqual(label.frame.width, textWidth + 4, id)
            }
        }
    }

    func testTECardBaselinesAndFallbackTextAtEverySizeAndFinish() async throws {
        for language in [SettingsLanguage.chinese, .english] {
            for appearance in [NSAppearance.Name.aqua, .darkAqua] {
                for (size, baseline) in [(SettingsSize.small, CGFloat(41)), (.medium, 48), (.large, 55)] {
                    let (app, _) = try await launch([.tight], language: language, size: size, appearance: NSAppearance(named: appearance))
                    let host = app.composition.dock
                    try presentSyntheticHostCard(host, id: WP15Rows.Member.tight.ref)
                    let card = host.card
                    let fields = card.subviews.flatMap { [$0] + $0.subviews }.compactMap { $0 as? NSTextField }
                    let positions = ["name": baseline / 2 + 2, "te.conclusion": baseline, "te.basis": baseline + 18,
                                     "legend.quota": baseline + 53, "legend.time": baseline + 53]
                    for (key, expected) in positions {
                        let label = try XCTUnwrap(fields.first { $0.accessibilityIdentifier() == "dock.card.text." + key })
                        XCTAssertEqual(label.frame.minY + label.firstBaselineOffsetFromTop, expected, accuracy: 0.01)
                    }
                    XCTAssertTrue(card.subviews.contains { $0.frame == CGRect(x: 14, y: baseline + 31, width: 212, height: 7) })
                    for field in fields where !field.stringValue.isEmpty {
                        let needed = field.attributedStringValue.boundingRect(with: CGSize(width: 10000, height: 10000),
                            options: [.usesLineFragmentOrigin, .usesFontLeading])
                        let visible = card.convert(field.bounds, from: field).intersection(card.bounds)
                        for scale: CGFloat in [1, 2] {
                            XCTAssertGreaterThanOrEqual(floor(visible.height * scale), ceil(needed.height * scale),
                                                        "\(field.stringValue) at \(scale)x")
                        }
                    }
                }
            }
        }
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
                try view.applyTEReadings(readings, layout: layout, dark: dark, topMark: CockpitEntryGlyph.image, now: now, deckOpen: true)
                XCTAssertEqual(view.interactionTargets(edge: .right).map(\.id), ids)
                let finish = dark ? "black" : "silver"
                try write(widgetImage(view), "te-widget-after-\(finish)-\(side)-1x.png")
            }
            view.retireOfficialPresentation()
            XCTAssertTrue(view.interactionTargets(edge: .right).isEmpty)
        }
    }

    /// #2088: a forecast that the quota will not last until the reset puts a "!" badge beside the number. The tile is
    /// never inverted and there is no band behind the number. The title is the decision test's and stays until a decision
    /// number supersedes D826.
    func testD826_WidgetForecastInvertsTileWithoutABadge() throws {
        var risky = DockQuotaWindowInput(id: "week", period: .week, label: "Week",
            remainingPercent: 12, resetsAt: base.addingTimeInterval(7200), durationSeconds: 604_800)
        risky.runOutAt = base.addingTimeInterval(3600)
        var riskyInput = DockInstrumentInput(id: "codex", name: "Codex", windows: [risky])
        riskyInput.dataState = .fresh
        let riskyReading = try DockInstrumentProjection.evaluate(riskyInput, now: base)
        XCTAssertEqual(riskyReading.widgetRunOutAt, risky.runOutAt)
        // Low quota alone is not a forecast: the control tile has no badge.
        let calm = DockQuotaWindowInput(id: "week", period: .week, label: "Week",
            remainingPercent: 12, resetsAt: base.addingTimeInterval(7200), durationSeconds: 604_800)
        var calmInput = DockInstrumentInput(id: "claude", name: "Claude", windows: [calm])
        calmInput.dataState = .fresh
        let calmReading = try DockInstrumentProjection.evaluate(calmInput, now: base)
        XCTAssertNil(calmReading.widgetRunOutAt)

        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.presentationBackingScale = 1
        for dark in [false, true] {
            for side in [48, 56, 64] {
                let layout = TEWidgetLayout(side: CGFloat(side), count: 2)
                try view.applyTEReadings([riskyReading, calmReading], layout: layout, dark: dark, now: base, showsPercentages: false)
                let bitmap = NSBitmapImageRep(cgImage: try widgetImage(view))
                func red(_ x: Int, _ y: Int) throws -> CGFloat {
                    try XCTUnwrap(bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).redComponent
                }
                let message = "\(side) \(dark ? "black" : "silver")"
                let tile = layout.tiles[0], control = layout.tiles[1]
                // The outer columns carry no mark, label, bar or lamp, so they show only the plate.
                for one in [tile, control] {
                    for column in [Int(one.minX) + 1, Int(one.minX) + 2, Int(one.maxX) - 2, Int(one.maxX) - 1] {
                        for y in (Int(one.minY) + 4)..<(Int(one.maxY) - 4) {
                            XCTAssertLessThan(try red(column, y), 0.2, "\(message): no band at row \(y - Int(one.minY))")
                        }
                    }
                }
                XCTAssertEqual(view.teTileWordsForChecks("codex")?.contains("!"), true, message)
                XCTAssertEqual(view.teTileWordsForChecks("claude")?.contains("!"), false, message)
                // Without its number the tile keeps the badge at the number's place: its plate, left of the sign.
                let place = TEWidgetTileLayout.of(side: CGFloat(side))
                let x = Int(place.readoutRect.minX) + 1, y = Int(place.readoutRect.midY)
                XCTAssertGreaterThan(try red(Int(tile.minX) + x, Int(tile.minY) + y), 0.8, "\(message): the badge")
                XCTAssertLessThan(try red(Int(control.minX) + x, Int(control.minY) + y), 0.2, "\(message): no forecast, no badge")
            }
        }
    }

    /// With the numbers shown, the digits stay light on the dark tile: the number is never inverted.
    func testWidgetForecastNumberIsNeverInverted() throws {
        var window = DockQuotaWindowInput(id: "week", period: .week, label: "Week",
            remainingPercent: 42, resetsAt: base.addingTimeInterval(7200), durationSeconds: 604_800)
        func reading(runsOut: Bool) throws -> DockInstrumentReading {
            window.runOutAt = runsOut ? base.addingTimeInterval(3600) : nil
            var input = DockInstrumentInput(id: "codex", name: "Codex", windows: [window])
            input.dataState = .fresh
            return try DockInstrumentProjection.evaluate(input, now: base)
        }
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.presentationBackingScale = 1
        for side in [48, 56, 64] {
            let layout = TEWidgetLayout(side: CGFloat(side), count: 1)
            let tile = layout.tiles[0]
            let row = TEWidgetTileLayout.of(side: CGFloat(side)).readoutRect
            /// The red channel of the digits' area, row by row.
            func digits(runsOut: Bool) throws -> [CGFloat] {
                try view.applyTEReadings([try reading(runsOut: runsOut)], layout: layout, dark: true, now: base)
                let bitmap = NSBitmapImageRep(cgImage: try widgetImage(view))
                var reds: [CGFloat] = []
                for y in Int(tile.minY + row.minY)..<Int(tile.minY + row.maxY) {
                    for x in Int(tile.minX) + 4..<Int(tile.minX) + 30 {
                        reds.append(try XCTUnwrap(bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)).redComponent)
                    }
                }
                return reds
            }
            let forecast = try digits(runsOut: true)
            let dark = forecast.filter { $0 < 0.2 }.count, light = forecast.filter { $0 > 0.8 }.count
            XCTAssertGreaterThan(light, 5, "\(side): light digits are drawn")
            // Bold digits fill much of their own area, so dark only has to lead; inverted digits or a band would not.
            XCTAssertGreaterThan(dark, light, "\(side): on a dark tile, with no band behind them")
            XCTAssertEqual(forecast, try digits(runsOut: false), "\(side): a forecast leaves the number as it was")
        }
    }

    func testD826_FailedWidgetIgnoresRetainedReading() throws {
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        let layout = TEWidgetLayout(side: 48, count: 1)
        func failedTile(remaining: Double) throws -> Data {
            let window = DockQuotaWindowInput(id: "week", period: .week, label: "Week",
                remainingPercent: remaining, resetsAt: base.addingTimeInterval(7200), durationSeconds: 604_800)
            var input = DockInstrumentInput(id: "codex", name: "Codex", windows: [window])
            input.dataState = .fresh
            let reading = try DockInstrumentProjection.evaluate(input, now: base)
            XCTAssertEqual(reading.remainingPercent, remaining)
            // The engine says that nothing can be read, while a reading of the store is still at hand.
            try view.applyTEReadings([reading], layout: layout, dark: true, now: base) { rows in
                rows[0]["tile"] = "unreadable"
                rows[0]["mark"] = "question"
                rows[0]["label"] = ["en": "No data", "zh": "读不到"]
                rows[0]["value"] = ["en": "—", "zh": "—"]
                rows[0]["unit"] = ["en": "", "zh": ""]
                rows[0]["bar"] = nil
                rows[0]["spoken"] = ["en": "Codex, can't read", "zh": "Codex，读不到"]
            }
            let nodes = (view.accessibilityChildren() ?? []).compactMap { $0 as? NSAccessibilityElement }
            let node = try XCTUnwrap(nodes.first { $0.accessibilityIdentifier() == "dock.subscription.codex" })
            XCTAssertNil(node.accessibilityValue())
            XCTAssertEqual(node.accessibilityLabel(), "Codex, can't read")
            return try XCTUnwrap(widgetImage(view).dataProvider?.data) as Data
        }
        XCTAssertEqual(try failedTile(remaining: 12), try failedTile(remaining: 80))
    }

    func testD710CaptureTEWidgetDesignEvidence() async throws {
        try checkActivityLampMotion()
        try await captureTEEvidence(language: .chinese, folder: "d710")
        try await captureTEEvidence(language: .english, folder: "d710-en")
    }

    private func checkActivityLampMotion() throws {
        let id = "codex"
        let end = base.addingTimeInterval(7_200)
        let window = DockQuotaWindowInput(id: "session", period: .fiveHour, label: "5h",
            remainingPercent: 60, resetsAt: end, durationSeconds: 18_000)
        var input = DockInstrumentInput(id: id, name: "Codex", windows: [window])
        input.dataState = .fresh
        input.working = .init(subscriptionID: id, bindingVerified: true, fresh: true,
                              observedOutput: true, expiresAt: end)
        let reading = try DockInstrumentProjection.evaluate(input, now: base)
        XCTAssertTrue(reading.isWorking)
        let view = DockInstrumentView(frame: .zero)
        defer { view.dispose() }
        view.presentationBackingScale = 1
        for reduceMotion in [false, true] {
            try view.applyTEReadings([reading], layout: .init(side: 56, count: 1), dark: true, now: base, reduceMotion: reduceMotion)
            let anchor = try XCTUnwrap(view.interactionAnchor(id))
            view.teActivityTimeForChecks = 0
            let peak = try lampBrightness(widgetImage(view), anchor: anchor)
            view.teActivityTimeForChecks = 1.4
            let floor = try lampBrightness(widgetImage(view), anchor: anchor)
            XCTAssertGreaterThan(peak, 0.8, "The working lamp is visible at its peak")
            checkLampPhases(peak: peak, floor: floor, reduceMotion: reduceMotion)
        }
    }

    private func lampBrightness(_ image: CGImage, anchor: CGRect) throws -> CGFloat {
        let color = try XCTUnwrap(NSBitmapImageRep(cgImage: image)
            .colorAt(x: Int(anchor.maxX - 6), y: Int(anchor.minY + 6))?.usingColorSpace(.sRGB))
        return color.redComponent
    }

    private func checkLampPhases(peak: CGFloat, floor: CGFloat, reduceMotion: Bool) {
        if reduceMotion {
            XCTAssertEqual(peak, floor, accuracy: 1.0 / 255, "Reduce Motion keeps the working lamp steady")
        } else {
            XCTAssertGreaterThan(peak, floor + 0.3, "The working lamp breathes from peak to floor over 1.4 seconds")
        }
    }

    private func captureTEEvidence(language: SettingsLanguage, folder: String) async throws {
        let ids = ["codex", "zai", "antigravity", "claude", "kimi", "gemini"]
        let names = ["Codex", "ZCode", "Antigravity", "Claude", "Kimi", "Gemini"]
        let vendors = ["openai", "zai", "antigravity", "claude", "kimi", "gemini"]
        let widget = DockInstrumentView(frame: .zero)
        defer { widget.dispose() }
        widget.presentationBackingScale = 1
        let tape = try XCTUnwrap(Calendar.current.date(bySettingHour: 15, minute: 0, second: 0, of: base))
        let tapeStart = tape.addingTimeInterval(-4.3 * 3600)
        let states = ["normal", "pending", "cant-read", "stale", "empty", "used-up", "overage", "peak-hatch", "many"]
        for (finish, dark) in [("silver", false), ("black", true)] {
            for (size, side) in [(SettingsSize.small, 48), (.medium, 56), (.large, 64)] {
                for state in states + (language == .chinese ? ["english"] : []) {
                    let english = language == .english || state == "english"
                    let count = state == "empty" ? 0 : state == "many" ? 6 : 4
                    let lifted = state == "peak-hatch"
                    let now = lifted ? tapeStart : base
                    let readings = try ids.prefix(count).enumerated().map { index, id in
                        let unavailable = index == 1 && ["pending", "cant-read"].contains(state)
                        let stale = index == 1 && state == "stale"
                        let overage = index == 1 && state == "overage"
                        let remaining = overage || (index == 1 && state == "used-up") ? 0 : index == 3 ? 85 : 85 - 13 * index
                        let primary: DockQuotaPeriod = index == 2 ? .fiveHour : .week
                        let primaryLabel = index == 2 ? (english ? "5h" : "5时") : (english ? "Weekly" : "周")
                        let interval = lifted && index == 0 ? 16 * 3_600.0 : lifted && index == 2 ? 2 * 86_400.0 : 5 * 86_400.0
                        let reset = (lifted ? tape : now).addingTimeInterval(overage ? 3_600 : interval)
                        var window = DockQuotaWindowInput(id: "primary", period: primary, label: primaryLabel,
                            remainingPercent: Double(remaining), resetsAt: reset,
                            durationSeconds: primary == .week ? 604_800 : 18_000)
                        let second = DockQuotaWindowInput(id: "secondary", period: primary == .week ? .fiveHour : .week,
                            label: primary == .week ? (english ? "5h" : "5时") : (english ? "Weekly" : "周"),
                            remainingPercent: 94, resetsAt: reset, durationSeconds: 18_000)
                        if stale { window.validity = .retained(observedAt: now.addingTimeInterval(-3_900), until: reset) }
                        if lifted {
                            let minutes = [120.0, 4.3 * 60 / (1 - 51.0 / 72), 180.0, 4.3 * 60 / (1 - 69.0 / 85)]
                            window.runOutAt = now.addingTimeInterval(minutes[index] * 60)
                        }
                        var input = DockInstrumentInput(id: id, name: names[index], windows: unavailable ? [] : [window, second])
                        input.vendorResourceKey = vendors[index]
                        input.dataState = unavailable ? (state == "pending" ? .loading : .unavailable) : stale ? .stale : .fresh
                        if overage { input.fullWindowIDs = [window.id] }
                        if lifted { input = TEWidgetTimeline.preview(input, now: now, at: tape) }
                        return try DockInstrumentProjection.evaluate(input, now: lifted ? tape : now)
                    }
                    try widget.applyTEReadings(readings, layout: .init(side: CGFloat(side), count: readings.count),
                        dark: dark, locale: english ? "en" : "zh", topMark: StaticDockPreviewHost.teWidgetTopMark,
                        now: lifted ? tape : now, tapeTime: lifted ? tape : nil) { rows in
                            if state == "peak-hatch" { rows[1]["peak"] = true }
                        }
                    try write(widgetImage(widget), "\(folder)/\(finish)-\(side)-\(state).png")
                }
                try await captureTEHover(finish: finish, dark: dark, size: size, language: language, folder: folder)
                try await captureTEHover(finish: finish, dark: dark, size: size, language: language, folder: folder, overage: true)
            }
            try await captureTETape(finish: finish, dark: dark, language: language, folder: folder, at: tape)
        }
    }

    private func captureTETape(finish: String, dark: Bool, language: SettingsLanguage, folder: String, at tape: Date) async throws {
        let now = tape.addingTimeInterval(-4.3 * 3600)
        let (app, view) = try await launch([.tight, .keptOld], language: language,
            appearance: NSAppearance(named: dark ? .darkAqua : .aqua), at: now)
        let host = app.composition.dock
        let live = view.presentedReadingsForChecks
        let before = try widgetImage(view)
        host.setTETapePreview(now.addingTimeInterval(3600))
        let moving = try widgetImage(view)
        host.setTETapePreview(tape)
        XCTAssertEqual(view.teTapeTimeForChecks, tape)
        XCTAssertEqual(view.presentedReadingsForChecks[WP15Rows.Member.tight.ref]?.remainingPercent, 42)
        let preview = try widgetImage(view)
        host.setTETapePreview(nil)
        XCTAssertNil(view.teTapeTimeForChecks)
        XCTAssertEqual(view.presentedReadingsForChecks, live)
        let returned = try widgetImage(view)
        // Match the Deck's four-second return, verified independently with a real WebKit key event.
        for frame in 0..<150 {
            let image = frame < 6 ? before : frame < 15 ? moving : frame < 135 ? preview : returned
            try write(image, "\(folder)/tape-\(finish)/\(String(format: "%04d", frame)).png")
        }
    }

    private func captureTEHover(finish: String, dark: Bool, size: SettingsSize, language: SettingsLanguage,
                                folder: String, overage: Bool = false) async throws {
        let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let (app, view) = try await launch([.tight, .keptRecent, .keptOld, .unread], language: language,
                                           size: size, appearance: appearance, overage: overage)
        let host = app.composition.dock
        let id = WP15Rows.Member.tight.ref
        try host.setWorkingSignals([.init(subscriptionID: id, bindingVerified: true, fresh: true,
                                          observedOutput: true, expiresAt: base.addingTimeInterval(240))])
        XCTAssertEqual(view.presentedReadingsForChecks[id]?.isWorking, true)
        let anchor = try XCTUnwrap(view.interactionAnchor(id))
        let content = try XCTUnwrap(host.cardContent(for: id, at: base))
        let english = language == .english
        let paidCopy = english ? "Overage · resets in 1h" : "超额按量 · 1时后恢复"
        if overage {
            XCTAssertEqual(content.rows.first { $0.id == "te.conclusion" }?.value, paidCopy)
            XCTAssertEqual(content.rows.first { $0.kind == .quota }?.detail, paidCopy)
        } else {
            XCTAssertEqual(content.rows.first { $0.kind == .quota }?.detail, english ? "in 2h" : "2时后")
        }
        var hovered = false
        var opened = false
        var brightLamp: CGFloat?
        let reduceMotion = host.applicationForChecks?.effective.reduceMotion == true || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        var time: TimeInterval = 0
        let clock = { time }
        let controller = DockInteractionController(clock: clock, scheduler: DockCommonModeScheduler(clock: clock)) {
            var env = DockInteractionEnvironment(catalogue: [id], preferences: .init(),
                targets: view.interactionTargets(edge: .right), hoveredID: hovered ? id : nil,
                insideShared: hovered, parentExpanded: true, active: true, contents: [id: content])
            env.hoverDelay = 0.3
            return env
        }
        host.installInteraction(controller)
        controller.start()
        defer { controller.stop() }
        for frame in 0..<90 {
            time = Double(frame) / 30
            hovered = (6..<39).contains(frame)
            if frame == 45 { host.ignitionCockpitState = .dockedOpen }
            if frame == 80 { host.ignitionCockpitState = .closed }
            controller.refresh()
            let panel: CGImage?
            if host.card.isHidden {
                panel = nil
            } else {
                host.card.appearance = appearance
                let bounds = host.card.bounds
                let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
                    pixelsWide: Int(ceil(bounds.width)), pixelsHigh: Int(ceil(bounds.height)),
                    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
                bitmap.size = bounds.size
                host.card.cacheDisplay(in: bounds, to: bitmap)
                panel = try XCTUnwrap(bitmap.cgImage)
            }
            view.teActivityTimeForChecks = time
            let widget = try widgetImage(view)
            if !overage && size == .medium && (frame == 0 || frame == 42) {
                let lamp = try lampBrightness(widget, anchor: anchor)
                if frame == 0 {
                    brightLamp = lamp
                } else {
                    checkLampPhases(peak: try XCTUnwrap(brightLamp), floor: lamp, reduceMotion: reduceMotion)
                }
                let crop = try XCTUnwrap(widget.cropping(to: CGRect(x: anchor.maxX - 16, y: anchor.minY - 2, width: 16, height: 16)))
                let detail = try XCTUnwrap(CGContext(data: nil, width: 64, height: 64, bitsPerComponent: 8,
                    bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                detail.interpolationQuality = .none
                detail.draw(crop, in: CGRect(x: 0, y: 0, width: 64, height: 64))
                try write(XCTUnwrap(detail.makeImage()), "\(folder)/\(finish)-lamp-\(frame == 0 ? "peak" : "floor")-4x.png")
            }
            let context = try XCTUnwrap(CGContext(data: nil, width: 320, height: 360, bitsPerComponent: 8,
                bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.setFillColor(CGColor(gray: 0.19, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
            let x = context.width - widget.width - 6
            let top = context.height - 6
            context.draw(widget, in: CGRect(x: x, y: top - widget.height, width: widget.width, height: widget.height))
            if let panel {
                context.draw(panel, in: CGRect(x: x - panel.width - 2, y: top - Int(anchor.minY) - panel.height,
                                               width: panel.width, height: panel.height))
            }
            let frameImage = try XCTUnwrap(context.makeImage())
            if panel != nil && !opened {
                if overage {
                    let fields = host.card.subviews.compactMap { $0 as? NSTextField }
                    let paid = try XCTUnwrap(fields.first { $0.stringValue == paidCopy })
                    XCTAssertLessThanOrEqual(paid.intrinsicContentSize.width, paid.frame.width)
                }
                try write(frameImage, "\(folder)/\(finish)-\(widget.width)-\(overage ? "overage-hover" : "hover").png")
                opened = true
                if overage || size != .medium { break }
            }
            if !overage && size == .medium {
                try write(frameImage, "\(folder)/frames-\(finish)/\(String(format: "%04d", frame)).png")
            }
        }
        XCTAssertTrue(opened, "The real card host presented the hovered subscription")
    }

    /// D678 and b14-owner-39: kept readings retain their painted values and unreadable entries stay in management.
    func testPaintedRingsForTightKeptAndResetExcludeUnreadable() async throws {
        let members: [WP15Rows.Member] = [.tight, .keptRecent, .keptOld, .keptReset, .unread]
        let (_, view) = try await launch(members)
        let readings = view.presentedReadingsForChecks
        XCTAssertEqual(readings[WP15Rows.Member.tight.ref]?.status, .critical)
        XCTAssertEqual(readings[WP15Rows.Member.keptRecent.ref]?.readout, "63%")
        XCTAssertEqual(readings[WP15Rows.Member.keptRecent.ref]?.readoutDimmed, true, "TE dims readings after ten minutes")
        XCTAssertEqual(readings[WP15Rows.Member.keptOld.ref]?.readout, "63%")
        XCTAssertEqual(readings[WP15Rows.Member.keptOld.ref]?.readoutDimmed, true)
        XCTAssertEqual(readings[WP15Rows.Member.keptReset.ref]?.readout, "--")
        XCTAssertNil(readings[WP15Rows.Member.unread.ref])
        XCTAssertNil(view.interactionAnchor(WP15Rows.Member.unread.ref))
        try write(widgetImage(view), "after-widget-tile-states-M.png")
    }

    /// D678 and b14-owner-39: native hover presents readings. Management keeps the unreadable reader and its cause.
    func testHoverPresentsTheTECardForTightAndKeptReadings() async throws {
        let (app, _) = try await launch([.tight, .keptOld, .unread])
        let host = app.composition.dock
        let unread = WP15Rows.Member.unread.ref
        XCTAssertNil(try host.cardContent(for: unread))
        let managed = try XCTUnwrap(app.currentSettingsContext.subscriptions.first { $0.id == unread })
        XCTAssertEqual(managed.causeCode, "not_signed_in")
        for (member, file) in [(WP15Rows.Member.tight, "after-card-tight-zh.png"), (.keptOld, "after-card-kept-3h-zh.png")] {
            try presentSyntheticHostCard(host, id: member.ref)
            let texts = host.card.subviews.flatMap { [$0] + $0.subviews }.compactMap { ($0 as? NSTextField)?.stringValue }
            switch member {
            case .tight:
                XCTAssertTrue(texts.contains("! 5时额预计早用完约 1 小时"))
                XCTAssertTrue(texts.contains("5时额剩 9%，本周期时间还剩 40%"))
                XCTAssertTrue(texts.contains("2时后"))
            case .keptOld:
                XCTAssertTrue(texts.contains { $0.contains("上次 ") }); XCTAssertTrue(texts.contains("63%"))
            default:
                XCTFail("Unexpected visible subscription: \(member)")
            }
            XCTAssertFalse(texts.contains { $0.contains("-- · -- t/s") })
            try write(card: host.card, file)
        }
    }

    /// The empty widget explains the absence of readings and keeps the Settings action.
    func testEmptyWidgetTileExplainsMissingSubscriptionsAndOpensSettings() async throws {
        let (app, view) = try await launch([], language: .english)
        let host = app.composition.dock
        XCTAssertNotNil(view.emptyStationRectForChecks)
        let card = try XCTUnwrap(host.emptyCardContent())
        XCTAssertEqual(card.rows.map(\.value), ["No subscriptions yet"])
        XCTAssertFalse(card.rows.contains { $0.value.contains("?") })
        try write(widgetImage(view), "after-widget-empty-M.png")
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
